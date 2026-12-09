// A click on the ground opens what Queria knows of that point (profile.queria.io /v1/points: zoning, inundation,
// landslide, liquefaction, elevation) and of the small area it is in (/v1/areas: population, households, ageing,
// nearest station, land prices) with its municipality's daytime population, on one card
import type { MapMouseEvent } from "maplibre-gl";
import { addAreaLayers, featuresAtPixel, PLACE_LAYERS } from "./features.js";
import type { Map } from "./map.js";
import { InfoWindow } from "./marker.js";
import { el, isJapanese, PoiPanel } from "./poi.js";
import { lngLat, type Position } from "./position.js";

export const PROFILE_ORIGIN = "https://profile.queria.io";

type Percentile = { national: number | null; prefecture: number | null; city: number | null };
/** A value of profile, with what it covers and where it comes from */
export type ProfileValue<T> = { value: T | null; covered?: boolean | null; as_of: string | null; source: string; percentile?: Percentile };
type Depth = { depth_label: string };

export type PointProfile = {
  point: { lng: number; lat: number };
  use_district: ProfileValue<{ use_district: string; floor_area_ratio: number | null; building_coverage_ratio: number | null }>;
  inundation: Record<"flood" | "pluvial_flood" | "storm_surge" | "tsunami", ProfileValue<Depth>>;
  landslide: ProfileValue<Record<string, unknown>[]>;
  liquefaction: ProfileValue<{ liquefaction_note: string }>;
  elevation: ProfileValue<{ elevation_m: number }>;
  source: { attribution: string[] };
};

export type AreaProfile = {
  area: { code: string; level: string; name: string; prefecture_code: string; parent_code: string | null };
  indicators: Record<string, ProfileValue<number | string>>;
  source: { attribution: string[] };
};

/**
 * What the card shows: the point, the small area it is in and its municipality, when their codes are known and
 * profile has them. The municipality gives the daytime population, which census tables have only by municipality
 */
export type Profile = { point: PointProfile; area: AreaProfile | null; city: AreaProfile | null };

export type ProfileOptions = {
  /** Where the card opens: "panel" (default, on the left of the map, a sheet from the bottom on a narrow map) or "popup" (at the point) */
  card?: "popup" | "panel";
  /** Called with what was read, after the card shows it */
  onClick?: (profile: Profile) => void;
  /** Called when profile cannot be read. The card then says so. */
  onError?: (error: unknown) => void;
};

