// Map style. Tile URLs point to the current version of the dataset's tileset,
// so rebuilding the tileset points to the new tiles without a deploy
import { type Legend, LEGENDS } from "./legends";
import { layers, namedFlavor } from "@protomaps/basemaps";
import type {
  ExpressionSpecification,
  FilterSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from "@maplibre/maplibre-gl-style-spec";

import { tileTemplate, type Tileset } from "./dataset";
import type { TileExtent } from "./asset-tilesets";

export type StyleTileset = Tileset & { extent?: TileExtent; attribution?: string };

export const THEMES = [
  "light",
  "dark",
  "photo",
  "minimal-light",
  "minimal-dark",
  "minimal-photo",
] as const;
export type Theme = (typeof THEMES)[number];

const ORIGIN = "https://maps.queria.io";
/** Max zoom the basemap is cut to. Beyond this MapLibre overscales */
const BASEMAP_MAXZOOM = 14;
/** Zoom range per boundary layer. A layer that stops before the tiles' max zoom must stop here, or its shapes vanish */
const BOUNDARY_ZOOMS = {
  prefecture: [0, 10],
  city: [4, 12],
  small_area: [10, 13],
} as const;

const link = (href: string, text: string): string =>
  `<a href="${href}" target="_blank" rel="noreferrer">${text}</a>`;
const OSM = link("https://www.openstreetmap.org/copyright", "© OpenStreetMap contributors (ODbL)");
const BOUNDARIES = `Boundaries: ${link("https://nlftp.mlit.go.jp/ksj/", "National Land Numerical Information (MLIT)")}, ${link("https://www.e-stat.go.jp/gis", "e-Stat (Statistics Bureau of Japan)")}`;
const PHOTO = link("https://maps.gsi.go.jp/development/ichiran.html", "GSI Tiles (Seamless Photo)");

const ZONING = link(
  "https://www.mlit.go.jp/toshi/tosiko/toshi_tosiko_tk_000087.html",
  "City Planning GIS Data (MLIT)",
);
const TRAFFIC = link("https://www.mlit.go.jp/road/census/r3/", "Road Traffic Census 2021 (MLIT)");
const LAND_PRICE = link(
  "https://www.reinfolib.mlit.go.jp/",
  "Real Estate Information Library (MLIT)",
);
const MESH = link(
  "https://www.e-stat.go.jp/gis",
  "2020 Population Census (Statistics Bureau of Japan)",
);
const POI = link("https://queria.io/datasets/queria/places", "Queria Places");
const OVERTURE = link("https://docs.overturemaps.org/attribution/", "Overture Maps Foundation");
/** The zoom the building tileset starts at (main.py's buildings). Below it the basemap's own buildings are drawn */
const BUILDING_MINZOOM = 14;
const REGISTRY = `${link("https://www.moj.go.jp/MINJI/minji05_00494.html", "Land registry map data (Ministry of Justice)")}, ${link("https://www.digital.go.jp/policies/base_registry_address", "Address Base Registry (Digital Agency)")}`;
/** The zoom the parcel tileset is made at (main.py's parcels) */
const PARCEL_ZOOM = 14;
const PARCEL_MINZOOM = 16;

/**
 * Parcels of the land registry maps with their Address Base Registry ID (main.py's parcel tileset): thin lines, dashed
 * where the position is estimated, and a fill that draws nothing so that a click inside a parcel finds it
 */
const parcelLayers = (flavor: "light" | "dark"): LayerSpecification[] => {
  const common = {
    source: "queria-parcel",
    "source-layer": "parcel",
    minzoom: PARCEL_MINZOOM,
  } as const;
  const color = flavor === "light" ? "rgba(120, 100, 60, 0.45)" : "rgba(230, 210, 170, 0.4)";
  const width: ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 16, 0.5, 19, 1.2];
  return [
    { ...common, id: "queria-parcel", type: "fill", paint: { "fill-opacity": 0 } },
    {
      ...common,
      id: "queria-parcel-line",
      type: "line",
      filter: ["!", ["get", "estimated"]],
      paint: { "line-color": color, "line-width": width },
    },
    {
      ...common,
      id: "queria-parcel-line-estimated",
      type: "line",
      filter: ["get", "estimated"],
      paint: { "line-color": color, "line-width": width, "line-dasharray": [3, 2] },
    },
  ] satisfies LayerSpecification[];
};
const NLFTP = link("https://nlftp.mlit.go.jp/ksj/", "National Land Numerical Information (MLIT)");

