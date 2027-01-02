// Worker for assets.queria.io/basemap/tiles/ and /boundaries/tiles/. Serves PMTiles stored in R2 as {z}/{x}/{y} tiles.
// At maps.queria.io, it serves everything a map needs (style, tiles, fonts, sprites) under /v1/.
//
// PMTiles can be read directly by browsers with Range Requests, but reading needs the pmtiles:// protocol
// registered with the map library. The map library of a user reading our public map styles
// has not registered it, so this offers an endpoint that serves plain tile URLs.
//
// The URL contains the archive file name (with a date), so the content of a URL never changes.
// Map updates are put under a new name and switched over,
// so responses may be cached long in browsers and Cloudflare
import { cacheKeyFor, clientResponse } from "./cache-key";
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
  httpOptionsOf,
  openDataset,
  storeOf,
  tileSection,
  tileTemplate,
  type Extents,
} from "./dataset";
import { worldAttribution, worldStyle, type WorldTheme } from "./world-style";
import { atlasShard, assetArchive, assetMetadata, forgetAsset, tileExtent } from "./asset-tilesets";
import type { Store } from "./snapshot";
import {
  mapStyle,
  BASE_LAYERS,
  BOUNDARY_ZOOMS,
  onlyBaseLayers,
  isOverlay,
  overlayStyle,
  parseLayers,
  parsePoiGroups,
  type StyleTileset,
  type Theme,
} from "./style";
import { LAYERS, layerList, OVERLAYS, type TilesetFacts } from "./layers";
import { selectBoundaryLayer } from "./boundary-layer";
import { vectorTileServer } from "./arcgis";
import { POI_SPRITE } from "./poi-sprite";
import { EMBED_LANGUAGE, embedHtml, embedOptions, type EmbedPlace } from "./embed";
import { errorBody } from "./api/errors";
import { checkKey, keyOf, type KeyService } from "./api/keys";
import { renderPng, staticHtml, staticOptions } from "./static";
import type { BrowserWorker } from "@cloudflare/puppeteer";

export interface Env {
  BUCKET: R2Bucket;
  /** Tileset dataset (handle/name). tilesets.tilesets holds names and asset sha256 */
  DATASET?: string;
  /** Atlas routes are opt-in independently of the public dataset. */
  ATLAS_ENABLED?: string;
  /** data-gateway that reads data.queria.io (entrypoint Internal). Without it, the public URL is read with fetch */
  DATA_GATEWAY?: Fetcher;
  /** API key check (queria-api-keys). Without it (local, tests) no check is done */
  KEYS?: KeyService;
  /** Browser that renders static images (Cloudflare Browser Rendering). Without it /v1/static is 503 */
  BROWSER?: BrowserWorker;
  /** queria-places. Looks up embed's q. Without it no pin is placed */
  PLACES?: Fetcher;
  /** Look up embed's q as an address when places finds no place */
  GEOCODER?: Fetcher;
}

/** How to read the dataset. Tests pass a local Store */
export type Datasource = {
  store: Store;
  tilesets: (waitUntil?: (p: Promise<unknown>) => void) => Promise<Map<string, Tileset>>;
  atlasTilesets?: () => Promise<Map<string, Tileset>>;
  extents: (waitUntil?: (p: Promise<unknown>) => void) => Promise<Extents>;
  cache?: RangeCache;
};

// Basemap (basemap/) and boundaries colored by area code (boundaries/)
const TILE_PATH =
  /^\/(basemap|boundaries)\/tiles\/([a-z0-9][a-z0-9-]*)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.mvt$/;
const MAX_ZOOM = 22;
// Routes of maps.queria.io. Tiles are remapped to assets.queria.io routes and handled the same way
const MAPS_TILE_PATH = /^\/v1\/tiles\/(basemap|boundaries)\/(.+)$/;
// Tiles of dataset assets, addressed by the PMTiles sha256
const ASSET_TILE_PATH =
  /^\/v1\/tiles\/([a-z0-9_]+)\/([0-9a-f]{64})\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.mvt$/;
const TILESET_PATH = /^\/v1\/tilesets\/([a-z0-9_]+)\.json$/;
// Tiles of the current main asset, without the sha256: a fixed URL for desktop GIS (QGIS). The content changes
// when the tileset is rebuilt, so it is cached briefly
const LATEST_TILE_PATH =
  /^\/v1\/tiles\/([a-z0-9_]+)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.(?:mvt|pbf)$/;
