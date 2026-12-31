// Home of the tilesets. Reads tilesets.tilesets (name and asset sha256) of the latest version
// of Queria's maps dataset, and reads PMTiles from assets by HTTP Range.
// When a new version is published, it points to the new tileset without a deploy
import {
  follow,
  type HttpOptions,
  httpStore,
  NotFoundError,
  openParquet,
  readRows,
  type Store,
  tableFiles,
} from "@queria-io/fdl-files";
import { cachedStore, type RangeCache } from "./api/dataset";

export const TILES_TABLE = "tilesets.tilesets";
export const EXTENTS_TABLE = "tilesets.extents";

/** [west, south, east, north] of a prefecture or municipality, by its code */
export type Extents = Record<string, [number, number, number, number]>;

export { NotFoundError };

/** source_date is the day the tileset was made */
export type Tileset = { name: string; sha256: string; source_date?: Date };

const SECTION_ZOOM = 8;

/** The zoom-8 section of a valid XYZ tile, if it is at or above zoom 8 */
export const tileSection = (z: number, x: number, y: number): string | undefined =>
  z < SECTION_ZOOM
    ? undefined
    : `${SECTION_ZOOM}/${x >> (z - SECTION_ZOOM)}/${y >> (z - SECTION_ZOOM)}`;

export const tileTemplate = (tileset: Tileset): string =>
  `https://maps.queria.io/v1/tiles/${tileset.name}/${tileset.sha256}/{z}/{x}/{y}.mvt`;

/**
 * How to read data.queria.io. In production, via service binding to data-gateway (entrypoint Internal).
 * Without the binding (local, self-hosted), read the public URL with plain fetch
 */
export const httpOptionsOf = (gateway?: Fetcher): HttpOptions =>
  gateway ? { fetch: (input, init) => gateway.fetch(input, init) } : {};

export const storeOf = (dataset: string, options: HttpOptions): Store =>
  httpStore(`https://data.queria.io/datasets/${dataset}/`, options);

export type { RangeCache };

type Version = Parameters<typeof tableFiles>[0];

/** Read rows of tilesets.tilesets */
const readTilesets = async (store: Store, version: Version) => {
  const files = tableFiles(version, TILES_TABLE);
  if (!files) throw new Error(`${TILES_TABLE} is missing`);
  const rows = await Promise.all(
    files.map(async (f) =>
      readRows<Tileset>(await openParquet(store, f), {
        columns: ["name", "sha256", "source_date"],
      }),
    ),
  );
  return new Map(rows.flat().map((tileset) => [tileset.name, tileset]));
};

/** Read tilesets.extents into an index by code */
const readExtents = async (store: Store, version: Version): Promise<Extents> => {
  const files = tableFiles(version, EXTENTS_TABLE);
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
 * Make a function that returns what `read` makes from the latest version. Only finished reads are
 * remembered per version (Worker requests can only share completed reads), and the version list is reread with waitUntil
 */
const latestOf = <T>(
  store: Store,
  table: string,
  read: (store: Store, version: Version) => Promise<T>,
) => {
  const followed = follow(store, (v) => read(store, v), "latest", [table]);
  return async (waitUntil?: (p: Promise<unknown>) => void): Promise<T> =>
    (await followed(waitUntil)).value;
};

/** The dataset's latest tilesets */
export const tilesetsOf = (store: Store) => latestOf(store, TILES_TABLE, readTilesets);

/** The dataset's latest extents */
export const extentsOf = (store: Store) => latestOf(store, EXTENTS_TABLE, readExtents);

/**
 * The dataset's readers. The version list, manifests and tables go through the colo's cache, so a cold isolate does
 * not wait for one round trip after another. Assets are read from `store` itself: assetSource keeps their
 * ranges in the same cache, and going through both would store them twice
 */
export const openDataset = (dataset: string, store: Store, cache: RangeCache) => {
  const cached = cachedStore(store, cache, `https://maps.invalid/object/${encodeURI(dataset)}/`);
  return { store, tilesets: tilesetsOf(cached), extents: extentsOf(cached), cache };
};
