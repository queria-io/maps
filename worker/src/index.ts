// assets.queria.io/basemap/tiles/ と /boundaries/tiles/ の Worker。R2 に置いた PMTiles を {z}/{x}/{y} のタイルで返す。
// maps.queria.io では、地図に要るもの (スタイル・タイル・フォント・スプライト) を /v1/ の下にまとめて返す。
//
// PMTiles はブラウザが Range Request で直接読める形式だが、読むには pmtiles:// プロトコルを
// 地図ライブラリに登録する必要がある。公開している地図スタイルを読む
// 利用者の地図ライブラリはその登録をしていないので、普通のタイル URL で配る口をここに置く。
//
// URL にアーカイブのファイル名 (日付入り) を含めるので、同じ URL の中身は変わらない。
// 地図の更新は別名で置いて向け替える運用なので、
// 応答はブラウザにも Cloudflare のキャッシュにも長く持たせてよい
import {
  EtagMismatch,
  PMTiles,
  type RangeResponse,
  ResolvedValueCache,
  type Source,
} from "pmtiles";

import {
  type RangeCache,
  type Tileset,
  NotFoundError,
  assetSource,
  httpOptionsOf,
  storeOf,
  tilesetsOf,
} from "./dataset";
import type { Store } from "@queria-io/fdl-js";
import { mapStyle, parseOverlays, parsePoiGroups, type Theme } from "./style";
import { embedHtml, embedOptions, type EmbedPlace } from "./embed";
import { checkKey, type KeyService } from "./keys";
import { renderPng, staticHtml, staticOptions } from "./static";
import type { BrowserWorker } from "@cloudflare/puppeteer";

export interface Env {
  BUCKET: R2Bucket;
  /** タイルセットのデータセット (handle/name)。main.tiles に名前とアセットの sha256 を持つ */
  DATASET?: string;
  /** data.queria.io を読む data-gateway (entrypoint Internal)。無ければ公開の URL を fetch で読む */
  DATA_GATEWAY?: Fetcher;
  /** API キーの照合 (queria-api-keys)。無いとき (手元・試験) は照合しない */
  KEYS?: KeyService;
  /** 静止画を描くブラウザ (Cloudflare の Browser Rendering)。無ければ /v1/static は 503 */
  BROWSER?: BrowserWorker;
  /** queria-places。embed の q を引く。無ければピンを立てない */
  PLACES?: Fetcher;
}

/** データセットの読み方。テストでは手元の Store を渡す */
export type Datasource = {
  store: Store;
  tilesets: (waitUntil?: (p: Promise<unknown>) => void) => Promise<Map<string, Tileset>>;
  cache?: RangeCache;
};

// 背景地図 (basemap/) と、地域コードで塗る境界 (boundaries/)
const TILE_PATH =
  /^\/(basemap|boundaries)\/tiles\/([a-z0-9][a-z0-9-]*)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.mvt$/;
const MAX_ZOOM = 22;
// maps.queria.io の道。タイルは assets.queria.io の道に読み替えて同じ処理で返す
const MAPS_TILE_PATH = /^\/v1\/tiles\/(basemap|boundaries)\/(.+)$/;
// データセットのアセットのタイル。sha256 が URL に入るので、同じ URL の中身は変わらない
const ASSET_TILE_PATH =
  /^\/v1\/tiles\/([a-z0-9_]+)\/([0-9a-f]{64})\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.mvt$/;
const TILESET_PATH = /^\/v1\/tilesets\/([a-z0-9_]+)\.json$/;
const MAPS_STYLE_PATH = /^\/v1\/styles\/(light|dark|photo)\.json$/;
const MAPS_FILE_PATH = /^\/v1\/(fonts|sprites)\/(.+)$/;
// スタイルは main へのマージで置き直すので短く持たせる。フォントとスプライトは
// @protomaps/basemaps のバージョンを上げたときだけ変わる
const STYLE_CACHE = "public, max-age=300";
const FILE_CACHE = "public, max-age=86400";
const MAPS_HOST = "maps.queria.io";
/** キーを照合して数える道: 地図の読み込み (スタイル・TileJSON・埋め込み) 1 回。タイル・フォント・スプライトは数えない */
const COUNTED_PATH = /^\/v1\/(styles\/[a-z]+\.json|tilesets\/[a-z0-9_]+\.json|embed|static)$/;
/** 問い合わせで中身が変わる道。キャッシュの鍵に問い合わせを残す */
const QUERY_PATHS = new Set(["/v1/embed", "/v1/static"]);
/** 静止画は同じ URL を 30 日使い回す */
const STATIC_CACHE = "public, max-age=2592000";
/** フォントとスプライトの名前の長さの上限 (バイト)。R2 の鍵の上限から置き場の名前の分を引いたもの */
const MAX_FILE_NAME = 900;
const IMMUTABLE = "public, max-age=31536000, immutable";

