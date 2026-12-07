// 地図のスタイル。タイルの URL はデータセットの main のタイルセット (sha256 入り) を指すので、
// タイルセットを作り直せばデプロイなしで新しいタイルを指す
import { layers, namedFlavor } from "@protomaps/basemaps";
import type {
  ExpressionSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from "@maplibre/maplibre-gl-style-spec";

import type { Tileset } from "./dataset";

export const THEMES = ["light", "dark", "photo"] as const;
export type Theme = (typeof THEMES)[number];

const ORIGIN = "https://maps.queria.io";
/** basemap を切り出した最大ズーム。これより先は MapLibre が拡大して描く */
const BASEMAP_MAXZOOM = 14;
/** 境界のレイヤーごとのズームの範囲。タイル全体の最大ズームより手前で止まるレイヤーは、ここで止めないと形が消える */
const BOUNDARY_ZOOMS = {
  prefecture: [0, 10],
  city: [4, 12],
  small_area: [10, 13],
} as const;
/** 都道府県・市区町村のコードから範囲 [西, 南, 東, 北] の索引。地図を寄せるのに使う */
const BOUNDARY_BBOX_URL = "https://assets.queria.io/boundaries/boundaries-20261103.bbox.json";

const link = (href: string, text: string): string =>
  `<a href="${href}" target="_blank" rel="noreferrer">${text}</a>`;
const OSM = link("https://www.openstreetmap.org/copyright", "© OpenStreetMap contributors (ODbL)");
const BOUNDARIES = `境界: ${link("https://nlftp.mlit.go.jp/ksj/", "国土数値情報（国土交通省）")}、${link("https://www.e-stat.go.jp/gis", "e-Stat（総務省統計局）")}`;
const PHOTO = link(
  "https://maps.gsi.go.jp/development/ichiran.html",
  "地理院タイル（シームレス空中写真）",
);

const tiles = (name: string, tileset: Tileset): string[] => [
  `${ORIGIN}/v1/tiles/${name}/${tileset.sha256}/{z}/{x}/{y}.mvt`,
];

const ZONING = link(
  "https://www.mlit.go.jp/toshi/tosiko/toshi_tosiko_tk_000087.html",
  "都市計画決定GISデータ（国土交通省）",
);
const LAND_PRICE = link("https://www.reinfolib.mlit.go.jp/", "不動産情報ライブラリ（国土交通省）");
const POI = link("https://queria.io/datasets/queria/places", "Queria Places");
const MESH = link("https://www.e-stat.go.jp/gis", "令和2年国勢調査（総務省統計局）");
const FLOOD = link(
  "https://disaportal.gsi.go.jp/hazardmap/copyright/opendata.html",
  "ハザードマップポータルサイト（洪水浸水想定区域）",
);

/** 背景地図に重ねる公的データ。?layers= に並べた順に下から重ねる */
export const OVERLAYS = ["zoning", "land_price", "mesh_250m", "poi", "flood"] as const;
export type Overlay = (typeof OVERLAYS)[number];

/** layers の値 (カンマ区切り) を読む。知らない名前があれば理由を返す */
export const parseOverlays = (value: string | null): Overlay[] | string => {
  const names = (value ?? "").split(",").filter((n) => n !== "");
  const unknown = names.find((n) => !(OVERLAYS as readonly string[]).includes(n));
  if (unknown !== undefined)
    return `layers は ${OVERLAYS.join("・")} から選ぶ（${unknown} は無い）`;
  return [...new Set(names as Overlay[])];
};

/** 用途地域の色。type は用途地域のコード (1〜13)。色は都市計画図でよく使う塗り分けに寄せた */
const ZONING_COLOR: ExpressionSpecification = [
  "match",
  ["get", "type"],
  1,
  "#00a77a", // 第1種低層住居専用地域
  2,
  "#5cc59a", // 第2種低層住居専用地域
  3,
  "#8fd14f", // 第1種中高層住居専用地域
  4,
  "#c8e06a", // 第2種中高層住居専用地域
  5,
  "#f2e15c", // 第1種住居地域
  6,
  "#f7c95a", // 第2種住居地域
  7,
  "#f5a85a", // 準住居地域
  8,
  "#b5d39a", // 田園住居地域
  9,
  "#f59db4", // 近隣商業地域
  10,
  "#e8507a", // 商業地域
  11,
  "#b89ad8", // 準工業地域
  12,
  "#8ec3e6", // 工業地域
  13,
  "#4a8fd6", // 工業専用地域
  "#cccccc",
];

const vectorSource = (
  name: string,
  tileset: Tileset,
  minzoom: number,
  maxzoom: number,
  attribution: string,
): SourceSpecification => ({
  type: "vector",
  tiles: tiles(name, tileset),
  minzoom,
  maxzoom,
  attribution,
});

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

/** The poi layers: a dot colored by group, and the name from zoom 16. `groups` shows only those groups */
const poiLayers = (id: string, groups: readonly PoiGroup[]): LayerSpecification[] => {
  const filter: ExpressionSpecification | undefined =
    groups.length > 0 ? ["in", ["get", "group"], ["literal", [...groups]]] : undefined;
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
    g.other,
  ];
  const common = { source: id, "source-layer": "poi", ...(filter ? { filter } : {}) };
  return [
    {
      id,
      type: "circle",
      ...common,
      paint: {
        "circle-color": color,
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 16, 6],
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 16, 1.5],
      },
    },
    {
      id: `${id}-label`,
      type: "symbol",
      ...common,
      minzoom: 16,
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
        "text-offset": [0, 0.9],
        "text-anchor": "top",
        "text-optional": true,
      },
      paint: { "text-color": color, "text-halo-color": "#ffffff", "text-halo-width": 1.2 },
    },
  ];
};

