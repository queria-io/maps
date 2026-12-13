import { describe, expect, it } from "vitest";
import { isPublicLayer, styleUrl } from "./map.js";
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
