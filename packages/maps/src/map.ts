// A map of Japan in a few lines, in the manner of Google Maps' Map: new Map(element, { center, zoom }).
// The MapLibre map underneath is `map.maplibre`, for anything this class does not cover.
import * as maplibregl from "maplibre-gl";
import type { IControl, LngLatBoundsLike, Map as MapLibreMap, MapOptions as MapLibreOptions, StyleSpecification } from "maplibre-gl";
import { addMapLayers, geometriesBounds, legendElement, linkCss, type AreaLevel, type MapLayer, type Rows } from "./layers.js";
import { type Palette } from "./palette.js";
import { lngLat, type Position } from "./position.js";
import { findIsochrone, findRoute, type Isochrone, type Route, type TravelMode } from "./services.js";
import { PoiPanel, watchPoi, type PoiGroup, type PoiOptions } from "./poi.js";
import { addAreaLayers, featuresAtPixel, type MapFeatures } from "./features.js";
import { watchClick, type ClickAction } from "./click.js";

export const MAPS_ORIGIN = "https://maps.queria.io";

/** The styles of maps.queria.io: a light or dark map, aerial photos with labels on top, or light or dark as the device is set ("auto") */
export type MapStyle = "light" | "dark" | "photo" | "auto";

/**
 * Public data of Japan to lay over the map, under the labels: zoning (用途地域), land_price (地価公示・地価調査),
 * mesh_250m (population per 250 m mesh), poi (shops and facilities of places.queria.io, more as you zoom in),
 * flood (洪水浸水想定区域), tsunami_inundation (津波浸水想定), storm_surge_inundation (高潮浸水想定区域),
 * pluvial_flood_inundation (内水浸水想定区域), landslide_hazard_area (土砂災害警戒区域), large_fill_area (大規模盛土造成地)
 * location_optimization (立地適正化計画の誘導区域), traffic_volume (道路の交通量と混雑度), medical_institution・school・public_facility・welfare (医療機関・学校・
 * 公共施設・福祉施設), elementary_school_district・junior_high_school_district (小学校区・中学校区), did (人口集中地区),
 * future_population_mesh_250m (250m メッシュの将来推計人口) and mesh_100m (100m メッシュの土地利用)
 */
export const PUBLIC_LAYERS = [
  "zoning",
  "land_price",
  "mesh_250m",
  "poi",
  "flood",
  "tsunami_inundation",
  "storm_surge_inundation",
  "pluvial_flood_inundation",
  "landslide_hazard_area",
  "large_fill_area",
  "location_optimization",
  "traffic_volume",
  "medical_institution",
  "school",
  "public_facility",
  "welfare",
  "elementary_school_district",
  "junior_high_school_district",
  "did",
  "future_population_mesh_250m",
  "mesh_100m",
] as const;
export type PublicLayer = (typeof PUBLIC_LAYERS)[number];

export const isPublicLayer = (name: string): name is PublicLayer => (PUBLIC_LAYERS as readonly string[]).includes(name);

export type MapOptions = {
  /** An API key (qa_…). Without one only the base map and what you draw on it work: public layers, search, the cards of places, routes and isochrones need a key. */
  key?: string;
  center?: Position;
  zoom?: number;
  /** A style of maps.queria.io, or the URL of a style of your own. Light by default; "auto" follows the device's dark mode. */
  style?: MapStyle | string;
  /** Public data to lay over a style of maps.queria.io */
  layers?: readonly PublicLayer[];
  /** What a click on a place (a station or public building, or a shop of the poi layer) does; with the poi layer, show only these groups (all by default) */
  poi?: PoiOptions & { groups?: readonly PoiGroup[] };
  /**
   * What a click on the ground (not on a place) does. "profile" opens what profile.queria.io knows of the point
   * (zoning, inundation, landslide, liquefaction, elevation) and of its small area (population, ageing, nearest
   * station, land prices, the municipality's daytime population); "nearby" lists the places around it; a function
   * gets the IDs there (the places' place_id and the codes of the areas). Nothing by default.
   * The cards open on the left of the map, or in a sheet from the bottom on a narrow map
   */
  click?: ClickAction;
  /** Show the zoom buttons. On by default. */
  controls?: boolean;
  /** Anything else MapLibre's map takes */
  maplibre?: Partial<MapLibreOptions>;
};