/** R2 のオブジェクトを PMTiles の Source として読む。読むのは指定された範囲だけ */
class R2Source implements Source {
  constructor(
    private readonly bucket: R2Bucket,
    private readonly key: string,
  ) {}

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number, _signal?: AbortSignal, etag?: string) {
    const object = await this.bucket.get(this.key, {
      range: { offset, length },
      onlyIf: etag ? { etagMatches: etag } : undefined,
    });
    if (!object) throw new ArchiveNotFound(this.key);
    // onlyIf が外れると本文の無い R2Object が返る。途中で置き換わったので読み直させる
    if (!("body" in object)) throw new EtagMismatch();
    return { data: await object.arrayBuffer(), etag: object.etag } satisfies RangeResponse;
  }
}

class ArchiveNotFound extends Error {}

// ディレクトリの読み込みを isolate の中で使い回す。タイル 1 枚ごとにヘッダと
// ディレクトリを R2 から読み直すと、1 枚あたりの往復が 3 回になる
const cache = new ResolvedValueCache(25, undefined);
const archives = new Map<string, PMTiles>();

function archive(env: Env, key: string): PMTiles {
  let found = archives.get(key);
  if (!found) {
    found = new PMTiles(new R2Source(env.BUCKET, key), cache);
    archives.set(key, found);
  }
  return found;
}

// 地図は queria.io のページから fetch される。エラーの応答にも付ける。付けないと
// ブラウザには状態コードが見えず、CORS エラーとしか出ない
const CORS = { "Access-Control-Allow-Origin": "*" };

function tileResponse(body: ArrayBuffer): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.mapbox-vector-tile",
      "Cache-Control": IMMUTABLE,
      ...CORS,
    },
  });
}

/** 404 と 502 はキャッシュさせない。置く前のファイル名を叩かれたときに 404 を長く持たせない */
function errorResponse(status: 404 | 502): Response {
  return new Response(status === 404 ? "Not Found" : "Bad Gateway", {
    status,
    headers: { "Cache-Control": "no-store", ...CORS },
  });
}

async function serveTile(pathname: string, env: Env): Promise<Response> {
  const match = TILE_PATH.exec(pathname);
  if (!match) return errorResponse(404);
  const [, dir, name, zs, xs, ys] = match;
  const [z, x, y] = [Number(zs), Number(xs), Number(ys)];
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return errorResponse(404);

  const key = `${dir}/${name}.pmtiles`;
  try {
    const tile = await archive(env, key).getZxy(z, x, y);
    // 海や範囲外はタイルの実体が無い。maplibre は本文の空な 200 を空のタイルとして扱う。
    // 204 は Cache API に置けず、範囲外を開くたびに Worker が起動するので 200 で返す
    return tileResponse(tile?.data ?? new ArrayBuffer(0));
  } catch (e) {
    if (e instanceof ArchiveNotFound) {
      // 名前は外から自由に選べるので、無かったものは覚えておかない
      archives.delete(key);
      return errorResponse(404);
    }
    // R2 の一時的な失敗や壊れたアーカイブ。投げると CORS ヘッダの無いエラーページになる
    console.error(`${dir}: ${name}/${z}/${x}/${y}`, e);
    return errorResponse(502);
  }
}

// アセットの PMTiles を isolate の中で使い回す。sha256 が同じなら中身も同じ
const assetArchives = new Map<string, PMTiles>();

const assetArchive = (source: Datasource, sha256: string): PMTiles => {
  const found =
    assetArchives.get(sha256) ??
    new PMTiles(assetSource(source.store, sha256, source.cache), cache);
  assetArchives.set(sha256, found);
  return found;
};

/** データセットのアセットからタイルを返す。sha256 のアセットが無ければ 404 */
async function serveAssetTile(match: RegExpExecArray, source: Datasource): Promise<Response> {
  const [, name, sha256, zs, xs, ys] = match;
  const [z, x, y] = [Number(zs), Number(xs), Number(ys)];
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return errorResponse(404);
  try {
    const tile = await assetArchive(source, sha256).getZxy(z, x, y);
    return tileResponse(tile?.data ?? new ArrayBuffer(0));
  } catch (e) {
    if (e instanceof NotFoundError) {
      assetArchives.delete(sha256);
      return errorResponse(404);
    }
    console.error(`${name}: ${sha256}/${z}/${x}/${y}`, e);
    return errorResponse(502);
  }
}