/** Tilesets made of whole datasets (main.py's DATASET_TILESETS), a layer per table: zoom range and attribution */
const DATASET_TILESETS = {
  nlftp_hazard: { zooms: [10, 14], attribution: NLFTP },
  mlit_city_planning: { zooms: [8, 14], attribution: ZONING },
  mlit_road: { zooms: [9, 14], attribution: TRAFFIC },
  nlftp_facility: { zooms: [10, 14], attribution: NLFTP },
  nlftp_education: { zooms: [8, 14], attribution: NLFTP },
  nlftp_boundary: { zooms: [6, 14], attribution: NLFTP },
  nlftp_population: { zooms: [9, 13], attribution: NLFTP },
  nlftp_landuse: { zooms: [10, 14], attribution: NLFTP },
} as const;
type DatasetTileset = keyof typeof DATASET_TILESETS;

/** How a layer is drawn: filled areas, area outlines only, roads as lines, or points as circles */
type Mark = "fill" | "outline" | "road" | "circle";

/**
 * Overlays drawn from a layer of those tilesets: the tileset, the layer (the table's name) and the mark.
 * Each is named after its table, but flood keeps its first name
 */
const DATASET_LAYERS = {
  flood: ["nlftp_hazard", "flood_inundation", "fill"],
  tsunami_inundation: ["nlftp_hazard", "tsunami_inundation", "fill"],
  storm_surge_inundation: ["nlftp_hazard", "storm_surge_inundation", "fill"],
  pluvial_flood_inundation: ["nlftp_hazard", "pluvial_flood_inundation", "fill"],
  landslide_hazard_area: ["nlftp_hazard", "landslide_hazard_area", "fill"],
  large_fill_area: ["nlftp_hazard", "large_fill_area", "fill"],
  location_optimization: ["mlit_city_planning", "location_optimization", "fill"],
  traffic_volume: ["mlit_road", "traffic_volume", "road"],
  medical_institution: ["nlftp_facility", "medical_institution", "circle"],
  school: ["nlftp_facility", "school", "circle"],
  public_facility: ["nlftp_facility", "public_facility", "circle"],
  welfare: ["nlftp_facility", "welfare", "circle"],
  elementary_school_district: ["nlftp_education", "elementary_school_district", "outline"],
  junior_high_school_district: ["nlftp_education", "junior_high_school_district", "outline"],
  did: ["nlftp_boundary", "did", "fill"],
  future_population_mesh_250m: ["nlftp_population", "future_population_mesh_250m", "fill"],
  mesh_100m: ["nlftp_landuse", "mesh_100m", "fill"],
} as const satisfies Record<string, readonly [DatasetTileset, string, Mark]>;
type DatasetLayer = keyof typeof DATASET_LAYERS;
/** Layers that start at a higher zoom than their tileset (main.py tiles flood_inundation from zoom 12) */
const DATASET_LAYER_MINZOOM: Partial<Record<DatasetLayer, number>> = { flood: 12 };
/** Areas of different rivers or scenarios overlap: the deeper is drawn on top */
const DATASET_LAYER_SORT: Partial<Record<DatasetLayer, ExpressionSpecification>> = {
  flood: ["get", "depth_rank"],
  tsunami_inundation: ["coalesce", ["get", "depth_min_m"], 0],
  storm_surge_inundation: ["coalesce", ["get", "depth_min_m"], 0],
  pluvial_flood_inundation: ["coalesce", ["get", "depth_min_m"], 0],
  landslide_hazard_area: ["match", ["get", "zone_code"], [2, 4], 1, 0],
  // Busier roads on top
  traffic_volume: ["coalesce", ["get", "volume_24h"], 0],
};

/** Public data to overlay on the basemap. Stacked from the bottom in the order listed in ?layers= */
export const OVERLAYS = [
  "zoning",
  "land_price",
  "mesh_250m",
  "poi",
  ...(Object.keys(DATASET_LAYERS) as DatasetLayer[]),
] as const;
export type Overlay = (typeof OVERLAYS)[number];

/**
 * Parts of the basemap that the minimal themes leave out until ?layers= names them: the basemap layers of each.
 * The other themes always draw them all. What no part takes (land, water, borders and place names) is always drawn
 */
const BASE_PARTS = {
  road: /^(roads_(?!rail|runway|taxiway)|landuse_(pedestrian|pier)$)/,
  railway: /^roads_rail$/,
  building: /^(buildings|address_label)$/,
  landmark: /^pois$/,
} as const;
export type BaseLayer = keyof typeof BASE_PARTS;
export const BASE_LAYERS = Object.keys(BASE_PARTS) as BaseLayer[];
/** Left out of the minimal themes: the land uses that color the ground, airport runways, and the names of rivers */
const MINIMAL_DROPPED = /^(landuse_|roads_(runway|taxiway)$|water_waterway_label$)/;

