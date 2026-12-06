// /v1/static: a map as one PNG, in the manner of Google's Maps Static API. Cloudflare's headless browser draws the
// map with MapLibre and takes a screenshot; the same URL is kept in the cache for 30 days.
//
//   https://maps.queria.io/v1/static?center=139.767,35.681&zoom=14&size=600x400&markers=139.767,35.681
import puppeteer, { type BrowserWorker } from "@cloudflare/puppeteer";

import { MAPLIBRE, position, scriptJson } from "./embed";
import { type Overlay, parseOverlays } from "./style";

const STYLES = new Set(["light", "dark", "photo"]);
const MAX_SIZE = 1280;
const MAX_MARKERS = 50;

export type StaticOptions = {
  center: [number, number] | null;
  zoom: number;
  width: number;
  height: number;
  scale: 1 | 2;
  style: string;
  layers: Overlay[];
  markers: [number, number][];
};

/** The options of the image, or an error message for a parameter that cannot be read */
export const staticOptions = (params: URLSearchParams): StaticOptions | string => {
  const style = params.get("style") ?? "light";
  if (!STYLES.has(style)) return "style は light・dark・photo のどれか";
  const layers = parseOverlays(params.get("layers"));
  if (typeof layers === "string") return layers;
  const zoomText = params.get("zoom") ?? "14";
  // An empty zoom is not 0: Number("") would be
  const zoom = zoomText.trim() === "" ? NaN : Number(zoomText);
  if (!(zoom >= 0 && zoom <= 20)) return "zoom は 0〜20";
  const [width, height] = (params.get("size") ?? "600x400").split("x").map(Number);
  if (![width, height].every((n) => Number.isInteger(n) && n >= 50 && n <= MAX_SIZE)) {
    return `size は 幅x高さ (50〜${MAX_SIZE})`;
  }
  const scale = Number(params.get("scale") ?? 1);
  if (scale !== 1 && scale !== 2) return "scale は 1 か 2";
  const markerTexts = (params.get("markers") ?? "").split("|").filter(Boolean);
  if (markerTexts.length > MAX_MARKERS) return `markers は ${MAX_MARKERS} 個まで`;
  const markers = markerTexts.map(position).filter((m): m is [number, number] => m !== null);
  if (markers.length !== markerTexts.length) return "markers は 経度,緯度 を | でつなぐ";
  const center = position(params.get("center"));
  if (params.has("center") && !center) return "center は 経度,緯度";
  if (!center && markers.length === 0) return "center か markers が要る";
  return { center, zoom, width, height, scale, style, layers, markers };
};

/** The page the browser draws: the map without controls, and `window.done` once every tile is drawn */
export const staticHtml = (o: StaticOptions, style: object): string => {
  const config = { style, center: o.center, zoom: o.zoom, markers: o.markers };
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="${MAPLIBRE}/maplibre-gl.css">
<style>html,body,#map{margin:0;height:100%}</style>
</head>
<body>
<div id="map"></div>
<script src="${MAPLIBRE}/maplibre-gl.js"></script>
<script>
const c = ${scriptJson(config)};
const map = new maplibregl.Map({ container: "map", style: c.style, center: c.center || c.markers[0], zoom: c.zoom, interactive: false, fadeDuration: 0, localIdeographFontFamily: "sans-serif", attributionControl: { compact: false } });
for (const m of c.markers) new maplibregl.Marker({ color: "#7846be" }).setLngLat(m).addTo(map);
if (!c.center && c.markers.length > 1) {
  const b = new maplibregl.LngLatBounds(c.markers[0], c.markers[0]);
  for (const m of c.markers) b.extend(m);
  map.fitBounds(b, { padding: 60, maxZoom: c.zoom, animate: false });
}
map.once("idle", () => { window.done = true; });
</script>
</body>
</html>`;
};

/** Draw the page in the headless browser and take a PNG */
export const renderPng = async (
  browser: BrowserWorker,
  html: string,
  o: StaticOptions,
): Promise<ArrayBuffer> => {
  const session = await puppeteer.launch(browser);
  try {
    const page = await session.newPage();
    await page.setViewport({ width: o.width, height: o.height, deviceScaleFactor: o.scale });
    await page.setContent(html, { waitUntil: "load" });
    await page.waitForFunction("window.done === true", { timeout: 20_000 });
    const png = await page.screenshot({ type: "png" });
    return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
  } finally {
    await session.close();
  }
};