/** タイルセットの TileJSON。今の main のアセットのタイル URL と、PMTiles のズーム・範囲・レイヤーを返す */
async function serveTileset(
  name: string,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  try {
    const tileset = (await source.tilesets(waitUntil)).get(name);
    if (!tileset) return errorResponse(404);
    const archive = assetArchive(source, tileset.sha256);
    const [header, metadata] = await Promise.all([archive.getHeader(), archive.getMetadata()]);
    const meta = (metadata ?? {}) as { vector_layers?: unknown; attribution?: string };
    const body = {
      tilejson: "3.0.0",
      name,
      tiles: [`https://${MAPS_HOST}/v1/tiles/${name}/${tileset.sha256}/{z}/{x}/{y}.mvt`],
      minzoom: header.minZoom,
      maxzoom: header.maxZoom,
      bounds: [header.minLon, header.minLat, header.maxLon, header.maxLat],
      center: [header.centerLon, header.centerLat, header.centerZoom],
      vector_layers: meta.vector_layers ?? [],
      ...(meta.attribution ? { attribution: meta.attribution } : {}),
    };
    return new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", "Cache-Control": STYLE_CACHE, ...CORS },
    });
  } catch (e) {
    console.error(`tileset: ${name}`, e);
    return errorResponse(502);
  }
}

/**
 * iframe に入れる地図のページ。スタイルはページに書き込み、ページの読み込み 1 回だけを数える。
 * 引数が読めなければ 400
 */
async function serveEmbed(
  search: URLSearchParams,
  request: Request,
  env: Env,
  head: boolean,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const options = embedOptions(search);
  if (typeof options === "string") return errorJson(400, "invalid_request", options);
  try {
    // HEAD は本文を捨てるので、places を呼んで利用者の分を数えない
    const lookup = !head && options.q && !options.marker;
    const [tilesets, found] = await Promise.all([
      source.tilesets(waitUntil),
      lookup ? findPlace(env.PLACES, request, options.q as string) : PLACE_SKIPPED,
    ]);
    const style = mapStyle(options.style as Theme, tilesets, options.layers);
    return new Response(embedHtml(options, style, found.place), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // 引けなかった (上限・キーの拒否・places の障害) ページは置かない。キーを外した鍵で置くと、ピンの無いページを全員に返す
        "Cache-Control": found.ok ? STYLE_CACHE : "no-store",
        ...CORS,
      },
    });
  } catch (e) {
    console.error("embed", e);
    return errorResponse(502);
  }
}

/** places の呼び出しを待つ上限 (ミリ秒)。超えたらピンなしのページを返す */
const PLACES_TIMEOUT_MS = 3000;

/** q を引いた結果。ok は places が答えた (見つからなかったを含む) こと */
type PlaceLookup = { ok: boolean; place: EmbedPlace | null };
const PLACE_SKIPPED: PlaceLookup = { ok: true, place: null };

/**
 * embed の q を places で引いて、最初の場所を返す。iframe のページから呼ぶと Origin が maps.queria.io になり、
 * 利用者のサイトに限ったキーが通らないので、ここで利用者の要求のキーと IP を付けて呼ぶ。見つからなければ null
 */