/** The Queria table each overlay is drawn from, as SQL names it. ?layers= takes this name as well as the short one */
const TABLES: Record<Overlay, string> = {
  zoning: "mlit.city_planning.use_districts",
  land_price: "reinfolib.real_estate.land_prices",
  mesh_250m: "area_profile.profile.indicators_by_mesh_250m",
  poi: "places.search.places",
  flood: "nlftp.hazard.flood_inundation_areas",
  tsunami_inundation: "nlftp.hazard.tsunami_inundation_areas",
  storm_surge_inundation: "nlftp.hazard.storm_surge_inundation_areas",
  pluvial_flood_inundation: "nlftp.hazard.pluvial_flood_inundation_areas",
  landslide_hazard_area: "nlftp.hazard.landslide_hazard_areas",
  large_fill_area: "nlftp.hazard.large_fill_areas",
  location_optimization: "mlit.city_planning.location_optimization_areas",
  traffic_volume: "mlit.road.traffic_census_sections",
  medical_institution: "nlftp.facility.medical_institutions",
  school: "nlftp.facility.schools",
  public_facility: "nlftp.facility.public_facilities",
  welfare: "nlftp.facility.welfare_facilities",
  elementary_school_district: "nlftp.education.elementary_school_districts",
  junior_high_school_district: "nlftp.education.junior_high_school_districts",
  did: "nlftp.boundary.densely_inhabited_districts",
  future_population_mesh_250m: "nlftp.population.future_population_by_mesh_250m",
  mesh_100m: "nlftp.landuse.land_use_by_mesh_100m",
};
const BY_TABLE = new Map(OVERLAYS.map((name) => [TABLES[name], name]));

/**
 * An empty layer in every style, over the ground, roads and overlays and under every label. A client puts its own
 * areas and lines before it (map.addLayer(layer, "queria-data")), without knowing the layers of the style
 */
const DATA_SLOT: LayerSpecification = {
  id: "queria-data",
  type: "background",
  layout: { visibility: "none" },
};

/** The grays of the minimal themes. Names of towns and prefectures are made stronger, as little else says where one is */
const MINIMAL_COLORS = {
  light: { ...namedFlavor("white"), state_label: "#8f8f8f" },
  dark: { ...namedFlavor("black"), subplace_label: "#8a8a8a", state_label: "#8a8a8a" },
  // White names with a dark edge, readable on any photo
  photo: {
    ...namedFlavor("black"),
    subplace_label: "#ffffff",
    city_label: "#ffffff",
    state_label: "#ffffff",
    country_label: "#ffffff",
    ocean_label: "#ffffff",
  },
};

/** A layer to put on the map, by its short name */
export type LayerName = BaseLayer | Overlay;
const LAYER_NAMES: readonly string[] = [...BASE_LAYERS, ...OVERLAYS];
const isBaseLayer = (name: string): name is BaseLayer => Object.hasOwn(BASE_PARTS, name);
const isOverlay = (name: LayerName): name is Overlay => !isBaseLayer(name);
/** Whether the layers value names only parts of the basemap */
export const onlyBaseLayers = (value: string): boolean => value.split(",").every(isBaseLayer);

const isDatasetLayer = (name: Overlay): name is DatasetLayer => Object.hasOwn(DATASET_LAYERS, name);

/** Colors of inundation depth (m), from the shallowest, as on the hazard maps of MLIT */
const DEPTH_COLORS = ["#f7f5a9", "#ffd8c0", "#ffb7b7", "#ff9191", "#f285c9", "#dc7adc"] as const;
/** Lower bounds (m) of the depth colors after the first */
const DEPTH_STEPS = [0.5, 3, 5, 10, 20] as const;

const depthColor = (
  depth: ExpressionSpecification,
  steps: readonly number[],
): ExpressionSpecification => [
  "step",
  depth,
  DEPTH_COLORS[0],
  ...steps.flatMap((m, i) => [m, DEPTH_COLORS[i + 1]]),
];

