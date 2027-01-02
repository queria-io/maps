import { validateStyleMin, type StyleSpecification } from "@maplibre/maplibre-gl-style-spec";
import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import worker, { makeHandler } from "../src/index";
import { cacheKeyFor } from "../src/cache-key";
import { staticOptions } from "../src/static";
import { OVERLAYS, TILESETS } from "../src/layers";
import { NotFoundError } from "../src/snapshot";

// Only z0-1 cut from the production map (`pmtiles extract … --maxzoom=1`).
// Tiles have content at only two places: 0/0/0 and 1/1/0 (which includes Japan)
import fixture from "./fixture.pmtiles";

const BASE = "https://assets.queria.io/basemap/tiles";

beforeAll(async () => {
  await env.BUCKET.put("basemap/japan-test.pmtiles", fixture);
  await env.BUCKET.put("boundaries/boundaries-test.pmtiles", fixture);
});

describe("Boundary tiles", () => {
  it("returns from the boundaries/ archive", async () => {
    const response = await exports.default.fetch(
      "https://assets.queria.io/boundaries/tiles/boundaries-test/1/1/0.mvt",
    );
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("does not read other storage", async () => {
    await env.BUCKET.put("duckdb-wasm/japan-test.pmtiles", fixture);
    const response = await exports.default.fetch(
      "https://assets.queria.io/duckdb-wasm/tiles/japan-test/1/1/0.mvt",
    );
    expect(response.status).toBe(404);
  });
});

describe("Tiles", () => {
  it("returns an existing tile decompressed", async () => {
    const response = await exports.default.fetch(`${BASE}/japan-test/1/1/0.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/vnd.mapbox-vector-tile");
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(0);
    // maplibre cannot read it if returned gzipped
    expect([bytes[0], bytes[1]]).not.toEqual([0x1f, 0x8b]);
  });

  it("returns 200 with an empty body for out-of-range tiles", async () => {
    const response = await exports.default.fetch(`${BASE}/japan-test/1/0/1.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  it("returns 500 with CORS headers when the archive cannot be read", async () => {
    await env.BUCKET.put("basemap/japan-broken.pmtiles", new Uint8Array(200));
    const response = await exports.default.fetch(`${BASE}/japan-broken/0/0/0.mvt`);
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("does not let a missing archive's 404 be cached", async () => {
    const response = await exports.default.fetch(`${BASE}/japan-missing/0/0/0.mvt`);
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it.each([
    "/japan-test/0/1/0.mvt", // z0 has no x=1
    "/japan-test/23/0/0.mvt",
    "/../secret/0/0/0.mvt",
    "/Japan/0/0/0.mvt",
    "/japan-test/0/0/0.pbf",
  ])("paths of the wrong shape %s are 404", async (path) => {
    const response = await exports.default.fetch(`${BASE}${path}`);
    expect(response.status).toBe(404);
  });

  it("accepts only GET and HEAD", async () => {
    const response = await exports.default.fetch(`${BASE}/japan-test/0/0/0.mvt`, {
      method: "POST",
    });
    expect(response.status).toBe(405);
  });
});

describe("maps.queria.io", () => {
  const MAPS = "https://maps.queria.io/v1";

  beforeAll(async () => {
    await env.BUCKET.put("maps/v1/light.json", '{"version":8}', {
      httpMetadata: { contentType: "application/json" },
    });
    await env.BUCKET.put("basemap/assets/fonts/Noto Sans Regular/0-255.pbf", "glyphs");
    await env.BUCKET.put("basemap/assets/sprites/light.json", "{}");
    // R2 does not resolve .. in keys, so check whether it got past the validation by placing it at this key
    await env.BUCKET.put("basemap/assets/fonts/../../maps/v1/light.json", "leak");
  });

  it("returns the same tile as assets.queria.io", async () => {
    const response = await exports.default.fetch(`${MAPS}/tiles/basemap/japan-test/1/1/0.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/vnd.mapbox-vector-tile");
    const boundaries = await exports.default.fetch(
      `${MAPS}/tiles/boundaries/boundaries-test/1/1/0.mvt`,
    );
    expect(boundaries.status).toBe(200);
  });

  it("returns the poi sprite from the Worker", async () => {
    const index = await exports.default.fetch(`${MAPS}/sprites/poi@2x.json`);
    expect(index.status).toBe(200);
    expect(((await index.json()) as Record<string, { pixelRatio: number }>).food.pixelRatio).toBe(
      2,
    );
    const png = await exports.default.fetch(`${MAPS}/sprites/poi.png`);
    expect(png.headers.get("Content-Type")).toBe("image/png");
    expect(new Uint8Array(await png.arrayBuffer()).slice(1, 4)).toEqual(
      new TextEncoder().encode("PNG"),
    );
  });

  it("returns fonts and sprites", async () => {
    const font = await exports.default.fetch(`${MAPS}/fonts/Noto%20Sans%20Regular/0-255.pbf`);
    expect(font.status).toBe(200);
    expect(await font.text()).toBe("glyphs");
    const sprite = await exports.default.fetch(`${MAPS}/sprites/light.json`);
    expect(sprite.status).toBe(200);
  });

  it.each([
    "/styles/other.json",
    "/fonts/..%2F..%2Fmaps/v1/light.json",
    "/sprites/missing.json",
    "/tiles/duckdb-wasm/japan-test/1/1/0.mvt",
    "/other",
    `/fonts/${"a".repeat(1000)}/0-255.pbf`,
    "/fonts/a%00b/0-255.pbf",
  ])("other paths %s are 404", async (path) => {
    const response = await exports.default.fetch(`${MAPS}${path}`);
    expect(response.status).toBe(404);
  });

  it("paths outside /v1/ are 404", async () => {
    const response = await exports.default.fetch(
      "https://maps.queria.io/basemap/tiles/japan-test/1/1/0.mvt",
    );
    expect(response.status).toBe(404);
  });

  it("returns 304 when the ETag matches", async () => {
    const first = await exports.default.fetch(`${MAPS}/sprites/light.json`);
    const etag = first.headers.get("ETag") ?? "";
    expect(etag).not.toBe("");
    await first.arrayBuffer();
    const second = await exports.default.fetch(`${MAPS}/sprites/light.json`, {
      headers: { "If-None-Match": etag },
    });
    expect(second.status).toBe(304);
  });

  it("returns 304 for weak ETags or multiple ETags if any matches", async () => {
    const first = await exports.default.fetch(`${MAPS}/sprites/light.json`);
    const etag = first.headers.get("ETag") ?? "";
    await first.arrayBuffer();
    const second = await exports.default.fetch(`${MAPS}/sprites/light.json`, {
      headers: { "If-None-Match": `"other", W/${etag}` },
    });
    expect(second.status).toBe(304);
  });

  it("HEAD returns no body", async () => {
    const response = await exports.default.fetch(`${MAPS}/sprites/light.json`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("ETag")).toBeTruthy();
  });

  it("returns 500 with CORS when R2 cannot be read", async () => {
    const broken = {
      get: () => Promise.reject(new Error("unavailable")),
      head: () => Promise.reject(new Error("unavailable")),
    } as unknown as R2Bucket;
    const ctx = {
      waitUntil: () => {},
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;
    const response = await worker.fetch(
      new Request(`${MAPS}/sprites/dark.json`),
      { BUCKET: broken },
      ctx,
    );
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});

describe("Tiles of dataset assets", () => {
  const SHA = "a".repeat(64);
  const store = {
    text: async () => null,
    size: async () => null,
    range: async (key: string, offset: number, length: number) => {
      if (key !== `assets/${SHA}`) throw new NotFoundError(key);
      return fixture.slice(offset, offset + length);
    },
  };
  const handler = makeHandler(() => ({
    store,
    tilesets: async () =>
      new Map([
        ["basemap", { name: "basemap", sha256: SHA }],
        ["boundaries", { name: "boundaries", sha256: "c".repeat(64) }],
        ["zoning", { name: "zoning", sha256: "d".repeat(64) }],
        ["poi", { name: "poi", sha256: "e".repeat(64) }],
        ["nlftp_hazard", { name: "nlftp_hazard", sha256: "f".repeat(64) }],
        ["mlit_city_planning", { name: "mlit_city_planning", sha256: "9".repeat(64) }],
        ["nlftp_facility", { name: "nlftp_facility", sha256: "8".repeat(64) }],
        ["nlftp_education", { name: "nlftp_education", sha256: "7".repeat(64) }],
        ["nlftp_boundary", { name: "nlftp_boundary", sha256: SHA }],
      ]),
    extents: async () => ({ "13": [136.0692, 20.4253, 153.9867, 35.8984] }),
  }));
  const fetchMaps = (path: string) =>
    handler.fetch(new Request(`https://maps.queria.io${path}`), env, createExecutionContext());

  it("reuses the rendered image only for equivalent static options", async () => {
    const url = new URL("https://maps.queria.io/v1/static?center=35,139&size=160x160");
    const options = staticOptions(url.searchParams);
    expect(typeof options).toBe("object");
    url.search = new URLSearchParams({ render: JSON.stringify(options) }).toString();
    const key = await cacheKeyFor(url);
    await caches.default.put(
      key,
      new Response("fixture", { headers: { "Cache-Control": "public, max-age=120" } }),
    );
    const hit = await fetchMaps("/v1/static?size=160x160&zoom=14.0&center=35.0,139.0");
    expect(await hit.text()).toBe("fixture");
    expect(hit.headers.get("Cache-Control")).toBe("no-store");
    const other = await fetchMaps("/v1/static?size=160x160&zoom=13&center=35,139");
    expect(await other.text()).not.toBe("fixture");
  });

  it("returns the extents of areas, which the style points to", async () => {
    const response = await fetchMaps("/v1/extents.json");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ "13": [136.0692, 20.4253, 153.9867, 35.8984] });
    const style = (await (await fetchMaps("/v1/styles/light.json")).json()) as {
      metadata: Record<string, string>;
    };
    expect(style.metadata["queria:bbox"]).toBe("https://maps.queria.io/v1/extents.json");
  });

  it("lists the layers with the day their tiles were made", async () => {
    const all = makeHandler(() => ({
      store,
      tilesets: async () =>
        new Map(
          Object.keys(TILESETS).map((name) => [
            name,
            { name, sha256: SHA, source_date: new Date("2026-12-25T00:00:00Z") },
          ]),
        ),
      extents: async () => ({}),
    }));
    const response = await all.fetch(
      new Request("https://maps.queria.io/v1/layers.json"),
      env,
      createExecutionContext(),
    );
    expect(response.status).toBe(200);
    const { base, data } = (await response.json()) as {
      base: string[];
      data: { name: string; tiles_date: string }[];
    };
    expect(base).toContain("road");
    expect(data).toHaveLength(OVERLAYS.length);
    expect(data.every((l) => l.tiles_date === "2026-12-25")).toBe(true);
  });

  it("returns a tile from a sha256 asset", async () => {
    const response = await fetchMaps(`/v1/tiles/basemap/${SHA}/1/1/0.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("returns a tile of the current asset at a URL without the sha256, cached briefly", async () => {
    for (const path of [
      "nlftp_boundary/1/1/0.mvt",
      "nlftp_boundary/1/1/0.pbf",
      "basemap/1/1/0.mvt",
    ]) {
      const response = await fetchMaps(`/v1/tiles/${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
    expect((await fetchMaps("/v1/tiles/nothing/1/1/0.mvt")).status).toBe(404);
  });

  it("serves an overlay as an ArcGIS VectorTileServer", async () => {
    const response = await fetchMaps("/v1/arcgis/did/VectorTileServer?f=json");
    expect(response.status).toBe(200);
    const service = (await response.json()) as {
      type: string;
      tiles: string[];
      maxzoom: number;
      tileInfo: { rows: number; lods: { level: number; scale: number }[] };
    };
    expect(service.type).toBe("indexedVector");
    expect(service.tiles).toEqual(["tile/{z}/{y}/{x}.pbf"]);
    expect(service.maxzoom).toBe(1);
    expect(service.tileInfo.rows).toBe(512);
    expect(service.tileInfo.lods[0]).toMatchObject({ level: 0, scale: 295828763.7957775 });
    // Tiles are z/y/x: 1/0/1 is x=1, y=0
    const tile = await fetchMaps("/v1/arcgis/did/VectorTileServer/tile/1/0/1.pbf");
    expect(tile.status).toBe(200);
    expect((await tile.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const style = (await (
      await fetchMaps("/v1/arcgis/did/VectorTileServer/resources/styles/root.json")
    ).json()) as { sources: Record<string, { url: string }>; layers: { source: string }[] };
    expect(style.sources).toEqual({
      esri: expect.objectContaining({ type: "vector", url: "../../" }),
    });
    expect(style.layers.length).toBeGreaterThan(0);
    expect(style.layers.every((l) => l.source === "esri")).toBe(true);
    expect((await fetchMaps("/v1/arcgis/nothing/VectorTileServer")).status).toBe(404);
  });

  it("a missing asset is 404", async () => {
    const response = await fetchMaps(`/v1/tiles/basemap/${"b".repeat(64)}/1/1/0.mvt`);
    expect(response.status).toBe(404);
  });

  it("TileJSON returns the tile URL and zoom of the current asset", async () => {
    const response = await fetchMaps("/v1/tilesets/basemap.json");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { tiles: string[]; minzoom: number; maxzoom: number };
    expect(body.tiles).toEqual([`https://maps.queria.io/v1/tiles/basemap/${SHA}/{z}/{x}/{y}.mvt`]);
    expect(body.minzoom).toBe(0);
    expect(body.maxzoom).toBe(1);
  });

  it("a missing tileset is 404", async () => {
    const response = await fetchMaps("/v1/tilesets/nothing.json");
    expect(response.status).toBe(404);
  });

  it("the style's tiles point to the current tileset", async () => {
    const response = await fetchMaps("/v1/styles/light.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const style = (await response.json()) as {
      sources: Record<string, { tiles?: string[]; maxzoom?: number }>;
      layers: { id: string; type: string }[];
    };
    expect(style.sources.protomaps.tiles).toEqual([
      `https://maps.queria.io/v1/tiles/basemap/${SHA}/{z}/{x}/{y}.mvt`,
    ]);
    expect(style.sources["queria-city"].maxzoom).toBe(12);
    expect(style.sources.photo).toBeUndefined();
    expect(style.layers.some((l) => l.type === "fill")).toBe(true);
  });

  it.each(["light", "dark"])("serves the %s point map without icon sprites", async (theme) => {
    const path = `/v1/styles/mcp-${theme}.json`;
    const response = await fetchMaps(path);
    expect(response.status).toBe(200);
    const style = await response.json<StyleSpecification>();
    expect(validateStyleMin(style)).toEqual([]);
    expect(Object.keys(style.sources)).toEqual(["protomaps"]);
    expect(style.sources.protomaps).toMatchObject({
      tiles: [`https://maps.queria.io/v1/tiles/basemap/${SHA}/{z}/{x}/{y}.mvt`],
    });
    expect(style.layers.some((l) => l.id === "earth")).toBe(true);
    expect(style.sprite).toBeUndefined();
    const ids = style.layers.map((layer) => layer.id);
    expect(ids).toContain("queria-data");
    expect(ids.indexOf("places_locality")).toBeGreaterThan(ids.indexOf("queria-data"));
    expect((await fetchMaps(path + "?layers=road")).status).toBe(400);
  });

  describe("the point map with a lite archive", () => {
    const original = "c".repeat(64);
    const liteHandler = makeHandler(() => ({
      store,
      tilesets: async () =>
        new Map([
          ["basemap", { name: "basemap", sha256: original }],
          ["basemap-lite", { name: "basemap-lite", sha256: SHA }],
          ["boundaries", { name: "boundaries", sha256: original }],
          ["building", { name: "building", sha256: "b".repeat(64) }],
        ]),
      extents: async () => ({}),
    }));
    const get = (path: string) =>
      liteHandler.fetch(
        new Request(`https://maps.stg.queria.io/v1/${path}`),
        env,
        createExecutionContext(),
      );
    const liteUrl = `https://maps.queria.io/v1/tiles/basemap-lite/${SHA}/{z}/{x}/{y}.mvt`;

    it.each(["light", "dark"])(
      "uses only the lite tiles and the land color for %s",
      async (theme) => {
        const full = await (
          await fetchMaps(`/v1/styles/mcp-${theme}.json`)
        ).json<StyleSpecification>();
        const earth = full.layers.find((l) => l.id === "earth");
        expect(earth?.type).toBe("fill");
        const style = await (await get(`styles/mcp-${theme}.json`)).json<StyleSpecification>();
        expect(validateStyleMin(style)).toEqual([]);
        expect(style.sources).toEqual({
          protomaps: { ...full.sources.protomaps, tiles: [liteUrl] },
        });
        expect(style.layers.find((l) => l.id === "background")).toMatchObject({
          paint: { "background-color": earth?.type === "fill" && earth.paint?.["fill-color"] },
        });
        expect(style.layers.some((l) => l.id === "earth")).toBe(false);
        const layers = style.layers.flatMap((l) =>
          "source-layer" in l ? [l["source-layer"]] : [],
        );
        expect(new Set(layers)).toEqual(new Set(["water", "places", "boundaries"]));
      },
    );

    it("serves the lite tiles, including empty tiles, and advertises immutable URLs", async () => {
      const tile = await get(`tiles/basemap-lite/${SHA}/1/1/0.mvt`);
      expect(tile.status).toBe(200);
      expect(tile.headers.get("Cache-Control")).toContain("immutable");
      expect((await tile.arrayBuffer()).byteLength).toBeGreaterThan(0);
      const empty = await get(`tiles/basemap-lite/${SHA}/1/0/0.mvt`);
      expect(empty.status).toBe(200);
      expect((await empty.arrayBuffer()).byteLength).toBe(0);
      expect(await (await get("tilesets/basemap-lite.json")).json()).toMatchObject({
        tiles: [liteUrl],
      });
      expect((await get("tiles/basemap-lite/1/1/0.pbf")).status).toBe(200);
    });
  });

  it("the aerial photo style overlays only labels on the photo", async () => {
    const response = await fetchMaps("/v1/styles/photo.json");
    expect(response.status).toBe(200);
    const style = (await response.json()) as {
      sources: Record<string, { type: string; tiles?: string[] }>;
      layers: { id: string; type: string }[];
    };
    expect(style.sources.photo.type).toBe("raster");
    expect(style.layers[0]).toMatchObject({ id: "photo", type: "raster" });
    // queria-data is the empty layer that marks the place for data
    expect(style.layers.slice(1).every((l) => l.type === "symbol" || l.id === "queria-data")).toBe(
      true,
    );
  });

  it("public data in layers overlays above roads and buildings and below labels", async () => {
    const response = await fetchMaps("/v1/styles/light.json?layers=zoning,flood");
    expect(response.status).toBe(200);
    const style = (await response.json()) as {
      sources: Record<string, { type: string; tiles?: string[] }>;
      layers: { id: string; type: string }[];
    };
    expect(style.sources["queria-zoning"].tiles).toEqual([
      `https://maps.queria.io/v1/tiles/zoning/${"d".repeat(64)}/{z}/{x}/{y}.mvt`,
    ]);
    // flood is the flood_inundation layer of the nlftp_hazard tileset
    const flood = style.layers.find((l) => l.id === "queria-flood") as {
      "source-layer"?: string;
      minzoom?: number;
    };
    expect(flood["source-layer"]).toBe("flood_inundation");
    expect(flood.minzoom).toBe(12);
    const ids = style.layers.map((l) => l.id);
    const firstSymbol = style.layers.findIndex((l) => l.type === "symbol");
    expect(ids.indexOf("queria-zoning")).toBeLessThan(ids.indexOf("queria-flood"));
    expect(ids.slice(firstSymbol - 2, firstSymbol)).toEqual(["queria-flood-line", "queria-data"]);
  });

  it("draws the poi layer by group, in place of the basemap's own points of interest", async () => {
    const plain = (await (await fetchMaps("/v1/styles/light.json")).json()) as {
      layers: { id: string; "source-layer"?: string }[];
    };
    expect(plain.layers.some((l) => l["source-layer"] === "pois")).toBe(true);
    const response = await fetchMaps("/v1/styles/light.json?layers=poi&poi=food,medical");
    expect(response.status).toBe(200);
    const style = (await response.json()) as {
      sources: Record<string, { tiles?: string[]; maxzoom?: number }>;
      layers: { id: string; filter?: unknown; "source-layer"?: string }[];
      sprite: unknown;
    };
    expect(style.sources["queria-poi"].maxzoom).toBe(16);
    expect(style.sources["queria-poi"].tiles).toEqual([
      `https://maps.queria.io/v1/tiles/poi/${"e".repeat(64)}/{z}/{x}/{y}.mvt`,
    ]);
    expect(style.layers.find((l) => l.id === "queria-poi")?.filter).toEqual([
      "in",
      ["get", "group"],
      ["literal", ["food", "medical"]],
    ]);
    expect(style.sprite).toEqual([
      { id: "default", url: "https://maps.queria.io/v1/sprites/light" },
      { id: "poi", url: "https://maps.queria.io/v1/sprites/poi" },
    ]);
    // The basemap keeps its stations and natural features, and leaves its shops to the poi layer
    const pois = style.layers.find((l) => l["source-layer"] === "pois");
    const kept = (pois?.filter as [string, unknown, [string, unknown, [string, string[]]]]).at(
      -1,
    ) as [string, unknown, [string, string[]]];
    expect(kept[2][1]).toContain("station");
    expect(kept[2][1]).not.toContain("restaurant");
    expect((await fetchMaps("/v1/styles/light.json?layers=poi&poi=nothing")).status).toBe(400);
    // Places with no one there show only when asked for
    const all = (await (await fetchMaps("/v1/styles/light.json?layers=poi")).json()) as {
      layers: { id: string; filter?: unknown }[];
    };
    expect(all.layers.find((l) => l.id === "queria-poi")?.filter).toEqual([
      "!=",
      ["get", "group"],
      "facility",
    ]);
    // A later overlay does not cover the poi names
    const flood = (await (await fetchMaps("/v1/styles/light.json?layers=poi,flood")).json()) as {
      layers: { id: string }[];
    };
    const ids = flood.layers.map((l) => l.id);
    expect(ids.indexOf("queria-flood")).toBeLessThan(ids.indexOf("queria-poi"));
    // The embed page takes the same groups
    const embed = await (await fetchMaps("/v1/embed?layers=poi&poi=food")).text();
    expect(embed).toContain('["literal",["food"]]');
    expect((await fetchMaps("/v1/embed?layers=poi&poi=nothing")).status).toBe(400);
  });

  it("hazard layers read one nlftp_hazard source, a layer per table", async () => {
    const response = await fetchMaps(
      "/v1/styles/light.json?layers=tsunami_inundation,landslide_hazard_area",
    );
    expect(response.status).toBe(200);
    const style = (await response.json()) as {
      sources: Record<string, unknown>;
      layers: { id: string; source?: string; "source-layer"?: string }[];
    };
    expect(Object.keys(style.sources).filter((s) => s.startsWith("queria-nlftp"))).toEqual([
      "queria-nlftp_hazard",
    ]);
    expect((style.sources["queria-nlftp_hazard"] as { tiles: string[] }).tiles).toEqual([
      `https://maps.queria.io/v1/tiles/nlftp_hazard/${"f".repeat(64)}/{z}/{x}/{y}.mvt`,
    ]);
    const layer = (id: string) => style.layers.find((l) => l.id === id)?.["source-layer"];
    expect(layer("queria-tsunami_inundation")).toBe("tsunami_inundation");
    expect(layer("queria-landslide_hazard_area")).toBe("landslide_hazard_area");
  });

  it("facilities are circles and school districts outlines", async () => {
    const style = (await (
      await fetchMaps("/v1/styles/light.json?layers=school,elementary_school_district")
    ).json()) as { layers: { id: string; type: string; "source-layer"?: string }[] };
    const layer = (id: string) => style.layers.find((l) => l.id === id);
    expect(layer("queria-school")).toMatchObject({ type: "circle", "source-layer": "school" });
    expect(layer("queria-elementary_school_district")).toMatchObject({
      type: "line",
      "source-layer": "elementary_school_district",
    });
  });

  it("location_optimization reads the mlit_city_planning tileset", async () => {
    const style = (await (
      await fetchMaps("/v1/styles/light.json?layers=location_optimization")
    ).json()) as {
      sources: Record<string, { tiles?: string[]; minzoom?: number }>;
      layers: { id: string; "source-layer"?: string }[];
    };
    expect(style.sources["queria-mlit_city_planning"].tiles).toEqual([
      `https://maps.queria.io/v1/tiles/mlit_city_planning/${"9".repeat(64)}/{z}/{x}/{y}.mvt`,
    ]);
    expect(style.sources["queria-mlit_city_planning"].minzoom).toBe(8);
    expect(
      style.layers.find((l) => l.id === "queria-location_optimization")?.["source-layer"],
    ).toBe("location_optimization");
  });

  it("unknown layers is 400, layers with no tileset is 500", async () => {
    expect((await fetchMaps("/v1/styles/light.json?layers=nothing")).status).toBe(400);
    expect((await fetchMaps("/v1/styles/light.json?layers=land_price")).status).toBe(500);
    expect((await fetchMaps("/v1/embed?layers=nothing")).status).toBe(400);
  });

  it("the style is 500 when the tileset cannot be read", async () => {
    const broken = makeHandler(() => ({
      store,
      tilesets: () => Promise.reject(new Error("unavailable")),
      extents: () => Promise.reject(new Error("unavailable")),
    }));
    const response = await broken.fetch(
      new Request("https://maps.queria.io/v1/styles/dark.json"),
      env,
      createExecutionContext(),
    );
    expect(response.status).toBe(500);
  });

  it("the embed page returns with the style written in", async () => {
    const response = await fetchMaps(`/v1/embed?q=${encodeURIComponent("東京駅")}&style=photo`);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("cyberjapandata.gsi.go.jp");
    // q is looked up by the Worker in places, and the place is written into the page
    expect(html).toContain('"marker":[139.767,35.681]');
    expect(html).toContain('"label":"東京駅 東京都千代田区丸の内一丁目"');
    expect(html).not.toContain("places.queria.io");
  });

  it("forwards a browser key to the place lookup only as a header", async () => {
    const key = "qa_" + "a".repeat(32);
    let checked = false;
    const places = {
      async fetch(input: RequestInfo | URL, init?: RequestInit) {
        const req = new Request(input, init);
        checked = !req.url.includes(key) && req.headers.get("authorization") === "Bearer " + key;
        return Response.json({ results: [{ name: "Test", longitude: 139, latitude: 35 }] });
      },
    } as Fetcher;
    const response = await handler.fetch(
      new Request("https://maps.queria.io/v1/embed?q=test&key=" + key),
      { ...env, PLACES: places },
      createExecutionContext(),
    );
    expect(checked).toBe(true);
    expect(await response.text()).not.toContain(key);
  });

  it("embed asks places for the language of the page even with an English browser", async () => {
    const response = await handler.fetch(
      new Request("https://maps.queria.io/v1/embed?q=東京駅", {
        headers: { "Accept-Language": "en-US" },
      }),
      env,
      createExecutionContext(),
    );
    const html = await response.text();
    expect(html).toContain('<html lang="ja">');
    expect(html).toContain('"label":"東京駅 東京都千代田区丸の内一丁目"');
  });

  it("a place found by embed's q is centered before center", async () => {
    const response = await fetchMaps(
      `/v1/embed?q=${encodeURIComponent("東京駅")}&center=34.7,135.5`,
    );
    expect(await response.text()).toContain('"center":[139.767,35.681]');
  });

  it("embed's q that places does not find is looked up as an address in the geocoder", async () => {
    const response = await fetchMaps(
      `/v1/embed?q=${encodeURIComponent("東京都千代田区紀尾井町1-3")}`,
    );
    const html = await response.text();
    expect(html).toContain('"center":[139.737,35.68]');
    expect(html).toContain('"label":"東京都千代田区紀尾井町1-3"');
  });

  it("an embed page that places refused has no pin and is not put in the cache", async () => {
    const response = await fetchMaps(`/v1/embed?q=${encodeURIComponent("上限")}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toContain('"marker":null');
  });

  it("embed's q is looked up with the Referer of the page that holds the iframe", async () => {
    const response = await handler.fetch(
      new Request(`https://maps.queria.io/v1/embed?q=${encodeURIComponent("新宿駅")}`, {
        headers: { Referer: "https://example.com/access" },
      }),
      env,
      createExecutionContext(),
    );
    expect(await response.text()).toContain('"marker":[139.7,35.69]');
  });

  it("embed text does not close a script tag", async () => {
    const response = await fetchMaps(`/v1/embed?q=${encodeURIComponent("</script><b>")}`);
    expect(await response.text()).not.toContain("</script><b>");
  });

  it.each(["style=other", "zoom=30", "center=abc", "marker=1", "center=35.681,", "marker=,"])(
    "unreadable embed argument %s is 400",
    async (query) => {
      const response = await fetchMaps(`/v1/embed?${query}`);
      expect(response.status).toBe(400);
    },
  );

  describe("Key", () => {
    const calls: { api: string; key: string | null }[] = [];
    const keys = {
      check: async ({ api, key }: { api: string; key: string | null }) => {
        calls.push({ api, key });
        return key === "qa_bad"
          ? {
              ok: false as const,
              status: 401 as const,
              code: "invalid_key" as const,
              message: "invalid",
            }
          : { ok: true as const, tier: key ? ("free" as const) : ("trial" as const) };
      },
    };
    const fetchWithKeys = (path: string) =>
      handler.fetch(
        new Request(`https://maps.queria.io${path}`),
        { ...env, KEYS: keys },
        createExecutionContext(),
      );

    it("counts style loads, and an invalid key is 401", async () => {
      calls.length = 0;
      expect((await fetchWithKeys("/v1/styles/light.json?key=qa_ok")).status).toBe(200);
      expect(calls).toEqual([{ api: "maps", key: "qa_ok" }]);
      const bad = await fetchWithKeys("/v1/styles/light.json?key=qa_bad");
      expect(bad.status).toBe(401);
      expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("invalid_key");
    });

    it("a call over the limit is 429 with Retry-After", async () => {
      const over = {
        check: async () => ({
          ok: false as const,
          status: 429 as const,
          code: "rate_limited" as const,
          message: "Too many calls",
          retryAfter: 12,
        }),
      };
      const response = await handler.fetch(
        new Request("https://maps.queria.io/v1/styles/light.json?key=qa_ok"),
        { ...env, KEYS: over },
        createExecutionContext(),
      );
      expect(response.status).toBe(429);
      expect(response.headers.get("Retry-After")).toBe("12");
      expect(response.headers.get("Access-Control-Expose-Headers")).toBe("Retry-After");
    });

    it("no key is counted as a trial", async () => {
      calls.length = 0;
      expect((await fetchWithKeys("/v1/embed")).status).toBe(200);
      expect(calls).toEqual([{ api: "maps", key: null }]);
    });

    it("checks lite TileJSON, fixed tile URLs and keys supplied on point styles", async () => {
      calls.length = 0;
      expect((await fetchWithKeys("/v1/styles/mcp-light.json")).status).toBe(200);
      expect(calls).toEqual([]);
      for (const path of [
        "styles/mcp-dark.json",
        "tilesets/basemap-lite.json",
        "tiles/basemap-lite/1/1/0.mvt",
      ]) {
        expect((await fetchWithKeys(`/v1/${path}?key=qa_bad`)).status).toBe(401);
      }
      expect(calls).toHaveLength(3);
    });

    it("a base style without a key is not checked", async () => {
      calls.length = 0;
      expect((await fetchWithKeys("/v1/styles/light.json")).status).toBe(200);
      expect((await fetchWithKeys("/v1/styles/dark.json")).status).toBe(200);
      // A client that joins an empty list
      expect((await fetchWithKeys("/v1/styles/light.json?layers=&poi=")).status).toBe(200);
      expect(calls).toEqual([]);
    });

    it("a style with layers or poi and no key is still checked", async () => {
      calls.length = 0;
      await fetchWithKeys("/v1/styles/light.json?layers=zoning");
      await fetchWithKeys("/v1/styles/light.json?poi=food");
      expect(calls).toEqual([
        { api: "maps", key: null },
        { api: "maps", key: null },
      ]);
    });

    it("stg's host checks the key too", async () => {
      calls.length = 0;
      await handler.fetch(
        new Request("https://maps.stg.queria.io/v1/styles/dark.json?layers=flood"),
        { ...env, KEYS: keys },
        createExecutionContext(),
      );
      expect(calls).toEqual([{ api: "maps", key: null }]);
    });

    it("tiles at fixed URLs need a key and are counted by session", async () => {
      const seen: unknown[] = [];
      const recording = {
        check: async (input: { key: string | null; session?: string | null }) => {
          seen.push({ key: input.key, session: input.session });
          return keys.check({ api: "maps", key: input.key });
        },
      };
      const fetchRecorded = (path: string) =>
        handler.fetch(
          new Request(`https://maps.queria.io${path}`),
          { ...env, KEYS: recording },
          createExecutionContext(),
        );
      expect((await fetchRecorded("/v1/tiles/nlftp_boundary/1/1/0.pbf?key=qa_ok")).status).toBe(
        200,
      );
      expect(
        (await fetchRecorded("/v1/arcgis/did/VectorTileServer/tile/1/0/1.pbf?key=qa_bad")).status,
      ).toBe(401);
      expect((await fetchRecorded("/v1/arcgis/did/VectorTileServer?key=qa_ok")).status).toBe(200);
      expect((await fetchRecorded("/v1/tiles/basemap/1/1/0.mvt?key=qa_bad")).status).toBe(401);
      expect(seen).toEqual([
        { key: "qa_ok", session: "desktop-tiles" },
        { key: "qa_bad", session: "desktop-tiles" },
        { key: "qa_ok", session: undefined },
        { key: "qa_bad", session: "desktop-tiles" },
      ]);
    });

    it("tiles are not counted", async () => {
      calls.length = 0;
      expect((await fetchWithKeys(`/v1/tiles/basemap/${SHA}/1/1/0.mvt?key=qa_bad`)).status).toBe(
        200,
      );
      expect(calls).toEqual([]);
    });
  });

  it.each([
    "size=5000x10",
    "zoom=30",
    "markers=abc",
    "",
    "scale=3&center=35,139",
    "center=35.681,",
  ])("unreadable static image argument %s is 400", async (query) => {
    const response = await fetchMaps(`/v1/static?${query}`);
    expect(response.status).toBe(400);
  });
});