async function findPlace(
  places: Fetcher | undefined,
  request: Request,
  q: string,
): Promise<PlaceLookup> {
  if (!places) return PLACE_SKIPPED;
  const url = new URL("https://places.queria.io/v1/autocomplete");
  url.searchParams.set("q", q);
  url.searchParams.set("limit", "1");
  const key = new URL(request.url).searchParams.get("key");
  if (key) url.searchParams.set("key", key);
  const headers = new Headers();
  for (const name of ["authorization", "origin", "cf-connecting-ip"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const response = await places.fetch(url, {
      headers,
      signal: AbortSignal.timeout(PLACES_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`embed: places ${response.status}`);
      return { ok: false, place: null };
    }
    const body: { places?: { name: string; address?: string; lng: number; lat: number }[] } =
      await response.json();
    const p = body.places?.[0];
    if (!p || !Number.isFinite(p.lng) || !Number.isFinite(p.lat)) return { ok: true, place: null };
    return {
      ok: true,
      place: { lngLat: [p.lng, p.lat], label: [p.name, p.address].filter(Boolean).join(" ") },
    };
  } catch (e) {
    console.error("embed: places", e);
    return { ok: false, place: null };
  }
}

/** 地図の静止画 (PNG)。引数が読めなければ 400、ブラウザが無ければ 503 */
async function serveStatic(
  search: URLSearchParams,
  env: Env,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const options = staticOptions(search);
  if (typeof options === "string") return errorJson(400, "invalid_request", options);
  if (!env.BROWSER) return errorJson(503, "unavailable", "静止画はこの環境では描けない");
  try {
    const style = mapStyle(
      options.style as Theme,
      await source.tilesets(waitUntil),
      options.layers,
    );
    const png = await renderPng(env.BROWSER, staticHtml(options, style), options);
    return new Response(png, {
      headers: { "Content-Type": "image/png", "Cache-Control": STATIC_CACHE, ...CORS },
    });
  } catch (e) {
    console.error("static", e);
    return errorResponse(502);
  }
}

/** 断った理由を JSON で返す。ほかの API と同じ形 */
function errorJson(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS },
  });
}

/**
 * テーマのスタイル。タイルの URL は今の main のタイルセットを指す。
 * layers に重ねる公的データを並べる。知らない名前なら 400
 */
async function serveStyle(
  theme: Theme,
  search: URLSearchParams,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const overlays = parseOverlays(search.get("layers"));
  if (typeof overlays === "string") return errorJson(400, "invalid_request", overlays);
  const poiGroups = parsePoiGroups(search.get("poi"));
  if (typeof poiGroups === "string") return errorJson(400, "invalid_request", poiGroups);
  try {
    const style = mapStyle(theme, await source.tilesets(waitUntil), overlays, poiGroups);
    return new Response(JSON.stringify(style), {
      headers: { "Content-Type": "application/json", "Cache-Control": STYLE_CACHE, ...CORS },
    });
  } catch (e) {
    console.error(`style: ${theme}`, e);
    return errorResponse(502);
  }
}

/** R2 のファイルをそのまま返す。無ければ 404。HEAD は本文を読まない */
async function serveFile(
  env: Env,
  key: string,
  cacheControl: string,
  head: boolean,
): Promise<Response> {
  let object: R2Object | null;
  try {
    object = head ? await env.BUCKET.head(key) : await env.BUCKET.get(key);
  } catch (e) {
    // 投げると CORS ヘッダの無いエラーページになる
    console.error(`file: ${key}`, e);
    return errorResponse(502);
  }
  if (!object) return errorResponse(404);
  const headers = new Headers(CORS);
  object.writeHttpMetadata(headers);
  headers.set("Cache-Control", cacheControl);
  headers.set("ETag", object.httpEtag);
  return new Response("body" in object ? (object as R2ObjectBody).body : null, {
    status: 200,
    headers,
  });
}