// An overlay as an ArcGIS vector tile service: the description, its tiles (z/y/x) and its style
const ARCGIS_PATH =
  /^\/v1\/arcgis\/([a-z0-9_]+)\/VectorTileServer(?:\/(?:tile\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})\.pbf|(resources\/styles(?:\/root\.json)?)))?\/?$/;
const ARCGIS_TILE_PATH = /^\/v1\/arcgis\/[a-z0-9_]+\/VectorTileServer\/tile\//;
const ATLAS_STYLE_PATH = /^\/v1\/styles\/(asagi|konjo)\.json$/;
const atlasName = (name: string | undefined) => name === "atlas" || name === "atlas_detail";
const ATLAS_MUTABLE = "private, no-store";
const MAPS_STYLE_PATH =
  /^\/v1\/styles\/(light|dark|photo|minimal-light|minimal-dark|minimal-photo)\.json$/;
const MAPS_FILE_PATH = /^\/v1\/(fonts|sprites)\/(.+)$/;
// Styles are replaced when merged to main, so cache them briefly. Fonts and sprites change only when
// the @protomaps/basemaps version is raised
const STYLE_CACHE = "public, max-age=300";
const FILE_CACHE = "public, max-age=86400";
const MAPS_HOST = "maps.queria.io";
/** Routes that check and count the key: one map load (style, TileJSON, embed). Tiles, fonts and sprites are not counted */
const COUNTED_PATH =
  /^\/v1\/(styles\/[a-z-]+\.json|tilesets\/[a-z0-9_]+\.json|arcgis\/[a-z0-9_]+\/VectorTileServer\/?|embed|static)$/;
/**
 * Tiles at fixed URLs (for QGIS and ArcGIS) need a key, as nothing else in those apps reads a style or TileJSON.
 * They are counted as one session: a run of tiles counts as one map load
 */
const keyedTile = (pathname: string): boolean =>
  LATEST_TILE_PATH.test(pathname) || ARCGIS_TILE_PATH.test(pathname);
const TILE_SESSION = "desktop-tiles";
/**
 * A base style (no layers but parts of the basemap, no poi) asked for without a key. It is not checked: the base map's tiles, fonts and
 * sprites are open, so the style alone protects nothing, and Queria's own MCP map view (show_chart) loads it
 * without a key because its host's Origin is not registered on any key. A request that carries a key is still checked
 */
const keylessBaseStyle = (url: URL, request: Request): boolean =>
  (MAPS_STYLE_PATH.test(url.pathname) || ATLAS_STYLE_PATH.test(url.pathname)) &&
  keyOf(request) === null &&
  onlyBaseLayers(url.searchParams.get("layers") ?? "") &&
  !url.searchParams.get("poi");
/** Routes whose content varies by query. Keep the query in the cache key */
const QUERY_PATHS = new Set(["/v1/embed", "/v1/static"]);
/** Static images are reused for the same URL for 30 days */
const STATIC_CACHE = "public, max-age=2592000";
/** Max length of font and sprite names (bytes). The R2 key limit minus the storage prefix */
const MAX_FILE_NAME = 900;
const IMMUTABLE = "public, max-age=31536000, immutable";
// Only these tilesets use section manifests. Other tile requests need no metadata read.
const SECTION_TILESETS = new Set(["parcel", "building"]);

/** Read an R2 object as a PMTiles Source. Only the requested range is read */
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
    // When onlyIf fails, an R2Object with no body is returned. It was replaced midway, so make the caller reread
    if (!("body" in object)) throw new EtagMismatch();
    return { data: await object.arrayBuffer(), etag: object.etag } satisfies RangeResponse;
  }
}

class ArchiveNotFound extends Error {}

// Reuse directory reads within an isolate. Rereading the header and
// directory from R2 for each tile would take 3 round trips per tile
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

// The map is fetched from queria.io pages. Add this to error responses too. Without it
// the browser cannot see the status code and shows only a CORS error
const CORS = { "Access-Control-Allow-Origin": "*" };

function tileResponse(body: ArrayBuffer, cache = IMMUTABLE): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.mapbox-vector-tile",
      "Cache-Control": cache,
      ...CORS,
    },
  });
}

