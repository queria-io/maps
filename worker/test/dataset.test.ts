import iceberg from "./iceberg.json";
import { describe, expect, it } from "vitest";

import { assetSource, type RangeCache } from "../src/api/dataset";
import { openDataset } from "../src/dataset";
// One row: basemap, "a" x 64
import tilesets from "./fixture-tilesets.parquet";

const VERSION = "01a2a7cb-b16d-7c09-b116-bf63421c36b1";
const DATA_FILE = "tables/tilesets/tilesets.parquet";
const TEXTS: Record<string, string> = {
  "datapackage.json": JSON.stringify({
    resources: [{ path: `commits/${VERSION}.json`, "fdl:version": "1.0.0", "fdl:commit": VERSION }],
  }),
  [`commits/${VERSION}.json`]: JSON.stringify({
    $schema: "https://fdl.queria.io/profiles/2/datapackage.json",
    "fdl:commit": VERSION,
    created: "2026-12-24T00:00:00Z",
    resources: [
      {
        name: "tilesets.tilesets",
        "fdl:files": [{ path: DATA_FILE, rows: 1, bytes: tilesets.byteLength }],
        schema: {
          fields: [
            { name: "name", "fdl:id": 1, "fdl:type": "varchar" },
            { name: "sha256", "fdl:id": 2, "fdl:type": "varchar" },
          ],
        },
      },
    ],
  }),
};

const memoryCache = (): RangeCache & { kept: Map<string, Response> } => {
  const kept = new Map<string, Response>();
  return {
    kept,
    match: async (at) => kept.get(String(at))?.clone(),
    put: async (at, response) => {
      kept.set(String(at), response.clone());
    },
  };
};

const countingStore = () => {
  const reads: string[] = [];
  return {
    reads,
    store: {
      text: async (key: string) => {
        reads.push(key);
        return TEXTS[key] ?? null;
      },
      size: async () => null,
      range: async (key: string, offset: number, length: number) => {
        reads.push(key);
        return tilesets.slice(offset, offset + length);
      },
    },
  };
};

describe("openDataset", () => {
  it("reads the tilesets from the colo's cache when another isolate has read them", async () => {
    const cache = memoryCache();
    const first = countingStore();
    const second = countingStore();
    const expected = new Map([["basemap", { name: "basemap", sha256: "a".repeat(64) }]]);
    expect(await openDataset("queria/maps", first.store, cache).tilesets()).toEqual(expected);
    expect(first.reads).toContain(DATA_FILE);
    expect(await openDataset("queria/maps", second.store, cache).tilesets()).toEqual(expected);
    expect(second.reads).toEqual([]);
  });

  it("rechecks the Atlas pointer even with a warm cache and rejects a missing release", async () => {
    const { store, reads } = countingStore();
    let pointer: string | null = TEXTS["datapackage.json"];
    const read = store.text;
    store.text = async (key) => {
      if (key !== "datapackage.json") return read(key);
      reads.push(key);
      return pointer as string;
    };
    const source = openDataset("queria/maps", store, memoryCache());
    const old = await source.tilesets();
    const initial = await source.atlasTilesets();
    expect(initial).toEqual(old);
    reads.length = 0;
    expect(await source.atlasTilesets()).toBe(initial);
    expect(reads).toEqual(["datapackage.json"]);
    pointer = pointer.replaceAll(VERSION, "01a2a7cb-b16d-7c09-b116-bf63421c36b2");
    await expect(source.atlasTilesets()).rejects.toThrow();
    pointer = null;
    await expect(source.atlasTilesets()).rejects.toThrow();
    pointer = TEXTS["datapackage.json"];
    expect(await source.atlasTilesets()).toEqual(initial);
    expect(await source.tilesets()).toBe(old);
  });

  it("uses one verified Atlas parquet and rejects an altered digest", async () => {
    for (const valid of [true, false]) {
      const { store, reads } = countingStore();
      const text = store.text;
      store.text = async (key) => {
        const raw = await text(key);
        if (!key.startsWith("commits/")) return raw;
        const doc = JSON.parse(raw);
        const sha = await crypto.subtle.digest("SHA-256", tilesets);
        doc.resources[0]["fdl:files"][0].hash =
          "sha256:" +
          (valid
            ? Array.from(new Uint8Array(sha), (b) => b.toString(16).padStart(2, "0")).join("")
            : "0".repeat(64));
        return JSON.stringify(doc);
      };
      const rows = openDataset("queria/maps", store, memoryCache()).atlasTilesets();
      if (valid) expect((await rows).get("basemap")?.sha256).toBe("a".repeat(64));
      else await expect(rows).rejects.toThrow("Invalid dataset snapshot");
      expect(reads).not.toContainEqual(expect.stringMatching(/^rest\//));
    }
  });

  it("keeps a range of an asset once", async () => {
    const cache = memoryCache();
    const source = openDataset("queria/maps", countingStore().store, cache);
    await assetSource(source.store, "a".repeat(64), source.cache).getBytes(0, 4);
    expect(cache.kept.size).toBe(1);
  });
});

// FDL bcc0182. Only the requested table's objects are present.
// The second row ("old") was removed with a deletion vector.
it("reads a pinned Iceberg tileset and omits deleted rows", async () => {
  const files = new Map(
    Object.entries(iceberg).map(([key, value]) => [
      key,
      Uint8Array.from(atob(value), (c) => c.charCodeAt(0)).buffer,
    ]),
  );
  const tilesets = await openDataset(
    "queria/maps",
    {
      text: async (key) => (files.has(key) ? new TextDecoder().decode(files.get(key)) : null),
      size: async (key) => files.get(key)?.byteLength ?? null,
      range: async (key, offset, length) => {
        const file = files.get(key);
        if (!file) throw new Error(key);
        return file.slice(offset, offset + length);
      },
    },
    memoryCache(),
  ).tilesets();
  expect(tilesets).toEqual(new Map([["basemap", { name: "basemap", sha256: "a".repeat(64) }]]));
});
