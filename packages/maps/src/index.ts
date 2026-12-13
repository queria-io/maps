// Maps of Japan in a few lines, in the manner of Google Maps: Map, Marker and InfoWindow on MapLibre, with areas colored
// by code. The lower parts below (addMapLayers, colorScale, legendElement) draw rows on any MapLibre map.
export { isPublicLayer, Map, MAPS_ORIGIN, PUBLIC_LAYERS, styleUrl, type Drawn, type PublicLayer, type GeoJSONOptions, type MapOptions, type MapStyle, type PaintAreasOptions } from "./map.js";
export { InfoWindow, Marker, type InfoWindowOptions, type MarkerOptions } from "./marker.js";
export type { Position } from "./position.js";
export {
  addMapLayers,
  areaCode,
  areaRows,
  blockedHint,
  boundarySource,
  boundsOf,
  colorScale,
  formatNumber,
  geometriesBounds,
  geometryFeatures,
  geometryParts,
  layerKind,
  legendElement,
  legendShown,
  linkCss,
  loadMaplibre,
  maplibreCss,
  MAP_STYLES,
  pointFeatures,
  ROWS_LAYER,
  type AddedMapLayer,
  type AddMapLayersOptions,
  type AreaLevel,
  type ColorOptions,
  type LayerKind,
  type Legend,
  type LegendEntry,
  type LegendOptions,
  type MapLayer,
  type MapLayerRows,
  type Rows,
} from "./layers.js";
export { BASE, DIVERGING, LAYER_COLORS, LINE_RAMP, mix, OTHER, PALETTES, RAMP, SERIES, type Palette } from "./palette.js";
export { PLACE_LAYERS, type MapFeatures, type MapParcel, type MapPlace } from "./features.js";
export { profileCard, readProfile, PROFILE_ORIGIN, type AreaProfile, type PointProfile, type Profile, type ProfileValue } from "./profile.js";
export { nearbyList, type ClickAction } from "./click.js";
export { placeCard, POI_GROUPS, type PoiGroup, type PoiOptions } from "./poi.js";
export { SearchBox, type SearchBoxOptions } from "./search.js";
export { PlacesError } from "@queria-io/client/places";
export { findIsochrone, findRoute, searchPlaces, PLACES_ORIGIN, ROUTES_ORIGIN, type Isochrone, type Place, type Route, type TravelMode } from "./services.js";
export { defineElements, nearViewport, QueriaMapElement, QueriaMarkerElement } from "./elements.js";
// Where MapLibre's worker is, for bundlers that do not copy it next to maplibre-gl.mjs: setWorkerUrl("/maplibre-gl-worker.mjs")
export { setWorkerUrl } from "maplibre-gl";