/** Do not cache 404 and 500. Avoids caching a 404 long when a file name is requested before it is put */
function errorResponse(status: 404 | 500): Response {
  return new Response(status === 404 ? "Not Found" : "Internal Server Error", {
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
    // Sea and out-of-range areas have no tile content. maplibre treats a 200 with an empty body as an empty tile.
    // 204 cannot go in the Cache API and every out-of-range open would start the Worker, so return 200
    return tileResponse(tile?.data ?? new ArrayBuffer(0));
  } catch (e) {
    if (e instanceof ArchiveNotFound) {
      // Names are freely chosen from outside, so do not remember what was missing
      archives.delete(key);
      return errorResponse(404);
    }
    // Transient R2 failure or a broken archive. Throwing gives an error page without CORS headers
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
  }
}

/** Read the archive named by the URL, following its section metadata when present. */
async function serveAssetTile(
  [name, archiveSha, zs, xs, ys]: readonly string[],
  source: Datasource,
  cache = IMMUTABLE,
  layer?: string,
): Promise<Response> {
  const [z, x, y] = [Number(zs), Number(xs), Number(ys)];
  if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) return errorResponse(404);
  let sha256 = archiveSha;
  try {
    if (name === "atlas" && z >= 12) {
      if (z > 14) return tileResponse(new ArrayBuffer(0), cache);
      const { atlas } = await assetMetadata(source, archiveSha);
      if (!atlas) throw new Error("Missing Atlas manifest");
      sha256 = atlasShard(atlas, z, x, y);
    } else if (SECTION_TILESETS.has(name)) {
      const { sections } = await assetMetadata(source, archiveSha);
      if (sections) {
        const section = tileSection(z, x, y);
        const sectionSha = section === undefined ? undefined : sections.get(section);
        if (sectionSha === undefined) return tileResponse(new ArrayBuffer(0), cache);
        sha256 = sectionSha;
      }
    }
    const result = await assetArchive(source, sha256).getZxy(z, x, y);
    if (layer && result) return tileResponse(selectBoundaryLayer(result.data, layer), cache);
    return tileResponse(result?.data ?? new ArrayBuffer(0), cache);
  } catch (e) {
    if (e instanceof NotFoundError) {
      forgetAsset(sha256);
      return errorResponse(404);
    }
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
  }
}

/** A tile of the current main asset of a tileset (no sha256 in the URL). 404 if the tileset is missing */
async function serveLatestTile(
  [name, z, x, y]: readonly string[],
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  try {
    const latest = atlasName(name) ? source.atlasTilesets?.() : undefined;
    const tileset = (await (latest ?? source.tilesets(waitUntil))).get(name);
    if (!tileset) return errorResponse(404);
    return serveAssetTile(
      [name, tileset.sha256, z, x, y],
      source,
      atlasName(name) ? ATLAS_MUTABLE : STYLE_CACHE,
    );
  } catch (e) {
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
  }
}

/** An overlay as an ArcGIS VectorTileServer: the description, a tile (z/y/x order) or the style */
async function serveArcgis(
  [name, z, y, x, style]: readonly (string | undefined)[],
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const overlay = OVERLAYS.find((o) => o === name);
  if (!overlay) return errorResponse(404);
  const tilesetName = LAYERS[overlay].tileset;
  if (z !== undefined && y !== undefined && x !== undefined) {
    return serveLatestTile([tilesetName, z, x, y], source, waitUntil);
  }
  try {
    const tilesets = await source.tilesets(waitUntil);
    const tileset = tilesets.get(tilesetName);
    if (!tileset) return errorResponse(404);
    const body = style
      ? overlayStyle(overlay, await styleTilesets(source, tilesets), {
          type: "vector",
          url: "../../",
        })
      : await (async () => {
          const extent = await tileExtent(source, tileset.sha256);
          const meta = await assetMetadata(source, tileset.sha256);
          return vectorTileServer(
            overlay,
            extent.bounds,
            extent.minzoom,
            extent.maxzoom,
            meta.attribution ?? "",
          );
        })();
    return new Response(JSON.stringify(body), {
      headers: { "Content-Type": "application/json", "Cache-Control": STYLE_CACHE, ...CORS },
    });
  } catch (e) {
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
  }
}

