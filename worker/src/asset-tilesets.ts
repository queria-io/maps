import type { Store } from "./snapshot";
import { PMTiles, ResolvedValueCache } from "pmtiles";
import type { LayerAreas } from "./layers";
import { assetSource, type RangeCache } from "./api/dataset";

type AssetStore = { store: Store; cache?: RangeCache };
type Asset = { archive: PMTiles; metadata?: Metadata };

type Metadata = {
  vector_layers?: unknown;
  attribution?: string;
  atlas?: Atlas;
  sections?: ReadonlyMap<string, string>;
  areas: LayerAreas;
};

// Same sha256 means the same archive content. Only share completed reads between Worker requests.
const assets = new Map<string, Asset>();
const cache = new ResolvedValueCache(25);

function assetOf(source: AssetStore, sha256: string): Asset {
  const found = assets.get(sha256);
  if (found) return found;
  const asset = {
    archive: new PMTiles(
      assetSource(source.store, sha256, source.cache, "https://maps.invalid/"),
      cache,
    ),
  };
  assets.set(sha256, asset);
  return asset;
}

export const assetArchive = (source: AssetStore, sha256: string): PMTiles =>
  assetOf(source, sha256).archive;

export const forgetAsset = (sha256: string): void => {
  assets.delete(sha256);
};

export type TileExtent = {
  minzoom: number;
  maxzoom: number;
  bounds: [number, number, number, number];
  center: [number, number, number];
};

export async function tileExtent(source: AssetStore, sha256: string): Promise<TileExtent> {
  const header = await assetArchive(source, sha256).getHeader();
  return {
    minzoom: header.minZoom,
    maxzoom: header.maxZoom,
    bounds: [header.minLon, header.minLat, header.maxLon, header.maxLat],
    center: [header.centerLon, header.centerLat, header.centerZoom],
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const records = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** The prefecture and municipality codes in each layer, from the statistics that tippecanoe leaves in the metadata */
const areasOf = (tilestats: unknown): LayerAreas =>
  new Map(
    records(isRecord(tilestats) ? tilestats.layers : undefined).map((layer) => [
      String(layer.layer),
      new Map(
        records(layer.attributes)
          .filter((a) => a.attribute === "prefecture_code" || a.attribute === "city_code")
          .map((a) => [
            String(a.attribute),
            {
              values: Array.isArray(a.values) ? a.values.map(String) : [],
              count: Number(a.count),
            },
          ]),
      ),
    ]),
  );

type Atlas = {
  z12: string;
  z13: string;
  q0: string;
  q1: string;
  q2: string;
  q3: string;
  detail: string;
};

function atlasManifest(value: unknown): Atlas {
  if (!isRecord(value)) throw new Error("Missing Atlas manifest");
  const sha = (key: keyof Atlas) => {
    const digest = value[key];
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error(`Invalid Atlas digest: ${key}`);
    }
    return digest;
  };
  return {
    z12: sha("z12"),
    z13: sha("z13"),
    q0: sha("q0"),
    q1: sha("q1"),
    q2: sha("q2"),
    q3: sha("q3"),
    detail: sha("detail"),
  };
}

// Select using global XYZ. The four contiguous z14 Hilbert ranges run NW, SW, SE, NE.
export function atlasShard(atlas: Atlas, z: number, x: number, y: number): string {
  if (z === 12) return atlas.z12;
  if (z === 13) return atlas.z13;
  if (z !== 14) throw new Error("Invalid Atlas zoom");
  if (x < 8192) return y < 8192 ? atlas.q0 : atlas.q1;
  return y < 8192 ? atlas.q3 : atlas.q2;
}

export async function assetMetadata(source: AssetStore, sha256: string): Promise<Metadata> {
  const asset = assetOf(source, sha256);
  if (asset.metadata) return asset.metadata;
  const raw = await asset.archive.getMetadata();
  const { vector_layers, attribution, sections, tilestats, atlas } = isRecord(raw) ? raw : {};
  let entries: Map<string, string> | undefined;
  if (sections !== undefined) {
    if (!isRecord(sections)) throw new Error("Invalid PMTiles sections");
    entries = new Map();
    for (const [section, digest] of Object.entries(sections)) {
      if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
        throw new Error(`Invalid PMTiles section digest: ${section}`);
      }
      entries.set(section, digest);
    }
  }
  const metadata = {
    vector_layers,
    attribution: typeof attribution === "string" ? attribution : undefined,
    sections: entries,
    atlas: atlas === undefined ? undefined : atlasManifest(atlas),
    areas: areasOf(tilestats),
  };
  asset.metadata = metadata;
  return metadata;
}
