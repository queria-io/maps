// What the colors of the overlays mean, for a legend a client draws. Colors are those of style.ts (a test compares them)
import type { Overlay } from "./style";

type Words = { ja: string; en: string };
/** A legend: the title, how the layer is drawn, and its colors. A layer of one color has only the title's color */
export type Legend = {
  title: Words;
  mark: "fill" | "line" | "circle";
  items: readonly { label: Words; color: string }[];
};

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

/** The poi layer has an icon per group, which needs no legend */
export const LEGENDS: Record<Exclude<Overlay, "poi">, Legend> = {
  zoning: legend(["用途地域", "Zoning"], "fill", [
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
  land_price: legend(["地価（円/㎡）", "Land price (JPY/m²)"], "circle", [
    ["#2c7bb6", "3万未満", "Under 30,000"],
    ["#abd9e9", "3万〜10万", "30,000–100,000"],
    ["#ffffbf", "10万〜30万", "100,000–300,000"],
    ["#fdae61", "30万〜100万", "300,000–1 million"],
    ["#d7191c", "100万以上", "1 million or more"],
    ["#999999", "価格なし", "No price"],
  ]),
  mesh_250m: legend(["人口（250mメッシュ）", "Population (250 m mesh)"], "fill", [
    ["#ffffb2", "1〜99人", "1–99"],
    ["#fed976", "100〜499人", "100–499"],
    ["#feb24c", "500〜999人", "500–999"],
    ["#fd8d3c", "1,000〜1,999人", "1,000–1,999"],
    ["#f03b20", "2,000〜3,999人", "2,000–3,999"],
    ["#bd0026", "4,000人以上", "4,000 or more"],
  ]),
  flood: depth("洪水の浸水深", "Flood depth"),
  tsunami_inundation: depth("津波の浸水深", "Tsunami depth"),
  storm_surge_inundation: depth("高潮の浸水深", "Storm surge depth"),
  pluvial_flood_inundation: depth("内水の浸水深", "Pluvial flood depth"),
  landslide_hazard_area: legend(["土砂災害", "Landslide hazard"], "fill", [
    ["#e8503a", "特別警戒区域", "Special warning area"],
    ["#f5d33f", "警戒区域", "Warning area"],
  ]),
  large_fill_area: legend(["大規模盛土造成地", "Large fill areas"], "fill", [
    ["#8c6d31", "谷埋め型", "Valley fill"],
    ["#bd9e39", "腹付け型", "Side-hill fill"],
    ["#a0a0a0", "区分なし", "Not classified"],
  ]),
  location_optimization: legend(["立地適正化計画", "Location optimization plan"], "fill", [
    ["#7cb9e8", "居住誘導区域", "Residence promotion area"],
    ["#e8709a", "都市機能誘導区域", "Urban function promotion area"],
    ["#b0b0b0", "居住調整地域", "Residence adjustment area"],
  ]),
  traffic_volume: legend(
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
  medical_institution: single("医療機関", "Medical institutions", "circle", "#e03131"),
  school: single("学校", "Schools", "circle", "#7048e8"),
  public_facility: single("公共施設", "Public facilities", "circle", "#1c7ed6"),
  welfare: single("福祉施設", "Welfare facilities", "circle", "#c2255c"),
  elementary_school_district: single("小学校区", "Elementary school districts", "line", "#7048e8"),
  junior_high_school_district: single(
    "中学校区",
    "Junior high school districts",
    "line",
    "#5c940d",
  ),
  did: single("人口集中地区", "Densely inhabited districts", "fill", "#f08c3a"),
  future_population_mesh_250m: legend(
    ["人口の増減（2025→2050年）", "Population change (2025–2050)"],
    "fill",
    [
      ["#2166ac", "50%超の減少", "Over 50% decline"],
      ["#67a9cf", "30〜50%の減少", "30–50% decline"],
      ["#d1e5f0", "10〜30%の減少", "10–30% decline"],
      ["#f7f7f7", "10%までの減少", "Up to 10% decline"],
      ["#fddbc7", "0〜10%の増加", "0–10% growth"],
      ["#ef8a62", "10%以上の増加", "10% growth or more"],
    ],
  ),
  mesh_100m: legend(["土地利用", "Land use"], "fill", [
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
};
