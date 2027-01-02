import { createHash } from "node:crypto";
import iceberg from "./iceberg.json";
import { modern } from "./modern";
import { describe, expect, it } from "vitest";

import { assetSource, type RangeCache } from "../src/api/dataset";
import { openDataset } from "../src/dataset";
// One row: basemap, "a" x 64
import tilesets from "./fixture-tilesets.parquet";

const VERSION = "01a2a7cb-b16d-7c09-b116-bf63421c36b1";
const DATA_FILE = "tables/tilesets/tilesets.parquet";
const MANIFEST = JSON.stringify({
  $schema: "https://fdl.queria.io/profiles/2/datapackage.json",
  "fdl:id": "01900000-0000-7000-8000-000000000001",
  name: "maps",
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
});
const HASH = "sha256:" + createHash("sha256").update(MANIFEST).digest("hex");
const TEXTS: Record<string, string> = {
  "datapackage.json": JSON.stringify({
    name: "maps",
    resources: [
      {
        path: `commits/${VERSION}.json`,
        hash: HASH,
        "fdl:version": "1.0.0",
        "fdl:commit": VERSION,
      },
    ],
  }),
  [`commits/${VERSION}.json`]: MANIFEST,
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

// FDL bcc0182. Only the requested table's objects are present.
// The second row ("old") was removed with a deletion vector.
it.each(["with fdl:id", "as FDL publishes now"])(
  "reads a pinned Iceberg tileset %s and omits deleted rows",
  async (kind) => {
    const fixture = new Map<string, Uint8Array>(
      Object.entries(iceberg).map(([key, value]) => [
        key,
        Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
      ]),
    );
    const files = kind === "as FDL publishes now" ? await modern(fixture) : fixture;
    const tilesets = await openDataset(
      "queria/maps",
      {
        text: async (key) => (files.has(key) ? new TextDecoder().decode(files.get(key)) : null),
        size: async (key) => files.get(key)?.byteLength ?? null,
        range: async (key, offset, length) => {
          const file = files.get(key);
          if (!file) throw new Error(key);
          return new Uint8Array(file.slice(offset, offset + length)).buffer;
        },
      },
      memoryCache(),
    ).tilesets();
    expect(tilesets).toEqual(new Map([["basemap", { name: "basemap", sha256: "a".repeat(64) }]]));
  },
);