/** TileJSON of a tileset. Returns the current tile URL and the PMTiles zoom, bounds and layers. */
async function serveTileset(
  name: string,
  origin: string,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  try {
    const latest = atlasName(name) ? source.atlasTilesets?.() : undefined;
    const tileset = (await (latest ?? source.tilesets(waitUntil))).get(name);
    if (!tileset) return errorResponse(404);
    const extent = await tileExtent(source, tileset.sha256);
    const meta = await assetMetadata(source, tileset.sha256);
    if (name === "atlas") {
      if (!meta.atlas) throw new Error("Missing Atlas manifest");
      extent.maxzoom = 14;
    }
    const body = {
      tilejson: "3.0.0",
      name,
      tiles: [tileTemplate(tileset, atlasName(name) ? origin : undefined)],
      ...extent,
      vector_layers: meta.vector_layers ?? [],
      ...(atlasName(name)
        ? { attribution: meta.attribution ?? worldAttribution }
        : meta.attribution
          ? { attribution: meta.attribution }
          : {}),
    };
    return new Response(JSON.stringify(body), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": atlasName(name) ? ATLAS_MUTABLE : STYLE_CACHE,
        ...CORS,
      },
    });
  } catch (e) {
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
  }
}

/** Load the extent and attribution from each section manifest used in the style. */
async function styleTilesets(
  source: Datasource,
  tilesets: ReadonlyMap<string, Tileset>,
): Promise<Map<string, StyleTileset>> {
  const result = new Map<string, StyleTileset>(tilesets);
  await Promise.all(
    [...SECTION_TILESETS].map(async (name) => {
      const tileset = tilesets.get(name);
      if (!tileset) return;
      const { sections, attribution } = await assetMetadata(source, tileset.sha256);
      if (sections) {
        const extent = await tileExtent(source, tileset.sha256);
        result.set(name, { ...tileset, extent, attribution });
      }
    }),
  );
  return result;
}

/**
 * Map page to put in an iframe. The style is written into the page, and only one page load is counted.
 * 400 if the arguments cannot be read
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
    // HEAD discards the body, so do not call places and count it against the user
    const wantsPlace = !head && options.q && !options.marker;
    const [tilesets, found] = await Promise.all([
      source.tilesets(waitUntil),
      wantsPlace
        ? findPlace(env.PLACES, env.GEOCODER, request, options.q as string)
        : PLACE_SKIPPED,
    ]);
    const style = mapStyle(
      options.style as Theme,
      await styleTilesets(source, tilesets),
      options.layers,
      options.poi,
    );
    return new Response(embedHtml(options, style, found.place), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        // Do not cache a page that could not be looked up (limit, key rejected, places failure). Caching under a key without the key would return a pinless page to everyone
        "Cache-Control": found.ok && !search.has("q") ? STYLE_CACHE : "no-store",
        ...CORS,
      },
    });
  } catch (e) {
    console.error("embed", e instanceof TypeError ? "type error" : "failed");
    return errorResponse(500);
  }
}

/** Max wait for each lookup call (ms). If exceeded, return a page without a pin */
const LOOKUP_TIMEOUT_MS = 3000;

/** Result of looking up q. ok means the APIs answered (including not found) */
type PlaceLookup = { ok: boolean; place: EmbedPlace | null };
const PLACE_SKIPPED: PlaceLookup = { ok: true, place: null };

type PlacesBody = {
  results?: { name: string; address?: string | null; longitude: number; latitude: number }[];
};
type ForwardBody = {
  results?: { full_address: string; latitude: number | null; longitude: number | null }[];
};

/**
 * Call a Queria API for embed's q with the key and IP of the user's request. A call from the iframe page has Origin
 * maps.queria.io, so a key limited to the user's site would not pass there. An iframe is loaded without Origin,
 * so the site the key is checked against comes from Referer
 */
