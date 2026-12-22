// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { profileCard, type AreaProfile, type PointProfile } from "./profile.js";

const value = <T>(v: T | null, covered: boolean | null = true) => ({ value: v, covered, as_of: "2025", source: "x" });

const point: PointProfile = {
  point: { latitude: 35.6735, longitude: 139.7505 },
  use_district: value({ use_district: "商業地域", floor_area_ratio: 500, building_coverage_ratio: 80 }),
  inundation: {
    flood: value({ depth_label: "0.5m未満" }),
    pluvial_flood: value(null, false),
    storm_surge: value(null),
    tsunami: value(null, null),
  },
  landslide: value([]),
  liquefaction: value({ liquefaction_note: "やや液状化しやすい" }),
  elevation: value({ elevation_m: 9.26 }),
  source: { attribution: "出典：国土数値情報" },
};

const area: AreaProfile = {
  area: { code: "13101005001", level: "small_area", name: "千代田区霞が関一丁目", prefecture_code: "13", parent_code: "13101" },
  indicators: {
    census_population: { ...value(1200), percentile: { national: 88, prefecture: 50, city: 40 } },
    census_households: value(600),
    commercial_price_median: { ...value(12580000), percentile: { national: 30, prefecture: 1, city: 1 } },
    nearest_station_name: value("霞ヶ関"),
    nearest_station_distance_m: value(89),
  },
  source: { attribution: "出典：国勢調査" },
};

const city: AreaProfile = {
  area: { code: "13101", level: "ward", name: "千代田区", prefecture_code: "13", parent_code: "13100" },
  indicators: { daytime_population: value(903780), daytime_population_ratio: value(1355.4) },
  source: { attribution: "出典：国勢調査" },
};

describe("profileCard", () => {
  it("shows the area's numbers with their rank, then the point's zoning and hazards", () => {
    const text = profileCard({ point, area, city }, { ja: true }).textContent ?? "";
    expect(text).toContain("千代田区霞が関一丁目");
    expect(text).toContain("1,200 人（全国で上位 12%）");
    expect(text).toContain("（全国で下位 30%）");
    expect(text).toContain("霞ヶ関 89 m");
    expect(text).toContain("昼間人口（千代田区）903,780 人（夜間の 1,355%）");
    expect(text).toContain("商業地域（容積率 500%・建ぺい率 80%）");
    expect(text).toContain("0.5m未満");
    expect(text).toContain("9.3 m");
    expect(text).toContain("出典：国勢調査");
  });

  it("tells outside an area, no data and unknown apart", () => {
    const rows = [...profileCard({ point, area: null, city: null }, { ja: true }).querySelectorAll("tr")].map((tr) => tr.textContent);
    expect(rows).toContain("内水データなし");
    expect(rows).toContain("高潮区域外");
    expect(rows).toContain("津波判定できない");
    expect(rows).toContain("土砂災害区域外");
  });

  it("says when it is loading or could not be read", () => {
    expect(profileCard(null, { ja: true }).textContent).toBe("読み込み中…");
    expect(profileCard(null, { ja: false, failed: true }).textContent).toBe("Could not be read");
  });
});
