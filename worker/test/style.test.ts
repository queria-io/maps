import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { layers, namedFlavor } from "@protomaps/basemaps";
import { describe, expect, it } from "vitest";

import { LAYERS, type Legend, OVERLAYS } from "../src/layers";
import { mapStyle, onlyBaseLayers, parseLayers, THEMES } from "../src/style";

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
  "mlit_road",
  "gsi_disaster",
  "liquefaction",
  "station_passengers",
  "nlftp_transit",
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

describe("Minimal styles", () => {
  const ids = (names: string) => {
    const parsed = parseLayers(names);
    if (typeof parsed === "string") throw new Error(parsed);
    return mapStyle("minimal-light", tilesets, parsed).layers.map((l) => l.id);
  };

  it("draws land, water, borders and place names only", () => {
    const list = ids("");
    expect(list).toEqual(
      expect.arrayContaining(["earth", "water", "boundaries", "places_locality"]),
    );
    expect(list.filter((id) => /road|rail|building|poi|landmark|parcel|landuse/.test(id))).toEqual(
      [],
    );
    const { sources } = mapStyle("minimal-dark", tilesets);
    expect(Object.keys(sources)).not.toEqual(expect.arrayContaining(["queria-building"]));
    expect(sources).not.toHaveProperty("queria-landmark");
  });

  it("puts only place names on the photo", () => {
    const list = mapStyle("minimal-photo", tilesets).layers.filter((l) => l.id !== "queria-data");
    expect(list[0]).toMatchObject({ id: "photo", type: "raster" });
    expect(list.slice(1).every((l) => /^(places|water_label|earth_label)_/.test(l.id))).toBe(true);
  });

  it("adds the parts and the data that layers names, data by table or short name", () => {
    expect(ids("railway")).toEqual(
      expect.arrayContaining(["roads_rail", "queria-landmark-station"]),
    );
    expect(ids("railway")).not.toContain("queria-landmark");
    expect(ids("road")).toEqual(expect.arrayContaining(["roads_major", "roads_labels_major"]));
    expect(ids("building")).toContain("queria-building");
    expect(ids("nlftp.hazard.flood_inundation_areas")).toEqual(ids("flood"));
    expect(parseLayers("unknown")).toMatch(/unknown layer: unknown/);
  });

  it("changes nothing in the other styles when a part is named", () => {
    expect(mapStyle("light", tilesets, ["road", "railway"])).toEqual(mapStyle("light", tilesets));
  });

  it("marks the place for data in every style, under every label of the basemap", () => {
    for (const theme of THEMES) {
      const { layers: list } = mapStyle(theme, tilesets, ["zoning", "road"]);
      const at = list.findIndex((l) => l.id === "queria-data");
      expect(at).toBeGreaterThan(list.findIndex((l) => l.id.startsWith("queria-zoning")));
      expect(list.slice(at + 1).every((l) => l.type === "symbol")).toBe(true);
      expect(list.slice(0, at).some((l) => l.id.startsWith("places_"))).toBe(false);
    }
  });

  it("explains every color that an overlay draws, and no other", () => {
    for (const name of OVERLAYS.filter((n) => n !== "poi")) {
      const style = mapStyle("light", tilesets, [name]);
      const [legend] = (style.metadata as { "queria:legends": Legend[] })["queria:legends"];
      const main = style.layers.find(
        (l) => l.id === `queria-${name}` || l.id === `queria-${name}-line`,
      );
      const paint = main?.paint as Record<string, unknown>;
      const colors = (text: unknown) =>
        new Set(
          JSON.stringify(text ?? "")
            .match(/#[0-9a-f]{6}/g)
            ?.map(String),
        );
      const drawn = colors(paint["fill-color"] ?? paint["circle-color"] ?? paint["line-color"]);
      const explained = new Set(legend.items.map((i) => i.color));
      // The gray of codes that the data does not have is not explained
      expect(
        [...drawn].filter((c) => !explained.has(c) && c !== "#cccccc"),
        name,
      ).toEqual([]);
      expect(
        [...explained].filter((c) => !drawn.has(c)),
        name,
      ).toEqual([]);
    }
  });

  it("draws roads wider with more traffic, the busier on top", () => {
    const style = mapStyle("light", tilesets, ["traffic_volume"]);
    expect(style.sources["queria-mlit_road"]).toMatchObject({ minzoom: 9, maxzoom: 14 });
    const road = style.layers.find((l) => l.id === "queria-traffic_volume");
    expect(road).toMatchObject({ type: "line", "source-layer": "traffic_volume" });
    expect(JSON.stringify(road?.paint)).toContain("volume_24h");
    expect(JSON.stringify(road?.layout)).toContain("line-sort-key");
    expect(parseLayers("mlit.road.traffic_census_sections")).toEqual(["traffic_volume"]);
  });

  it("draws busier stations larger and on top", () => {
    const style = mapStyle("light", tilesets, ["station_passengers"]);
    expect(style.layers.find((l) => l.id === "queria-station_passengers")).toMatchObject({
      type: "circle",
      layout: { "circle-sort-key": ["get", "passengers"] },
      paint: {
        "circle-radius": expect.arrayContaining([["*", 2, LAYERS.station_passengers.draw?.scale]]),
      },
    });
  });

  it("draws the names of stations without icons over the station passengers", () => {
    const station = (names: Parameters<typeof mapStyle>[2]) =>
      mapStyle("light", tilesets, names).layers.find((l) => l.id === "queria-landmark-station")
        ?.layout;
    expect(station([])).toHaveProperty("icon-image");
    expect(station(["station_passengers"])).not.toHaveProperty("icon-image");
    expect(station(["station_passengers"])).toHaveProperty("text-field");
  });

  it("draws only the fire prevention districts of the districts table", () => {
    const layers = mapStyle("light", tilesets, ["fire_prevention_district"]).layers.filter((l) =>
      l.id.startsWith("queria-fire_prevention_district"),
    );
    expect(layers.map((l) => l.type)).toEqual(["fill", "line"]);
    for (const layer of layers) {
      expect(layer).toMatchObject({ filter: ["==", ["get", "layer"], "bouka"] });
    }
  });

  it("lists every layer once", () => {
    expect(new Set(OVERLAYS.map((name) => LAYERS[name].table)).size).toBe(OVERLAYS.length);
    expect([onlyBaseLayers("road,railway"), onlyBaseLayers("road,zoning")]).toEqual([true, false]);
  });
});