/** Fill color of each of those overlays, from the codes and values of its table */
const DATASET_LAYER_COLOR: Record<DatasetLayer, ExpressionSpecification> = {
  // depth_rank 1-6: under 0.5 m, 0.5-3, 3-5, 5-10, 10-20, 20 m and over
  flood: depthColor(["get", "depth_rank"], [2, 3, 4, 5, 6]),
  tsunami_inundation: depthColor(["coalesce", ["get", "depth_min_m"], 0], DEPTH_STEPS),
  storm_surge_inundation: depthColor(["coalesce", ["get", "depth_min_m"], 0], DEPTH_STEPS),
  pluvial_flood_inundation: depthColor(["coalesce", ["get", "depth_min_m"], 0], DEPTH_STEPS),
  // zone_code 1 and 3 are warning zones, 2 and 4 special warning zones
  landslide_hazard_area: ["match", ["get", "zone_code"], [2, 4], "#e8503a", "#f5d33f"],
  // fill_type_code 1 valley fill, 2 side-hill fill
  large_fill_area: ["match", ["get", "fill_type_code"], "1", "#8c6d31", "2", "#bd9e39", "#a0a0a0"],
  // type_code 31 residence promotion area, 32 urban function promotion area, 22 residence adjustment area.
  // The whole plan area (0) is left clear, with its outline from zoom 13
  location_optimization: [
    "match",
    ["get", "type_code"],
    31,
    "#7cb9e8",
    32,
    "#e8709a",
    22,
    "#b0b0b0",
    "rgba(0,0,0,0)",
  ],
  // Congestion degree (traffic volume / capacity), at the bounds MLIT explains it by
  traffic_volume: [
    "case",
    ["!", ["has", "congestion_degree"]],
    "#999999",
    [
      "step",
      ["get", "congestion_degree"],
      "#4a7fb5",
      1,
      "#f5b041",
      1.25,
      "#e8503a",
      1.75,
      "#8e1b1b",
    ],
  ],
  medical_institution: ["literal", "#e03131"],
  school: ["literal", "#7048e8"],
  public_facility: ["literal", "#1c7ed6"],
  welfare: ["literal", "#c2255c"],
  elementary_school_district: ["literal", "#7048e8"],
  junior_high_school_district: ["literal", "#5c940d"],
  did: ["literal", "#f08c3a"],
  // Change of population from 2025 to 2050 (%): decline in blue, growth in red, no change in white
  future_population_mesh_250m: [
    "step",
    ["coalesce", ["get", "growth_rate_2025_2050"], 0],
    "#2166ac",
    -50,
    "#67a9cf",
    -30,
    "#d1e5f0",
    -10,
    "#f7f7f7",
    0,
    "#fddbc7",
    10,
    "#ef8a62",
  ],
  // Land use of the 100 m mesh (landuse_code), in the usual colors of land use maps
  mesh_100m: [
    "match",
    ["get", "landuse_code"],
    "0100",
    "#f6e58d",
    "0200",
    "#e5d36a",
    "0500",
    "#4e9a4e",
    "0600",
    "#c8b88a",
    ["0701", "0704"],
    "#d64545",
    "0702",
    "#9b59b6",
    "0703",
    "#f08080",
    ["0901", "0902"],
    "#999999",
    ["1001", "1002"],
    "#f5b041",
    "1003",
    "#82e0aa",
    ["1100", "1500"],
    "#5dade2",
    "1400",
    "#f9e79f",
    "1600",
    "#a9dfbf",
    "#cccccc",
  ],
};

/** Width of a road by its vehicles in 24 hours. Thinner when zoomed out, where roads are close together */
const ROAD_WIDTH: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  9,
  ["interpolate", ["linear"], ["coalesce", ["get", "volume_24h"], 0], 0, 0.4, 60000, 3],
  14,
  ["interpolate", ["linear"], ["coalesce", ["get", "volume_24h"], 0], 0, 1.5, 10000, 3, 60000, 10],
];

const datasetLayerOverlay = (
  name: DatasetLayer,
  tilesets: ReadonlyMap<string, StyleTileset>,
): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] } => {
  const [tilesetName, layer, mark] = DATASET_LAYERS[name];
  const tileset = tilesets.get(tilesetName);
  if (!tileset) throw new Error(`${tilesetName} is missing`);
  const { zooms, attribution } = DATASET_TILESETS[tilesetName];
  const source = `queria-${tilesetName}`;
  const id = `queria-${name}`;
  const minzoom = DATASET_LAYER_MINZOOM[name];
  const common = { source, "source-layer": layer, ...(minzoom === undefined ? {} : { minzoom }) };
  const color = DATASET_LAYER_COLOR[name];
  const sort = DATASET_LAYER_SORT[name];
  const layers: LayerSpecification[] =
    mark === "circle"
      ? [
          {
            id,
            type: "circle",
            ...common,
            paint: {
              "circle-color": color,
              "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2, 14, 5],
              "circle-stroke-color": "#ffffff",
              "circle-stroke-width": 1,
            },
          },
        ]
      : mark === "outline"
        ? [{ id, type: "line", ...common, paint: { "line-color": color, "line-width": 1.5 } }]
        : mark === "road"
          ? [
              {
                id,
                type: "line",
                ...common,
                layout: {
                  "line-cap": "round",
                  ...(sort === undefined ? {} : { "line-sort-key": sort }),
                },
                paint: { "line-color": color, "line-width": ROAD_WIDTH, "line-opacity": 0.85 },
              },
            ]
          : [
              {
                id,
                type: "fill",
                ...common,
                ...(sort === undefined ? {} : { layout: { "fill-sort-key": sort } }),
                paint: { "fill-color": color, "fill-opacity": 0.6 },
              },
              {
                id: `${id}-line`,
                type: "line",
                ...common,
                minzoom: 13,
                paint: { "line-color": "#666666", "line-width": 0.5, "line-opacity": 0.5 },
              },
            ];
  return {
    sources: { [source]: vectorSource(tileset, zooms[0], zooms[1], attribution) },
    layers,
  };
};

