// Home of the tilesets. Reads tilesets.tilesets (name and asset sha256) of the latest version
// of Queria's maps dataset, and reads PMTiles from assets by HTTP Range.
// When a new version is published, it points to the new tileset without a deploy
import {
  follow,
  type HttpOptions,
  httpStore,
  NotFoundError,
  tileRows,
  type Store,
  type Version,
} from "./snapshot";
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

export const tileTemplate = (tileset: Tileset, origin = "https://maps.queria.io"): string =>
  `${origin}/v1/tiles/${tileset.name}/${tileset.sha256}/{z}/{x}/{y}.mvt`;

/**
 * How to read data.queria.io. In production, via service binding to data-gateway (entrypoint Internal).
 * Without the binding (local, self-hosted), read the public URL with plain fetch
 */
export const httpOptionsOf = (gateway?: Fetcher): HttpOptions =>
  gateway ? { fetch: (input, init) => gateway.fetch(input, init) } : {};

export const storeOf = (dataset: string, options: HttpOptions): Store =>
  httpStore(`https://data.queria.io/datasets/${dataset}/`, options);

export type { RangeCache };

const readTilesets = async (store: Store, version: Version, direct = false) => {
  const rows = await tileRows<Tileset>(store, version, TILES_TABLE, direct);
  return new Map(
    rows.map(({ name, sha256, source_date }) => [name, { name, sha256, source_date }]),
  );
};
const readExtents = async (store: Store, version: Version): Promise<Extents> => {
  const rows = await tileRows<{
    code: string;
    west: number;
    south: number;
    east: number;
    north: number;
  }>(store, version, EXTENTS_TABLE);
  return Object.fromEntries(rows.map((r) => [r.code, [r.west, r.south, r.east, r.north]]));
};
/**
 * Make a function that returns what `read` makes from the latest version. Only finished reads are
 * remembered per version (Worker requests can only share completed reads), and the version list is reread with waitUntil
 */
const latestOf = <T>(store: Store, read: (store: Store, version: Version) => Promise<T>) => {
  const followed = follow(store, (v) => read(store, v), "latest");
  return async (waitUntil?: (p: Promise<unknown>) => void): Promise<T> =>
    (await followed(waitUntil)).value;
};

/** The dataset's latest tilesets */
export const tilesetsOf = (store: Store) => latestOf(store, readTilesets);

/** The dataset's latest extents */
export const extentsOf = (store: Store) => latestOf(store, readExtents);

/**
 * The dataset's readers. The version list, manifests and tables go through the colo's cache, so a cold isolate does
 * not wait for one round trip after another. Assets are read from `store` itself: assetSource keeps their
 * ranges in the same cache, and going through both would store them twice
 */
export const openDataset = (dataset: string, store: Store, cache: RangeCache) => {
  const cached = cachedStore(store, cache, `https://maps.invalid/object/${encodeURI(dataset)}/`);
  // Atlas styles pin all sources together. Recheck only the mutable pointer on
  // style loads, keeping the parsed manifest and immutable range cache on hits.
  let last: { catalog: string; rows: Map<string, Tileset> } | undefined;
  const atlasTilesets = async () => {
    const catalog = await store.text("datapackage.json");
    if (!catalog) throw new NotFoundError("datapackage.json");
    if (last?.catalog === catalog) return last.rows;
    const pinned = {
      ...cached,
      text: async (key: string) => (key === "datapackage.json" ? catalog : cached.text(key)),
    };
    const rows = await latestOf(pinned, (store, v) => readTilesets(store, v, true))();
    last = { catalog, rows };
    return rows;
  };
  return { store, tilesets: tilesetsOf(cached), atlasTilesets, extents: extentsOf(cached), cache };
};
