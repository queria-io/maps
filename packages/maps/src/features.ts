// What is on the map at a point, as the IDs of Queria's data: the places (place_id of places.queria.io), the building
// (Overture GERS ID), the parcel (Address Base Registry ID) and the codes of the areas (prefecture, municipality, small area). An app passes them to places,
// geocoder or profile
import type { Map as MapLibreMap, MapGeoJSONFeature, PointLike } from "maplibre-gl";
import { boundarySource, type AreaLevel } from "./layers.js";

/** A place drawn on the map: a station or public building of the basemap, or a shop or facility of the poi layer */
export type MapPlace = { id: string; name: string; kind: string; type: string };

/**
 * A parcel: id is the street address code (13 digits) and land ID (15 digits) of the Address Base Registry, as in
 * geocoder's address.parcels (null if the registry does not list it); estimated is true when the position is estimated
 */
export type MapParcel = { id: string | null; land_number: string; estimated: boolean };

export type MapFeatures = {
  /** The places under the point, the one on top first */
  places: MapPlace[];
  /** The GERS ID of the building under the point (Overture's building_id). Only from zoom 16 */
  building?: string;
  /** The parcel of the land registry maps under the point. Only from zoom 16 */
  parcel?: MapParcel;
  /** The code of each area the point is in: prefecture (2 digits), city (5 digits), small_area (KEY_CODE) */
  areas: Partial<Record<AreaLevel, string>>;
};

/** The layers of maps.queria.io's styles that draw places with their place_id */
export const PLACE_LAYERS = ["queria-landmark-station", "queria-landmark", "queria-poi"] as const;

/** The layer of maps.queria.io's styles that draws the buildings with their ID */
const BUILDING_LAYER = "queria-building";

/** The layer of maps.queria.io's styles that makes the parcels queryable */
const PARCEL_LAYER = "queria-parcel";

const AREA_LEVELS: readonly AreaLevel[] = ["prefecture", "city", "small_area"];

/** The id of the layer that makes the areas of a level queryable. It draws nothing */
const areaLayer = (level: AreaLevel): string => `queria-areas-${level}`;

/**
 * Add a layer that draws nothing for each boundary source of the style, so the areas can be queried at a point.
 * Returns whether one was added (its tiles are then still loading)
 */
export const addAreaLayers = (map: MapLibreMap): boolean =>
  AREA_LEVELS.filter((level) => map.getSource(boundarySource(level)) && !map.getLayer(areaLayer(level)))
    .map((level) =>
      map.addLayer({
        id: areaLayer(level),
        type: "fill",
        source: boundarySource(level),
        "source-layer": level,
        paint: { "fill-opacity": 0 },
      }),
    ).length > 0;

const text = (feature: MapGeoJSONFeature, key: string): string | null => {
  const value: unknown = feature.properties[key];
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
};

/** The places and area codes of the features rendered at a pixel of the map */
export const featuresAtPixel = (map: MapLibreMap, pixel: PointLike): MapFeatures => {
  const placeLayers = PLACE_LAYERS.filter((id) => map.getLayer(id));
  const areaLayers = AREA_LEVELS.map(areaLayer).filter((id) => map.getLayer(id));
  const places = (placeLayers.length > 0 ? map.queryRenderedFeatures(pixel, { layers: placeLayers }) : []).flatMap((f) => {
    const id = text(f, "id");
    const name = text(f, "name");
    return id && name ? [{ id, name, kind: text(f, "kind") ?? "poi", type: text(f, "type") ?? "" }] : [];
  });
  const found = areaLayers.length > 0 ? map.queryRenderedFeatures(pixel, { layers: areaLayers }) : [];
  const areas = Object.fromEntries(
    AREA_LEVELS.flatMap((level) => {
      const code = found.map((f) => (f.layer.id === areaLayer(level) ? text(f, "code") : null)).find((c) => c !== null);
      return code ? [[level, code]] : [];
    }),
  );
  const building = map.getLayer(BUILDING_LAYER)
    ? map
        .queryRenderedFeatures(pixel, { layers: [BUILDING_LAYER] })
        .map((f) => text(f, "id"))
        .find((id) => id !== null)
    : undefined;
  const parcel = (map.getLayer(PARCEL_LAYER) ? map.queryRenderedFeatures(pixel, { layers: [PARCEL_LAYER] }) : [])
    .flatMap((f) => {
      const landNumber = text(f, "land_number");
      return landNumber ? [{ id: text(f, "id"), land_number: landNumber, estimated: f.properties.estimated === true }] : [];
    })
    .at(0);
  // A place can be both a landmark and a poi: keep it once
  const unique = places.filter((p, i) => places.findIndex((q) => q.id === p.id) === i);
  return { places: unique, areas, ...(building ? { building } : {}), ...(parcel ? { parcel } : {}) };
};
