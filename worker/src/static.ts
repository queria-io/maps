// /v1/static: a map as one PNG, in the manner of Google's Maps Static API. Cloudflare's headless browser draws the
// map with MapLibre and takes a screenshot; the same URL is kept in the cache for 30 days.
//
//   https://maps.queria.io/v1/static?center=35.681,139.767&zoom=14&size=600x400&markers=35.681,139.767
import puppeteer, { type BrowserWorker } from "@cloudflare/puppeteer";

import { MAPLIBRE, position, scriptJson } from "./embed";
import { type LayerName, type PoiGroup, parseLayers, parsePoiGroups, THEMES } from "./style";

const STYLES = new Set<string>(THEMES);
const MAX_SIZE = 1280;
const MAX_MARKERS = 50;

export type StaticOptions = {
  center: [number, number] | null;
  zoom: number;
  width: number;
  height: number;
  scale: 1 | 2;
  style: string;
  layers: LayerName[];
  poi: PoiGroup[];
  markers: [number, number][];
};

/** The options of the image, or an error message for a parameter that cannot be read */
export const staticOptions = (params: URLSearchParams): StaticOptions | string => {
  const style = params.get("style") ?? "light";
  if (!STYLES.has(style)) return `style must be one of ${THEMES.join(", ")}`;
  const layers = parseLayers(params.get("layers"));
  if (typeof layers === "string") return layers;
  const poi = parsePoiGroups(params.get("poi"));
  if (typeof poi === "string") return poi;
  const zoomText = params.get("zoom") ?? "14";
  // An empty zoom is not 0: Number("") would be
  const zoom = zoomText.trim() === "" ? NaN : Number(zoomText);
  if (!(zoom >= 0 && zoom <= 20)) return "zoom must be 0 to 20";
  const [width, height] = (params.get("size") ?? "600x400").split("x").map(Number);
  if (![width, height].every((n) => Number.isInteger(n) && n >= 50 && n <= MAX_SIZE)) {
    return `size must be <width>x<height>, each 50 to ${MAX_SIZE}`;
  }
  const scale = Number(params.get("scale") ?? 1);
  if (scale !== 1 && scale !== 2) return "scale must be 1 or 2";
  const markerTexts = (params.get("markers") ?? "").split("|").filter(Boolean);
  if (markerTexts.length > MAX_MARKERS) return `at most ${MAX_MARKERS} markers`;
  const markers = markerTexts.map(position).filter((m): m is [number, number] => m !== null);
  if (markers.length !== markerTexts.length)
    return "markers must be latitude,longitude joined by |";
  const center = position(params.get("center"));
  if (params.has("center") && !center) return "center must be latitude,longitude";
  if (!center && markers.length === 0) return "center or markers is required";
  return { center, zoom, width, height, scale, style, layers, poi, markers };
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
  // MapLibre needs WebGL, which Browser Run provides only in lab sessions since Chrome 159 (experimental):
  // https://developers.cloudflare.com/browser-run/features/lab/
  const session = await puppeteer.launch(browser, { lab: true });
  try {
    const page = await session.newPage();
    await page.setViewport({ width: o.width, height: o.height, deviceScaleFactor: o.scale });
    // An exception in the page (such as no WebGL) means the map never finishes, so fail with it instead of timing out
    const failed = new Promise<never>((_, reject) => page.once("pageerror", reject));
    const drawn = page
      .setContent(html, { waitUntil: "load" })
      .then(() => page.waitForFunction("window.done === true", { timeout: 20_000 }));
    await Promise.race([drawn, failed]);
    const png = await page.screenshot({ type: "png" });
    return png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
  } finally {
    await session.close();
  }
};
