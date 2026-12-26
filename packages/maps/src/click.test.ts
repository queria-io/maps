// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { isClickAction, nearbyList } from "./click.js";
import { Map } from "./map.js";

const { state } = vi.hoisted(() => ({ state: { container: null as HTMLElement | null, clicks: [] as ((e: object) => void)[] } }));

vi.mock("maplibre-gl", () => ({
  getVersion: () => "6.0.0",
  Map: class {
    once() {}
    on(name: string, f: unknown) {
      if (name === "click" && typeof f === "function") state.clicks.push(f as (e: object) => void);
    }
    loaded() { return true; }
    addControl() {}
    getContainer() { return state.container; }
    getLayer() {}
  },
  NavigationControl: class {},
}));

const near = (name: string, distance: number) => ({
  placeId: name, name, address: null, kind: "poi" as const, type: "cafe", typeLabel: "カフェ", latitude: 35.67, longitude: 139.75, distance,
});

describe("nearbyList", () => {
  it("lists the places with their type and distance, and opens the one clicked", () => {
    const opened: string[] = [];
    const list = nearbyList([near("A", 37), near("B", 55)], (p) => opened.push(p.name), { ja: true });
    expect(list.textContent).toContain("カフェ ・ 37 m");
    list.querySelectorAll("button")[1]?.click();
    expect(opened).toEqual(["B"]);
  });

  it("says when there is nothing around", () => {
    expect(nearbyList([], () => {}, { ja: true }).textContent).toContain("300 m 以内に場所はありません");
  });
});

describe("a click that lists the places around", () => {
  it("lists ten, although the API counts the towns among its results", async () => {
    // The API gives the nearest `limit` places, 10 by default, and here every other one is a town
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const limit = Number(new URL(input instanceof Request ? input.url : input).searchParams.get("limit") ?? 10);
      return Response.json({ results: Array.from({ length: limit }, (_, i) => ({ name: `P${i}`, kind: i % 2 ? "town" : "poi", distance: i })) });
    });
    const container = (state.container = document.createElement("div"));
    document.head.innerHTML = "<style>.maplibregl-map{}</style>";
    new Map(container, { click: "nearby" });
    state.clicks.forEach((f) => f({ point: { x: 1, y: 1 }, lngLat: { lng: 139.767, lat: 35.681 } }));
    await vi.waitFor(() => expect(container.textContent).toContain("P0"));
    vi.unstubAllGlobals();
    expect([...container.querySelectorAll("button")].filter((b) => b.textContent?.startsWith("P"))).toHaveLength(10);
  });
});

describe("isClickAction", () => {
  it("knows the actions an attribute can name", () => {
    expect(["profile", "nearby", "route"].filter(isClickAction)).toEqual(["profile", "nearby"]);
  });
});
