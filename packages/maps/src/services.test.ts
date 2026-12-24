import { places } from "@queria-io/client/places";
import { afterEach, expect, it, vi } from "vitest";
import {
  findIsochrone,
  findRoute,
  type Isochrone,
  nearbyPlaces,
  pageLanguage,
  placeDetails,
  type Route,
  searchPlaces,
} from "./services.js";

const start = { latitude: 35.681, longitude: 139.767 };
const end = { latitude: 35.6852, longitude: 139.7528 };

afterEach(() => {
  vi.unstubAllGlobals();
});

it("returns road distances and the distance from each input to the road in meters", async () => {
  const route: Route = {
    type: "Feature",
    geometry: { type: "LineString", coordinates: [[139.767, 35.681], [139.7528, 35.6852]] },
    properties: {
      mode: "walk",
      minutes: 17.5,
      distance: 1400,
      legs: [{ minutes: 17.5, distance: 1400, coordinates: 2 }],
      points: [{ ...start, snap_distance: 0 }, { ...end, snap_distance: 4 }],
    },
  };
  vi.stubGlobal("fetch", async () => Response.json(route));

  const { properties } = await findRoute([start, end]);
  expect(properties.distance).toBe(1400);
  expect(properties.legs[0].distance).toBe(1400);
  expect(properties.points.map((p) => p?.snap_distance)).toEqual([0, 4]);
});

it("returns the isochrone grid spacing in meters", async () => {
  const area: Isochrone = {
    type: "Feature",
    geometry: { type: "MultiPolygon", coordinates: [] },
    properties: { mode: "walk", minutes: 10, spacing: 30 },
  };
  vi.stubGlobal("fetch", async () => Response.json(area));

  const { properties } = await findIsochrone(start, { minutes: 10 });
  expect(properties.spacing).toBe(30);
});

it("reads autocomplete results through the client", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ results: [{ name: "東京駅", place_id: "station" }] }));
  await expect(searchPlaces("東京", { key: "qa_test" })).resolves.toEqual([{ name: "東京駅", placeId: "station" }]);
});

it("reads nearby results with their distances through the client", async () => {
  const api = places({ key: "qa_test", fetch: async () => Response.json({ results: [{ name: "東京駅", distance: 37 }] }) });
  const found = await nearbyPlaces(api, { latitude: 35.681, longitude: 139.767 });
  expect(found).toEqual([{ name: "東京駅", distance: 37 }]);
});

it("distinguishes an empty list from a missing list", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ results: [] }));
  await expect(searchPlaces("東京", { key: "qa_test" })).resolves.toEqual([]);
  vi.stubGlobal("fetch", async () => Response.json({}));
  await expect(searchPlaces("東京", { key: "qa_test" })).rejects.toThrow("Expected an array of place results");
});

it.each([
  ["en-US", "ja-JP", "en"],
  ["ja-JP", "en-US", "ja"],
  ["ko", "ja-JP", "ko"],
  ["ko-KR", "en-US", "ko"],
  ["zh-Hans", "en-US", "zh-Hans"],
  ["zh-Hant", "en-US", "zh-Hant"],
  ["zh-TW", "en-US", "zh-Hant"],
  ["zh-HK", "ja-JP", "zh-Hant"],
  ["zh-MO", "en-US", "zh-Hant"],
  ["zh", "ja-JP", "zh-Hans"],
  ["zh-CN", "en-US", "zh-Hans"],
  ["zh-Hans-TW", "en-US", "zh-Hans"],
  ["zh-Hant-CN", "en-US", "zh-Hant"],
  ["fr-FR", "ja-JP", "en"],
  ["", "ko-KR", "ko"],
  ["", "zh-tw", "zh-Hant"],
  ["", "en-US", "en"],
  ["", "ja-JP", "ja"],
])("uses page lang '%s' or browser language %s for all place requests", async (lang, browser, expected) => {
  vi.stubGlobal("document", { documentElement: { lang } });
  vi.stubGlobal("navigator", { language: browser });
  expect(pageLanguage()).toBe(expected === "ja" ? "ja" : "en");
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(url);
    return Response.json(url.pathname.startsWith("/v1/places/") ? { place: { name: "東京駅" } } : { results: [] });
  });
  const api = places({ key: "qa_test" });
  await searchPlaces("東京", { key: "qa_test", near: { latitude: 35.681, longitude: 139.767 } });
  await nearbyPlaces(api, { latitude: 35.681, longitude: 139.767 });
  await placeDetails(api, "station");
  expect(requests.map((url) => url.searchParams.get("include"))).toEqual([null, null, "contact,industry"]);
  expect(requests.map((url) => [url.pathname, url.searchParams.get("language")])).toEqual([
    ["/v1/autocomplete", expected],
    ["/v1/nearby", expected],
    ["/v1/places/station", expected],
  ]);
});

it("requests all detail groups for custom place callbacks", async () => {
  const api = places({
    key: "qa_test",
    fetch: async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      expect(url.searchParams.get("include")).toBe("contact,industry,lines,photos,wikidata");
      return Response.json({ place: { name: "東京駅", lines: ["山手線"], photos: null, wikidata_id: null } });
    },
  });
  const { place } = await placeDetails(api, "station", true);
  expect(place).toEqual({ name: "東京駅", lines: ["山手線"], photos: null, wikidataId: null });
});