async function lookup<T>(
  api: Fetcher,
  url: URL,
  request: Request,
  pick: (body: T) => EmbedPlace | null,
): Promise<PlaceLookup> {
  const key = new URL(request.url).searchParams.get("key");
  // A URL token for Maps must not gain header-only permissions on another API.
  if (!request.headers.has("authorization") && key && !/^qa_[a-zA-Z0-9]{32}$/.test(key)) {
    return { ok: false, place: null };
  }
  const headers = new Headers();
  for (const name of ["authorization", "origin", "referer", "cf-connecting-ip"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (!headers.has("authorization") && key) headers.set("authorization", "Bearer " + key);
  try {
    const response = await api.fetch(url, {
      headers,
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`embed: ${url.host} ${response.status}`);
      return { ok: false, place: null };
    }
    return { ok: true, place: pick((await response.json()) as T) };
  } catch (e) {
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return { ok: false, place: null };
  }
}

const finite = (lng: number | null, lat: number | null): [number, number] | null =>
  lng !== null && lat !== null && Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;

/**
 * Look up embed's q: a place name in places, and when places finds none, an address (down to block and lot
 * numbers, which places does not return) in the geocoder's /v1/forward. null if neither finds it
 */
async function findPlace(
  places: Fetcher | undefined,
  geocoder: Fetcher | undefined,
  request: Request,
  q: string,
): Promise<PlaceLookup> {
  if (!places) return PLACE_SKIPPED;
  const placesUrl = new URL("https://places.queria.io/v1/autocomplete");
  placesUrl.searchParams.set("q", q);
  placesUrl.searchParams.set("limit", "1");
  // The labels of the map are Japanese
  placesUrl.searchParams.set("language", EMBED_LANGUAGE);
  const found = await lookup<PlacesBody>(places, placesUrl, request, (body) => {
    const p = body.results?.[0];
    const lngLat = p ? finite(p.longitude, p.latitude) : null;
    return p && lngLat ? { lngLat, label: [p.name, p.address].filter(Boolean).join(" ") } : null;
  });
  if (!found.ok || found.place || !geocoder) return found;
  const forwardUrl = new URL("https://geocoder.queria.io/v1/forward");
  forwardUrl.searchParams.set("address", q);
  forwardUrl.searchParams.set("limit", "1");
  return lookup<ForwardBody>(geocoder, forwardUrl, request, (body) => {
    const r = body.results?.[0];
    const lngLat = r ? finite(r.longitude, r.latitude) : null;
    return r && lngLat ? { lngLat, label: r.full_address } : null;
  });
}

/** Static map image (PNG). 400 if arguments cannot be read, 503 if there is no browser */
async function serveStatic(
  search: URLSearchParams,
  env: Env,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const options = staticOptions(search);
  if (typeof options === "string") return errorJson(400, "invalid_request", options);
  if (!env.BROWSER) return errorJson(503, "unavailable", "Static maps are not available here");
  try {
    const style = mapStyle(
      options.style as Theme,
      await styleTilesets(source, await source.tilesets(waitUntil)),
      options.layers,
      options.poi,
    );
    const png = await renderPng(env.BROWSER, staticHtml(options, style), options);
    return new Response(png, {
      headers: { "Content-Type": "image/png", "Cache-Control": STATIC_CACHE, ...CORS },
    });
  } catch (e) {
    console.error("static", e instanceof TypeError ? "type error" : "failed");
    return errorResponse(500);
  }
}

/** Return the reason for rejection as JSON. Same shape as other APIs */
function errorJson(
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(errorBody(code, message)), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...CORS,
      ...headers,
    },
  });
}

async function serveAtlas(
  theme: WorldTheme,
  origin: string,
  search: URLSearchParams,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const lang = search.get("lang") ?? "en";
  const detail = search.get("detail") ?? "jp";
  if ((lang !== "ja" && lang !== "en" && lang !== "local") || search.getAll("lang").length > 1)
    return errorJson(400, "invalid_request", "Expected lang=ja, en or local");
  if ((detail !== "jp" && detail !== "off") || search.getAll("detail").length > 1)
    return errorJson(400, "invalid_request", "Expected detail=jp or off");
  const names = parseLayers(search.get("layers"));
  if (typeof names === "string") return errorJson(400, "invalid_request", names);
  if (!names.every(isOverlay) || (names.length > 0 && detail === "off"))
    return errorJson(400, "invalid_request", "Use overlay names with detail=jp");
  const groups = parsePoiGroups(search.get("poi"));
  if (typeof groups === "string") return errorJson(400, "invalid_request", groups);
  if (groups.length && !names.includes("poi"))
    return errorJson(400, "invalid_request", "Expected layers=poi");
  try {
    const tilesets = await (source.atlasTilesets?.() ?? source.tilesets(waitUntil));
    const world = tilesets.get("atlas");
    const domestic = tilesets.get("atlas_detail");
    if (!world || !domestic) return errorResponse(404);
    const [{ atlas }, domesticTiles] = await Promise.all([
      assetMetadata(source, world.sha256),
      detail === "jp" ? styleTilesets(source, tilesets) : undefined,
    ]);
    if (!atlas || atlas.detail !== domestic.sha256) throw new Error("Mismatched Atlas pair");
    const style = worldStyle(
      theme,
      lang,
      tileTemplate(world, origin),
      origin,
      domesticTiles,
      names,
      groups,
    );
    const detailSource = style.sources["jp-detail"];
    if (detailSource?.type === "vector") detailSource.attribution = worldAttribution;
    style.metadata = {
      ...(typeof style.metadata === "object" ? style.metadata : {}),
      "queria:atlas": world.sha256,
      "queria:source_date": world.source_date?.toISOString().slice(0, 10) ?? null,
    };
    return Response.json(style, { headers: { "Cache-Control": ATLAS_MUTABLE, ...CORS } });
  } catch (e) {
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
  }
}

