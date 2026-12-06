// タイルセットの置き場。Queria の maps データセットの refs/heads/main が指すバージョンの main.tiles
// (タイルセットごとに name とアセットの sha256) を読み、PMTiles をアセットから HTTP の Range で読む。
// タイルを作り直して main が進めば、デプロイなしで新しいタイルセットを指す
import {
  type HttpOptions,
  httpStore,
  NotFoundError,
  openParquet,
  openRef,
  readRows,
  type Store,
  tableFiles,
} from "@queria-io/fdl-js";
import type { Source } from "pmtiles";

export const TILES_TABLE = "main.tiles";

export { NotFoundError };

/** main.tiles の 1 行 */
export type Tileset = { name: string; sha256: string };

/** 読んだ範囲を置くキャッシュ。アセットは中身の sha256 が名前なので、範囲の中身は変わらない */
export type RangeCache = Pick<Cache, "match" | "put">;

/**
 * data.queria.io の読み方。本番は data-gateway へのサービスバインディング (entrypoint は Internal) で読む。
 * バインディングが無いとき (手元・セルフホスト) はふつうの fetch で公開の URL を読む
 */
export const httpOptionsOf = (gateway?: Fetcher): HttpOptions =>
  gateway ? { fetch: (input, init) => gateway.fetch(input, init) } : {};

export const storeOf = (dataset: string, options: HttpOptions): Store =>
  httpStore(`https://data.queria.io/datasets/${dataset}/`, options);

/** アセットの PMTiles を Range で読む Source。読んだ範囲を拠点のキャッシュに置き、別の isolate でも読み直さない */
export const assetSource = (store: Store, sha256: string, cache?: RangeCache): Source => ({
  getKey: () => sha256,
  getBytes: async (offset, length) => {
    const url = `https://maps.invalid/assets/${sha256}/${offset}-${length}`;
    const hit = await cache?.match(url).catch(() => undefined);
    if (hit) return { data: await hit.arrayBuffer() };
    const data = await store.range(`assets/${sha256}`, offset, length);
    await cache
      ?.put(
        url,
        new Response(data.slice(0), { headers: { "Cache-Control": "public, max-age=2592000" } }),
      )
      .catch(() => {});
    return { data };
  },
});

/** main.tiles の行を読む */
const readTilesets = async (store: Store, version: Parameters<typeof tableFiles>[0]) => {
  const files = tableFiles(version, TILES_TABLE);
  if (!files) throw new Error(`${TILES_TABLE} is missing`);
  const rows = await Promise.all(
    files.map(async (f) =>
      readRows<Tileset>(await openParquet(store, f), { columns: ["name", "sha256"] }),
    ),
  );
  return new Map(rows.flat().map((r) => [r.name, r]));
};

/**
 * データセットの main のタイルセットの一覧を返す関数を作る。開いたバージョンと一覧は覚えておき、
 * waitUntil で refs を読み直す
 */
export const tilesetsOf = (store: Store) => {
  const main = openRef(store, "refs/heads/main");
  let last: { id: string; tilesets: Promise<Map<string, Tileset>> } | undefined;
  return async (waitUntil?: (p: Promise<unknown>) => void): Promise<Map<string, Tileset>> => {
    const v = await main.current();
    waitUntil?.(main.refresh().catch(console.error));
    if (last?.id === v.record.id) return last.tilesets;
    const tilesets = readTilesets(store, v);
    last = { id: v.record.id, tilesets };
    tilesets.catch(() => {
      if (last?.tilesets === tilesets) last = undefined;
    });
    return tilesets;
  };
};
