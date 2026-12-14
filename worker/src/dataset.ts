// Home of the tilesets. Reads tilesets.tilesets (name and asset sha256) of the version that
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
} from "@queria-io/fdl";
import type { Source } from "pmtiles";

export const TILES_TABLE = "tilesets.tilesets";
export const EXTENTS_TABLE = "tilesets.extents";
/** Versions published before the rename hold the same tables under these names */
const OLD_NAMES: Record<string, string> = {
  [TILES_TABLE]: "main.tiles",
  [EXTENTS_TABLE]: "main.extents",
};

/** [west, south, east, north] of a prefecture or municipality, by its code */
export type Extents = Record<string, [number, number, number, number]>;

export { NotFoundError };

export type Tileset = { name: string; sha256: string };

const SECTION_ZOOM = 8;

/** The zoom-8 section of a valid XYZ tile, if it is at or above zoom 8 */
export const tileSection = (z: number, x: number, y: number): string | undefined =>
  z < SECTION_ZOOM
    ? undefined
    : `${SECTION_ZOOM}/${x >> (z - SECTION_ZOOM)}/${y >> (z - SECTION_ZOOM)}`;

export const tileTemplate = (tileset: Tileset): string =>
  `https://maps.queria.io/v1/tiles/${tileset.name}/${tileset.sha256}/{z}/{x}/{y}.mvt`;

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

type Version = Parameters<typeof tableFiles>[0];

const filesOf = (version: Version, table: string) =>
  tableFiles(version, table) ?? tableFiles(version, OLD_NAMES[table]);

/** Read rows of tilesets.tilesets */
const readTilesets = async (store: Store, version: Version) => {
  const files = filesOf(version, TILES_TABLE);
  if (!files) throw new Error(`${TILES_TABLE} is missing`);
  const rows = await Promise.all(
    files.map(async (f) =>
      readRows<Tileset>(await openParquet(store, f), { columns: ["name", "sha256"] }),
    ),
  );
  return new Map(rows.flat().map((tileset) => [tileset.name, tileset]));
};

/** Read tilesets.extents into an index by code */
const readExtents = async (store: Store, version: Version): Promise<Extents> => {
  const files = filesOf(version, EXTENTS_TABLE);
  if (!files) throw new Error(`${EXTENTS_TABLE} is missing`);
  type Row = { code: string; west: number; south: number; east: number; north: number };
  const rows = await Promise.all(
    files.map(async (f) =>
      readRows<Row>(await openParquet(store, f), {
        columns: ["code", "west", "south", "east", "north"],
      }),
    ),
  );
  return Object.fromEntries(rows.flat().map((r) => [r.code, [r.west, r.south, r.east, r.north]]));
};

/**
 * Make a function that returns what `read` makes from the version main points to. Remember it per version,
 * and reread refs with waitUntil
 */
const latestOf = <T>(store: Store, read: (store: Store, version: Version) => Promise<T>) => {
  const main = openRef(store, "refs/heads/main");
  let last: { id: string; value: T } | undefined;
  return async (waitUntil?: (p: Promise<unknown>) => void): Promise<T> => {
    const v = await main.current();
    if (waitUntil) waitUntil(main.refresh().catch(console.error));
    if (last?.id === v.record.id) return last.value;
    // Worker requests can only share completed reads.
    const value = await read(store, v);
    last = { id: v.record.id, value };
    return value;
  };
};

/** The dataset's main tilesets */
export const tilesetsOf = (store: Store) => latestOf(store, readTilesets);

/** The dataset's main extents */
export const extentsOf = (store: Store) => latestOf(store, readExtents);