/** Read the layers value (comma-separated). Return the reason if there is an unknown name */
export const parseLayers = (value: string | null): LayerName[] | string => {
  const names = (value ?? "")
    .split(",")
    .filter((n) => n !== "")
    .map((n) => BY_TABLE.get(n) ?? n);
  const unknown = names.find((n) => !LAYER_NAMES.includes(n));
  if (unknown !== undefined)
    return `unknown layer: ${unknown} (a table or a name of ${ORIGIN}/v1/layers.json)`;
  return [...new Set(names as LayerName[])];
};

/** Zoning colors. type is the zoning code (1-13). Colors follow the usual fills on city planning maps */
const ZONING_COLOR: ExpressionSpecification = [
  "match",
  ["get", "type"],
  1,
  "#00a77a", // 第1種低層住居専用地域 (Category 1 low-rise residential)
  2,
  "#5cc59a", // 第2種低層住居専用地域 (Category 2 low-rise residential)
  3,
  "#8fd14f", // 第1種中高層住居専用地域 (Category 1 mid/high-rise residential)
  4,
  "#c8e06a", // 第2種中高層住居専用地域 (Category 2 mid/high-rise residential)
  5,
  "#f2e15c", // 第1種住居地域 (Category 1 residential)
  6,
  "#f7c95a", // 第2種住居地域 (Category 2 residential)
  7,
  "#f5a85a", // 準住居地域 (Quasi-residential)
  8,
  "#b5d39a", // 田園住居地域 (Rural residential)
  9,
  "#f59db4", // 近隣商業地域 (Neighborhood commercial)
  10,
  "#e8507a", // 商業地域 (Commercial)
  11,
  "#b89ad8", // 準工業地域 (Quasi-industrial)
  12,
  "#8ec3e6", // 工業地域 (Industrial)
  13,
  "#4a8fd6", // 工業専用地域 (Exclusively industrial)
  "#cccccc",
];

const vectorSource = (
  tileset: StyleTileset,
  minzoom: number | undefined,
  maxzoom: number,
  attribution: string,
): SourceSpecification => ({
  type: "vector",
  tiles: [tileTemplate(tileset)],
  ...(tileset.extent
    ? {
        minzoom: tileset.extent.minzoom,
        maxzoom: tileset.extent.maxzoom,
        bounds: tileset.extent.bounds,
      }
    : { ...(minzoom === undefined ? {} : { minzoom }), maxzoom }),
  attribution: tileset.attribution ?? attribution,
});

/** Kinds of the basemap's own points of interest that the landmark layer draws from places instead */
const BASEMAP_POIS_REPLACED = [
  "station",
  "townhall",
  "school",
  "university",
  "library",
  "museum",
] as const;

/** Kinds of the basemap's own points of interest that the poi layer does not have: kept when it is shown */
const BASEMAP_POIS_KEPT = [
  "bus_stop",
  "ferry_terminal",
  "peak",
  "beach",
  "forest",
  "marina",
] as const;

/** The groups of places in the poi tiles, with their colors */
export const POI_GROUPS = {
  food: "#e8590c",
  grocery: "#f59f00",
  retail: "#d6336c",
  medical: "#e03131",
  care: "#c2255c",
  education: "#7048e8",
  public: "#1c7ed6",
  lodging: "#0c8599",
  leisure: "#2f9e44",
  beauty: "#ae3ec9",
  finance: "#495057",
  auto: "#5c940d",
  services: "#868e96",
  other: "#adb5bd",
  facility: "#5f6b7a",
} as const;
export type PoiGroup = keyof typeof POI_GROUPS;

/** Read the poi value (comma separated groups). Returns why when a name is unknown */
export const parsePoiGroups = (value: string | null): PoiGroup[] | string => {
  const names = (value ?? "").split(",").filter((n) => n !== "");
  const unknown = names.find((n) => !Object.hasOwn(POI_GROUPS, n));
  if (unknown !== undefined)
    return `unknown poi group: ${unknown} (choose from ${Object.keys(POI_GROUPS).join(", ")})`;
  return [...new Set(names)].filter((n): n is PoiGroup => Object.hasOwn(POI_GROUPS, n));
};