/** The URL of a style of maps.queria.io, with the public layers and the key when there are some */
export const styleUrl = (style: MapStyle | string = "light", key?: string, layers: readonly PublicLayer[] = [], poiGroups: readonly PoiGroup[] = []): string => {
  if (style === "auto") return styleUrl(prefersDark().matches ? "dark" : "light", key, layers, poiGroups);
  // A relative URL of a style of your own is kept as it is; MapLibre reads it from the page's origin
  if (!/^https?:/.test(style) && /[/.]/.test(style)) return style;
  const url = /^https?:/.test(style) ? new URL(style) : new URL(`${MAPS_ORIGIN}/v1/styles/${style}.json`);
  if (url.origin === MAPS_ORIGIN && layers.length > 0) url.searchParams.set("layers", layers.join(","));
  if (url.origin === MAPS_ORIGIN && layers.includes("poi") && poiGroups.length > 0) url.searchParams.set("poi", poiGroups.join(","));
  if (key && url.origin === MAPS_ORIGIN) url.searchParams.set("key", key);
  return url.toString();
};

export type PaintAreasOptions = {
  /** The level of the codes: prefecture (2 digits), city (5 or 6 digits) or small_area (KEY_CODE) */
  level: AreaLevel;
  /** A value for each area code: numbers are colored on a ramp, other values one color each */
  values: Readonly<Record<string, number | string | null>>;
  /** The name shown on the legend and on hover */
  name?: string;
  palette?: Palette;
  scale?: MapLayer["scale"];
  opacity?: number;
  /** Draw the legend over a corner of the map. On by default. */
  legend?: boolean;
  /** Fit the map to the areas. Off by default. */
  fit?: boolean;
};

export type GeoJSONOptions = {
  /** A property to color the features by */
  color?: string;
  name?: string;
  /** Properties shown on hover */
  popup?: string[];
  opacity?: number;
  legend?: boolean;
  fit?: boolean;
};

/** Something drawn on the map, removed with remove() */
export type Drawn = { remove: () => void };

let drawnCount = 0;

const prefersDark = (): MediaQueryList => matchMedia("(prefers-color-scheme: dark)");

/**
 * The next style with what was added on top of the previous one (sources and layers not in its own style), each layer
 * kept below the same layer of the style as before
 */
export const keepAdded = (previous: StyleSpecification | undefined, next: StyleSpecification, base: { sources: ReadonlySet<string>; layers: ReadonlySet<string> }): StyleSpecification => {
  if (!previous) return next;
  const added = previous.layers.filter((l) => !base.layers.has(l.id));
  const nextIds = new Set(next.layers.map((l) => l.id));
  // The first layer of the style above each added layer, if the next style has it too
  const below = new globalThis.Map(added.map((l) => [l.id, previous.layers.slice(previous.layers.indexOf(l) + 1).find((above) => base.layers.has(above.id) && nextIds.has(above.id))?.id]));
  const layers = next.layers.flatMap((l) => [...added.filter((a) => below.get(a.id) === l.id), l]);
  return {
    ...next,
    sources: { ...next.sources, ...Object.fromEntries(Object.entries(previous.sources).filter(([id]) => !base.sources.has(id))) },
    layers: [...layers, ...added.filter((a) => below.get(a.id) === undefined)],
  };
};

/** Light or dark, by the sprite of a style of maps.queria.io: its URL, or in a list the URL of the default one */
export const spriteTheme = (sprite: StyleSpecification["sprite"]): "light" | "dark" => {
  const url = Array.isArray(sprite) ? sprite.find((s) => s.id === "default")?.url : sprite;
  return url?.endsWith("light") ? "light" : "dark";
};

/** [west, south, east, north] of a geometry, or null when it has no positions */
const boundsOf = (geometry: GeoJSON.Geometry): [number, number, number, number] | null => geometriesBounds([geometry]);

const baseOf = (style: StyleSpecification): { sources: Set<string>; layers: Set<string> } => ({ sources: new Set(Object.keys(style.sources)), layers: new Set(style.layers.map((l) => l.id)) });

