// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Map } from "./map.js";

type Handler = (e: object) => void;
const { state } = vi.hoisted(() => ({ state: { container: null as HTMLElement | null, handlers: [] as { layers: boolean; f: (e: object) => void }[], place: null as object | null } }));

// The place under the pointer is `state.place`. MapLibre calls the handlers of a layer only for its features
vi.mock("maplibre-gl", () => ({
  getVersion: () => "6.0.0",
  Map: class {
    once() {}
    on(name: string, a: string[] | Handler, b?: Handler) {
      if (name === "click") state.handlers.push(b ? { layers: true, f: b } : { layers: false, f: a as Handler });
    }
    loaded() { return true; }
    addControl() {}
    getContainer() { return state.container; }
    getLayer(id: string) { return id === "queria-poi" ? {} : undefined; }
    queryRenderedFeatures() { return state.place ? [state.place] : []; }
    remove() {}
  },
  NavigationControl: class {},
}));

const click = (place: { id: string; name: string } | null): void => {
  state.place = place && { layer: { id: "queria-poi" }, properties: place };
  for (const { layers, f } of state.handlers) if (!layers || place) f({ point: { x: 1, y: 1 }, lngLat: { lng: 139.767, lat: 35.681 }, features: [state.place] });
};
const shown = (): string[] =>
  [...(state.container?.querySelectorAll<HTMLElement>('[role="dialog"]') ?? [])].filter((p) => p.style.display !== "none").map((p) => p.textContent ?? "");

/** The answers of the APIs, by path, given when the test says so */
let answers: Record<string, () => void> = {};

beforeEach(() => {
  answers = {};
  state.container = document.createElement("div");
  state.handlers = [];
  document.head.innerHTML = "<style>.maplibregl-map{}</style>";
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input);
    const body = pathname === "/v1/nearby" ? { results: [{ name: "近くの店", kind: "poi", distance: 10 }] } : { place: { name: "東京駅の詳細" } };
    return new Promise((done) => (answers[pathname] = () => done(Response.json(body))));
  });
  new Map("map", { click: "nearby", poi: { card: "panel" } });
});
afterEach(() => { vi.unstubAllGlobals(); });

it("shows the place clicked in the panel, in place of what a click on the ground opened", async () => {
  click(null);
  await vi.waitUntil(() => answers["/v1/nearby"]);
  click({ id: "p1", name: "東京駅" });
  expect(shown()).toEqual(["×東京駅"]);
  // The answer for the ground comes after the click on the place
  answers["/v1/nearby"]();
  await new Promise((done) => setTimeout(done, 20));
  expect(shown()).toEqual(["×東京駅"]);
});

it("keeps what the last click opened when the details of an earlier place come late", async () => {
  click({ id: "p1", name: "東京駅" });
  await vi.waitUntil(() => answers["/v1/places/p1"]);
  click(null);
  await vi.waitUntil(() => answers["/v1/nearby"]);
  answers["/v1/nearby"]();
  await vi.waitUntil(() => shown()[0]?.includes("近くの店"));
  answers["/v1/places/p1"]();
  await new Promise((done) => setTimeout(done, 20));
  expect(shown()).toHaveLength(1);
  expect(shown()[0]).toContain("近くの店");
});