/** The poi layer: an icon per group with the name from zoom 15. `groups` shows only those groups, and without them all but facility */
const poiLayers = (id: string, groups: readonly PoiGroup[]): LayerSpecification[] => {
  // Places with no one there (the facility group) show only when asked for
  const filter: ExpressionSpecification =
    groups.length > 0
      ? ["in", ["get", "group"], ["literal", [...groups]]]
      : ["!=", ["get", "group"], "facility"];
  const g = POI_GROUPS;
  const color: ExpressionSpecification = [
    "match",
    ["get", "group"],
    ["food"],
    g.food,
    ["grocery"],
    g.grocery,
    ["retail"],
    g.retail,
    ["medical"],
    g.medical,
    ["care"],
    g.care,
    ["education"],
    g.education,
    ["public"],
    g.public,
    ["lodging"],
    g.lodging,
    ["leisure"],
    g.leisure,
    ["beauty"],
    g.beauty,
    ["finance"],
    g.finance,
    ["auto"],
    g.auto,
    ["services"],
    g.services,
    ["facility"],
    g.facility,
    g.other,
  ];
  const common = { source: id, "source-layer": "poi", filter };
  // A round icon per group (sprite "poi", see scripts/poi-sprite.mjs) with the name beside it in the same color
  return [
    {
      id,
      type: "symbol",
      ...common,
      layout: {
        "icon-image": ["concat", "poi:", ["get", "group"]],
        "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.6, 15, 0.9],
        // Like Google Maps, a place that would cover another is left out, bigger places (lower rank) first
        "symbol-sort-key": ["get", "rank"],
        "icon-padding": 1,
        "text-field": ["step", ["zoom"], "", 15, ["get", "name"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
        "text-anchor": "left",
        "text-offset": [0.9, 0],
        "text-max-width": 10,
        "text-optional": true,
      },
      paint: { "text-color": color, "text-halo-color": "#ffffff", "text-halo-width": 1.2 },
    },
  ];
};

/** Sources and layers of the overlays. Throws if the tileset is missing */
const overlay = (
  name: Overlay,
  tilesets: ReadonlyMap<string, StyleTileset>,
  poiGroups: readonly PoiGroup[],
): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] } => {
  const id = `queria-${name}`;
  if (isDatasetLayer(name)) return datasetLayerOverlay(name, tilesets);
  const tileset = tilesets.get(name);
  if (!tileset) throw new Error(`${name} is missing`);
  if (name === "poi") {
    return {
      sources: { [id]: vectorSource(tileset, 10, 16, POI) },
      layers: poiLayers(id, poiGroups),
    };
  }
  if (name === "zoning") {
    return {
      sources: { [id]: vectorSource(tileset, 8, 14, ZONING) },
      layers: [
        {
          id,
          type: "fill",
          source: id,
          "source-layer": name,
          paint: {
            "fill-color": ZONING_COLOR,
            "fill-opacity": 0.45,
          },
        },
        {
          id: `${id}-line`,
          type: "line",
          source: id,
          "source-layer": name,
          minzoom: 13,
          paint: { "line-color": "#666666", "line-width": 0.5, "line-opacity": 0.5 },
        },
      ],
    };
  }
  if (name === "land_price") {
    return {
      sources: { [id]: vectorSource(tileset, 8, 14, LAND_PRICE) },
      layers: [
        {
          id,
          type: "circle",
          source: id,
          "source-layer": name,
          paint: {
            // JPY/m². Color changes per digit
            // Points with no price (current_price is NULL) are gray. Passing null to step gives the default black
            "circle-color": [
              "case",
              ["!", ["has", "price"]],
              "#999999",
              [
                "step",
                ["get", "price"],
                "#2c7bb6",
                30000,
                "#abd9e9",
                100000,
                "#ffffbf",
                300000,
                "#fdae61",
                1000000,
                "#d7191c",
              ],
            ],
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2, 14, 6],
            "circle-stroke-color": "#ffffff",
            "circle-stroke-width": 1,
          },
        },
      ],
    };
  }
  return {
    sources: { [id]: vectorSource(tileset, 9, 13, MESH) },
    layers: [
      {
        id,
        type: "fill",
        source: id,
        "source-layer": name,
        paint: {
          // Population (people). Meshes with no residents (shops only) are not filled
          "fill-color": [
            "step",
            ["coalesce", ["get", "population"], 0],
            "rgba(0,0,0,0)",
            1,
            "#ffffb2",
            100,
            "#fed976",
            500,
            "#feb24c",
            1000,
            "#fd8d3c",
            2000,
            "#f03b20",
            4000,
            "#bd0026",
          ],
          "fill-opacity": 0.6,
          "fill-outline-color": "rgba(0,0,0,0)",
        },
      },
    ],
  };
};

/**
 * Stations and public buildings from places, with their place_id (main.py's landmark tileset): a station icon and
 * the name from zoom 12, public buildings with the poi icon of their group from zoom 14.
 * With the poi layer shown, it draws the public buildings, so only the stations are drawn here
 */