export class Map {
  readonly maplibre: MapLibreMap;
  readonly key?: string;
  readonly #loaded: Promise<void>;
  readonly #layers: readonly PublicLayer[];
  readonly #poiGroups?: readonly PoiGroup[];
  #style: MapStyle | string;
  /** The sources and layers of the style itself, not added to it */
  #base = { sources: new Set<string>(), layers: new Set<string>() };
  readonly #followDevice = (): void => {
    if (this.#style === "auto") this.setStyle("auto");
  };

  constructor(container: HTMLElement | string, { key, center = { latitude: 35.681, longitude: 139.767 }, zoom = 10, style = "light", layers = [], poi = {}, click, controls = true, maplibre = {} }: MapOptions = {}) {
    linkCss(maplibregl.getVersion());
    this.key = key;
    this.#style = style;
    this.#layers = layers;
    this.#poiGroups = poi.groups;
    this.maplibre = new maplibregl.Map({
      container,
      style: styleUrl(style, key, layers, poi.groups),
      center: lngLat(center),
      zoom,
      // The fonts of the style have no CJK glyphs: the browser draws Japanese with its own fonts
      localIdeographFontFamily: "sans-serif",
      ...maplibre,
    });
    // Before anything is added on top: what is in the style now is the style's own
    this.maplibre.once("style.load", () => (this.#base = baseOf(this.maplibre.getStyle())));
    prefersDark().addEventListener("change", this.#followDevice);
    if (controls) this.maplibre.addControl(new maplibregl.NavigationControl({ showCompass: false }));
    // One panel for the cards of places and of the ground: they open at the same corner
    const panel = poi.card === "panel" || typeof click === "string" ? new PoiPanel(this.maplibre.getContainer()) : null;
    watchPoi(this, poi, panel);
    if (click) watchClick(this, click, panel, poi.onError);
    this.#loaded = this.maplibre.loaded() ? Promise.resolve() : new Promise((resolve) => this.maplibre.once("load", () => resolve()));
  }

  /**
   * The IDs of what is on the map at a point in view: the places' place_id (stations, public buildings and the
   * poi layer's shops) and the codes of the areas it is in. Pass them to places, geocoder or profile
   */
  async featuresAt(position: Position): Promise<MapFeatures> {
    await this.ready();
    const map = this.maplibre;
    // The areas' tiles load once their layer is added
    if (addAreaLayers(map)) await new Promise((resolve) => map.once("idle", resolve));
    return featuresAtPixel(map, map.project(lngLat(position)));
  }

  /** Resolves when the style has loaded and layers can be added */
  ready(): Promise<void> {
    return this.#loaded;
  }

  /**
   * Change the style, keeping what was drawn on the map (areas, GeoJSON, routes, and sources and layers added to
   * `map.maplibre`). For a page with a dark mode of its own: map.setStyle(dark ? "dark" : "light")
   */
  setStyle(style: MapStyle | string): this {
    this.#style = style;
    this.maplibre.setStyle(styleUrl(style, this.key, this.#layers, this.#poiGroups), {
      transformStyle: (previous, next) => {
        const kept = keepAdded(previous, next, this.#base);
        this.#base = baseOf(next);
        return kept;
      },
    });
    return this;
  }

  setCenter(center: Position): this {
    this.maplibre.setCenter(lngLat(center));
    return this;
  }

  setZoom(zoom: number): this {
    this.maplibre.setZoom(zoom);
    return this;
  }

  /** Move the map to show the bounds: [west, south, east, north] */
  fitBounds(bounds: LngLatBoundsLike, padding = 32): this {
    this.maplibre.fitBounds(bounds, { padding, maxZoom: 15 });
    return this;
  }

  addControl(control: IControl, position?: "top-left" | "top-right" | "bottom-left" | "bottom-right"): this {
    this.maplibre.addControl(control, position);
    return this;
  }

  /** Color areas by their code: { "13101": 68000, ... }. Draws a legend unless told not to. */
  async paintAreas({ level, values, name, palette, scale, opacity, legend = true, fit = false }: PaintAreasOptions): Promise<Drawn> {
    const rows = Object.entries(values).map(([code, value]) => ({ code, value }));
    const layer: MapLayer = { area: level, code: "code", color: "value", name: name ?? "value", palette, scale, opacity, popup: [] };
    return this.#draw(layer, rows, legend, fit);
  }

  /** Draw GeoJSON: points, lines and shapes, colored by a property if one is named */
  async addGeoJSON(data: GeoJSON.FeatureCollection | GeoJSON.Feature, { color, name, popup, opacity, legend = true, fit = false }: GeoJSONOptions = {}): Promise<Drawn> {
    const features = data.type === "FeatureCollection" ? data.features : [data];
    const rows = features.map((f) => ({ ...f.properties, geometry: f.geometry }));
    const layer: MapLayer = { geometry: "geometry", color, name, popup, opacity };
    return this.#draw(layer, rows, legend, fit);
  }

  /** Draw the route through the points along the roads. The route includes distance in meters for the whole trip and each leg, and snap_distance in meters for each snapped point. */
  async showRoute(points: readonly Position[], { mode = "walk", color = "#7846be", fit = true }: { mode?: TravelMode; color?: string; fit?: boolean } = {}): Promise<Drawn & { route: Route }> {
    const route = await findRoute(points, { key: this.key, mode });
    const drawn = await this.#drawPlain(route, color, fit);
    return { ...drawn, route };
  }

  /** Draw the area from which the place can be reached within the minutes. The isochrone includes grid spacing in meters. */
  async showIsochrone(center: Position, { minutes, mode = "walk", color = "#7846be", fit = true }: { minutes: number; mode?: TravelMode; color?: string; fit?: boolean }): Promise<Drawn & { isochrone: Isochrone }> {
    const isochrone = await findIsochrone(center, { key: this.key, minutes, mode });
    const drawn = await this.#drawPlain(isochrone, color, fit);
    return { ...drawn, isochrone };
  }

  /** A feature in one color, with no legend or popups: lines as lines, shapes filled and outlined */
  async #drawPlain(feature: GeoJSON.Feature, color: string, fit: boolean): Promise<Drawn> {
    await this.ready();
    const id = `queria-drawn-${++drawnCount}`;
    const map = this.maplibre;
    map.addSource(id, { type: "geojson", data: feature });
    const line = feature.geometry.type.includes("LineString");
    const ids = line ? [`${id}-line`] : [`${id}-fill`, `${id}-line`];
    if (!line) map.addLayer({ id: `${id}-fill`, type: "fill", source: id, paint: { "fill-color": color, "fill-opacity": 0.25 } });
    map.addLayer({ id: `${id}-line`, type: "line", source: id, paint: { "line-color": color, "line-width": line ? 5 : 2, "line-opacity": 0.9 }, layout: { "line-cap": "round", "line-join": "round" } });
    const bounds = boundsOf(feature.geometry);
    if (fit && bounds) this.fitBounds(bounds);
    return {
      remove: () => {
        for (const layer of ids) if (map.getLayer(layer)) map.removeLayer(layer);
        if (map.getSource(id)) map.removeSource(id);
      },
    };
  }

  async #draw(layer: MapLayer, rows: Rows, legend: boolean, fit: boolean): Promise<Drawn> {
    await this.ready();
    // Each call adds layers of its own, so that drawing twice does not reuse the ids of the first
    const added = await addMapLayers(this.maplibre, [{ layer: { ...layer, legend }, rows, id: `queria-drawn-${++drawnCount}` }]);
    const error = added.layers.find((l) => l.error !== null)?.error;
    if (error) {
      added.remove();
      throw new Error(error);
    }
    const theme = spriteTheme(this.maplibre.getStyle().sprite);
    const box = legend ? legendElement(added.layers, theme, { corner: "bottom-left" }) : null;
    // The legend is a control at the bottom left: legends of several calls stack, and stay clear of a search box at the top left
    const control: IControl | null = box && {
      onAdd: () => {
        Object.assign(box.style, { position: "relative", top: "", bottom: "", left: "", maxWidth: "240px" });
        box.classList.add("maplibregl-ctrl");
        return box;
      },
      onRemove: () => box.remove(),
    };
    if (control) this.maplibre.addControl(control, "bottom-left");
    if (fit && added.bounds) this.fitBounds(added.bounds);
    return {
      remove: () => {
        added.remove();
        if (control && this.maplibre.hasControl(control)) this.maplibre.removeControl(control);
      },
    };
  }

  remove(): void {
    prefersDark().removeEventListener("change", this.#followDevice);
    this.maplibre.remove();
  }
}
