import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { selectBoundaryLayer } from "../src/boundary-layer";
import { makeHandler } from "../src/index";
import fixture from "./fixture.pmtiles";

function layer(name: string) {
  // Version, feature, name and extent. The name need not be first.
  const body = [
    120,
    2,
    18,
    9,
    24,
    1,
    34,
    5,
    9,
    128,
    1,
    128,
    1,
    10,
    name.length,
    ...new TextEncoder().encode(name),
    40,
    128,
    32,
  ];
  return [26, body.length, ...body];
}

describe("Atlas administrative boundaries", () => {
  const names = ["prefecture", "city", "small_area"];
  const data = Uint8Array.from(names.flatMap(layer)).buffer;
  it.each(names)("returns exactly the original %s layer", (name) => {
    const selected = selectBoundaryLayer(data, name);
    expect([...new Uint8Array(selected)]).toEqual(layer(name));
    expect(selectBoundaryLayer(selected, name)).toEqual(selected);
    expect(selectBoundaryLayer(selected, "missing").byteLength).toBe(0);
  });
  it("handles empty tiles and rejects truncated layers", () => {
    expect(selectBoundaryLayer(new ArrayBuffer(0), "city").byteLength).toBe(0);
    expect(() => selectBoundaryLayer(data.slice(0, -1), "small_area")).toThrow();
    expect(() => selectBoundaryLayer(Uint8Array.from([26, 2, 10, 50]).buffer, "city")).toThrow();
  });
  it("keeps the unfiltered tile and per-layer cache entries separate", async () => {
    const handler = makeHandler(() => ({
      store: {
        text: async () => null,
        size: async () => null,
        range: async (_key, offset, length) => fixture.slice(offset, offset + length),
      },
      tilesets: async () => new Map(),
      extents: async () => ({}),
    }));
    const get = async (query: string, enabled = "1") => {
      const context = createExecutionContext();
      const request = new Request(
        "https://atlas.test/v1/tiles/boundaries/" + "d".repeat(64) + "/0/0/0.mvt" + query,
      );
      const r = await handler.fetch(request, { ...env, ATLAS_ENABLED: enabled }, context);
      await waitOnExecutionContext(context);
      return r;
    };
    // The basemap fixture has no administrative layers.
    const full = await (await get("?layer=city", "0")).arrayBuffer();
    expect(full.byteLength).toBeGreaterThan(0);
    for (const name of names) {
      const response = await get("?ignored=1&layer=" + name);
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBe(0);
    }
    expect(await (await get("")).arrayBuffer()).toEqual(full);
    expect(await (await get("?layer=city", "0")).arrayBuffer()).toEqual(full);
    expect(await (await get("?layer=unknown", "0")).arrayBuffer()).toEqual(full);
    expect((await get("?layer=__proto__")).status).toBe(400);
    expect((await get("?layer=city&layer=city")).status).toBe(400);
  });
});
