import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  createExpression,
  validateStyleMin,
  type StyleSpecification,
} from "@maplibre/maplibre-gl-style-spec";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { atlasShard } from "../src/asset-tilesets";
import { LAYERS, OVERLAYS, TILESETS } from "../src/layers";
import { worldStyle } from "../src/world-style";
import { makeHandler, type Env } from "../src/index";
import { NotFoundError } from "../src/snapshot";
import fixture from "./fixture.pmtiles";
import old from "./fixture-part-west.pmtiles";
import current from "./fixture-part-west-new.pmtiles";

const root = "https://atlas.test/v1";
const world = "a".repeat(64);
const updated = "b".repeat(64);
const shards = {
  z12: "1".repeat(64),
  z13: "2".repeat(64),
  q0: "3".repeat(64),
  q1: "4".repeat(64),
  q2: "5".repeat(64),
  q3: "6".repeat(64),
  detail: "7".repeat(64),
};
const next = { ...shards, q3: "8".repeat(64), detail: "9".repeat(64) };
const assets = new Map<string, ArrayBuffer>([
  [shards.q3, old],
  [next.q3, current],
]);
// Replace metadata within the existing gap preceding tile data.
async function manifest(atlas: unknown) {
  const input = Response.json({ atlas }).body;
  if (!input) throw new Error("Missing manifest");
  const bytes = await new Response(input.pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  const body = fixture.slice(0);
  const header = new DataView(body);
  const offset = Number(header.getBigUint64(24, true));
  if (offset + bytes.byteLength > Number(header.getBigUint64(56, true)))
    throw new Error("Manifest too large");
  header.setBigUint64(32, BigInt(bytes.byteLength), true);
  new Uint8Array(body, offset, bytes.byteLength).set(new Uint8Array(bytes));
  return body;
}
let active = world;
let detail = shards.detail;
let catalogReads = 0;
let overlayTilesets: string[] = [];
const handler = makeHandler(() => ({
  store: {
    text: async () => null,
    size: async () => null,
    range: async (key, offset, length) => {
      const data = assets.get(key.replace(/^assets\//, ""));
      if (!data) throw new NotFoundError(key);
      return data.slice(offset, offset + length);
    },
  },
  tilesets: async () => {
    catalogReads++;
    const names = new Map([
      ["atlas", { name: "atlas", sha256: active }],
      ["atlas_detail", { name: "atlas_detail", sha256: detail }],
    ]);
    for (const name of overlayTilesets) names.set(name, { name, sha256: shards.detail });
    return names;
  },
  extents: async () => ({}),
}));
async function get(path: string, method = "GET", overrides: Partial<Env> = {}) {
  const ctx = createExecutionContext();
  const r = await handler.fetch(
    new Request(root + path, { method }),
    { ...env, ATLAS_ENABLED: "1", ...overrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return r;
}
beforeAll(async () => {
  assets.set(world, await manifest(shards));
  assets.set(updated, await manifest(next));
  assets.set("c".repeat(64), await manifest({ ...shards, q1: "missing" }));
});
beforeEach(() => {
  active = world;
  detail = shards.detail;
  catalogReads = 0;
  overlayTilesets = [];
});
describe("Atlas", () => {
  it("disables Atlas before both key accounting and cache reads", async () => {
    const path = "/tiles/atlas/" + world + "/0/0/0.mvt";
    expect((await get(path)).status).toBe(200);
    for (const route of [
      path,
      "/styles/asagi.json",
      "/styles/konjo.json",
      "/tilesets/atlas.json",
      "/tilesets/atlas_detail.json",
      "/tiles/atlas/0/0/0.pbf",
      "/tiles/atlas_detail/14/0/0.mvt",
    ]) {
      for (const flag of [undefined, "0"]) {
        expect((await get(route, "GET", { ATLAS_ENABLED: flag })).status).toBe(404);
      }
    }
    expect(catalogReads).toBe(0);
  });
  it("counts the same requests as Japan and rejects invalid keys before reading data", async () => {
    let calls = 0;
    const KEYS: NonNullable<Env["KEYS"]> = {
      async check() {
        calls++;
        return { ok: false, status: 403, code: "origin_not_allowed", message: "Denied" };
      },
    };
    for (const route of [
      "/styles/asagi.json?key=bad",
      "/styles/konjo.json?layers=poi",
      "/tilesets/atlas.json",
      "/tiles/atlas_detail/14/0/0.pbf",
    ]) {
      expect((await get(route, "GET", { KEYS })).status).toBe(403);
    }
    expect(catalogReads).toBe(0);
    expect((await get("/styles/asagi.json", "GET", { KEYS })).status).toBe(200);
    expect(calls).toBe(4);
  });
  it("refreshes TileJSON and fixed tiles after both switch and rollback", async () => {
    for (const sha of [world, updated, world]) {
      active = sha;
      const metadata = await get("/tilesets/atlas.json");
      expect(metadata.headers.get("cache-control")).toContain("no-store");
      expect(await metadata.json()).toMatchObject({
        tiles: [root + "/tiles/atlas/" + sha + "/{z}/{x}/{y}.mvt"],
      });
      const latest = await get("/tiles/atlas/14/14563/6489.mvt");
      expect(latest.headers.get("cache-control")).toContain("no-store");
      const pinned = await get("/tiles/atlas/" + sha + "/14/14563/6489.mvt");
      expect(await latest.arrayBuffer()).toEqual(await pinned.arrayBuffer());
    }
  });
  it.each([
    [12, 0, 0, shards.z12],
    [13, 8191, 0, shards.z13],
    [14, 8191, 8191, shards.q0],
    [14, 8191, 8192, shards.q1],
    [14, 8192, 8192, shards.q2],
    [14, 8192, 8191, shards.q3],
  ])("routes %i/%i/%i in global XYZ", (z, x, y, sha) =>
    expect(atlasShard(shards, z, x, y)).toBe(sha),
  );
  it("advertises all zooms and resolves immutable tiles without a catalog read", async () => {
    const json = await get("/tilesets/atlas.json");
    expect(await json.json()).toMatchObject({
      attribution: expect.stringContaining("opendatacommons.org/licenses/odbl/1-0/"),
      maxzoom: 14,
      tiles: [root + "/tiles/atlas/" + world + "/{z}/{x}/{y}.mvt"],
    });
    catalogReads = 0;
    const tile = async (generation: string, xyz: string) => {
      const r = await get("/tiles/atlas/" + generation + "/" + xyz + ".mvt");
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toContain("immutable");
      const data = await r.arrayBuffer();
      expect(data.byteLength).toBeGreaterThan(0);
      return Array.from(new Uint8Array(data));
    };
    await tile(world, "0/0/0");
    const xyz = "14/14563/6489";
    const previous = await tile(world, xyz);
    expect(await tile(updated, xyz)).not.toEqual(previous);
    expect(await tile(world, xyz)).toEqual(previous);
    expect(catalogReads).toBe(0);
  });
  it("validates both palettes and all languages without a Japan basemap", async () => {
    for (const theme of ["asagi", "konjo"])
      for (const lang of ["ja", "en", "local"]) {
        const r = await get("/styles/" + theme + ".json?lang=" + lang);
        expect(r.status).toBe(200);
        const style = await r.json<StyleSpecification>();
        expect(validateStyleMin(style).map((e) => e.message)).toEqual([]);
        for (const name of ["protomaps", "jp-detail"]) {
          expect(style.sources[name]).toMatchObject({
            attribution: expect.stringContaining("opendatacommons.org/licenses/odbl/1-0/"),
          });
        }
        expect(style.layers.find((l) => l.id === "roads_minor")).toMatchObject({
          source: "jp-detail",
          minzoom: 15,
        });
        expect(style.layers.find((l) => l.id === "queria-data")).toBeDefined();
        for (const id of ["countries", "districts", "road-names", "stations", "pois"]) {
          const layer = style.layers.find((l) => l.id === id);
          if (layer?.type !== "symbol") throw new Error("Missing symbol layer " + id);
          const parsed = createExpression(layer.layout?.["text-field"], "text-field");
          if (parsed.result === "error") throw new Error(JSON.stringify(parsed.value));
          const render = (properties: Record<string, string>) =>
            parsed.value.evaluate({ zoom: 16 }, { type: "Point", properties });
          expect(render({ name: "丸の内", "name:en": "Marunouchi" })).toBe(
            lang === "en" ? "Marunouchi" : "丸の内",
          );
          expect(render({ name: "서울", "name:ja": "ソウル", "name:en": "Seoul" })).toBe(
            lang === "ja" ? "ソウル" : lang === "en" ? "Seoul" : "서울",
          );
          if (lang === "ja") {
            expect(render({ name: "東京駅", "name:ja": "", "name:en": "Tokyo Station" })).toBe(
              "東京駅",
            );
            expect(render({ "name:ja": "東京" })).toBe("東京");
            expect(render({ name: "", "name:en": "London" })).toBe("London");
            expect(render({})).toBe("");
          }
        }
      }
  });
  it("keeps optional building, parcel, landmark and boundary sources in the same snapshot", () => {
    const tilesets = new Map(
      ["building", "parcel", "landmark", "boundaries", "atlas_detail"].map((name) => [
        name,
        { name, sha256: shards.detail },
      ]),
    );
    const style = worldStyle(
      "konjo",
      "ja",
      root + "/tiles/atlas/" + world + "/{z}/{x}/{y}.mvt",
      "https://atlas.test",
      tilesets,
    );
    expect(validateStyleMin(style).map((e) => e.message)).toEqual([]);
    for (const name of ["building", "parcel", "landmark", "city"]) {
      expect(style.sources["queria-" + name]).toMatchObject({
        tiles: [
          root +
            "/tiles/" +
            (name === "city" ? "boundaries" : name) +
            "/" +
            shards.detail +
            "/{z}/{x}/{y}.mvt" +
            (name === "city" ? "?layer=city" : ""),
        ],
      });
    }
    expect(JSON.stringify(style)).not.toContain("/tiles/basemap/");
  });
  it.each(["asagi", "konjo"] as const)("keeps domestic geometry in %s at street zooms", (theme) => {
    const names = ["atlas_detail", "basemap", "boundaries", "building", "parcel", "landmark"];
    const tilesets = new Map(names.map((name) => [name, { name, sha256: shards.detail }]));
    const style = worldStyle(
      theme,
      "ja",
      root + "/tiles/atlas/" + world + "/{z}/{x}/{y}.mvt",
      "https://atlas.test",
      tilesets,
    );
    const ids = style.layers.map((l) => l.id);
    for (const [name, maxzoom] of Object.entries({
      prefecture: 10,
      city: 12,
      small_area: 13,
      building: 16,
      parcel: 14,
      landmark: 16,
    })) {
      expect(style.sources["queria-" + name]).toMatchObject({
        maxzoom,
        bounds: [122.5, 20.2, 154.1, 45.7],
      });
    }
    for (const zoom of [15, 16, 17, 18]) {
      const visible = style.layers
        .filter((l) => (l.minzoom ?? 0) <= zoom && (l.maxzoom ?? 24) > zoom)
        .map((l) => l.id);
      expect(visible).toEqual(
        expect.arrayContaining([
          "queria-building",
          "queria-landmark",
          "queria-landmark-station",
          "detail-prefecture",
          "detail-city",
          "detail-small_area",
          "roads_minor",
        ]),
      );
      expect(visible.includes("queria-parcel-line")).toBe(zoom >= 16);
      expect(visible.includes("queria-parcel-line-estimated")).toBe(zoom >= 16);
    }
    expect(ids.indexOf("queria-parcel-line")).toBeGreaterThan(ids.indexOf("queria-building"));
    expect(ids.indexOf("queria-data")).toBeGreaterThan(ids.indexOf("detail-city"));
    expect(ids.indexOf("queria-landmark-station")).toBeGreaterThan(ids.indexOf("queria-data"));
    expect(style.sources.protomaps).not.toHaveProperty("bounds");
    expect(JSON.stringify(style)).not.toContain("/tiles/basemap/");
  });
  it.each(["asagi", "konjo"] as const)(
    "shares the existing overlay registry and tile origin in %s",
    async (theme) => {
      overlayTilesets = [...Object.keys(TILESETS), "landmark", "boundaries"];
      const query = OVERLAYS.map((name) => LAYERS[name].table).join(",");
      const r = await get("/styles/" + theme + ".json?layers=" + query + "&poi=food");
      expect(r.status).toBe(200);
      const style = await r.json<StyleSpecification>();
      expect(validateStyleMin(style).map((e) => e.message)).toEqual([]);
      expect(style.metadata).toMatchObject({
        "queria:atlas": world,
        "queria:bbox": root + "/extents.json",
        "queria:legends": OVERLAYS.flatMap((name) => LAYERS[name].legend ?? []),
      });
      for (const name of Object.keys(TILESETS)) {
        expect(style.sources["queria-" + name]).toMatchObject({
          tiles: [root + "/tiles/" + name + "/" + shards.detail + "/{z}/{x}/{y}.mvt"],
        });
      }
      const ids = style.layers.map((l) => l.id);
      for (const name of OVERLAYS) {
        expect(ids).toContain("queria-" + name);
        expect(ids.indexOf("queria-" + name)).toBeLessThan(ids.indexOf("queria-data"));
      }
      expect(style.layers.find((l) => l.id === "queria-poi")).toMatchObject({
        filter: ["in", ["get", "group"], ["literal", ["food"]]],
      });
      expect(ids).not.toContain("queria-landmark");
      expect(ids).toContain("queria-landmark-station");
      expect((await get("/styles/" + theme + ".json?layers=poi&poi=unknown")).status).toBe(400);
      expect((await get("/styles/" + theme + ".json?layers=unknown")).status).toBe(400);
    },
  );
  it("switches both sources in one request and rolls back the same URL", async () => {
    const path = "/styles/asagi.json?lang=ja";
    for (const [w, d] of [
      [world, shards.detail],
      [updated, next.detail],
      [world, shards.detail],
    ]) {
      active = w;
      detail = d;
      const r = await get(path);
      expect(r.headers.get("cache-control")).toContain("no-store");
      const style = await r.json<StyleSpecification>();
      expect(style.sources.protomaps).toMatchObject({
        tiles: [root + "/tiles/atlas/" + w + "/{z}/{x}/{y}.mvt"],
      });
      expect(style.sources["jp-detail"]).toMatchObject({
        tiles: [root + "/tiles/atlas_detail/" + d + "/{z}/{x}/{y}.mvt"],
      });
    }
    expect(catalogReads).toBe(3);
  });
  it("rejects malformed manifests, pairs and unsupported options", async () => {
    const path = "/styles/konjo.json";
    expect((await get(path, "HEAD")).body).toBeNull();
    for (const q of ["lang=fr", "lang=ja&lang=en", "detail=bad", "poi=food", "layers=road"])
      expect((await get(path + "?" + q)).status).toBe(400);
    const style = await (await get(path + "?detail=off")).json<StyleSpecification>();
    expect(Object.keys(style.sources)).toEqual(["protomaps"]);
    active = "c".repeat(64);
    expect((await get(path)).status).toBe(500);
    active = updated;
    expect((await get(path)).status).toBe(500);
  });
});