/** maps.queria.io の /v1/ の道。当てはまらなければ undefined */
async function serveMaps(
  pathname: string,
  search: URLSearchParams,
  request: Request,
  env: Env,
  head: boolean,
  source: () => Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response | undefined> {
  // アセットの道を先に見る。sha256 は旧来のアーカイブ名の形にも当てはまる
  const asset = ASSET_TILE_PATH.exec(pathname);
  if (asset) return serveAssetTile(asset, source());
  const tileset = TILESET_PATH.exec(pathname);
  if (tileset) return serveTileset(tileset[1], source(), waitUntil);
  const tile = MAPS_TILE_PATH.exec(pathname);
  if (tile) return serveTile(`/${tile[1]}/tiles/${tile[2]}`, env);
  if (pathname === "/v1/embed") return serveEmbed(search, request, env, head, source(), waitUntil);
  if (pathname === "/v1/static") return serveStatic(search, env, source(), waitUntil);
  const style = MAPS_STYLE_PATH.exec(pathname);
  if (style) return serveStyle(style[1] as Theme, search, source(), waitUntil);
  const file = MAPS_FILE_PATH.exec(pathname);
  if (file) {
    let rest: string;
    try {
      rest = decodeURIComponent(file[2]);
    } catch {
      return errorResponse(404);
    }
    // 置き場の外を指させない。R2 の鍵の上限 (1,024 バイト) を超える名前と制御文字も、R2 に聞かずに 404 にする
    if (
      new TextEncoder().encode(rest).length > MAX_FILE_NAME ||
      Array.from({ length: rest.length }, (_, i) => rest.charCodeAt(i)).some(
        (c) => c < 0x20 || c === 0x7f,
      ) ||
      rest.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      return errorResponse(404);
    }
    return serveFile(env, `basemap/assets/${file[1]}/${rest}`, FILE_CACHE, head);
  }
  return undefined;
}

/** 弱い比較のための ETag。Cloudflare が圧縮して返すとブラウザは W/ 付きで送ってくる */
const weak = (etag: string): string => etag.trim().replace(/^W\//, "");

/** If-None-Match のどれかが応答の ETag と同じなら、本文なしの 304 */
function notModified(request: Request, response: Response): Response | undefined {
  const etag = response.headers.get("ETag");
  const sent = request.headers.get("If-None-Match");
  if (!etag || !sent || !sent.split(",").some((tag) => weak(tag) === weak(etag))) {
    return undefined;
  }
  return new Response(null, { status: 304, headers: response.headers });
}

const DEFAULT_DATASET = "queria/maps";

/** env からデータセットの読み方を作る。isolate の中で使い回す */
const opened = new Map<string, Datasource>();
const datasourceOf = (env: Env): Datasource => {
  const dataset = env.DATASET ?? DEFAULT_DATASET;
  const found = opened.get(dataset);
  if (found) return found;
  const store = storeOf(dataset, httpOptionsOf(env.DATA_GATEWAY));
  const source = { store, tilesets: tilesetsOf(store), cache: caches.default };
  opened.set(dataset, source);
  return source;
};

/** Worker の入口。テストではデータセットの読み方を差し替える */
export const makeHandler = (sourceOf: (env: Env) => Datasource = datasourceOf) => ({
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD", ...CORS },
      });
    }
    // クエリ文字列は埋め込み・静止画・スタイルの layers のほかは応答に効かないので、キャッシュの鍵から外す。付けるたびに別の項目が
    // できると、同じタイルで R2 を読み直すことになる
    const url = new URL(request.url);
    const search = new URLSearchParams(url.search);
    // 地図の読み込みは、キャッシュに当たっても数える。キャッシュより前に照合する
    if (COUNTED_PATH.test(url.pathname) && url.hostname === MAPS_HOST) {
      let checked;
      try {
        checked = await checkKey(env.KEYS, "maps", request);
      } catch (e) {
        // 照合の Worker が落ちていても、CORS 付きの JSON で断る (投げると 1101 で CORS も付かない)
        console.error("keys", e);
        return errorJson(503, "unavailable", "API キーを照合できない");
      }
      if (!checked.ok) return errorJson(checked.status, checked.code, checked.message);
    }
    // キーは応答に効かないので鍵から外す
    url.searchParams.delete("key");
    // スタイルは layers だけが応答に効く
    if (MAPS_STYLE_PATH.test(url.pathname)) {
      const kept = new URLSearchParams(
        ["layers", "poi"].flatMap((k) => (search.has(k) ? [[k, search.get(k) ?? ""]] : [])),
      ).toString();
      url.search = kept ? `?${kept}` : "";
    } else if (!QUERY_PATHS.has(url.pathname)) url.search = "";
    const cacheKey = new Request(url, { method: "GET" });
    const cached = await caches.default.match(cacheKey);
    if (cached) return notModified(request, cached) ?? cached;
    const { hostname, pathname } = new URL(request.url);
    const head = request.method === "HEAD";
    // maps.queria.io は /v1/ の下だけを出す。assets.queria.io の道は assets.queria.io で受ける
    const response = pathname.startsWith("/v1/")
      ? ((await serveMaps(
          pathname,
          search,
          request,
          env,
          head,
          () => sourceOf(env),
          (p) => ctx.waitUntil(p),
        )) ?? errorResponse(404))
      : hostname === MAPS_HOST
        ? errorResponse(404)
        : await serveTile(pathname, env);
    // Cache API が受け付けるのは GET の応答だけ。404 と 502、no-store の応答は置かない。静止画は HEAD でも描いて本文があるので置く
    // (置かないと HEAD のたびにブラウザで描き直す)
    if (
      (!head || pathname === "/v1/static") &&
      response.status === 200 &&
      !response.headers.get("Cache-Control")?.includes("no-store")
    ) {
      ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
    }
    return notModified(request, response) ?? response;
  },
});

export default makeHandler() satisfies ExportedHandler<Env>;
