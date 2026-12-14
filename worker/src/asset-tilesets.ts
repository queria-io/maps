import type { Store } from "@queria-io/fdl";
import { type Header, PMTiles, ResolvedValueCache } from "pmtiles";
import { assetSource, type PartitionedTileset, type RangeCache, type Tileset } from "./dataset";

type AssetStore = { store: Store; cache?: RangeCache };

// Same sha256 means the same archive content. Keep recently read directories in the isolate.
const assetArchives = new Map<string, PMTiles>();
const cache = new ResolvedValueCache(25);

export const assetArchive = (source: AssetStore, sha256: string): PMTiles => {
  const found = assetArchives.get(sha256);
  if (found) return found;
  const archive = new PMTiles(assetSource(source.store, sha256, source.cache), cache);
  assetArchives.set(sha256, archive);
  return archive;
};

export const forgetAsset = (sha256: string): void => {
  assetArchives.delete(sha256);
};

export type TileExtent = {
  minzoom: number;
  maxzoom: number;
  bounds: [number, number, number, number];
  center: [number, number, number];
};

const extentOf = (header: Header): TileExtent => ({
  minzoom: header.minZoom,
  maxzoom: header.maxZoom,
  bounds: [header.minLon, header.minLat, header.maxLon, header.maxLat],
  center: [header.centerLon, header.centerLat, header.centerZoom],
});

const unionExtent = (left: TileExtent, right: TileExtent): TileExtent => ({
  minzoom: Math.min(left.minzoom, right.minzoom),
  maxzoom: Math.max(left.maxzoom, right.maxzoom),
  bounds: [
    Math.min(left.bounds[0], right.bounds[0]),
    Math.min(left.bounds[1], right.bounds[1]),
    Math.max(left.bounds[2], right.bounds[2]),
    Math.max(left.bounds[3], right.bounds[3]),
  ],
  center: left.center,
});

/** Read parts in a stable order, with bounded concurrent range reads. */
const readParts = async <T>(
  tileset: PartitionedTileset,
  source: AssetStore,
  read: (archive: PMTiles) => Promise<T>,
): Promise<T[]> => {
  const digests = [...new Set(tileset.parts.values())].sort();
  const results: T[] = [];
  for (let i = 0; i < digests.length; i += 4) {
    const batch = await Promise.all(
      digests.slice(i, i + 4).map((sha256) => read(assetArchive(source, sha256))),
    );
    results.push(...batch);
  }
  return results;
};

const extents = new WeakMap<PartitionedTileset, TileExtent>();

export async function tileExtent(tileset: Tileset, source: AssetStore): Promise<TileExtent> {
  if (!("parts" in tileset))
    return extentOf(await assetArchive(source, tileset.sha256).getHeader());
  const cached = extents.get(tileset);
  if (cached) return cached;
  const headers = await readParts(tileset, source, (archive) => archive.getHeader());
  const extent = headers.map(extentOf).reduce(unionExtent);
  extents.set(tileset, extent);
  return extent;
}

type Metadata = { vector_layers?: unknown; attribution?: string };
type VectorLayer = {
  id: string;
  minzoom?: number;
  maxzoom?: number;
  fields?: Record<string, string>;
};

const metadataOf = async (archive: PMTiles): Promise<Metadata> =>
  ((await archive.getMetadata()) ?? {}) as Metadata;

const layerZoom = (
  left: number | undefined,
  right: number | undefined,
  combine: (a: number, b: number) => number,
): number | undefined =>
  left === undefined || right === undefined ? (left ?? right) : combine(left, right);

const metadata = new WeakMap<PartitionedTileset, Metadata>();

export async function tileMetadata(tileset: Tileset, source: AssetStore): Promise<Metadata> {
  if (!("parts" in tileset)) return metadataOf(assetArchive(source, tileset.sha256));
  const cached = metadata.get(tileset);
  if (cached) return cached;
  const layers = new Map<string, VectorLayer>();
  const attributions = new Set<string>();
  for (const { vector_layers, attribution } of await readParts(tileset, source, metadataOf)) {
    if (attribution) attributions.add(attribution);
    if (!Array.isArray(vector_layers)) continue;
    for (const layer of vector_layers as VectorLayer[]) {
      const prev = layers.get(layer.id);
      layers.set(
        layer.id,
        prev
          ? {
              ...prev,
              minzoom: layerZoom(prev.minzoom, layer.minzoom, Math.min),
              maxzoom: layerZoom(prev.maxzoom, layer.maxzoom, Math.max),
              fields: { ...prev.fields, ...layer.fields },
            }
          : layer,
      );
    }
  }
  const merged = { vector_layers: [...layers.values()], attribution: [...attributions].join(", ") };
  metadata.set(tileset, merged);
  return merged;
}
