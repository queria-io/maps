import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { describe, expect, it } from "vitest";

import { mapStyle, OVERLAYS, THEMES } from "../src/style";

const NAMES = [
  "basemap",
  "boundaries",
  "landmark",
  "building",
  "parcel",
  "zoning",
  "land_price",
  "mesh_250m",
  "poi",
  "nlftp_hazard",
  "mlit_city_planning",
  "nlftp_facility",
  "nlftp_education",
  "nlftp_boundary",
  "nlftp_population",
  "nlftp_landuse",
];
const tilesets = new Map(NAMES.map((name) => [name, { name, sha256: "a".repeat(64) }]));
const withoutLandmark = new Map(
  [...tilesets].filter(([name]) => !["landmark", "building", "parcel"].includes(name)),
);

/** The basemap's layers as Protomaps makes them */
const BASEMAP = layers("protomaps", namedFlavor("light"), { lang: "ja" });
const poiFilter = (list: readonly { id: string; filter?: unknown }[]) =>
  list.find((l) => l.id === "pois")?.filter;

describe("Styles", () => {
  it("draws the buildings with their ID from zoom 14, and the basemap's own below", () => {
    const style = mapStyle("light", tilesets);
    const ids = style.layers.map((l) => l.id);
    expect(style.sources["queria-building"]).toMatchObject({
      type: "vector",
      minzoom: 14,
      maxzoom: 16,
    });
    expect(style.layers.find((l) => l.id === "buildings")).toMatchObject({ maxzoom: 14 });
    expect(style.layers.find((l) => l.id === "queria-building")).toMatchObject({
      minzoom: 14,
      "source-layer": "building",
    });
    expect(ids.indexOf("queria-building")).toBe(ids.indexOf("buildings") + 1);
  });

  it("overscales zoom 14 parcel tiles for display from zoom 16, dashed where estimated", () => {
    const style = mapStyle("light", tilesets);
    const ids = style.layers.map((l) => l.id);
    expect(style.sources["queria-parcel"]).toMatchObject({
      type: "vector",
      minzoom: 14,
      maxzoom: 14,
    });
    const parcels = style.layers.filter((l) => l.id.startsWith("queria-parcel"));
    expect(parcels).toMatchObject([
      { id: "queria-parcel", minzoom: 16, "source-layer": "parcel" },
      { id: "queria-parcel-line", minzoom: 16, filter: ["!", ["get", "estimated"]] },
      {
        id: "queria-parcel-line-estimated",
        minzoom: 16,
        filter: ["get", "estimated"],
        paint: { "line-dasharray": [3, 2] },
      },
    ]);
    expect(ids.indexOf("queria-parcel")).toBeGreaterThan(ids.indexOf("queria-building"));
    expect(mapStyle("light", withoutLandmark).sources["queria-parcel"]).toBeUndefined();
  });

  it("keeps the basemap's own buildings until the building tileset is built", () => {
    const style = mapStyle("light", withoutLandmark);
    expect(style.sources["queria-building"]).toBeUndefined();
    expect(style.layers.find((l) => l.id === "buildings")?.maxzoom).toBeUndefined();
  });

  it("every served style is valid for the MapLibre style spec", () => {
    const styles = THEMES.flatMap((theme) => [
      mapStyle(theme, tilesets),
      mapStyle(theme, tilesets, OVERLAYS, ["food"]),
      mapStyle(theme, withoutLandmark, ["poi"]),
    ]);
    expect(styles.flatMap((style) => validateStyleMin(style).map((e) => e.message))).toEqual([]);
  });

  it("draws stations and public buildings from places, in place of the basemap's own", () => {
    const style = mapStyle("light", tilesets);
    expect(style.sources["queria-landmark"]).toMatchObject({ type: "vector", minzoom: 12 });
    const ids = style.layers.map((l) => l.id);
    // Stations are placed before every other label, so they come last
    expect(ids.at(-1)).toBe("queria-landmark-station");
    expect(ids).toContain("queria-landmark");
    expect(poiFilter(style.layers)).not.toEqual(poiFilter(BASEMAP));
  });

  it("with the poi layer, the landmarks are only the stations", () => {
    const ids = mapStyle("light", tilesets, ["poi"]).layers.map((l) => l.id);
    expect(ids).toContain("queria-landmark-station");
    expect(ids).not.toContain("queria-landmark");
  });

  it("keeps the basemap's own stations until the landmark tileset is built", () => {
    const style = mapStyle("light", withoutLandmark);
    expect(style.sources["queria-landmark"]).toBeUndefined();
    expect(poiFilter(style.layers)).toEqual(poiFilter(BASEMAP));
  });
});