/**
 * Theme style. Tile URLs point to the current main tileset.
 * List overlay public data in layers. 400 for an unknown name
 */
async function serveStyle(
  theme: Theme,
  search: URLSearchParams,
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  const overlays = parseLayers(search.get("layers"));
  if (typeof overlays === "string") return errorJson(400, "invalid_request", overlays);
  const poiGroups = parsePoiGroups(search.get("poi"));
  if (typeof poiGroups === "string") return errorJson(400, "invalid_request", poiGroups);
  try {
    const style = mapStyle(
      theme,
      await styleTilesets(source, await source.tilesets(waitUntil)),
      overlays,
      poiGroups,
    );
    return new Response(JSON.stringify(style), {
      headers: { "Content-Type": "application/json", "Cache-Control": STYLE_CACHE, ...CORS },
    });
  } catch (e) {
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
  }
}

/** Return an R2 file as is. 404 if missing. HEAD does not read the body */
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
    // Throwing gives an error page without CORS headers
    console.error(e instanceof TypeError ? "maps: type error" : "maps: resource error");
    return errorResponse(500);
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

/** Routes under /v1/ of maps.queria.io. undefined if none match */
async function serveMaps(
  pathname: string,
  search: URLSearchParams,
  request: Request,
  env: Env,
  head: boolean,
  source: () => Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response | undefined> {
  const asset = ASSET_TILE_PATH.exec(pathname);
  if (asset) {
    const layer = asset[1] === "boundaries" ? search.get("layer") : null;
    return serveAssetTile(asset.slice(1), source(), IMMUTABLE, layer ?? undefined);
  }
  const tileset = TILESET_PATH.exec(pathname);
  if (tileset) return serveTileset(tileset[1], new URL(request.url).origin, source(), waitUntil);
  // Before the archives of basemap and boundaries, which are also the names of tilesets
  const latest = LATEST_TILE_PATH.exec(pathname);
  if (latest) return serveLatestTile(latest.slice(1), source(), waitUntil);
  const tile = MAPS_TILE_PATH.exec(pathname);
  if (tile) return serveTile(`/${tile[1]}/tiles/${tile[2]}`, env);
  const arcgis = ARCGIS_PATH.exec(pathname);
  if (arcgis) return serveArcgis(arcgis.slice(1), source(), waitUntil);
  if (pathname === "/v1/layers.json") return serveLayers(source(), waitUntil);
  if (pathname === "/v1/extents.json") return serveExtents(source(), waitUntil);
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
    // Do not let it point outside the storage. Names over the R2 key limit (1,024 bytes) and control characters also get 404 without asking R2
    if (
      new TextEncoder().encode(rest).length > MAX_FILE_NAME ||
      Array.from({ length: rest.length }, (_, i) => rest.charCodeAt(i)).some(
        (c) => c < 0x20 || c === 0x7f,
      ) ||
      rest.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      return errorResponse(404);
    }
    const poi = file[1] === "sprites" ? POI_SPRITE_FILE.exec(rest) : null;
    if (poi) return servePoiSprite(poi[1] === "@2x" ? "2" : "1", poi[2], head);
    return serveFile(env, `basemap/assets/${file[1]}/${rest}`, FILE_CACHE, head);
  }
  return undefined;
}

