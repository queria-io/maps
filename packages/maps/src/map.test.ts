import { describe, expect, it } from "vitest";
import type { StyleSpecification } from "maplibre-gl";
import { isPublicLayer, keepAdded, spriteTheme, styleUrl } from "./map.js";
import { fromLngLat, lngLat } from "./position.js";

describe("styleUrl", () => {
  it("names a style of maps.queria.io, with the key", () => {
    expect(styleUrl()).toBe("https://maps.queria.io/v1/styles/light.json");
    expect(styleUrl("photo", "qa_x")).toBe("https://maps.queria.io/v1/styles/photo.json?key=qa_x");
  });

  it("asks for the public layers", () => {
    expect(styleUrl("light", undefined, ["zoning", "flood"])).toBe("https://maps.queria.io/v1/styles/light.json?layers=zoning%2Cflood");
  });

  it("keeps a style of your own as it is, without the key", () => {
    expect(styleUrl("https://example.com/style.json", "qa_x")).toBe("https://example.com/style.json");
    expect(styleUrl("/styles/mine.json", "qa_x")).toBe("/styles/mine.json");
  });
});

describe("spriteTheme", () => {
  const sprites = (theme: string) => [
    { id: "default", url: `https://maps.queria.io/v1/sprites/${theme}` },
    { id: "poi", url: "https://maps.queria.io/v1/sprites/poi" },
  ];

  it("reads the theme from one sprite and from a list with the icons of places", () => {
    expect(["light", "dark"].map((t) => spriteTheme(`https://maps.queria.io/v1/sprites/${t}`))).toEqual(["light", "dark"]);
    expect(["light", "dark"].map((t) => spriteTheme(sprites(t)))).toEqual(["light", "dark"]);
  });
});

describe("lngLat", () => {
  it("turns { latitude, longitude } into [lng, lat] and back", () => {
    expect(lngLat({ latitude: 35.6, longitude: 139.7 })).toEqual([139.7, 35.6]);
    expect(fromLngLat({ lng: 139.7, lat: 35.6 })).toEqual({ latitude: 35.6, longitude: 139.7 });
  });
});

describe("isPublicLayer", () => {
  it("knows the layers of maps.queria.io", () => {
    expect(["zoning", "roads", "flood"].filter(isPublicLayer)).toEqual(["zoning", "flood"]);
  });
});

describe("keepAdded", () => {
  const style = (layers: string[], sources: string[] = ["base"]): StyleSpecification => ({
    version: 8,
    sources: Object.fromEntries(sources.map((id) => [id, { type: "geojson", data: { type: "FeatureCollection", features: [] } }])),
    layers: layers.map((id) => ({ id, type: "background" })),
  });
  const base = { sources: new Set(["base"]), layers: new Set(["land", "road", "label"]) };

  it("keeps each added layer below the same layer of the style, and the added sources", () => {
    const previous = style(["land", "drawn", "road", "label", "top"], ["base", "drawn"]);
    const next = style(["land", "road", "label"]);
    const kept = keepAdded(previous, next, base);
    expect(kept.layers.map((l) => l.id)).toEqual(["land", "drawn", "road", "label", "top"]);
    expect(Object.keys(kept.sources)).toEqual(["base", "drawn"]);
  });

  it("puts an added layer on top when the layer above it is not in the next style", () => {
    const kept = keepAdded(style(["land", "drawn", "road"]), style(["land", "label"]), base);
    expect(kept.layers.map((l) => l.id)).toEqual(["land", "label", "drawn"]);
  });
});
