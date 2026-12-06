// /v1/embed: a map page to put in an iframe, in the manner of Google's Maps Embed API.
//
//   <iframe src="https://maps.queria.io/v1/embed?q=東京駅" width="600" height="450"></iframe>
//
// Parameters: q (a place to search for and mark), center (lng,lat), zoom, marker (lng,lat), style (light, dark,
// photo), layers (public data to lay over the map, as in /v1/styles), key. The style is written into the page, so a view of the page is one map load. The page draws the map
// with MapLibre in the browser.
import { type Overlay, parseOverlays } from "./style";

export const MAPLIBRE = "https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.0/dist";
const STYLES = new Set(["light", "dark", "photo"]);

export type EmbedOptions = {
  q: string | null;
  center: [number, number] | null;
  zoom: number | null;
  marker: [number, number] | null;
  style: string;
  layers: Overlay[];
  key: string | null;
};

export const position = (text: string | null): [number, number] | null => {
  if (!text) return null;
  const [lng, lat] = text.split(",").map(Number);
  return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90
    ? [lng, lat]
    : null;
};

/** The options of the page, or an error message for a parameter that cannot be read */
export const embedOptions = (params: URLSearchParams): EmbedOptions | string => {
  const style = params.get("style") ?? "light";
  if (!STYLES.has(style)) return "style は light・dark・photo のどれか";
  const layers = parseOverlays(params.get("layers"));
  if (typeof layers === "string") return layers;
  const zoomText = params.get("zoom");
  // An empty zoom is not 0: Number("") would be
  const zoom = zoomText === null ? null : zoomText.trim() === "" ? NaN : Number(zoomText);
  if (zoom !== null && !(zoom >= 0 && zoom <= 22)) return "zoom は 0〜22";
  const center = position(params.get("center"));
  if (params.has("center") && !center) return "center は 経度,緯度";
  const marker = position(params.get("marker"));
  if (params.has("marker") && !marker) return "marker は 経度,緯度";
  const q = params.get("q")?.trim().slice(0, 100) || null;
  return { q, center, zoom, marker, style, layers, key: params.get("key") };
};

/** JSON that is safe inside a <script> element */
export const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c");

/** The page of the map */
export const embedHtml = (o: EmbedOptions, style: object): string => {
  const config = {
    style,
    center: o.center ?? o.marker ?? [139.767, 35.681],
    zoom: o.zoom ?? (o.marker || o.q ? 15 : 12),
    marker: o.marker,
    q: o.q,
  };
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>地図</title>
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
  if (text) m.setPopup(new maplibregl.Popup({ offset: 24 }).setText(text));
};
if (c.marker) pin(c.marker, c.q);
else if (c.q) {
  const url = new URL("https://places.queria.io/v1/autocomplete");
  url.searchParams.set("q", c.q);
  // The key is read from the page's own URL, not written into the page: the cache keeps one page for every key
  const key = new URLSearchParams(location.search).get("key");
  if (key) url.searchParams.set("key", key);
  fetch(url).then((r) => r.json()).then(({ places }) => {
    const p = places && places[0];
    if (!p) return;
    map.jumpTo({ center: [p.lng, p.lat], zoom: c.zoom });
    pin([p.lng, p.lat], [p.name, p.address].filter(Boolean).join(" "));
  }).catch(console.error);
}
</script>
</body>
</html>`;
};