/** Extents of prefectures and municipalities by code, for fitting the map to an area (the style's queria:bbox) */
/**
 * What ?layers= takes: the parts of the basemap by name, and the public data by table and short name, each with what
 * it shows, when its tiles were made and where it has data. The columns of a table are in its dataset on queria.io
 */
async function serveLayers(
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  try {
    const tilesets = await source.tilesets(waitUntil);
    const used = [...new Set(OVERLAYS.map((name) => LAYERS[name].tileset))];
    const withAreas = new Set(
      OVERLAYS.filter((name) => LAYERS[name].areas).map((name) => LAYERS[name].tileset),
    );
    const facts = await Promise.all(
      used.map(async (name): Promise<[string, TilesetFacts]> => {
        const tileset = tilesets.get(name);
        if (!tileset) throw new Error(`${name} is missing`);
        return [
          name,
          {
            date: tileset.source_date?.toISOString().slice(0, 10) ?? null,
            areas: withAreas.has(name)
              ? (await assetMetadata(source, tileset.sha256)).areas
              : new Map(),
          },
        ];
      }),
    );
    return new Response(JSON.stringify({ base: BASE_LAYERS, data: layerList(new Map(facts)) }), {
      headers: { "Content-Type": "application/json", "Cache-Control": STYLE_CACHE, ...CORS },
    });
  } catch (e) {
    console.error("layers", e instanceof TypeError ? "type error" : "failed");
    return errorResponse(500);
  }
}