const landmarkLayers = (
  flavor: "light" | "dark",
  withPoi: boolean,
  halo: string,
): LayerSpecification[] => {
  const colors = namedFlavor(flavor);
  const common = { type: "symbol", source: "queria-landmark", "source-layer": "landmark" } as const;
  return [
    ...(withPoi
      ? []
      : [
          {
            ...common,
            id: "queria-landmark",
            minzoom: 14,
            filter: ["!=", ["get", "kind"], "station"],
            layout: {
              "icon-image": ["concat", "poi:", ["get", "group"]],
              "icon-size": ["interpolate", ["linear"], ["zoom"], 14, 0.55, 17, 0.75],
              "symbol-sort-key": ["get", "rank"],
              "text-field": ["get", "name"],
              "text-font": ["Noto Sans Regular"],
              "text-size": ["interpolate", ["linear"], ["zoom"], 14, 10, 17, 12],
              "text-anchor": "left",
              "text-offset": [0.8, 0],
              "text-max-width": 8,
              "text-padding": 1,
            },
            paint: {
              "text-color": colors.pois?.slategray ?? "#666666",
              "text-halo-color": halo,
              "text-halo-width": 1.2,
            },
          } satisfies LayerSpecification,
        ]),
    {
      ...common,
      id: "queria-landmark-station",
      filter: ["==", ["get", "kind"], "station"],
      layout: {
        "icon-image": "train_station",
        "symbol-sort-key": ["get", "rank"],
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Medium"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 12, 11, 16, 14],
        "text-anchor": "top",
        "text-offset": [0, 0.8],
        "text-max-width": 8,
        "text-optional": true,
      },
      paint: {
        "text-color": colors.pois?.lapis ?? "#315bcf",
        "text-halo-color": halo,
        "text-halo-width": 1.5,
      },
    },
  ];
};

/** Aerial photos are read directly from the GSI server (GSI tiles may be used with attribution when only loaded and displayed) */
const photoSource: SourceSpecification = {
  type: "raster",
  tiles: ["https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg"],
  tileSize: 256,
  minzoom: 2,
  maxzoom: 18,
  attribution: PHOTO,
};

const photoLayer: LayerSpecification = { id: "photo", type: "raster", source: "photo" };

/**
 * Theme style. Overlays go under labels, over roads and buildings. The minimal themes, made to put data on, draw
 * only the parts of the basemap that names lists.
 * Throws if the basemap, boundaries or overlay tilesets are missing
 */
