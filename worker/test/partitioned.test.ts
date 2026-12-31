import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NotFoundError } from "@queria-io/fdl-files";
import { beforeEach, describe, expect, it } from "vitest";

import { tileSection } from "../src/dataset";
import { makeHandler } from "../src/index";

// Real section archives near (140, 35) and (141, 36), and the bodies that reference them.
import east from "./fixture-part-east.pmtiles";
import updatedWest from "./fixture-part-west-new.pmtiles";
import west from "./fixture-part-west.pmtiles";
import currentBody from "./fixture-section-body-current.pmtiles";
import oldBody from "./fixture-section-body-old.pmtiles";

const WEST = "cb87bab0215226180f07a4a274e32a46b2a487322e08261d944212d962a83557";
const EAST = "48e0ea5da670c4764ddf3807b8981633f96101f52a7674a25ab7c1fd89ff9a84";
const UPDATED_WEST = "87916c75473488bd29faf3903d03b230539c95cc459a31ad3ab5a56dbb64493b";
const OLD = "cbd2c63f6041eb36a64fa729a55668db074a45cd2ab5dbac695cc93fe1533db9";
const CURRENT = "1849f608393751b3eabf67968ef035e30ea26020ae67bb59cb31b0c402bb96a2";

describe("Zoom-8 sections", () => {
  it.each([
    [7, 113, 50, undefined],
    [8, 227, 101, "8/227/101"],
    [14, 14591, 6527, "8/227/101"],
    [14, 14592, 6528, "8/228/102"],
    [22, 4194303, 4194303, "8/255/255"],
  ])("maps tile %i/%i/%i to its section", (z, x, y, section) => {
    expect(tileSection(z, x, y)).toBe(section);
  });
});

describe("Sectioned PMTiles assets", () => {
  const origin = "https://maps.sections.test";
  const tileURL = (digest: string, coordinate: string) =>
    `${origin}/v1/tiles/parcel/${digest}/${coordinate}.mvt`;
  const westTile = "14/14563/6489";
  const eastTile = "16/58436/25735";
  const reads: string[] = [];
  let tilesetReads = 0;
  const assets = new Map([
    [`assets/${WEST}`, west],
    [`assets/${EAST}`, east],
    [`assets/${UPDATED_WEST}`, updatedWest],
    [`assets/${CURRENT}`, currentBody],
    [`assets/${OLD}`, oldBody],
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
    tilesets: async () => {
      tilesetReads++;
      return new Map([
        ["parcel", { name: "parcel", sha256: CURRENT }],
        ["basemap", { name: "basemap", sha256: "a".repeat(64) }],
        ["boundaries", { name: "boundaries", sha256: "b".repeat(64) }],
      ]);
    },
    extents: async () => ({}),
  }));
  const fetchMaps = async (url: string) => {
    const ctx = createExecutionContext();
    const response = await handler.fetch(new Request(url), env, ctx);
    await waitOnExecutionContext(ctx);
    return response;
  };

  beforeEach(() => {
    reads.length = 0;
    tilesetReads = 0;
  });

  it("follows the body metadata and reuses its section map for other tiles", async () => {
    const first = await fetchMaps(tileURL(CURRENT, westTile));
    expect(first.status).toBe(200);
    expect((await first.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(reads).toContain(`assets/${UPDATED_WEST}`);
    expect(
      reads.every((key) => [CURRENT, UPDATED_WEST].some((sha) => key === `assets/${sha}`)),
    ).toBe(true);

    reads.length = 0;
    const second = await fetchMaps(tileURL(CURRENT, eastTile));
    expect(second.status).toBe(200);
    expect((await second.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([`assets/${EAST}`]));
    expect(tilesetReads).toBe(0);
  });

  it("returns the old section at its immutable URL after the current body changes", async () => {
    const historicalURL = tileURL(OLD, westTile);
    const previous = await fetchMaps(historicalURL);
    expect(previous.status).toBe(200);
    expect(previous.headers.get("Cache-Control")).toContain("immutable");
    const original = Array.from(new Uint8Array(await previous.arrayBuffer()));
    expect(original.length).toBeGreaterThan(0);
    expect(reads).toContain(`assets/${OLD}`);
    expect(reads).toContain(`assets/${WEST}`);

    const current = await fetchMaps(tileURL(CURRENT, westTile));
    expect(current.status).toBe(200);
    expect(current.headers.get("Cache-Control")).toContain("immutable");
    expect(Array.from(new Uint8Array(await current.arrayBuffer()))).not.toEqual(original);
    const cached = await caches.default.match(historicalURL);
    expect(Array.from(new Uint8Array((await cached?.arrayBuffer()) ?? new ArrayBuffer(0)))).toEqual(
      original,
    );
    expect(tilesetReads).toBe(0);
  });

  it.each(["14/0/0", "7/113/50"])(
    "returns an empty tile at %s without reading any section",
    async (coordinate) => {
      const response = await fetchMaps(tileURL(CURRENT, coordinate));
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/vnd.mapbox-vector-tile");
      expect(response.headers.get("Cache-Control")).toContain("immutable");
      expect((await response.arrayBuffer()).byteLength).toBe(0);
      expect(reads.every((key) => key === `assets/${CURRENT}`)).toBe(true);
    },
  );

  it("reads a standalone PMTiles asset on a section-capable tileset's URL", async () => {
    const response = await fetchMaps(tileURL(WEST, westTile));
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([`assets/${WEST}`]));
  });

  it("uses the body header and metadata for TileJSON and the style without reading sections", async () => {
    const extent = { minzoom: 14, maxzoom: 16, bounds: [140, 35, 141, 36] };
    const tiles = [`https://maps.queria.io/v1/tiles/parcel/${CURRENT}/{z}/{x}/{y}.mvt`];
    const tileJSON = await fetchMaps(`${origin}/v1/tilesets/parcel.json`);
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
    const style = await fetchMaps(`${origin}/v1/styles/light.json`);
    expect(style.status).toBe(200);
    expect(await style.json()).toMatchObject({
      sources: {
        "queria-parcel": { ...extent, tiles, attribution: "Fixture attribution", type: "vector" },
      },
    });
    expect(reads.every((key) => key === `assets/${CURRENT}`)).toBe(true);
  });
});