async function serveExtents(
  source: Datasource,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<Response> {
  try {
    return new Response(JSON.stringify(await source.extents(waitUntil)), {
      headers: { "Content-Type": "application/json", "Cache-Control": STYLE_CACHE, ...CORS },
    });
  } catch (e) {
    console.error("extents", e instanceof TypeError ? "type error" : "failed");
    return errorResponse(500);
  }
}

/** The poi layer's sprite is built into the Worker (src/poi-sprite.ts) */
const POI_SPRITE_FILE = /^poi(@2x)?\.(json|png)$/;

function servePoiSprite(ratio: "1" | "2", ext: string, head: boolean): Response {
  const sprite = POI_SPRITE[ratio];
  const body =
    ext === "json" ? sprite.json : Uint8Array.from(atob(sprite.png), (c) => c.charCodeAt(0));
  return new Response(head ? null : body, {
    headers: {
      "Content-Type": ext === "json" ? "application/json" : "image/png",
      "Cache-Control": FILE_CACHE,
      "Access-Control-Allow-Origin": "*",
    },
  });
}

/** ETag for weak comparison. When Cloudflare compresses, the browser sends it with W/ */
const weak = (etag: string): string => etag.trim().replace(/^W\//, "");

/** 304 with no body if any If-None-Match equals the response ETag */
function notModified(request: Request, response: Response): Response | undefined {
  const etag = response.headers.get("ETag");
  const sent = request.headers.get("If-None-Match");
  if (!etag || !sent || !sent.split(",").some((tag) => weak(tag) === weak(etag))) {
    return undefined;
  }
  return new Response(null, { status: 304, headers: response.headers });
}

const DEFAULT_DATASET = "queria/maps";

/** Build the dataset reader from env. Reused within an isolate */
const opened = new Map<string, Datasource>();
const datasourceOf = (env: Env): Datasource => {
  const dataset = env.DATASET ?? DEFAULT_DATASET;
  const found = opened.get(dataset);
  if (found) return found;
  const store = storeOf(dataset, httpOptionsOf(env.DATA_GATEWAY));
  const source = openDataset(dataset, store, caches.default);
  opened.set(dataset, source);
  return source;
};

/** Worker entry. Tests replace the dataset reader */
export const makeHandler = (sourceOf: (env: Env) => Datasource = datasourceOf) => ({
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", {
        status: 405,
        headers: { Allow: "GET, HEAD", ...CORS },
      });
    }
    // Normalize query strings before the cache lookup to avoid redundant R2 reads.
    const url = new URL(request.url);
    const { hostname, pathname } = url;
    // Check the release switch before keys and cache, including pinned tile URLs.
    const atlas = ATLAS_STYLE_PATH.exec(pathname);
    const atlasPointer = atlasName(
      TILESET_PATH.exec(pathname)?.[1] ?? LATEST_TILE_PATH.exec(pathname)?.[1],
    );
    if (
      env.ATLAS_ENABLED !== "1" &&
      (atlas || atlasPointer || atlasName(ASSET_TILE_PATH.exec(pathname)?.[1]))
    )
      return errorResponse(404);
    const search = new URLSearchParams(url.search);
    // Keep the existing unfiltered boundary response and cache key until Atlas is enabled.
    if (env.ATLAS_ENABLED !== "1" && ASSET_TILE_PATH.exec(pathname)?.[1] === "boundaries")
      search.delete("layer");
    // Count map loads even on cache hit. Check before the cache
    // Every host that serves /v1/ (maps.queria.io and stg's maps.stg.queria.io) checks the key
    const tileKeyed = keyedTile(url.pathname);
    if ((COUNTED_PATH.test(url.pathname) && !keylessBaseStyle(url, request)) || tileKeyed) {
      let checked;
      try {
        checked = await checkKey(
          env.KEYS,
          "maps",
          request,
          tileKeyed ? { session: TILE_SESSION } : {},
        );
      } catch (e) {
        // Even if the check Worker is down, reject with JSON with CORS (throwing gives 1101 with no CORS)
        console.error("keys", e instanceof TypeError ? "type error" : "failed");
        return errorJson(500, "internal", "Could not check the API key");
      }
      if (!checked.ok) {
        // Browsers read Retry-After across origins only when it is exposed
        const wait: Record<string, string> =
          checked.retryAfter === undefined
            ? {}
            : {
                "Retry-After": String(checked.retryAfter),
                "Access-Control-Expose-Headers": "Retry-After",
              };
        return errorJson(checked.status, checked.code, checked.message, wait);
      }
    }
    // Atlas styles follow the dataset reader directly. Caching each theme and
    // language separately could mix generations during an update or rollback.
    if (atlas) {
      const response = await serveAtlas(
        atlas[1] === "asagi" ? "asagi" : "konjo",
        url.origin,
        search,
        sourceOf(env),
        (p) => ctx.waitUntil(p),
      );
      return request.method === "HEAD" ? new Response(null, response) : response;
    }
    // The key does not affect the response, so remove it from the key
    url.searchParams.delete("key");
    // For styles only layers affects the response
    if (MAPS_STYLE_PATH.test(url.pathname)) {
      const kept = new URLSearchParams(
        ["layers", "poi"].flatMap((k) => (search.has(k) ? [[k, search.get(k) ?? ""]] : [])),
      ).toString();
      url.search = kept ? `?${kept}` : "";
    } else if (search.has("layer") && ASSET_TILE_PATH.exec(pathname)?.[1] === "boundaries") {
      const [layer, duplicate] = search.getAll("layer");
      if (duplicate !== undefined || !Object.hasOwn(BOUNDARY_ZOOMS, layer))
        return errorJson(400, "invalid_request", "Expected one boundary layer");
      url.search = "?layer=" + layer;
    } else if (url.pathname === "/v1/static") {
      const options = staticOptions(search);
      if (typeof options === "string") return errorJson(400, "invalid_request", options);
      url.search = new URLSearchParams({ render: JSON.stringify(options) }).toString();
    } else if (!QUERY_PATHS.has(url.pathname)) url.search = "";
    const cacheKey = await cacheKeyFor(url);
    // An embed search can contain free text. Do not reuse an earlier search result.
    const hasSearch = url.pathname === "/v1/embed" && search.has("q");
    const cached = hasSearch || atlasPointer ? undefined : await caches.default.match(cacheKey);
    const deliver = (value: Response) => {
      const result = notModified(request, value) ?? value;
      return QUERY_PATHS.has(url.pathname) ? clientResponse(result) : result;
    };
    if (cached) return deliver(cached);
    const head = request.method === "HEAD";
    // maps.queria.io serves only under /v1/. assets.queria.io routes are received at assets.queria.io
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
    // The Cache API accepts only GET responses. Do not store 404, 500 or no-store responses. Static images are drawn and have a body even for HEAD, so store them
    // (otherwise every HEAD redraws in the browser)
    if (
      !hasSearch &&
      (!head || pathname === "/v1/static") &&
      response.status === 200 &&
      !response.headers.get("Cache-Control")?.includes("no-store")
    ) {
      ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
    }
    return deliver(response);
  },
});

export default makeHandler() satisfies ExportedHandler<Env>;
