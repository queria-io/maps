// /v1/embed: a map page to put in an iframe, in the manner of Google's Maps Embed API.
//
//   <iframe src="https://maps.queria.io/v1/embed?q=東京駅" width="600" height="450"></iframe>
//
// Parameters: q (a place to search for and mark), center (latitude,longitude), zoom, marker (latitude,longitude), style (light, dark,
// photo, minimal-light, minimal-dark, minimal-photo), layers (public data to lay over the map, as in /v1/styles), poi (groups of the poi layer, as in /v1/styles), key. The style is written into the page, so a view of the page is one map load. The page draws the map
// with MapLibre in the browser.
import { type LayerName, type PoiGroup, parseLayers, parsePoiGroups, THEMES } from "./style";

export const EMBED_LANGUAGE = "ja";
export const MAPLIBRE = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.0/dist";
const STYLES = new Set<string>(THEMES);

export type EmbedOptions = {
  q: string | null;
  center: [number, number] | null;
  zoom: number | null;
  marker: [number, number] | null;
  style: string;
  layers: LayerName[];
  poi: PoiGroup[];
  key: string | null;
};

/**
 * "latitude,longitude" as [longitude, latitude] for MapLibre. A longitude first (139.7,35.6) is past 90 and
 * refused, so a URL in the old order does not draw the wrong place
 */
export const position = (text: string | null): [number, number] | null => {
  if (!text) return null;
  // An empty part is not 0: Number("") would be
  const [lat, lng] = text.split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90
    ? [lng, lat]
    : null;
};

/** The options of the page, or an error message for a parameter that cannot be read */
export const embedOptions = (params: URLSearchParams): EmbedOptions | string => {
  const style = params.get("style") ?? "light";
  if (!STYLES.has(style)) return `style must be one of ${THEMES.join(", ")}`;
  const layers = parseLayers(params.get("layers"));
  if (typeof layers === "string") return layers;
  const poi = parsePoiGroups(params.get("poi"));
  if (typeof poi === "string") return poi;
  const zoomText = params.get("zoom");
  // An empty zoom is not 0: Number("") would be
  const zoom = zoomText === null ? null : zoomText.trim() === "" ? NaN : Number(zoomText);
  if (zoom !== null && !(zoom >= 0 && zoom <= 22)) return "zoom must be 0 to 22";
  const center = position(params.get("center"));
  if (params.has("center") && !center) return "center must be latitude,longitude";
  const marker = position(params.get("marker"));
  if (params.has("marker") && !marker) return "marker must be latitude,longitude";
  const q = params.get("q")?.trim().slice(0, 100) || null;
  return { q, center, zoom, marker, style, layers, poi, key: params.get("key") };
};

/** The place found for q: where to pin and the text of its popup */
export type EmbedPlace = { lngLat: [number, number]; label: string };

/** JSON that is safe inside a <script> element */
export const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c");

/** The page of the map */
export const embedHtml = (
  o: EmbedOptions,
  style: object,
  place: EmbedPlace | null = null,
): string => {
  const found = o.marker ? null : place;
  const marker = o.marker ?? found?.lngLat ?? null;
  const config = {
    style,
    // A place found for q wins over center, as the page used to jump to it after loading
    center: found?.lngLat ?? o.center ?? marker ?? [139.767, 35.681],
    zoom: o.zoom ?? (marker ? 15 : 12),
    marker,
    label: found ? found.label : o.q,
    poi: o.layers.includes("poi"),
  };
  return `<!doctype html>
<html lang="${EMBED_LANGUAGE}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Map</title>
<link rel="stylesheet" href="${MAPLIBRE}/maplibre-gl.css">
<style>html,body,#map{margin:0;height:100%}</style>
</head>
<body>
<div id="map"></div>
<script src="${MAPLIBRE}/maplibre-gl.js"></script>
<script>
const c = ${scriptJson(config)};
const map = new maplibregl.Map({ container: "map", style: c.style, center: c.center, zoom: c.zoom, localIdeographFontFamily: "sans-serif", cooperativeGestures: true });
map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
const pin = (lngLat, text) => {
  const m = new maplibregl.Marker({ color: "#7846be" }).setLngLat(lngLat).addTo(map);
  // The name shows from the start, so the pin says what it marks
  if (text) m.setPopup(new maplibregl.Popup({ offset: 32, closeButton: false }).setText(text)).togglePopup();
};
if (c.marker) pin(c.marker, c.label);
// A place of the poi layer shows its name on click. Only with the layer: MapLibre reports an error for each event on a missing one
if (c.poi) {
  map.on("click", "queria-poi", (e) => {
    const name = e.features?.[0]?.properties?.name;
    if (name) new maplibregl.Popup({ offset: 8 }).setLngLat(e.lngLat).setText(name).addTo(map);
  });
  map.on("mouseenter", "queria-poi", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "queria-poi", () => (map.getCanvas().style.cursor = ""));
}
</script>
</body>
</html>`;
};
