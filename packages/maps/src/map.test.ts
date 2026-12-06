import { describe, expect, it } from "vitest";
import { styleUrl } from "./map.js";
import { lngLat } from "./position.js";

describe("styleUrl", () => {
  it("names a style of maps.queria.io, with the key", () => {
    expect(styleUrl()).toBe("https://maps.queria.io/v1/styles/light.json");
    expect(styleUrl("photo", "qa_x")).toBe("https://maps.queria.io/v1/styles/photo.json?key=qa_x");
  });

  it("keeps a style of your own as it is, without the key", () => {
    expect(styleUrl("https://example.com/style.json", "qa_x")).toBe("https://example.com/style.json");
  });
});

describe("lngLat", () => {
  it("takes [lng, lat] and { lat, lng }", () => {
    expect(lngLat([139.7, 35.6])).toEqual([139.7, 35.6]);
    expect(lngLat({ lat: 35.6, lng: 139.7 })).toEqual([139.7, 35.6]);
  });
});
