import type { LayerSpecification, StyleSpecification } from "@maplibre/maplibre-gl-style-spec";

const contextLayers = new Set([
  "background",
  "earth",
  "water",
  "water_river",
  "boundaries_country",
  "boundaries",
  "queria-data",
  "places_region",
  "places_locality",
  "places_country",
]);

/** Point charts only. Keep the data slot below labels and the original tile attribution. */
export function mcpPointStyle(style: StyleSpecification, liteTileUrl?: string): StyleSpecification {
  const source = style.sources.protomaps;
  if (source?.type !== "vector") throw new Error("Expected a vector basemap");
  // The lite tiles have no land polygons. Paint land under the retained water polygons.
  const earth = style.layers.find((layer) => layer.id === "earth" && layer.type === "fill");
  const land = earth?.type === "fill" ? earth.paint?.["fill-color"] : undefined;
  if (liteTileUrl && typeof land !== "string") throw new Error("Expected a constant land color");
  const layers = style.layers
    .filter((layer) => contextLayers.has(layer.id) && !(liteTileUrl && layer.id === "earth"))
    .map((layer): LayerSpecification => {
      if (
        liteTileUrl &&
        layer.id === "background" &&
        layer.type === "background" &&
        typeof land === "string"
      ) {
        return { ...layer, paint: { ...layer.paint, "background-color": land } };
      }
      if (layer.type !== "symbol") return layer;
      // A single local name, a fixed anchor and no icon lookup.
      return {
        ...layer,
        layout: {
          "text-field": ["coalesce", ["get", "name:ja"], ["get", "name"]],
          "text-font": ["Noto Sans Medium"],
          "text-size": layer.layout?.["text-size"] ?? 12,
          "symbol-sort-key": layer.layout?.["symbol-sort-key"] ?? 0,
        },
      };
    });
  return {
    version: 8,
    sources: { protomaps: liteTileUrl ? { ...source, tiles: [liteTileUrl] } : source },
    glyphs: style.glyphs,
    metadata: style.metadata,
    layers,
  };
}
