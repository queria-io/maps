import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NotFoundError } from "@queria-io/fdl";
import { beforeAll, describe, expect, it } from "vitest";

import { indexTilesets, tilePart, type Tileset } from "../src/dataset";
import { makeHandler } from "../src/index";

// Synthetic points in adjacent parts, near (140, 35) at zoom 14 and (141, 36) at zoom 16.
import west from "./fixture-part-west.pmtiles";
import east from "./fixture-part-east.pmtiles";

const WEST = "cb87bab0215226180f07a4a274e32a46b2a487322e08261d944212d962a83557";
const EAST = "48e0ea5da670c4764ddf3807b8981633f96101f52a7674a25ab7c1fd89ff9a84";
const VERSION = "b813e3f8acf47dd694dc0d9f9426bf4072842713576727a2b98755b7e13e4221";
const ROWS = [
  { name: "parcel", part: "6/56/25", sha256: WEST },
  { name: "parcel", part: "6/57/25", sha256: EAST },
  { name: "basemap", sha256: "a".repeat(64) },
  { name: "boundaries", part: null, sha256: "b".repeat(64) },
];

describe("Zoom-6 parts", () => {
  it.each([
    [5, 28, 12, undefined],
    [6, 56, 25, "6/56/25"],
    [14, 14591, 6655, "6/56/25"],
    [14, 14592, 6656, "6/57/26"],
    [22, 4194303, 4194303, "6/63/63"],
  ])("maps tile %i/%i/%i to its part", (z, x, y, part) => {
    expect(tilePart(z, x, y)).toBe(part);
  });

  it("indexes parts and derives the same version in either row order", async () => {
    const expected = {
      name: "parcel",
      version: VERSION,
      parts: new Map([
        ["6/56/25", WEST],
        ["6/57/25", EAST],
      ]),
    };
    const indexed = await indexTilesets(ROWS);
    expect(indexed.get("parcel")).toEqual(expected);
    expect((await indexTilesets([...ROWS].reverse())).get("parcel")).toEqual(expected);
    expect(indexed.get("basemap")).toEqual({ name: "basemap", sha256: "a".repeat(64) });
    expect(indexed.get("boundaries")).toEqual({ name: "boundaries", sha256: "b".repeat(64) });
    expect((await indexTilesets(ROWS.slice(1))).get("parcel")).not.toMatchObject({
      version: VERSION,
    });
  });
});

describe("Partitioned dataset tilesets", () => {
  const url = `https://maps.queria.io/v1/tiles/parcel/${VERSION}`;
  const reads: string[] = [];
  let current: Map<string, Tileset>;
  const assets = new Map([
    [`assets/${WEST}`, west],
    [`assets/${EAST}`, east],
  ]);
  const store = {
    text: async () => null,
    size: async () => null,
    range: async (key: string, offset: number, length: number) => {
      reads.push(key);
      const data = assets.get(key);
      if (!data) throw new NotFoundError(key);
      return data.slice(offset, offset + length);
    },
  };
  const handler = makeHandler(() => ({
    store,
    tilesets: async () => current,
    extents: async () => ({}),
  }));
  const fetchMaps = async (url: string) => {
    const ctx = createExecutionContext();
    const response = await handler.fetch(new Request(url), env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };

  beforeAll(async () => {
    current = await indexTilesets(ROWS);
  });

  it("reads a tile from the asset of each part", async () => {
    reads.length = 0;
    const first = await fetchMaps(`${url}/14/14563/6489.mvt`);
    expect(first.status).toBe(200);
    expect((await first.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([`assets/${WEST}`]));
    reads.length = 0;
    const second = await fetchMaps(`${url}/16/58436/25735.mvt`);
    expect(second.status).toBe(200);
    expect((await second.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([`assets/${EAST}`]));
  });

  it("serves and caches the current part for a superseded version with a cached tile", async () => {
    const path = `${url}/14/14563/6489.mvt`;
    const expected = await fetchMaps(path);
    expect(expected.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    const tile = await expected.arrayBuffer();
    expect(tile.byteLength).toBeGreaterThan(0);
    const before = current;
    try {
      current = await indexTilesets(
        ROWS.map((row) => (row.part === "6/56/25" ? { ...row, sha256: EAST } : row)),
      );
      const previous = current.get("parcel");
      if (!previous || !("version" in previous)) throw new Error("Missing partitioned fixture");
      const previousPath = path.replace(VERSION, previous.version);
      const old = await fetchMaps(previousPath);
      expect(old.status).toBe(200);
      expect((await old.arrayBuffer()).byteLength).toBe(0);
      expect(await caches.default.match(`${previousPath}?asset=${EAST}`)).toBeDefined();

      current = before;
      const updated = await fetchMaps(previousPath);
      expect(updated.status).toBe(200);
      expect(updated.headers.get("Cache-Control")).toBe("public, max-age=300");
      expect(await updated.arrayBuffer()).toEqual(tile);
      const cached = await caches.default.match(`${previousPath}?asset=${WEST}&stale=1`);
      expect(cached?.headers.get("Cache-Control")).toBe("public, max-age=300");
      expect(await cached?.arrayBuffer()).toEqual(tile);
    } finally {
      current = before;
    }
  });

  it("uses the short cache lifetime for a superseded version with the same part", async () => {
    const path = `${url}/14/14563/6489.mvt`;
    const original = await fetchMaps(path);
    expect(original.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    const before = current;
    try {
      current = await indexTilesets(ROWS.filter((row) => row.part !== "6/57/25"));
      const stale = await fetchMaps(path);
      expect(stale.headers.get("Cache-Control")).toBe("public, max-age=300");
      expect(await stale.arrayBuffer()).toEqual(await original.arrayBuffer());
    } finally {
      current = before;
    }
  });

  it.each(["14/0/0.mvt", "5/28/12.mvt"])(
    "returns an empty tile at %s without reading an asset",
    async (path) => {
      reads.length = 0;
      const response = await fetchMaps(`${url}/${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/vnd.mapbox-vector-tile");
      expect((await response.arrayBuffer()).byteLength).toBe(0);
      expect(reads).toEqual([]);
    },
  );

  it("combines the parts' zoom and bounds in TileJSON and the style source", async () => {
    const extent = { minzoom: 14, maxzoom: 16, bounds: [140, 35, 141, 36] };
    const tiles = [`${url}/{z}/{x}/{y}.mvt`];
    const tileJSON = await fetchMaps("https://maps.queria.io/v1/tilesets/parcel.json");
    expect(tileJSON.status).toBe(200);
    expect(await tileJSON.json()).toMatchObject({
      ...extent,
      tiles,
      attribution: "Fixture attribution",
      vector_layers: [
        {
          id: "parcel",
          minzoom: 14,
          maxzoom: 16,
          fields: { land_number: "String", estimated: "Boolean" },
        },
      ],
    });
    const style = await fetchMaps("https://maps.partitions.test/v1/styles/light.json");
    expect(style.status).toBe(200);
    expect(await style.json()).toMatchObject({
      sources: { "queria-parcel": { ...extent, tiles, type: "vector" } },
    });
  });
});