const read = async <T>(url: URL, key?: string): Promise<T> => {
  if (key) url.searchParams.set("key", key);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url.pathname}: ${res.status}`);
  return res.json() as Promise<T>;
};

/** What profile knows of a point, and of the small area and municipality of the codes when they are given */
export const readProfile = async (position: Position, { area: code = null, city: cityCode = null }: { area?: string | null; city?: string | null } = {}, key?: string): Promise<Profile> => {
  const [lng, lat] = lngLat(position);
  const pointUrl = new URL(`${PROFILE_ORIGIN}/v1/points`);
  pointUrl.searchParams.set("lng", String(lng));
  pointUrl.searchParams.set("lat", String(lat));
  // An area profile does not have (a new or merged small area) is left out rather than failing the card
  const areaOf = (c: string | null) => (c ? read<AreaProfile>(new URL(`${PROFILE_ORIGIN}/v1/areas/${c}`), key).catch(() => null) : Promise.resolve(null));
  const [point, area, city] = await Promise.all([read<PointProfile>(pointUrl, key), areaOf(code), areaOf(cityCode)]);
  return { point, area, city };
};

const WORDS = {
  ja: {
    point: "この地点", zoning: "用途地域", far: "容積率", bcr: "建ぺい率", flood: "洪水", pluvial_flood: "内水",
    storm_surge: "高潮", tsunami: "津波", landslide: "土砂災害", liquefaction: "液状化", elevation: "標高",
    population: "人口", households: "世帯", aged: "65 歳以上", station: "最寄り駅", daytime: (city: string) => `昼間人口（${city}）`, dayRatio: (r: string) => `夜間の ${r}%`, residential: "住宅地の地価",
    commercial: "商業地の地価", none: "区域外", noZoning: "指定なし", noData: "データなし", unknown: "判定できない",
    inside: "区域内", top: (p: number) => `全国で上位 ${p}%`, bottom: (p: number) => `全国で下位 ${p}%`, loading: "読み込み中…", failed: "読み込めませんでした", source: "出典",
  },
  en: {
    point: "This point", zoning: "Zoning", far: "FAR", bcr: "BCR", flood: "River flood", pluvial_flood: "Pluvial flood",
    storm_surge: "Storm surge", tsunami: "Tsunami", landslide: "Landslide", liquefaction: "Liquefaction", elevation: "Elevation",
    population: "Population", households: "Households", aged: "Aged 65+", station: "Nearest station", daytime: (city: string) => `Daytime population (${city})`, dayRatio: (r: string) => `${r}% of residents`, residential: "Residential land price",
    commercial: "Commercial land price", none: "Outside", noZoning: "None", noData: "No data", unknown: "Unknown",
    inside: "Inside", top: (p: number) => `top ${p}% in Japan`, bottom: (p: number) => `bottom ${p}% in Japan`, loading: "Loading…", failed: "Could not be read", source: "Source",
  },
} as const;  // fmt: skip
type Words = (typeof WORDS)[keyof typeof WORDS];

const number = (n: number, digits = 0): string => n.toLocaleString(undefined, { maximumFractionDigits: digits });

/**
 * A hazard: its label inside an area, "outside" when the data covers the point, "no data" when it does not, and
 * "unknown" when profile cannot tell (rivers whose areas were published without the extent they cover)
 */
const hazard = (v: ProfileValue<unknown>, label: string | null, w: Words): string =>
  label ?? (v.covered === null ? w.unknown : v.covered ? w.none : w.noData);

const pointRows = (p: PointProfile, w: Words): [string, string][] => {
  const zone = p.use_district.value;
  const ratios = zone && zone.floor_area_ratio !== null ? `（${w.far} ${zone.floor_area_ratio}%・${w.bcr} ${zone.building_coverage_ratio ?? "-"}%）` : "";
  const slides = p.landslide.value ?? [];
  const slideNames = slides.map((s) => (typeof s.zone_name === "string" ? s.zone_name : w.inside));
  return [
    [w.zoning, zone ? `${zone.use_district}${ratios}` : p.use_district.covered ? w.noZoning : w.noData],
    ...(["flood", "pluvial_flood", "storm_surge", "tsunami"] as const).map((k): [string, string] => [w[k], hazard(p.inundation[k], p.inundation[k].value?.depth_label ?? null, w)]),
    [w.landslide, hazard(p.landslide, slides.length > 0 ? [...new Set(slideNames)].join("・") : null, w)],
    [w.liquefaction, hazard(p.liquefaction, p.liquefaction.value?.liquefaction_note ?? null, w)],
    [w.elevation, p.elevation.value ? `${number(p.elevation.value.elevation_m, 1)} m` : w.noData],
  ];
};

/** The rank in Japan, for the values profile ranks: "top x%" in the upper half, "bottom x%" in the lower */
const rank = (v: ProfileValue<number | string> | undefined, w: Words): string => {
  const p = v?.percentile?.national;
  if (typeof p !== "number" || typeof v?.value !== "number" || v.value <= 0) return "";
  return `（${p >= 50 ? w.top(Math.max(1, Math.round(100 - p))) : w.bottom(Math.max(1, Math.round(p)))}）`;
};

/** The municipality's daytime population and its ratio to the residents */
const daytimeRow = (c: AreaProfile, w: Words): [string, string][] => {
  const day = c.indicators.daytime_population?.value;
  const ratio = c.indicators.daytime_population_ratio?.value;
  if (typeof day !== "number") return [];
  const unit = isJa(w) ? " 人" : "";
  return [[w.daytime(c.area.name), `${number(day)}${unit}${typeof ratio === "number" ? `（${w.dayRatio(number(ratio))}）` : ""}`]];
};

const areaRows = (a: AreaProfile, w: Words): [string, string][] => {
  const v = (key: string) => a.indicators[key];
  const num = (key: string, unit: string, digits = 0): string | null => {
    const value = v(key)?.value;
    return typeof value === "number" ? `${number(value, digits)} ${unit}${rank(v(key), w)}` : null;
  };
  const station = v("nearest_station_name")?.value;
  const distance = v("nearest_station_distance_m")?.value;
  const rows: [string, string | null][] = [
    [w.population, num("census_population", isJa(w) ? "人" : "")],
    [w.households, num("census_households", isJa(w) ? "世帯" : "")],
    [w.aged, num("census_aged_65_over_rate", "%", 1)],
    [w.station, typeof station === "string" ? `${station}${typeof distance === "number" ? ` ${number(distance)} m` : ""}` : null],
    [w.residential, num("residential_price_median", isJa(w) ? "円/㎡" : "JPY/m²")],
    [w.commercial, num("commercial_price_median", isJa(w) ? "円/㎡" : "JPY/m²")],
  ];
  return rows.filter((r): r is [string, string] => r[1] !== null);
};

const isJa = (w: Words): boolean => w === WORDS.ja;

const table = (rows: [string, string][]): HTMLElement => {
  const t = el("table", "border-collapse:collapse;width:100%;margin-top:2px");
  t.append(...rows.map(([k, v]) => {
    const tr = el("tr", "");
    tr.append(el("th", "text-align:left;font-weight:400;color:#666;padding:1px 10px 1px 0;white-space:nowrap;vertical-align:top", k), el("td", "padding:1px 0", v));
    return tr;
  }));
  return t;
};

/** The card of a point and its area: a heading and a table for each, with the sources at the bottom */
export const profileCard = (profile: Profile | null, { failed = false, ja = isJapanese() }: { failed?: boolean; ja?: boolean } = {}): HTMLElement => {
  const w = ja ? WORDS.ja : WORDS.en;
  const card = el("div", "font:13px/1.5 sans-serif;color:#222;min-width:220px");
  if (!profile) {
    card.append(el("div", "color:#666", failed ? w.failed : w.loading));
    return card;
  }
  const head = (text: string) => el("div", "font-weight:600;font-size:14px;margin-top:6px", text);
  const day = profile.city ? daytimeRow(profile.city, w) : [];
  if (profile.area) card.append(head(profile.area.area.name), table([...areaRows(profile.area, w), ...day]));
  else if (day.length > 0) card.append(head(profile.city?.area.name ?? ""), table(day));
  card.append(head(w.point), table(pointRows(profile.point, w)));
  const sources = [...new Set([...profile.point.source.attribution, ...(profile.area?.source.attribution ?? []), ...(profile.city?.source.attribution ?? [])])];
  const foot = el("details", "margin-top:6px;color:#888;font-size:11px");
  foot.append(el("summary", "cursor:pointer", w.source), ...sources.map((s) => el("div", "", s)));
  card.append(foot);
  return card;
};

/** Open the profile card where the ground (not a place) is clicked */
export const watchProfile = (map: Map, { card = "panel", onClick, onError }: ProfileOptions = {}): void => {
  const m = map.maplibre;
  m.once("load", () => addAreaLayers(m));
  const panel = card === "panel" ? new PoiPanel(m.getContainer()) : null;
  let last = 0;
  m.on("click", (e: MapMouseEvent) => {
    // A click on a place opens its own card
    const placeLayers = PLACE_LAYERS.filter((id) => m.getLayer(id));
    if (placeLayers.length > 0 && m.queryRenderedFeatures(e.point, { layers: placeLayers }).length > 0) return;
    const { areas } = featuresAtPixel(m, e.point);
    const click = ++last;
    const at: [number, number] = [e.lngLat.lng, e.lngLat.lat];
    const popup = panel ? null : new InfoWindow({ content: profileCard(null), position: at, offset: 8 }).open(map);
    panel?.open(profileCard(null));
    const show = (content: HTMLElement) => (panel ? panel.open(content) : popup?.setContent(content));
    readProfile(at, { area: areas.small_area ?? null, city: areas.city ?? null }, map.key).then(
      (profile) => {
        if (click !== last) return;
        show(profileCard(profile));
        onClick?.(profile);
      },
      (error: unknown) => {
        if (click === last) show(profileCard(null, { failed: true }));
        if (onError) onError(error);
        else console.warn("profile: the point could not be read", error);
      },
    );
  });
};
