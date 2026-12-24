import { describe, expect, it } from "vitest";

import { assetSource, type RangeCache } from "../src/api/dataset";
import { openDataset } from "../src/dataset";
// One row: basemap, "a" x 64
import tilesets from "./fixture-tilesets.parquet";

const VERSION = "01a2a7cb-b16d-7c09-b116-bf63421c36b1";
const DATA_FILE = "tables/tilesets/tilesets.parquet";
const TEXTS: Record<string, string> = {
  "refs/heads/main": VERSION,
  "fdl.json": JSON.stringify({ fdl: "0.1", id: "test", data_dir: "tables/" }),
  [`versions/${VERSION}/version.json`]: JSON.stringify({
    fdl: "0.1",
    id: VERSION,
    seq: 1,
    parents: [],
    created_at: "2026-12-24T00:00:00Z",
  }),
  [`versions/${VERSION}/tables.json`]: JSON.stringify({
    tables: {
      "tilesets.tilesets": {
        files: [{ path: "tilesets/tilesets.parquet", rows: 1, bytes: tilesets.byteLength }],
        columns: [
          { id: 1, name: "name", type: "varchar", nullable: true },
          { id: 2, name: "sha256", type: "varchar", nullable: true },
        ],
      },
    },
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

  it("keeps a range of an asset once", async () => {
    const cache = memoryCache();
    const source = openDataset("queria/maps", countingStore().store, cache);
    await assetSource(source.store, "a".repeat(64), source.cache).getBytes(0, 4);
    expect(cache.kept.size).toBe(1);
  });
});
