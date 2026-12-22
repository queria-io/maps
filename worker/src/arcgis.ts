// An overlay as an ArcGIS vector tile service (VectorTileServer), so ArcGIS Pro and ArcGIS Online can add it by URL.
// The tiles are the same Mapbox Vector Tiles: ArcGIS reads them as 512 px tiles in Web Mercator

/** Web Mercator, as ArcGIS names it */
const SPATIAL_REFERENCE = { wkid: 102100, latestWkid: 3857 } as const;
const HALF = 20037508.342789244;
/** Meters per pixel at level 0 of 512 px tiles, and the scale at 96 dpi */
const RESOLUTION_0 = (HALF * 2) / 512;
const SCALE_0 = 295828763.7957775;
/** Levels ArcGIS may zoom to. Past the tiles' max zoom it draws the last tiles larger */
const MAX_LOD = 22;

const lod = (level: number) => ({
  level,
  resolution: RESOLUTION_0 / 2 ** level,
  scale: SCALE_0 / 2 ** level,
});

const mercator = (lon: number, lat: number): [number, number] => [
  (lon * HALF) / 180,
  (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * HALF) / Math.PI,
];

/** Extent of [west, south, east, north] in Web Mercator */
const extent = ([west, south, east, north]: readonly number[]) => {
  const [xmin, ymin] = mercator(west, Math.max(south, -85));
  const [xmax, ymax] = mercator(east, Math.min(north, 85));
  return { xmin, ymin, xmax, ymax, spatialReference: SPATIAL_REFERENCE };
};

/** The service description that ArcGIS reads first (`…/VectorTileServer?f=json`) */
export const vectorTileServer = (
  name: string,
  bounds: readonly number[],
  minzoom: number,
  maxzoom: number,
  attribution: string,
) => ({
  currentVersion: 11.3,
  name,
  copyrightText: attribution,
  capabilities: "TilesOnly",
  type: "indexedVector",
  defaultStyles: "resources/styles",
  tiles: ["tile/{z}/{y}/{x}.pbf"],
  exportTilesAllowed: false,
  initialExtent: extent(bounds),
  fullExtent: extent(bounds),
  // Hidden when zoomed out past the first level that has tiles
  minScale: lod(minzoom).scale,
  maxScale: 0,
  tileInfo: {
    rows: 512,
    cols: 512,
    dpi: 96,
    format: "pbf",
    origin: { x: -HALF, y: HALF },
    spatialReference: SPATIAL_REFERENCE,
    lods: Array.from({ length: MAX_LOD + 1 }, (_, level) => lod(level)),
  },
  maxzoom,
  minLOD: 0,
  maxLOD: MAX_LOD,
  resourceInfo: {
    styleVersion: 8,
    cacheInfo: { storageInfo: { packetSize: 128, storageFormat: "compactV2" } },
  },
});