export const mapStyle = (
  theme: Theme,
  tilesets: ReadonlyMap<string, StyleTileset>,
  names: readonly LayerName[] = [],
  poiGroups: readonly PoiGroup[] = [],
): StyleSpecification => {
  const basemap = tilesets.get("basemap");
  const boundaries = tilesets.get("boundaries");
  if (!basemap || !boundaries) throw new Error("basemap or boundaries is missing");
  const flavor = theme === "light" || theme === "minimal-light" ? "light" : "dark";
  const minimal = theme.startsWith("minimal-");
  const photo = theme === "photo" || theme === "minimal-photo";
  const shows = (part: BaseLayer): boolean => !minimal || names.includes(part);
  const overlays = names.filter(isOverlay);
  const extra = overlays.map((name) => overlay(name, tilesets, poiGroups));
  const withPoi = overlays.includes("poi");
  // Until the landmark tileset is built, the basemap's own stations and public buildings stay
  const landmark = tilesets.get("landmark");
  // The basemap's own points of interest (from OpenStreetMap) that the landmark or poi layer draws from places are
  // left out, so that a place is not drawn twice. The poi layer has no stations, stops or natural features
  const dropped: FilterSpecification | null = withPoi
    ? ["in", ["get", "kind"], ["literal", [...BASEMAP_POIS_KEPT, ...(landmark ? [] : ["station"])]]]
    : landmark
      ? ["!", ["in", ["get", "kind"], ["literal", [...BASEMAP_POIS_REPLACED]]]]
      : null;
  const colors = !minimal
    ? namedFlavor(flavor)
    : photo
      ? MINIMAL_COLORS.photo
      : MINIMAL_COLORS[flavor];
  const base: LayerSpecification[] = layers("protomaps", colors, {
    lang: "ja",
    labelsOnly: photo,
  })
    .filter((l) => {
      const part = BASE_LAYERS.find((name) => BASE_PARTS[name].test(l.id));
      return part ? shows(part) : !(minimal && MINIMAL_DROPPED.test(l.id));
    })
    .map((l) =>
      dropped && l.type === "symbol" && l["source-layer"] === "pois"
        ? { ...l, filter: ["all", l.filter ?? true, dropped] as FilterSpecification }
        : l,
    );
  const landmarks = (landmark ? landmarkLayers(flavor, withPoi, colors.earth) : []).filter((l) =>
    shows(l.id === "queria-landmark-station" ? "railway" : "landmark"),
  );
  // Buildings with their GERS ID (main.py's building tileset) from zoom 14, drawn as the basemap draws its own.
  // Until the tileset is built, the basemap's own buildings stay at every zoom
  const building = shows("building") ? tilesets.get("building") : undefined;
  const parcel = minimal ? undefined : tilesets.get("parcel");
  const shapes = base
    .filter((l) => l.type !== "symbol")
    .flatMap((l): LayerSpecification[] =>
      building && l.id === "buildings" && l.type === "fill"
        ? [
            { ...l, maxzoom: BUILDING_MINZOOM },
            {
              id: "queria-building",
              type: "fill",
              source: "queria-building",
              "source-layer": "building",
              minzoom: BUILDING_MINZOOM,
              paint: l.paint,
            },
          ]
        : [l],
    );
  return {
    version: 8,
    glyphs: `${ORIGIN}/v1/fonts/{fontstack}/{range}.pbf`,
    sprite:
      withPoi || landmark
        ? [
            { id: "default", url: `${ORIGIN}/v1/sprites/${flavor}` },
            { id: "poi", url: `${ORIGIN}/v1/sprites/poi` },
          ]
        : `${ORIGIN}/v1/sprites/${flavor}`,
    // Index of extents [west, south, east, north] by prefecture/municipality code. Used to fit the map
    // The legends of the overlays drawn, for the client to show
    metadata: {
      "queria:bbox": `${ORIGIN}/v1/extents.json`,
      "queria:legends": overlays.flatMap((name) => legendOf(name) ?? []),
    },
    sources: {
      protomaps: vectorSource(basemap, undefined, BASEMAP_MAXZOOM, OSM),
      ...(photo ? { photo: photoSource } : {}),
      ...(landmarks.length > 0 && landmark
        ? { "queria-landmark": vectorSource(landmark, 12, 16, POI) }
        : {}),
      ...(building
        ? {
            "queria-building": vectorSource(building, BUILDING_MINZOOM, 16, `${OVERTURE}, ${OSM}`),
          }
        : {}),
      ...(parcel
        ? {
            "queria-parcel": vectorSource(parcel, PARCEL_ZOOM, PARCEL_ZOOM, REGISTRY),
          }
        : {}),
      ...Object.fromEntries(
        Object.entries(BOUNDARY_ZOOMS).map(([area, [minzoom, maxzoom]]) => [
          `queria-${area}`,
          vectorSource(boundaries, minzoom, maxzoom, BOUNDARIES),
        ]),
      ),
      ...Object.fromEntries(extra.flatMap((o) => Object.entries(o.sources))),
    },
    layers: [
      ...(photo ? [photoLayer] : []),
      ...shapes,
      ...(parcel ? parcelLayers(flavor) : []),
      // Every overlay's shapes go under every overlay's labels, so a later overlay does not cover the poi names
      ...extra.flatMap((o) => o.layers).filter((l) => l.type !== "symbol"),
      ...extra.flatMap((o) => o.layers).filter((l) => l.type === "symbol"),
      DATA_SLOT,
      // Labels placed last are placed first: public buildings go before the basemap's road and point labels and
      // after its place names, and stations before everything, as on Japanese maps
      ...base.filter((l) => l.type === "symbol" && !l.id.startsWith("places_")),
      ...landmarks.filter((l) => l.id !== "queria-landmark-station"),
      ...base.filter((l) => l.type === "symbol" && l.id.startsWith("places_")),
      ...landmarks.filter((l) => l.id === "queria-landmark-station"),
    ],
  };
};

const legendOf = (name: Overlay): Legend | null => (name === "poi" ? null : LEGENDS[name]);

/**
 * What ?layers= takes: the parts of the basemap by name, and the public data by table, with its short name. The
 * description, columns and license of a table are in its dataset on queria.io, so they are not repeated here
 */
export const LAYERS = {
  base: BASE_LAYERS,
  data: OVERLAYS.map((name) => ({ table: TABLES[name], name, legend: legendOf(name) })),
};

/** The tileset an overlay is drawn from */
export const overlayTileset = (name: Overlay): string =>
  isDatasetLayer(name) ? DATASET_LAYERS[name][0] : name;

/**
 * Style of one overlay alone, with its tiles read from `source` (for clients that bring their own tile source,
 * such as ArcGIS's VectorTileServer). Throws if the tileset is missing
 */
export const overlayStyle = (
  name: Overlay,
  tilesets: ReadonlyMap<string, StyleTileset>,
  source: SourceSpecification,
): StyleSpecification => {
  const { sources, layers } = overlay(name, tilesets, []);
  const attribution = Object.values(sources)
    .flatMap((s) => ("attribution" in s && s.attribution ? [s.attribution] : []))
    .join(", ");
  return {
    version: 8,
    glyphs: `${ORIGIN}/v1/fonts/{fontstack}/{range}.pbf`,
    // One sprite, as ArcGIS reads no sprite list: the poi icons lose their "poi:" prefix
    sprite: `${ORIGIN}/v1/sprites/poi`,
    sources: {
      esri: { ...source, ...(attribution ? { attribution } : {}) } as SourceSpecification,
    },
    layers: (
      JSON.parse(JSON.stringify(layers).replaceAll('"poi:"', '""')) as LayerSpecification[]
    ).map((l) => ({ ...l, source: "esri" }) as LayerSpecification),
  };
};
