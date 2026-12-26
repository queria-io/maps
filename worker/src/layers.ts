// The data ?layers= puts on the map: the one place where each layer is defined. The styles, the legends, the ArcGIS
// services and /v1/layers.json (the list and the descriptions people read) are all made from here. The tiles are made by
// main.py, which has a tileset and a layer of the same names
import type { ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";

export type Words = { ja: string; en: string };
/** A legend: the title, how the layer is drawn, and its colors. A layer of one color has only the title's color */
export type Legend = {
  title: Words;
  mark: "fill" | "line" | "circle";
  items: readonly { label: Words; color: string }[];
};
type Source = { title: Words; url: string };

/** How a layer is drawn: filled areas, area outlines or plain lines, roads as lines, or points as circles */
type Mark = "fill" | "outline" | "road" | "circle";
export type Draw = {
  /** The layer in the tileset */
  layer: string;
  mark: Mark;
  /** Where it starts at a higher zoom than its tileset */
  minzoom?: number;
  /** Where the layer in the tileset has other things too */
  filter?: ExpressionSpecification;
  color: ExpressionSpecification;
  /** Where features overlap, such as areas of different rivers: the greater is drawn on top */
  sort?: ExpressionSpecification;
  /** How many times larger than usual a circle is */
  scale?: ExpressionSpecification;
};

export const CATEGORIES = ["population", "land", "boundary", "facility", "hazard"] as const;

type Definition = {
  /** The Queria table it is drawn from, as SQL names it. ?layers= takes this name as well as the short one */
  table: string;
  tileset: Tileset;
  category: (typeof CATEGORIES)[number];
  title: Words;
  summary: Words;
  /** What time the data is of. When its tiles were made is in the dataset, not here */
  period: Words;
  /** Where the data is, and what a place without it means */
  coverage: Words;
  /** What to use it for, and what to use instead of it */
  usage: Words;
  /** The code each area has in the tiles, for layers that not every prefecture or municipality has published */
  areas?: "prefecture_code" | "city_code";
  /** A place that shows it well */
  example: { latitude: number; longitude: number; zoom: number };
  /** null for the poi layer: it has an icon per group, which needs no legend */
  legend: Legend | null;
  /** Layers without it are drawn by style.ts */
  draw?: Draw;
};

const NLFTP: Source = {
  title: {
    ja: "国土数値情報（国土交通省）",
    en: "National Land Numerical Information (MLIT)",
  },
  url: "https://nlftp.mlit.go.jp/ksj/",
};
const CITY_PLANNING: Source = {
  title: { ja: "都市計画決定GISデータ（国土交通省）", en: "City Planning GIS Data (MLIT)" },
  url: "https://www.mlit.go.jp/toshi/tosiko/toshi_tosiko_tk_000087.html",
};

/** The tilesets of the layers (main.py): zoom range and source */
export const TILESETS = {
  zoning: { zooms: [8, 14], source: CITY_PLANNING },
  land_price: {
    zooms: [8, 14],
    source: {
      title: {
        ja: "不動産情報ライブラリ（国土交通省）",
        en: "Real Estate Information Library (MLIT)",
      },
      url: "https://www.reinfolib.mlit.go.jp/",
    },
  },
  mesh_250m: {
    zooms: [9, 13],
    source: {
      title: {
        ja: "令和2年国勢調査（総務省統計局）",
        en: "2020 Population Census (Statistics Bureau of Japan)",
      },
      url: "https://www.e-stat.go.jp/gis",
    },
  },
  poi: {
    zooms: [10, 16],
    source: {
      title: { ja: "Queria Places", en: "Queria Places" },
      url: "https://queria.io/datasets/queria/places",
    },
  },
  nlftp_hazard: { zooms: [10, 14], source: NLFTP },
  mlit_city_planning: { zooms: [8, 14], source: CITY_PLANNING },
  mlit_road: {
    zooms: [9, 14],
    source: {
      title: {
        ja: "令和3年度 道路交通センサス（国土交通省）",
        en: "Road Traffic Census 2021 (MLIT)",
      },
      url: "https://www.mlit.go.jp/road/census/r3/",
    },
  },
  gsi_disaster: {
    zooms: [10, 14],
    source: {
      title: {
        ja: "指定緊急避難場所・指定避難所データ（国土地理院）",
        en: "Emergency Evacuation Site and Shelter Data (Geospatial Information Authority of Japan)",
      },
      url: "https://www.gsi.go.jp/bousaichiri/hinanbasho.html",
    },
  },
  liquefaction: {
    zooms: [10, 13],
    source: {
      title: {
        ja: "地形区分に基づく液状化の発生傾向図（国土交通省）",
        en: "Map of Liquefaction Tendency by Landform (MLIT)",
      },
      url: "https://www.mlit.go.jp/toshi/toshi_tobou_tk_000038.html",
    },
  },
  station_passengers: { zooms: [8, 14], source: NLFTP },
  nlftp_transit: { zooms: [10, 14], source: NLFTP },
  nlftp_facility: { zooms: [10, 14], source: NLFTP },
  nlftp_education: { zooms: [8, 14], source: NLFTP },
  nlftp_boundary: { zooms: [6, 14], source: NLFTP },
  nlftp_population: { zooms: [9, 13], source: NLFTP },
  nlftp_landuse: { zooms: [10, 14], source: NLFTP },
} as const satisfies Record<string, { zooms: readonly [number, number]; source: Source }>;
type Tileset = keyof typeof TILESETS;

const legend = (
  title: readonly [ja: string, en: string],
  mark: Legend["mark"],
  items: readonly (readonly [color: string, ja: string, en: string])[],
): Legend => ({
  title: { ja: title[0], en: title[1] },
  mark,
  items: items.map(([color, ja, en]) => ({ label: { ja, en }, color })),
});
const single = (ja: string, en: string, mark: Legend["mark"], color: string): Legend =>
  legend([ja, en], mark, [[color, ja, en]]);
const depth = (ja: string, en: string): Legend =>
  legend([ja, en], "fill", [
    ["#f7f5a9", "0.5m未満", "Under 0.5 m"],
    ["#ffd8c0", "0.5〜3m", "0.5–3 m"],
    ["#ffb7b7", "3〜5m", "3–5 m"],
    ["#ff9191", "5〜10m", "5–10 m"],
    ["#f285c9", "10〜20m", "10–20 m"],
    ["#dc7adc", "20m以上", "20 m or more"],
  ]);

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

/**
 * Colors of the duration ranks 1 to 7. Areas of different rivers overlap and the shorter shows through the longer, so
 * the colors go from light to dark in one direction: colors of different hues, as on MLIT's maps, would mix into others
 */
const DURATION_COLORS = [
  "#fff3b0",
  "#ffd166",
  "#f9a03f",
  "#ef6c35",
  "#d7263d",
  "#9b1b5a",
  "#4a1042",
] as const;

/** Many evacuation sites are also shelters, at the same point: those have one color in both layers */
const EVACUATION_COLORS = { site: "#2f9e44", shelter: "#1971c2", both: "#5f3dc4" } as const;

const DEFINITIONS = {
  zoning: {
    table: "mlit.city_planning.use_districts",
    tileset: "zoning",
    category: "land",
    title: {
      ja: "用途地域",
      en: "Zoning",
    },
    summary: {
      ja: "都市計画で定めた用途地域を13種類に色分けします。建ぺい率と容積率も持ちます。",
      en: "Use districts of city planning in 13 colors, with building coverage and floor area ratios.",
    },
    period: {
      ja: "国土交通省の都市計画決定GISデータの時点です。時点は市区町村ごとに違います。",
      en: "As of MLIT's City Planning GIS Data. The date differs by municipality.",
    },
    coverage: {
      ja: "都市計画のGISデータを公表した市区町村だけです。色の無い場所には、データの無い市区町村も含まれます。境界はおおよその位置です。",
      en: "Only municipalities that publish GIS data of their city plans. A place without color may be in a municipality without data. Borders are approximate.",
    },
    usage: {
      ja: "建てられる建物の種類の違いを見せるときに使います。住宅や店を集める方針の区域を見せるときはlocation_optimizationを使います。",
      en: "Use it to show what kinds of buildings are allowed where. To show where a city plans to gather homes and services, use location_optimization.",
    },
    example: { latitude: 35.681, longitude: 139.767, zoom: 13 },
    legend: legend(["用途地域", "Zoning"], "fill", [
      ["#00a77a", "第一種低層住居専用地域", "Category 1 low-rise residential"],
      ["#5cc59a", "第二種低層住居専用地域", "Category 2 low-rise residential"],
      ["#8fd14f", "第一種中高層住居専用地域", "Category 1 mid/high-rise residential"],
      ["#c8e06a", "第二種中高層住居専用地域", "Category 2 mid/high-rise residential"],
      ["#f2e15c", "第一種住居地域", "Category 1 residential"],
      ["#f7c95a", "第二種住居地域", "Category 2 residential"],
      ["#f5a85a", "準住居地域", "Quasi-residential"],
      ["#b5d39a", "田園住居地域", "Rural residential"],
      ["#f59db4", "近隣商業地域", "Neighborhood commercial"],
      ["#e8507a", "商業地域", "Commercial"],
      ["#b89ad8", "準工業地域", "Quasi-industrial"],
      ["#8ec3e6", "工業地域", "Industrial"],
      ["#4a8fd6", "工業専用地域", "Exclusively industrial"],
    ]),
  },
  city_planning_area: {
    table: "mlit.city_planning.areas",
    tileset: "mlit_city_planning",
    category: "land",
    title: {
      ja: "市街化区域・市街化調整区域",
      en: "Urbanization promotion and control areas",
    },
    summary: {
      ja: "市街地にする市街化区域と、市街地になるのを抑える市街化調整区域です。どちらにも分けていない都市計画区域と、準都市計画区域も色分けします。",
      en: "Urbanization promotion areas, meant to become urban, and urbanization control areas, where building is restricted. City planning areas without this division and quasi-city planning areas have colors too.",
    },
    period: {
      ja: "国土交通省の都市計画決定GISデータの時点です。時点は市区町村ごとに違います。",
      en: "As of MLIT's City Planning GIS Data. The date differs by municipality.",
    },
    coverage: {
      ja: "都市計画のGISデータを公表した市区町村だけです。色の無い場所には、都市計画区域の外と、データの無い市区町村が含まれます。境界はおおよその位置です。",
      en: "Only municipalities that publish GIS data of their city plans. A place without color is outside the city planning areas or in a municipality without data. Borders are approximate.",
    },
    usage: {
      ja: "家や店を原則として建てられない市街化調整区域を見分けるときに使います。市街化区域の中で建てられる建物の種類はzoningにあります。",
      en: "Use it to tell the control areas, where houses and shops cannot be built in principle. What can be built where in the promotion areas is in zoning.",
    },
    example: { latitude: 36.083, longitude: 140.111, zoom: 11 },
    legend: legend(["区域区分", "Area division"], "fill", [
      ["#f08c3a", "市街化区域", "Urbanization promotion area"],
      ["#8fcf8a", "市街化調整区域", "Urbanization control area"],
      ["#b9b9e6", "都市計画区域（区域区分なし）", "City planning area without the division"],
      ["#c98bc0", "準都市計画区域", "Quasi-city planning area"],
    ]),
    draw: {
      layer: "areas",
      mark: "fill",
      // type_code 21 city planning area, 22 promotion area, 23 control area, 26 quasi-city planning area
      color: [
        "match",
        ["get", "type_code"],
        22,
        "#f08c3a",
        23,
        "#8fcf8a",
        26,
        "#c98bc0",
        "#b9b9e6",
      ],
      // A city planning area covers its promotion and control areas
      sort: ["match", ["get", "type_code"], 21, 0, 1],
    },
  },
  fire_prevention_district: {
    table: "mlit.city_planning.districts",
    tileset: "mlit_city_planning",
    category: "land",
    title: {
      ja: "防火地域・準防火地域",
      en: "Fire prevention districts",
    },
    summary: {
      ja: "火災が広がるのを防ぐために、燃えにくい建物を求める地域です。防火地域のほうが、準防火地域より厳しい決まりです。",
      en: "Districts that require fire-resistant buildings to keep fires from spreading. Fire prevention districts have stricter rules than quasi-fire prevention districts.",
    },
    period: {
      ja: "国土交通省の都市計画決定GISデータの時点です。時点は市区町村ごとに違います。",
      en: "As of MLIT's City Planning GIS Data. The date differs by municipality.",
    },
    coverage: {
      ja: "都市計画のGISデータを公表した市区町村だけです。色の無い場所には、データの無い市区町村も含まれます。境界はおおよその位置です。",
      en: "Only municipalities that publish GIS data of their city plans. A place without color may be in a municipality without data. Borders are approximate.",
    },
    usage: {
      ja: "建物に求められる燃えにくさの違いを見せるときに使います。建てられる建物の種類はzoningにあります。",
      en: "Use it to show how fire-resistant buildings have to be. What can be built where is in zoning.",
    },
    example: { latitude: 35.681, longitude: 139.767, zoom: 13 },
    legend: legend(["防火地域・準防火地域", "Fire prevention districts"], "fill", [
      ["#d9480f", "防火地域", "Fire prevention district"],
      ["#ffc078", "準防火地域", "Quasi-fire prevention district"],
    ]),
    draw: {
      layer: "districts",
      mark: "fill",
      // The table has 15 kinds of districts, which overlap: only the fire prevention ones are drawn
      filter: ["==", ["get", "layer"], "bouka"],
      // type_code 24 fire prevention district, 25 quasi-fire prevention district
      color: ["match", ["get", "type_code"], 24, "#d9480f", "#ffc078"],
    },
  },
  city_planning_road: {
    table: "mlit.city_planning.roads",
    tileset: "mlit_city_planning",
    category: "land",
    title: {
      ja: "都市計画道路",
      en: "City planning roads",
    },
    summary: {
      ja: "都市計画で位置を決めた道路と広場の線です。完成した道路と、これから造る道路の両方を含みます。",
      en: "Lines of the roads and squares set by city planning, both built and yet to be built.",
    },
    period: {
      ja: "国土交通省の都市計画決定GISデータの時点です。時点は市区町村ごとに違います。",
      en: "As of MLIT's City Planning GIS Data. The date differs by municipality.",
    },
    coverage: {
      ja: "都市計画道路のGISデータを公表した市区町村だけです。線の無い場所には、データの無い市区町村も含まれます。完成したかどうかはデータにありません。位置はおおよそです。",
      en: "Only municipalities that publish GIS data of these roads. A place without lines may be in a municipality without data. The data does not tell which roads have been built. Positions are approximate.",
    },
    usage: {
      ja: "道路ができるか広がる計画のある場所を見せるときに使います。背景地図の道路と見比べると、まだ無い道路が分かります。交通量はtraffic_volumeにあります。",
      en: "Use it to show where roads are planned or to be widened. Compared with the roads of the base map, it shows those not built yet. Traffic is in traffic_volume.",
    },
    example: { latitude: 36.083, longitude: 140.111, zoom: 13 },
    legend: single("都市計画道路", "City planning roads", "line", "#c2255c"),
    draw: {
      layer: "roads",
      mark: "outline",
      color: ["literal", "#c2255c"],
    },
  },
  land_price: {
    table: "reinfolib.real_estate.land_prices",
    tileset: "land_price",
    category: "land",
    title: {
      ja: "地価",
      en: "Land prices",
    },
    summary: {
      ja: "地価公示と都道府県地価調査の地点を、1㎡あたりの価格で色分けします。変動率も持ちます。",
      en: "Points of the official land price surveys, colored by price per square meter, with change rates.",
    },
    period: {
      ja: "地価公示・都道府県地価調査の最新の年です。",
      en: "The latest year of each survey.",
    },
    coverage: {
      ja: "全国の調査地点です。調査地点の無い地域には点がありません。",
      en: "Survey points across Japan. Areas without a survey point have no point.",
    },
    usage: {
      ja: "調査地点の価格を見せるときに使います。1995年からの推移は元の表にあります。",
      en: "Use it to show the prices at the survey points. The source table has the prices of every year from 1995.",
    },
    example: { latitude: 35.659, longitude: 139.7, zoom: 14 },
    legend: legend(["地価（円/㎡）", "Land price (JPY/m²)"], "circle", [
      ["#2c7bb6", "3万未満", "Under 30,000"],
      ["#abd9e9", "3万〜10万", "30,000–100,000"],
      ["#ffffbf", "10万〜30万", "100,000–300,000"],
      ["#fdae61", "30万〜100万", "300,000–1 million"],
      ["#d7191c", "100万以上", "1 million or more"],
      ["#999999", "価格なし", "No price"],
    ]),
  },
  mesh_250m: {
    table: "area_profile.profile.indicators_by_mesh_250m",
    tileset: "mesh_250m",
    category: "population",
    title: {
      ja: "人口（250mメッシュ）",
      en: "Population by 250 m mesh",
    },
    summary: {
      ja: "人口を250mメッシュで塗り分けます。世帯数・65歳以上の割合・施設の数も持ちます。",
      en: "Population by 250 m mesh, with households, the share of people aged 65 and over, and facility counts.",
    },
    period: {
      ja: "2020年（令和2年）の国勢調査です。施設の数はタイルを作成した時点です。",
      en: "The 2020 Population Census. Facility counts are as of when the tiles were made.",
    },
    coverage: {
      ja: "全国です。人の住んでいないメッシュは塗りません。",
      en: "All of Japan. Meshes without residents have no color.",
    },
    usage: {
      ja: "今の人口の分布を見せるときに使います。2050年までの増減を見せるときはfuture_population_mesh_250mを使います。",
      en: "Use it to show where people live. To show the change until 2050, use future_population_mesh_250m.",
    },
    example: { latitude: 35.69, longitude: 139.7, zoom: 12 },
    legend: legend(["人口（250mメッシュ）", "Population (250 m mesh)"], "fill", [
      ["#ffffb2", "1〜99人", "1–99"],
      ["#fed976", "100〜499人", "100–499"],
      ["#feb24c", "500〜999人", "500–999"],
      ["#fd8d3c", "1,000〜1,999人", "1,000–1,999"],
      ["#f03b20", "2,000〜3,999人", "2,000–3,999"],
      ["#bd0026", "4,000人以上", "4,000 or more"],
    ]),
  },
  poi: {
    table: "places.search.places",
    tileset: "poi",
    category: "facility",
    title: {
      ja: "店と施設",
      en: "Shops and places",
    },
    summary: {
      ja: "飲食店・スーパー・病院などを業種ごとのアイコンで表示します。拡大するほど店が増えます。",
      en: "Restaurants, supermarkets, hospitals and more, with an icon per category. More appear as you zoom in.",
    },
    period: {
      ja: "タイルを作成した時点のQueria Placesです。",
      en: "Queria Places as of when the tiles were made.",
    },
    coverage: {
      ja: "全国です。閉店した店が残っていることや、新しい店が載っていないことがあります。",
      en: "All of Japan. Closed shops may remain, and new shops may be missing.",
    },
    usage: {
      ja: "街にある店と施設をまとめて見せるときに使います。病床数や学校の種類などの項目を使うときは、medical_institutionやschoolなどのレイヤーを使います。",
      en: "Use it to show the shops and facilities of a town together. For fields such as bed counts or school types, use layers such as medical_institution and school.",
    },
    example: { latitude: 35.6795, longitude: 139.7645, zoom: 16 },
    legend: null,
  },
  flood: {
    table: "nlftp.hazard.flood_inundation_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "洪水浸水想定区域",
      en: "River flood inundation",
    },
    summary: {
      ja: "想定できる最大の大雨で河川が氾濫したときに、浸水する範囲と深さです。",
      en: "Areas and depths of inundation when rivers flood in the largest rainfall assumed.",
    },
    period: {
      ja: "2025年度のデータです。",
      en: "Fiscal year 2025.",
    },
    coverage: {
      ja: "洪水浸水想定区域が公表された河川だけです。色の無い場所にも浸水のおそれがあります。",
      en: "Only rivers whose inundation areas have been published. Places without color may flood too.",
    },
    usage: {
      ja: "河川の氾濫による浸水を見せるときに使います。大雨で下水道や水路があふれる浸水はpluvial_flood_inundation、水が引くまでの時間はflood_duration、家が倒壊するおそれのある区域はflood_collapseにあります。",
      en: "Use it to show inundation from rivers. Inundation from overflowing sewers and channels is in pluvial_flood_inundation, how long the water stays in flood_duration, and where houses may collapse in flood_collapse.",
    },
    example: { latitude: 35.7, longitude: 139.8, zoom: 12 },
    legend: depth("洪水の浸水深", "Flood depth"),
    draw: {
      layer: "flood_inundation",
      mark: "fill",
      // main.py tiles flood_inundation from zoom 12
      minzoom: 12,
      // depth_rank 1-6: under 0.5 m, 0.5-3, 3-5, 5-10, 10-20, 20 m and over
      color: depthColor(["get", "depth_rank"], [2, 3, 4, 5, 6]),
      sort: ["get", "depth_rank"],
    },
  },
  flood_duration: {
    table: "nlftp.hazard.flood_duration_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "浸水継続時間",
      en: "Flood duration",
    },
    summary: {
      ja: "想定できる最大の大雨で河川が氾濫したときに、深さ0.5m以上の浸水が続く時間です。",
      en: "How long inundation of 0.5 m or more lasts when rivers flood in the largest rainfall assumed.",
    },
    period: {
      ja: "2025年度のデータです。",
      en: "Fiscal year 2025.",
    },
    coverage: {
      ja: "浸水継続時間が公表された河川だけです。浸水の範囲が公表されていても、時間は公表されていない河川があります。",
      en: "Only rivers whose duration has been published. Some rivers have published inundation areas without the duration.",
    },
    usage: {
      ja: "水が引くまで何日もかかる場所を見せるときに使います。長く続く場所では、家の上の階に逃げても孤立するおそれがあります。浸水の深さはfloodにあります。",
      en: "Use it to show where the water stays for days. There, people who go upstairs at home may be cut off. The depth is in flood.",
    },
    example: { latitude: 35.7, longitude: 139.8, zoom: 12 },
    legend: legend(["浸水継続時間", "Flood duration"], "fill", [
      [DURATION_COLORS[0], "12時間未満", "Under 12 hours"],
      [DURATION_COLORS[1], "12時間〜1日", "12 hours–1 day"],
      [DURATION_COLORS[2], "1〜3日", "1–3 days"],
      [DURATION_COLORS[3], "3日〜1週間", "3 days–1 week"],
      [DURATION_COLORS[4], "1〜2週間", "1–2 weeks"],
      [DURATION_COLORS[5], "2〜4週間", "2–4 weeks"],
      [DURATION_COLORS[6], "4週間以上", "4 weeks or more"],
    ]),
    draw: {
      layer: "flood_duration",
      mark: "fill",
      // main.py tiles flood_duration from zoom 12
      minzoom: 12,
      color: [
        "step",
        ["get", "duration_rank"],
        DURATION_COLORS[0],
        ...DURATION_COLORS.slice(1).flatMap((color, i) => [i + 2, color]),
      ],
      sort: ["get", "duration_rank"],
    },
  },
  flood_collapse: {
    table: "nlftp.hazard.flood_collapse_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "家屋倒壊等氾濫想定区域",
      en: "House collapse areas in floods",
    },
    summary: {
      ja: "想定できる最大の大雨で河川が氾濫したときに、家が倒れたり流されたりするおそれのある区域です。水の流れによる区域と、川岸が削られる区域に分かれます。",
      en: "Areas where houses may collapse or be washed away when rivers flood in the largest rainfall assumed, by the force of the water or by erosion of the river bank.",
    },
    period: {
      ja: "2025年度のデータです。",
      en: "Fiscal year 2025.",
    },
    coverage: {
      ja: "家屋倒壊等氾濫想定区域が公表された河川だけです。色の無い場所には、公表されていない河川の近くも含まれます。",
      en: "Only rivers whose areas have been published. A place without color may be near a river without published areas.",
    },
    usage: {
      ja: "家にとどまらず、早めに離れる必要がある場所を見せるときに使います。浸水の深さはfloodにあります。",
      en: "Use it to show where people need to leave home early instead of staying. The depth of inundation is in flood.",
    },
    example: { latitude: 35.7, longitude: 139.8, zoom: 12 },
    legend: legend(["家屋倒壊等氾濫想定区域", "House collapse areas in floods"], "fill", [
      ["#e8503a", "河岸侵食", "River bank erosion"],
      ["#f5a85a", "氾濫流", "Force of the water"],
    ]),
    draw: {
      layer: "flood_collapse",
      mark: "fill",
      // hazard_class 1 force of the water, 2 river bank erosion
      color: ["match", ["get", "hazard_class"], 2, "#e8503a", "#f5a85a"],
      sort: ["get", "hazard_class"],
    },
  },
  tsunami_inundation: {
    table: "nlftp.hazard.tsunami_inundation_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "津波浸水想定",
      en: "Tsunami inundation",
    },
    summary: {
      ja: "最大クラスの津波で浸水する範囲と深さです。都道府県が設定しました。",
      en: "Areas and depths of inundation by the largest class of tsunami, set by prefectures.",
    },
    period: {
      ja: "2024年度までに整備されたデータです。年度は都道府県ごとに違います。",
      en: "Data made up to fiscal year 2024. The year differs by prefecture.",
    },
    coverage: {
      ja: "商用利用と再配布ができる都道府県だけです。色の無い海沿いの場所には、データの無い都道府県も含まれます。",
      en: "Only prefectures whose data can be used commercially and redistributed. A coast without color may be in a prefecture without data.",
    },
    usage: {
      ja: "津波による浸水を見せるときに使います。台風などの高潮による浸水はstorm_surge_inundationにあります。",
      en: "Use it to show inundation by tsunamis. Inundation by storm surges is in storm_surge_inundation.",
    },
    areas: "prefecture_code",
    example: { latitude: 33.56, longitude: 133.53, zoom: 12 },
    legend: depth("津波の浸水深", "Tsunami depth"),
    draw: {
      layer: "tsunami_inundation",
      mark: "fill",
      color: depthColor(["coalesce", ["get", "depth_min_m"], 0], DEPTH_STEPS),
      sort: ["coalesce", ["get", "depth_min_m"], 0],
    },
  },
  storm_surge_inundation: {
    table: "nlftp.hazard.storm_surge_inundation_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "高潮浸水想定区域",
      en: "Storm surge inundation",
    },
    summary: {
      ja: "想定できる最大の高潮で浸水する範囲と深さです。都道府県が設定しました。",
      en: "Areas and depths of inundation by the largest storm surge assumed, set by prefectures.",
    },
    period: {
      ja: "2024年度までに整備されたデータです。年度は都道府県ごとに違います。",
      en: "Data made up to fiscal year 2024. The year differs by prefecture.",
    },
    coverage: {
      ja: "商用利用と再配布ができる都道府県だけです。千葉県は東京湾沿岸だけです。色の無い海沿いの場所には、データの無い都道府県も含まれます。",
      en: "Only prefectures whose data can be used commercially and redistributed. Chiba has only the coast of Tokyo Bay. A coast without color may be in a prefecture without data.",
    },
    usage: {
      ja: "台風などの高潮による浸水を見せるときに使います。津波による浸水はtsunami_inundationにあります。",
      en: "Use it to show inundation by storm surges. Inundation by tsunamis is in tsunami_inundation.",
    },
    areas: "prefecture_code",
    example: { latitude: 34.66, longitude: 135.45, zoom: 12 },
    legend: depth("高潮の浸水深", "Storm surge depth"),
    draw: {
      layer: "storm_surge_inundation",
      mark: "fill",
      color: depthColor(["coalesce", ["get", "depth_min_m"], 0], DEPTH_STEPS),
      sort: ["coalesce", ["get", "depth_min_m"], 0],
    },
  },
  pluvial_flood_inundation: {
    table: "nlftp.hazard.pluvial_flood_inundation_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "内水浸水想定区域",
      en: "Pluvial flood inundation",
    },
    summary: {
      ja: "大雨で下水道や水路があふれたときに、浸水する範囲と深さです。",
      en: "Areas and depths of inundation when heavy rain overflows sewers and channels.",
    },
    period: {
      ja: "2025年度のデータです。整備した年度は市区町村ごとに違います。",
      en: "Fiscal year 2025. The year the areas were made differs by municipality.",
    },
    coverage: {
      ja: "国土数値情報に収録された市区町村だけです。ほかの市区町村には色がありません。",
      en: "Only the municipalities in the National Land Numerical Information. Other municipalities have no color.",
    },
    usage: {
      ja: "収録された市区町村の中で、floodと一緒に重ねて使います。全国の浸水を見せるときはfloodを使います。",
      en: "Use it together with flood, inside the municipalities it covers. To show inundation across Japan, use flood.",
    },
    areas: "city_code",
    example: { latitude: 35.911, longitude: 139.473, zoom: 13 },
    legend: depth("内水の浸水深", "Pluvial flood depth"),
    draw: {
      layer: "pluvial_flood_inundation",
      mark: "fill",
      color: depthColor(["coalesce", ["get", "depth_min_m"], 0], DEPTH_STEPS),
      sort: ["coalesce", ["get", "depth_min_m"], 0],
    },
  },
  landslide_hazard_area: {
    table: "nlftp.hazard.landslide_hazard_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "土砂災害警戒区域",
      en: "Landslide hazard areas",
    },
    summary: {
      ja: "がけ崩れ・土石流・地滑りの警戒区域と特別警戒区域です。都道府県が指定しました。",
      en: "Warning and special warning areas for slope failures, debris flows and landslides, designated by prefectures.",
    },
    period: {
      ja: "2025年度のデータです。",
      en: "Fiscal year 2025.",
    },
    coverage: {
      ja: "商用利用ができる都道府県だけです。色の無い場所には、データの無い都道府県も含まれます。位置はおおよそで、重要事項説明などの根拠には使えません。",
      en: "Only prefectures whose data can be used commercially. A place without color may be in a prefecture without data. Positions are approximate and cannot be used as legal grounds.",
    },
    usage: {
      ja: "斜面の災害のおそれがある区域を見せるときに使います。宅地の盛土はlarge_fill_areaにあります。",
      en: "Use it to show areas at risk of slope disasters. Fills under housing land are in large_fill_area.",
    },
    areas: "prefecture_code",
    example: { latitude: 32.75, longitude: 129.87, zoom: 13 },
    legend: legend(["土砂災害", "Landslide hazard"], "fill", [
      ["#e8503a", "特別警戒区域", "Special warning area"],
      ["#f5d33f", "警戒区域", "Warning area"],
    ]),
    draw: {
      layer: "landslide_hazard_area",
      mark: "fill",
      // zone_code 1 and 3 are warning zones, 2 and 4 special warning zones
      color: ["match", ["get", "zone_code"], [2, 4], "#e8503a", "#f5d33f"],
      sort: ["match", ["get", "zone_code"], [2, 4], 1, 0],
    },
  },
  liquefaction: {
    table: "reinfolib.disaster.liquefaction_tendency_by_mesh_250m",
    tileset: "liquefaction",
    category: "hazard",
    title: {
      ja: "液状化の発生傾向（250mメッシュ）",
      en: "Liquefaction tendency by 250 m mesh",
    },
    summary: {
      ja: "地震のときの液状化の起こりやすさを、地形の種類から5段階に分けて250mメッシュで塗り分けます。地形の種類も持ちます。",
      en: "How prone the ground is to liquefaction in an earthquake, in five levels judged from the landform, by 250 m mesh. It has the landform too.",
    },
    period: {
      ja: "国土交通省が公表した「地形区分に基づく液状化の発生傾向図」です。特定の年のデータではありません。",
      en: "MLIT's map of liquefaction tendency by landform. It is not of a particular year.",
    },
    coverage: {
      ja: "全国です。川と湖は評価していません。埋立地や盛土など、人が造成した土地の細かい位置は反映されていません。",
      en: "All of Japan. Rivers and lakes are not assessed. The exact extent of land made by people, such as landfills and embankments, is not reflected.",
    },
    usage: {
      ja: "広い範囲で液状化の起こりやすい場所を見せるときに使います。特定の地震を想定した危険度ではないので、1つの敷地の判断には使えません。宅地の盛土はlarge_fill_areaにあります。",
      en: "Use it to show which places are prone to liquefaction over a wide area. It does not assume a particular earthquake, so it cannot be used to judge a single site. Fills under housing land are in large_fill_area.",
    },
    example: { latitude: 35.65, longitude: 139.9, zoom: 11 },
    legend: legend(["液状化の発生傾向", "Liquefaction tendency"], "fill", [
      ["#b2182b", "非常に液状化しやすい", "Very likely"],
      ["#ef6548", "液状化しやすい", "Likely"],
      ["#fdbb84", "やや液状化しやすい", "Somewhat likely"],
      ["#fef0b5", "やや液状化しにくい", "Somewhat unlikely"],
      ["#c7e3d4", "液状化しにくい", "Unlikely"],
      ["#bdbdbd", "評価対象外", "Not assessed"],
    ]),
    draw: {
      layer: "liquefaction",
      mark: "fill",
      color: [
        "match",
        ["get", "level"],
        1,
        "#b2182b",
        2,
        "#ef6548",
        3,
        "#fdbb84",
        4,
        "#fef0b5",
        5,
        "#c7e3d4",
        "#bdbdbd",
      ],
    },
  },
  large_fill_area: {
    table: "nlftp.hazard.large_fill_areas",
    tileset: "nlftp_hazard",
    category: "hazard",
    title: {
      ja: "大規模盛土造成地",
      en: "Large fill areas",
    },
    summary: {
      ja: "谷を埋めた盛土と、斜面に腹付けした盛土のおおよその範囲です。",
      en: "Approximate areas of large valley fills and side-hill fills.",
    },
    period: {
      ja: "2023年のデータです。",
      en: "2023.",
    },
    coverage: {
      ja: "市町村が造成前後の地形図から抽出した造成地です。地震などで滑るおそれがあるかを調べる対象で、危険と判定した場所ではありません。",
      en: "Fills that municipalities found by comparing topographic maps from before and after development. They are areas to be checked, and have not been judged dangerous.",
    },
    usage: {
      ja: "宅地の盛土の場所を見せるときに使います。がけ崩れなどの警戒区域はlandslide_hazard_areaにあります。",
      en: "Use it to show where housing land is on fills. Warning areas for slope failures are in landslide_hazard_area.",
    },
    areas: "city_code",
    example: { latitude: 35.47, longitude: 139.6, zoom: 13 },
    legend: legend(["大規模盛土造成地", "Large fill areas"], "fill", [
      ["#8c6d31", "谷埋め型", "Valley fill"],
      ["#bd9e39", "腹付け型", "Side-hill fill"],
      ["#a0a0a0", "区分なし", "Not classified"],
    ]),
    draw: {
      layer: "large_fill_area",
      mark: "fill",
      // fill_type_code 1 valley fill, 2 side-hill fill
      color: ["match", ["get", "fill_type_code"], "1", "#8c6d31", "2", "#bd9e39", "#a0a0a0"],
    },
  },
  emergency_evacuation_site: {
    table: "gsi.disaster.emergency_evacuation_sites",
    tileset: "gsi_disaster",
    category: "hazard",
    title: {
      ja: "指定緊急避難場所",
      en: "Emergency evacuation sites",
    },
    summary: {
      ja: "災害の危険が迫ったときに逃げる場所です。洪水・津波・地震など8種類の災害のうち、どれに対応するかを持ちます。",
      en: "Places to escape to when a disaster is imminent. Each has which of 8 kinds of disasters it is for, such as floods, tsunamis and earthquakes.",
    },
    period: {
      ja: "市区町村が国土地理院に登録したデータです。登録の時点は市区町村ごとに違います。",
      en: "As registered by municipalities with the Geospatial Information Authority of Japan. The date differs by municipality.",
    },
    coverage: {
      ja: "登録して公開に同意した市区町村だけです。点の無い場所には、データの無い市区町村も含まれます。避難に使うときは、市区町村の最新の情報を確認してください。",
      en: "Only municipalities that registered their sites and agreed to publish them. A place without points may be in a municipality without data. Before relying on a site, check the latest information from the municipality.",
    },
    usage: {
      ja: "災害の区域と重ねて、逃げる先を見せるときに使います。対応する災害は場所ごとに違うので、名前がfor_で始まる属性（洪水・津波など）で絞り込みます。避難した人が滞在する施設はdesignated_shelterにあります。",
      en: "Use it over the hazard layers to show where to escape to. Each site is for certain disasters only, so filter by the attributes that start with for_ (floods, tsunamis and others). Facilities where people stay after evacuating are in designated_shelter.",
    },
    example: { latitude: 33.567, longitude: 133.543, zoom: 14 },
    legend: legend(["指定緊急避難場所", "Emergency evacuation sites"], "circle", [
      [EVACUATION_COLORS.site, "緊急避難場所", "Evacuation site"],
      [EVACUATION_COLORS.both, "指定避難所と同じ住所", "Same address as a shelter"],
    ]),
    draw: {
      layer: "emergency_evacuation_site",
      mark: "circle",
      color: [
        "case",
        ["==", ["get", "same_address_as_shelter"], true],
        EVACUATION_COLORS.both,
        EVACUATION_COLORS.site,
      ],
    },
  },
  designated_shelter: {
    table: "gsi.disaster.designated_shelters",
    tileset: "gsi_disaster",
    category: "hazard",
    title: {
      ja: "指定避難所",
      en: "Designated shelters",
    },
    summary: {
      ja: "災害で家に戻れない人が、しばらく滞在する施設です。受け入れる人が決まっている施設は、その対象も持ちます。",
      en: "Facilities where people who cannot return home after a disaster stay for a while. Those that accept only certain people have whom they accept.",
    },
    period: {
      ja: "市区町村が国土地理院に登録したデータです。登録の時点は市区町村ごとに違います。",
      en: "As registered by municipalities with the Geospatial Information Authority of Japan. The date differs by municipality.",
    },
    coverage: {
      ja: "登録して公開に同意した市区町村だけです。点の無い場所には、データの無い市区町村も含まれます。避難に使うときは、市区町村の最新の情報を確認してください。",
      en: "Only municipalities that registered their shelters and agreed to publish them. A place without points may be in a municipality without data. Before relying on a shelter, check the latest information from the municipality.",
    },
    usage: {
      ja: "避難生活を送る施設を見せるときに使います。危険が迫ったときに逃げる先はemergency_evacuation_siteにあります。",
      en: "Use it to show the facilities where people stay after evacuating. Places to escape to when a disaster is imminent are in emergency_evacuation_site.",
    },
    example: { latitude: 33.567, longitude: 133.543, zoom: 14 },
    legend: legend(["指定避難所", "Designated shelters"], "circle", [
      [EVACUATION_COLORS.shelter, "避難所", "Shelter"],
      [EVACUATION_COLORS.both, "緊急避難場所と同じ住所", "Same address as an evacuation site"],
    ]),
    draw: {
      layer: "designated_shelter",
      mark: "circle",
      color: [
        "case",
        ["==", ["get", "same_address_as_evacuation_site"], true],
        EVACUATION_COLORS.both,
        EVACUATION_COLORS.shelter,
      ],
    },
  },
  location_optimization: {
    table: "mlit.city_planning.location_optimization_areas",
    tileset: "mlit_city_planning",
    category: "land",
    title: {
      ja: "立地適正化計画",
      en: "Location optimization plans",
    },
    summary: {
      ja: "市区町村が住宅や、医療・商業などの施設を集める区域です。",
      en: "Areas where municipalities plan to gather homes, and services such as medical care and shops.",
    },
    period: {
      ja: "国土交通省の都市計画決定GISデータの時点です。時点は市区町村ごとに違います。",
      en: "As of MLIT's City Planning GIS Data. The date differs by municipality.",
    },
    coverage: {
      ja: "都市計画のGISデータを公表した市区町村だけです。色の無い場所には、データの無い市区町村も含まれます。境界はおおよその位置です。",
      en: "Only municipalities that publish GIS data of their city plans. A place without color may be in a municipality without data. Borders are approximate.",
    },
    usage: {
      ja: "市区町村のまちづくりの方針を見せるときに使います。建てられる建物の種類はzoningにあります。",
      en: "Use it to show the plans of municipalities for their towns. What can be built where is in zoning.",
    },
    areas: "city_code",
    example: { latitude: 36.559, longitude: 139.898, zoom: 12 },
    legend: legend(["立地適正化計画", "Location optimization plan"], "fill", [
      ["#7cb9e8", "居住誘導区域", "Residence promotion area"],
      ["#e8709a", "都市機能誘導区域", "Urban function promotion area"],
      ["#b0b0b0", "居住調整地域", "Residence adjustment area"],
    ]),
    draw: {
      layer: "location_optimization",
      mark: "fill",
      // type_code 31 residence promotion area, 32 urban function promotion area, 22 residence adjustment area.
      // The whole plan area (0) is left clear, with its outline from zoom 13
      color: [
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
    },
  },
  traffic_volume: {
    table: "mlit.road.traffic_census_sections",
    tileset: "mlit_road",
    category: "land",
    title: {
      ja: "道路の交通量",
      en: "Road traffic",
    },
    summary: {
      ja: "道路の24時間の交通量を線の太さ、混雑度を色で表します。",
      en: "Roads with their traffic in 24 hours as line width and congestion as color.",
    },
    period: {
      ja: "2021年度（令和3年度）の道路交通センサスです。",
      en: "The Road Traffic Census of fiscal year 2021.",
    },
    coverage: {
      ja: "全国の高速道路・国道・都道府県道などです。一般の市町村道は調査の対象に入っていません。約3割の区間は推定値です。",
      en: "Expressways, national roads, prefectural roads and others across Japan. General municipal roads are not surveyed. About 30% of the sections are estimates.",
    },
    usage: {
      ja: "車の多い道路を見せるときに使います。道路の線だけが要るときは、背景地図のroadを使います。",
      en: "Use it to show which roads are busy. For the lines of roads alone, use road of the base map.",
    },
    example: { latitude: 35.69, longitude: 139.7, zoom: 12 },
    legend: legend(
      ["道路の混雑度（線の太さは交通量）", "Road congestion (width: traffic volume)"],
      "line",
      [
        ["#4a7fb5", "1.0未満（混雑しない）", "Under 1.0 (not congested)"],
        [
          "#f5b041",
          "1.0〜1.25（ピーク時に混雑することがある）",
          "1.0–1.25 (may be congested at peak hours)",
        ],
        [
          "#e8503a",
          "1.25〜1.75（ピーク時を中心に混雑する）",
          "1.25–1.75 (congested around peak hours)",
        ],
        ["#8e1b1b", "1.75以上（慢性的に混雑する）", "1.75 or more (congested most of the day)"],
        ["#999999", "データなし", "No data"],
      ],
    ),
    draw: {
      layer: "traffic_volume",
      mark: "road",
      // Congestion degree (traffic volume / capacity), at the bounds MLIT explains it by
      color: [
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
      // Busier roads on top
      sort: ["coalesce", ["get", "volume_24h"], 0],
    },
  },
  medical_institution: {
    table: "nlftp.facility.medical_institutions",
    tileset: "nlftp_facility",
    category: "facility",
    title: {
      ja: "医療機関",
      en: "Medical institutions",
    },
    summary: {
      ja: "病院・診療所・歯科診療所の地点です。病床数も持ちます。",
      en: "Hospitals, clinics and dental clinics, with bed counts.",
    },
    period: {
      ja: "2020年のデータです。",
      en: "2020.",
    },
    coverage: {
      ja: "全国です。2020年より後の開院と閉院は入っていません。",
      en: "All of Japan. Openings and closings after 2020 are not included.",
    },
    usage: {
      ja: "病床数を使うときや、医療機関だけを見せるときに使います。店や施設をまとめて見せるときはpoiを使います。",
      en: "Use it for bed counts, or to show medical institutions alone. Use poi to show shops and facilities of every kind together.",
    },
    example: { latitude: 35.698, longitude: 139.413, zoom: 14 },
    legend: single("医療機関", "Medical institutions", "circle", "#e03131"),
    draw: {
      layer: "medical_institution",
      mark: "circle",
      color: ["literal", "#e03131"],
    },
  },
  school: {
    table: "nlftp.facility.schools",
    tileset: "nlftp_facility",
    category: "facility",
    title: {
      ja: "学校",
      en: "Schools",
    },
    summary: {
      ja: "小学校から大学までの学校と、幼稚園・認定こども園・専修学校などの地点です。",
      en: "Schools from elementary schools to universities, kindergartens, vocational schools and others.",
    },
    period: {
      ja: "2023年度のデータです。",
      en: "Fiscal year 2023.",
    },
    coverage: {
      ja: "全国です。2023年度より後の開校と閉校は入っていません。",
      en: "All of Japan. Openings and closings after fiscal year 2023 are not included.",
    },
    usage: {
      ja: "学校の種類を使うときや、学校だけを見せるときに使います。店や施設をまとめて見せるときはpoiを使います。",
      en: "Use it for the types of schools, or to show schools alone. Use poi to show shops and facilities of every kind together.",
    },
    example: { latitude: 35.698, longitude: 139.413, zoom: 14 },
    legend: single("学校", "Schools", "circle", "#7048e8"),
    draw: {
      layer: "school",
      mark: "circle",
      color: ["literal", "#7048e8"],
    },
  },
  public_facility: {
    table: "nlftp.facility.public_facilities",
    tileset: "nlftp_facility",
    category: "facility",
    title: {
      ja: "公共施設",
      en: "Public facilities",
    },
    summary: {
      ja: "市区町村の役所・支所と、公民館・集会施設の地点です。",
      en: "Municipal offices and branches, community centers and meeting facilities.",
    },
    period: {
      ja: "2022年のデータです。",
      en: "2022.",
    },
    coverage: {
      ja: "全国です。元のデータに載っていない施設があります。",
      en: "All of Japan. Some facilities are missing from the source.",
    },
    usage: {
      ja: "役所と公民館だけを見せるときに使います。店や施設をまとめて見せるときはpoiを使います。",
      en: "Use it to show municipal offices and community centers alone. Use poi to show shops and facilities of every kind together.",
    },
    example: { latitude: 35.698, longitude: 139.413, zoom: 14 },
    legend: single("公共施設", "Public facilities", "circle", "#1c7ed6"),
    draw: {
      layer: "public_facility",
      mark: "circle",
      color: ["literal", "#1c7ed6"],
    },
  },
  welfare: {
    table: "nlftp.facility.welfare_facilities",
    tileset: "nlftp_facility",
    category: "facility",
    title: {
      ja: "福祉施設",
      en: "Welfare facilities",
    },
    summary: {
      ja: "高齢者・児童・障害者などの福祉施設の地点です。",
      en: "Welfare facilities for the elderly, children, people with disabilities and others.",
    },
    period: {
      ja: "2023年度のデータです。一部の県は2021年度です。",
      en: "Fiscal year 2023, and 2021 for some prefectures.",
    },
    coverage: {
      ja: "商用利用と再配布ができる34都道府県だけです。埼玉県の川口市、愛知県の岡崎市と豊田市は入っていません。",
      en: "Only the 34 prefectures whose data can be used commercially and redistributed, without Kawaguchi in Saitama, and Okazaki and Toyota in Aichi.",
    },
    usage: {
      ja: "福祉施設の種類を使うときに使います。店や施設をまとめて見せるときはpoiを使います。",
      en: "Use it for the types of welfare facilities. Use poi to show shops and facilities of every kind together.",
    },
    example: { latitude: 35.698, longitude: 139.413, zoom: 14 },
    legend: single("福祉施設", "Welfare facilities", "circle", "#c2255c"),
    draw: {
      layer: "welfare",
      mark: "circle",
      color: ["literal", "#c2255c"],
    },
  },
  station_passengers: {
    table: "nlftp.railway.passengers_by_station_annual",
    tileset: "station_passengers",
    category: "facility",
    title: {
      ja: "駅の乗降客数",
      en: "Station passengers",
    },
    summary: {
      ja: "駅の1日あたりの乗降客数を、鉄道会社ごとの点の色と大きさで表します。",
      en: "Passengers getting on and off at stations per day, as the color and size of points, one for each railway company.",
    },
    period: {
      ja: "2024年度のデータです。",
      en: "Fiscal year 2024.",
    },
    coverage: {
      ja: "全国です。乗降客数を公表していない駅には点がありません。1つの点が複数の路線の合計のことがあり、含む路線は属性のnoteにあります。数え方は鉄道会社ごとに違います。",
      en: "All of Japan. Stations whose numbers are not public have no point. A point can be the total of several lines, which the attribute note names. Each company counts in its own way.",
    },
    usage: {
      ja: "駅のにぎわいを比べるときに使います。複数の会社が乗り入れる駅では、会社ごとに点が分かれます。",
      en: "Use it to compare how busy stations are. A station that several companies serve has a point for each.",
    },
    example: { latitude: 35.69, longitude: 139.7, zoom: 11 },
    legend: legend(["乗降客数（人/日）", "Passengers per day"], "circle", [
      ["#ffd166", "1,000人未満", "Under 1,000"],
      ["#f9a03f", "1,000〜1万人", "1,000–10,000"],
      ["#ef6c35", "1万〜5万人", "10,000–50,000"],
      ["#d7263d", "5万〜10万人", "50,000–100,000"],
      ["#9b1b5a", "10万〜50万人", "100,000–500,000"],
      ["#4a1042", "50万人以上", "500,000 or more"],
    ]),
    draw: {
      layer: "station_passengers",
      mark: "circle",
      color: [
        "step",
        ["get", "passengers"],
        "#ffd166",
        1000,
        "#f9a03f",
        10000,
        "#ef6c35",
        50000,
        "#d7263d",
        100000,
        "#9b1b5a",
        500000,
        "#4a1042",
      ],
      sort: ["get", "passengers"],
      scale: [
        "step",
        ["get", "passengers"],
        1,
        1000,
        1.2,
        10000,
        1.5,
        50000,
        1.9,
        100000,
        2.4,
        500000,
        3,
      ],
    },
  },
  bus_stop: {
    table: "nlftp.transit.bus_stops",
    tileset: "nlftp_transit",
    category: "facility",
    title: {
      ja: "バス停",
      en: "Bus stops",
    },
    summary: {
      ja: "路線バスとコミュニティバスの停留所の地点です。事業者と系統の名前も持ちます。",
      en: "Stops of route buses and community buses, with the operator and the names of the routes.",
    },
    period: {
      ja: "2022年度のデータです。",
      en: "Fiscal year 2022.",
    },
    coverage: {
      ja: "全国です。高速バス・デマンドバス・貸切バス・スクールバスは入っていません。2022年度より後の新設と廃止も入っていません。",
      en: "All of Japan, without express, on-demand, chartered and school buses. Stops opened or closed after fiscal year 2022 are not reflected.",
    },
    usage: {
      ja: "バス停の近さや、バスの通らない地域を見せるときに使います。走る道路はbus_routeにあります。運行の本数はデータにありません。",
      en: "Use it to show how near bus stops are, or areas without buses. The roads they run on are in bus_route. The data does not tell how often buses run.",
    },
    example: { latitude: 36.083, longitude: 140.111, zoom: 13 },
    legend: single("バス停", "Bus stops", "circle", "#0b7285"),
    draw: {
      layer: "bus_stop",
      mark: "circle",
      color: ["literal", "#0b7285"],
    },
  },
  bus_route: {
    table: "nlftp.transit.bus_routes",
    tileset: "nlftp_transit",
    category: "facility",
    title: {
      ja: "バス路線",
      en: "Bus routes",
    },
    summary: {
      ja: "路線バスとコミュニティバスが走る道路の線です。事業者の名前も持ちます。",
      en: "Lines of the roads that route buses and community buses run on, with the operator.",
    },
    period: {
      ja: "2022年度のデータです。",
      en: "Fiscal year 2022.",
    },
    coverage: {
      ja: "全国です。2022年度より後の新設と廃止は入っていません。系統の名前と運行の本数はデータにありません。",
      en: "All of Japan. Routes opened or closed after fiscal year 2022 are not reflected. The data has neither the names of the routes nor how often buses run.",
    },
    usage: {
      ja: "バスの走る道路を見せるときに使います。停留所と系統の名前はbus_stopにあります。",
      en: "Use it to show which roads buses run on. The stops and the names of the routes are in bus_stop.",
    },
    example: { latitude: 36.083, longitude: 140.111, zoom: 12 },
    legend: single("バス路線", "Bus routes", "line", "#1098ad"),
    draw: {
      layer: "bus_route",
      mark: "outline",
      color: ["literal", "#1098ad"],
    },
  },
  elementary_school_district: {
    table: "nlftp.education.elementary_school_districts",
    tileset: "nlftp_education",
    category: "boundary",
    title: {
      ja: "小学校区",
      en: "Elementary school districts",
    },
    summary: {
      ja: "公立小学校の通学区域の境界線です。学校名と学校コードを持ちます。",
      en: "Borders of the districts of public elementary schools, with school names and codes.",
    },
    period: {
      ja: "2023年度のデータです。",
      en: "Fiscal year 2023.",
    },
    coverage: {
      ja: "通学区域をオープンデータにした市区町村だけです。区域はおおよその範囲で、最新の指定と違うことがあります。",
      en: "Only municipalities that published their districts as open data. Districts are approximate and may differ from the latest designation.",
    },
    usage: {
      ja: "学区の境界を見せるときに使います。学校の地点はschoolにあります。",
      en: "Use it to show the borders of school districts. The points of schools are in school.",
    },
    example: { latitude: 35.646, longitude: 139.653, zoom: 13 },
    legend: single("小学校区", "Elementary school districts", "line", "#7048e8"),
    draw: {
      layer: "elementary_school_district",
      mark: "outline",
      color: ["literal", "#7048e8"],
    },
  },
  junior_high_school_district: {
    table: "nlftp.education.junior_high_school_districts",
    tileset: "nlftp_education",
    category: "boundary",
    title: {
      ja: "中学校区",
      en: "Junior high school districts",
    },
    summary: {
      ja: "公立中学校の通学区域の境界線です。学校名と学校コードを持ちます。",
      en: "Borders of the districts of public junior high schools, with school names and codes.",
    },
    period: {
      ja: "2023年度のデータです。",
      en: "Fiscal year 2023.",
    },
    coverage: {
      ja: "通学区域をオープンデータにした市区町村だけです。区域はおおよその範囲で、最新の指定と違うことがあります。",
      en: "Only municipalities that published their districts as open data. Districts are approximate and may differ from the latest designation.",
    },
    usage: {
      ja: "学区の境界を見せるときに使います。収録された市区町村は小学校区と違います。",
      en: "Use it to show the borders of school districts. The municipalities it covers differ from those of elementary school districts.",
    },
    example: { latitude: 35.646, longitude: 139.653, zoom: 12 },
    legend: single("中学校区", "Junior high school districts", "line", "#5c940d"),
    draw: {
      layer: "junior_high_school_district",
      mark: "outline",
      color: ["literal", "#5c940d"],
    },
  },
  did: {
    table: "nlftp.boundary.densely_inhabited_districts",
    tileset: "nlftp_boundary",
    category: "population",
    title: {
      ja: "人口集中地区",
      en: "Densely inhabited districts",
    },
    summary: {
      ja: "国勢調査の人口集中地区（DID）の範囲です。市街地の広がりを表します。",
      en: "Densely inhabited districts (DID) of the Census, which show the extent of urban areas.",
    },
    period: {
      ja: "2020年（令和2年）の国勢調査です。",
      en: "The 2020 Population Census.",
    },
    coverage: {
      ja: "全国です。人口集中地区の無い市区町村には色がありません。",
      en: "All of Japan. Municipalities without such a district have no color.",
    },
    usage: {
      ja: "広い範囲で市街地の形を見せるときに使います。人口の多さを見せるときはmesh_250mを使います。",
      en: "Use it to show the shape of urban areas over a wide area. To show how many people live where, use mesh_250m.",
    },
    example: { latitude: 35.75, longitude: 139.6, zoom: 9 },
    legend: single("人口集中地区", "Densely inhabited districts", "fill", "#f08c3a"),
    draw: {
      layer: "did",
      mark: "fill",
      color: ["literal", "#f08c3a"],
    },
  },
  future_population_mesh_250m: {
    table: "nlftp.population.future_population_by_mesh_250m",
    tileset: "nlftp_population",
    category: "population",
    title: {
      ja: "将来推計人口の増減（250mメッシュ）",
      en: "Future population change by 250 m mesh",
    },
    summary: {
      ja: "2025年から2050年までの人口の増減率を250mメッシュで塗り分けます。それぞれの年の人口と高齢化率も持ちます。",
      en: "Change of population from 2025 to 2050 by 250 m mesh, with the population and aging rate of each year.",
    },
    period: {
      ja: "2024年（令和6年）に国土交通省が公表した推計です。",
      en: "Projections published by MLIT in 2024.",
    },
    coverage: {
      ja: "全国です。人の住んでいないメッシュは塗りません。",
      en: "All of Japan. Meshes without residents have no color.",
    },
    usage: {
      ja: "これから人口が減る場所と増える場所を見せるときに使います。今の人口はmesh_250mにあります。",
      en: "Use it to show where the population will shrink or grow. The current population is in mesh_250m.",
    },
    example: { latitude: 35.65, longitude: 139.4, zoom: 11 },
    legend: legend(["人口の増減（2025→2050年）", "Population change (2025–2050)"], "fill", [
      ["#2166ac", "50%超の減少", "Over 50% decline"],
      ["#67a9cf", "30〜50%の減少", "30–50% decline"],
      ["#d1e5f0", "10〜30%の減少", "10–30% decline"],
      ["#f7f7f7", "10%までの減少", "Up to 10% decline"],
      ["#fddbc7", "0〜10%の増加", "0–10% growth"],
      ["#ef8a62", "10%以上の増加", "10% growth or more"],
    ]),
    draw: {
      layer: "future_population_mesh_250m",
      mark: "fill",
      // Change of population from 2025 to 2050 (%): decline in blue, growth in red, no change in white
      color: [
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
    },
  },
  mesh_100m: {
    table: "nlftp.landuse.land_use_by_mesh_100m",
    tileset: "nlftp_landuse",
    category: "land",
    title: {
      ja: "土地利用（100mメッシュ）",
      en: "Land use by 100 m mesh",
    },
    summary: {
      ja: "田・森林・建物・道路など、土地利用の種類を100mメッシュで塗り分けます。",
      en: "Land use such as rice fields, forests, buildings and roads by 100 m mesh.",
    },
    period: {
      ja: "2021年度（令和3年度）のデータです。",
      en: "Fiscal year 2021.",
    },
    coverage: {
      ja: "都市地域だけです。北海道と東北の北部は入っていません。",
      en: "Only urban areas, without Hokkaido and northern Tohoku.",
    },
    usage: {
      ja: "実際の土地の使われ方を見せるときに使います。都市計画で定めた用途はzoningにあります。",
      en: "Use it to show how land is actually used. The uses set by city planning are in zoning.",
    },
    example: { latitude: 36.08, longitude: 140.11, zoom: 12 },
    legend: legend(["土地利用", "Land use"], "fill", [
      ["#f6e58d", "田", "Rice fields"],
      ["#e5d36a", "その他の農用地", "Other farmland"],
      ["#4e9a4e", "森林", "Forest"],
      ["#c8b88a", "荒地", "Wasteland"],
      ["#d64545", "高層建物・密集した低層建物", "High-rise or dense low-rise buildings"],
      ["#f08080", "低層建物", "Low-rise buildings"],
      ["#9b59b6", "工場", "Factories"],
      ["#999999", "道路・鉄道", "Roads and railways"],
      ["#f5b041", "公共施設用地・空地", "Public facilities and vacant land"],
      ["#82e0aa", "公園・緑地", "Parks and green space"],
      ["#5dade2", "河川・湖沼・海", "Water"],
      ["#f9e79f", "海浜", "Beaches"],
      ["#a9dfbf", "ゴルフ場", "Golf courses"],
    ]),
    draw: {
      layer: "mesh_100m",
      mark: "fill",
      // Land use of the 100 m mesh (landuse_code), in the usual colors of land use maps
      color: [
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
    },
  },
} satisfies Record<string, Definition>;

export type Overlay = keyof typeof DEFINITIONS;
/** Every layer. Stacked from the bottom in the order listed in ?layers= */
export const LAYERS: Readonly<Record<Overlay, Definition>> = DEFINITIONS;
export const OVERLAYS = Object.keys(LAYERS) as Overlay[];

/** What the current tiles say about themselves: when each tileset was made, and the areas in each of its layers */
export type TilesetFacts = { date: string | null; areas: LayerAreas };
/** By layer and by attribute, the codes in the tiles (up to 100) and how many there are */
export type LayerAreas = ReadonlyMap<
  string,
  ReadonlyMap<string, { values: readonly string[]; count: number }>
>;

/** The description of each layer for /v1/layers.json, with the facts of the tilesets the map draws now */
export const layerList = (facts: ReadonlyMap<string, TilesetFacts>) =>
  OVERLAYS.map((name) => {
    const { table, tileset, draw, areas, ...words } = LAYERS[name];
    const { zooms, source } = TILESETS[tileset];
    const sourceLayer = draw?.layer ?? name;
    const fact = facts.get(tileset);
    const area = areas && fact?.areas.get(sourceLayer)?.get(areas);
    return {
      table,
      name,
      category: words.category,
      title: words.title,
      summary: words.summary,
      period: words.period,
      coverage: words.coverage,
      usage: words.usage,
      // The prefectures by code. Of municipalities only the number: the tiles list up to 100 codes
      prefecture_codes: area && areas === "prefecture_code" ? [...area.values].sort() : null,
      cities: area && areas === "city_code" ? area.count : null,
      source,
      tileset,
      source_layer: sourceLayer,
      minzoom: draw?.minzoom ?? zooms[0],
      maxzoom: zooms[1],
      tiles_date: fact?.date ?? null,
      example: words.example,
      legend: words.legend,
    };
  });