/** 重ねるレイヤーのソースとレイヤー。タイルセットが無ければ投げる */
const overlay = (
  name: Overlay,
  tilesets: ReadonlyMap<string, Tileset>,
  poiGroups: readonly PoiGroup[],
): { sources: Record<string, SourceSpecification>; layers: LayerSpecification[] } => {
  const id = `queria-${name}`;
  if (name === "flood") {
    // 浸水は国土地理院のサーバーから直接読む (ハザードマップポータルサイトのタイルは出典の明示で使える)
    const source: SourceSpecification = {
      type: "raster",
      tiles: [
        "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png",
      ],
      tileSize: 256,
      minzoom: 2,
      maxzoom: 17,
      attribution: FLOOD,
    };
    return {
      sources: { [id]: source },
      layers: [{ id, type: "raster", source: id, paint: { "raster-opacity": 0.7 } }],
    };
  }
  const tileset = tilesets.get(name);
  if (!tileset) throw new Error(`${name} is missing`);
  if (name === "poi") {
    return {
      sources: { [id]: vectorSource(name, tileset, 10, 14, POI) },
      layers: poiLayers(id, poiGroups),
    };
  }
  if (name === "zoning") {
    return {
      sources: { [id]: vectorSource(name, tileset, 8, 14, ZONING) },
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
      sources: { [id]: vectorSource(name, tileset, 8, 14, LAND_PRICE) },
      layers: [
        {
          id,
          type: "circle",
          source: id,
          "source-layer": name,
          paint: {
            // 円/㎡。桁ごとに色を変える
            // 価格の無い地点 (current_price が NULL) は灰色。step に null を渡すと既定の黒になる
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
    sources: { [id]: vectorSource(name, tileset, 9, 13, MESH) },
    layers: [
      {
        id,
        type: "fill",
        source: id,
        "source-layer": name,
        paint: {
          // 人口 (人)。人のいないメッシュ (店舗だけ) は塗らない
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

/** 航空写真は国土地理院のサーバーから直接読む (地理院タイルは読み込んで表示するだけなら出典の明示で使える) */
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
 * テーマのスタイル。overlays は文字の下・道路や建物の上に重ねる。
 * basemap・boundaries・重ねるレイヤーのタイルセットが無ければ投げる
 */
export const mapStyle = (
  theme: Theme,
  tilesets: ReadonlyMap<string, Tileset>,
  overlays: readonly Overlay[] = [],
  poiGroups: readonly PoiGroup[] = [],
): StyleSpecification => {
  const basemap = tilesets.get("basemap");
  const boundaries = tilesets.get("boundaries");
  if (!basemap || !boundaries) throw new Error("basemap or boundaries is missing");
  const flavor = theme === "photo" ? "dark" : theme;
  const extra = overlays.map((name) => overlay(name, tilesets, poiGroups));
  // With the poi layer, the basemap's own points of interest (from OpenStreetMap) would show the same places twice
  const base: LayerSpecification[] = layers("protomaps", namedFlavor(flavor), {
    lang: "ja",
    labelsOnly: theme === "photo",
  }).filter(
    (l) => !(overlays.includes("poi") && "source-layer" in l && l["source-layer"] === "pois"),
  );
  return {
    version: 8,
    glyphs: `${ORIGIN}/v1/fonts/{fontstack}/{range}.pbf`,
    sprite: `${ORIGIN}/v1/sprites/${flavor}`,
    metadata: { "queria:bbox": BOUNDARY_BBOX_URL },
    sources: {
      protomaps: {
        type: "vector",
        tiles: tiles("basemap", basemap),
        maxzoom: BASEMAP_MAXZOOM,
        attribution: OSM,
      },
      ...(theme === "photo" ? { photo: photoSource } : {}),
      ...Object.fromEntries(
        Object.entries(BOUNDARY_ZOOMS).map(([area, [minzoom, maxzoom]]) => [
          `queria-${area}`,
          {
            type: "vector",
            tiles: tiles("boundaries", boundaries),
            minzoom,
            maxzoom,
            attribution: BOUNDARIES,
          },
        ]),
      ),
      ...Object.fromEntries(extra.flatMap((o) => Object.entries(o.sources))),
    },
    layers: [
      ...(theme === "photo" ? [photoLayer] : []),
      ...base.filter((l) => l.type !== "symbol"),
      ...extra.flatMap((o) => o.layers),
      ...base.filter((l) => l.type === "symbol"),
    ],
  };
};
