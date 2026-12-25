import { describe, expect, it } from "vitest";

import { type LayerAreas, layerList, LAYERS, OVERLAYS, TILESETS } from "../src/layers";

const codes = (attribute: string, values: string[]): LayerAreas =>
  new Map([
    ["landslide_hazard_area", new Map([[attribute, { values, count: values.length }]])],
    ["large_fill_area", new Map([["city_code", { values: [], count: 998 }]])],
  ]);

describe("Layer definitions", () => {
  it("names a layer in a description only if it exists", () => {
    for (const name of OVERLAYS) {
      const { summary, period, coverage, usage } = LAYERS[name];
      const names = [summary, period, coverage, usage]
        .flatMap((words) => [words.ja, words.en])
        .flatMap((text) => text.match(/[a-z]+(_[a-z0-9]+)+/g) ?? []);
      expect(
        names.filter((n) => n !== name && !Object.hasOwn(LAYERS, n)),
        name,
      ).toEqual([]);
    }
  });

  it("shows each example at a zoom where the layer is drawn", () => {
    for (const layer of layerList(new Map())) {
      expect(layer.example.zoom, layer.name).toBeGreaterThanOrEqual(layer.minzoom);
    }
  });

  it("tells when the tiles were made and which areas they have", () => {
    const list = layerList(
      new Map([
        ["nlftp_hazard", { date: "2026-12-25", areas: codes("prefecture_code", ["02", "01"]) }],
      ]),
    );
    const layer = (name: string) => list.find((l) => l.name === name);
    expect(layer("landslide_hazard_area")).toMatchObject({
      tiles_date: "2026-12-25",
      prefecture_codes: ["01", "02"],
      cities: null,
      source: TILESETS.nlftp_hazard.source,
    });
    expect(layer("large_fill_area")).toMatchObject({ prefecture_codes: null, cities: 998 });
    expect(layer("flood")).toMatchObject({ minzoom: 12, source_layer: "flood_inundation" });
    expect(layer("zoning")).toMatchObject({ tiles_date: null, minzoom: 8, maxzoom: 14 });
  });
});
