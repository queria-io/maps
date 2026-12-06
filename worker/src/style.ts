// 地図のスタイル。タイルの URL はデータセットの main のタイルセット (sha256 入り) を指すので、
// タイルセットを作り直せばデプロイなしで新しいタイルを指す
import { layers, namedFlavor } from "@protomaps/basemaps";
import type {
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

/** 航空写真は国土地理院のサーバーから直接読む (地理院タイルは読み込んで表示するだけなら出典の明示で使える) */
const photoSource: SourceSpecification = {
  type: "raster",
  tiles: ["https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg"],
  tileSize: 256,
  minzoom: 2,
  maxzoom: 18,
  attribution: PHOTO,
};

/** テーマのスタイル。basemap か boundaries がタイルセットに無ければ投げる */
export const mapStyle = (
  theme: Theme,
  tilesets: ReadonlyMap<string, Tileset>,
): StyleSpecification => {
  const basemap = tilesets.get("basemap");
  const boundaries = tilesets.get("boundaries");
  if (!basemap || !boundaries) throw new Error("basemap or boundaries is missing");
  const flavor = theme === "photo" ? "dark" : theme;
  const vector: LayerSpecification[] = layers("protomaps", namedFlavor(flavor), {
    lang: "ja",
    labelsOnly: theme === "photo",
  });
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
    },
    layers:
      theme === "photo" ? [{ id: "photo", type: "raster", source: "photo" }, ...vector] : vector,
  };
};
