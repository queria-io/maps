// Home of the tilesets. Reads main.tiles (name and asset sha256 per tileset) of the version that
// refs/heads/main of Queria's maps dataset points to, and reads PMTiles from assets by HTTP Range.
// When the tiles are rebuilt and main advances, it points to the new tileset without a deploy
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

/** One row of main.tiles */
export type Tileset = { name: string; sha256: string };

/** Cache for ranges read. Assets are named by content sha256, so range contents never change */
export type RangeCache = Pick<Cache, "match" | "put">;

/**
 * How to read data.queria.io. In production, via service binding to data-gateway (entrypoint Internal).
 * Without the binding (local, self-hosted), read the public URL with plain fetch
 */
export const httpOptionsOf = (gateway?: Fetcher): HttpOptions =>
  gateway ? { fetch: (input, init) => gateway.fetch(input, init) } : {};

export const storeOf = (dataset: string, options: HttpOptions): Store =>
  httpStore(`https://data.queria.io/datasets/${dataset}/`, options);

/** Source that reads asset PMTiles by Range. Read ranges go in the local data center cache, so other isolates don't reread them */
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

/** Read rows of main.tiles */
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
 * Make a function that returns the list of the dataset's main tilesets. Remember the opened version and list,
 * and reread refs with waitUntil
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
