import { createExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";

import worker, { makeHandler } from "../src/index";
import { NotFoundError } from "@queria-io/fdl-js";

// 本番の地図から z0〜1 だけを切り出したもの (`pmtiles extract … --maxzoom=1`)。
// タイルの実体があるのは 0/0/0 と、日本を含む 1/1/0 の 2 枚
import fixture from "./fixture.pmtiles";

const BASE = "https://assets.queria.io/basemap/tiles";

beforeAll(async () => {
  await env.BUCKET.put("basemap/japan-test.pmtiles", fixture);
  await env.BUCKET.put("boundaries/boundaries-test.pmtiles", fixture);
});

describe("境界のタイル", () => {
  it("boundaries/ のアーカイブから返す", async () => {
    const response = await exports.default.fetch(
      "https://assets.queria.io/boundaries/tiles/boundaries-test/1/1/0.mvt",
    );
    expect(response.status).toBe(200);
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("ほかの置き場は読まない", async () => {
    await env.BUCKET.put("duckdb-wasm/japan-test.pmtiles", fixture);
    const response = await exports.default.fetch(
      "https://assets.queria.io/duckdb-wasm/tiles/japan-test/1/1/0.mvt",
    );
    expect(response.status).toBe(404);
  });
});

describe("タイル", () => {
  it("実体のあるタイルを展開して返す", async () => {
    const response = await exports.default.fetch(`${BASE}/japan-test/1/1/0.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/vnd.mapbox-vector-tile");
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(0);
    // gzip のまま返すと maplibre が読めない
    expect([bytes[0], bytes[1]]).not.toEqual([0x1f, 0x8b]);
  });

  it("範囲外のタイルは本文の空な 200 を返す", async () => {
    const response = await exports.default.fetch(`${BASE}/japan-test/1/0/1.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    expect((await response.arrayBuffer()).byteLength).toBe(0);
  });

  it("アーカイブが読めないときは CORS ヘッダ付きの 502 を返す", async () => {
    await env.BUCKET.put("basemap/japan-broken.pmtiles", new Uint8Array(200));
    const response = await exports.default.fetch(`${BASE}/japan-broken/0/0/0.mvt`);
    expect(response.status).toBe(502);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it("無いアーカイブは 404 をキャッシュさせない", async () => {
    const response = await exports.default.fetch(`${BASE}/japan-missing/0/0/0.mvt`);
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  it.each([
    "/japan-test/0/1/0.mvt", // z0 に x=1 は無い
    "/japan-test/23/0/0.mvt",
    "/../secret/0/0/0.mvt",
    "/Japan/0/0/0.mvt",
    "/japan-test/0/0/0.pbf",
  ])("形の違うパス %s は 404", async (path) => {
    const response = await exports.default.fetch(`${BASE}${path}`);
    expect(response.status).toBe(404);
  });

  it("GET と HEAD 以外は受け付けない", async () => {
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
    // R2 は鍵の .. を解決しないので、検査を通り抜けたかはこの鍵に置いて確かめる
    await env.BUCKET.put("basemap/assets/fonts/../../maps/v1/light.json", "leak");
  });

  it("タイルは assets.queria.io と同じものを返す", async () => {
    const response = await exports.default.fetch(`${MAPS}/tiles/basemap/japan-test/1/1/0.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/vnd.mapbox-vector-tile");
    const boundaries = await exports.default.fetch(
      `${MAPS}/tiles/boundaries/boundaries-test/1/1/0.mvt`,
    );
    expect(boundaries.status).toBe(200);
  });

  it("フォントとスプライトを返す", async () => {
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
  ])("ほかの道 %s は 404", async (path) => {
    const response = await exports.default.fetch(`${MAPS}${path}`);
    expect(response.status).toBe(404);
  });

  it("/v1/ の外の道は 404", async () => {
    const response = await exports.default.fetch(
      "https://maps.queria.io/basemap/tiles/japan-test/1/1/0.mvt",
    );
    expect(response.status).toBe(404);
  });

  it("ETag が同じなら 304 を返す", async () => {
    const first = await exports.default.fetch(`${MAPS}/sprites/light.json`);
    const etag = first.headers.get("ETag") ?? "";
    expect(etag).not.toBe("");
    await first.arrayBuffer();
    const second = await exports.default.fetch(`${MAPS}/sprites/light.json`, {
      headers: { "If-None-Match": etag },
    });
    expect(second.status).toBe(304);
  });

  it("弱い ETag や複数の ETag でも同じものがあれば 304 を返す", async () => {
    const first = await exports.default.fetch(`${MAPS}/sprites/light.json`);
    const etag = first.headers.get("ETag") ?? "";
    await first.arrayBuffer();
    const second = await exports.default.fetch(`${MAPS}/sprites/light.json`, {
      headers: { "If-None-Match": `"other", W/${etag}` },
    });
    expect(second.status).toBe(304);
  });

  it("HEAD は本文を返さない", async () => {
    const response = await exports.default.fetch(`${MAPS}/sprites/light.json`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("ETag")).toBeTruthy();
  });

  it("R2 が読めないときは CORS 付きの 502 を返す", async () => {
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
    expect(response.status).toBe(502);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});

describe("データセットのアセットのタイル", () => {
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
      ]),
  }));
  const fetchMaps = (path: string) =>
    handler.fetch(new Request(`https://maps.queria.io${path}`), env, createExecutionContext());

  it("sha256 のアセットからタイルを返す", async () => {
    const response = await fetchMaps(`/v1/tiles/basemap/${SHA}/1/1/0.mvt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("immutable");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it("無いアセットは 404", async () => {
    const response = await fetchMaps(`/v1/tiles/basemap/${"b".repeat(64)}/1/1/0.mvt`);
    expect(response.status).toBe(404);
  });

  it("TileJSON は今のアセットのタイル URL とズームを返す", async () => {
    const response = await fetchMaps("/v1/tilesets/basemap.json");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { tiles: string[]; minzoom: number; maxzoom: number };
    expect(body.tiles).toEqual([`https://maps.queria.io/v1/tiles/basemap/${SHA}/{z}/{x}/{y}.mvt`]);
    expect(body.minzoom).toBe(0);
    expect(body.maxzoom).toBe(1);
  });

  it("無いタイルセットは 404", async () => {
    const response = await fetchMaps("/v1/tilesets/nothing.json");
    expect(response.status).toBe(404);
  });

  it("スタイルのタイルは今のタイルセットを指す", async () => {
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

  it("航空写真のスタイルは写真の上に文字だけを重ねる", async () => {
    const response = await fetchMaps("/v1/styles/photo.json");
    expect(response.status).toBe(200);
    const style = (await response.json()) as {
      sources: Record<string, { type: string; tiles?: string[] }>;
      layers: { id: string; type: string }[];
    };
    expect(style.sources.photo.type).toBe("raster");
    expect(style.layers[0]).toMatchObject({ id: "photo", type: "raster" });
    expect(style.layers.slice(1).every((l) => l.type === "symbol")).toBe(true);
  });

  it("layers の公的データは道路や建物の上・文字の下に重ねる", async () => {
    const response = await fetchMaps("/v1/styles/light.json?layers=zoning,flood");
    expect(response.status).toBe(200);
    const style = (await response.json()) as {
      sources: Record<string, { type: string; tiles?: string[] }>;
      layers: { id: string; type: string }[];
    };
    expect(style.sources["queria-zoning"].tiles).toEqual([
      `https://maps.queria.io/v1/tiles/zoning/${"d".repeat(64)}/{z}/{x}/{y}.mvt`,
    ]);
    expect(style.sources["queria-flood"].type).toBe("raster");
    const ids = style.layers.map((l) => l.id);
    const firstSymbol = style.layers.findIndex((l) => l.type === "symbol");
    expect(ids.indexOf("queria-zoning")).toBeLessThan(ids.indexOf("queria-flood"));
    expect(ids.indexOf("queria-flood")).toBe(firstSymbol - 1);
  });

  it("draws the poi layer by group, in place of the basemap's own points of interest", async () => {
    const plain = (await (await fetchMaps("/v1/styles/light.json")).json()) as {
      layers: { id: string; "source-layer"?: string }[];
    };
    expect(plain.layers.some((l) => l["source-layer"] === "pois")).toBe(true);
    const response = await fetchMaps("/v1/styles/light.json?layers=poi&poi=food,medical");
    expect(response.status).toBe(200);
    const style = (await response.json()) as {
      sources: Record<string, { tiles?: string[] }>;
      layers: { id: string; filter?: unknown; "source-layer"?: string }[];
    };
    expect(style.sources["queria-poi"].tiles).toEqual([
      `https://maps.queria.io/v1/tiles/poi/${"e".repeat(64)}/{z}/{x}/{y}.mvt`,
    ]);
    expect(style.layers.find((l) => l.id === "queria-poi")?.filter).toEqual([
      "in",
      ["get", "group"],
      ["literal", ["food", "medical"]],
    ]);
    expect(style.layers.some((l) => l.id === "queria-poi-label")).toBe(true);
    expect(style.layers.some((l) => l["source-layer"] === "pois")).toBe(false);
    expect((await fetchMaps("/v1/styles/light.json?layers=poi&poi=nothing")).status).toBe(400);
  });

  it("知らない layers は 400、タイルセットの無い layers は 502", async () => {
    expect((await fetchMaps("/v1/styles/light.json?layers=nothing")).status).toBe(400);
    expect((await fetchMaps("/v1/styles/light.json?layers=land_price")).status).toBe(502);
    expect((await fetchMaps("/v1/embed?layers=nothing")).status).toBe(400);
  });

  it("タイルセットが読めないときスタイルは 502", async () => {
    const broken = makeHandler(() => ({
      store,
      tilesets: () => Promise.reject(new Error("unavailable")),
    }));
    const response = await broken.fetch(
      new Request("https://maps.queria.io/v1/styles/dark.json"),
      env,
      createExecutionContext(),
    );
    expect(response.status).toBe(502);
  });

  it("埋め込みのページはスタイルを書き込んで返す", async () => {
    const response = await fetchMaps(`/v1/embed?q=${encodeURIComponent("東京駅")}&style=photo`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("cyberjapandata.gsi.go.jp");
    // q は Worker が places で引き、ページには場所を書き込む
    expect(html).toContain('"marker":[139.767,35.681]');
    expect(html).toContain('"label":"東京駅 東京都千代田区丸の内一丁目"');
    expect(html).not.toContain("places.queria.io");
  });

  it("埋め込みの q で見つけた場所は center より先に寄せる", async () => {
    const response = await fetchMaps(
      `/v1/embed?q=${encodeURIComponent("東京駅")}&center=135.5,34.7`,
    );
    expect(await response.text()).toContain('"center":[139.767,35.681]');
  });

  it("places が断った埋め込みのページはピンなしで、キャッシュに置かない", async () => {
    const response = await fetchMaps(`/v1/embed?q=${encodeURIComponent("上限")}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toContain('"marker":null');
  });

  it("埋め込みの文字は script の中で閉じタグにならない", async () => {
    const response = await fetchMaps(`/v1/embed?q=${encodeURIComponent("</script><b>")}`);
    expect(await response.text()).not.toContain("</script><b>");
  });

  it.each(["style=other", "zoom=30", "center=abc", "marker=1"])(
    "埋め込みの読めない引数 %s は 400",
    async (query) => {
      const response = await fetchMaps(`/v1/embed?${query}`);
      expect(response.status).toBe(400);
    },
  );

  describe("キー", () => {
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

    it("スタイルの読み込みを数え、無効なキーは 401", async () => {
      calls.length = 0;
      expect((await fetchWithKeys("/v1/styles/light.json?key=qa_ok")).status).toBe(200);
      expect(calls).toEqual([{ api: "maps", key: "qa_ok" }]);
      const bad = await fetchWithKeys("/v1/styles/light.json?key=qa_bad");
      expect(bad.status).toBe(401);
      expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("invalid_key");
    });

    it("キーなしは試用として数える", async () => {
      calls.length = 0;
      expect((await fetchWithKeys("/v1/embed")).status).toBe(200);
      expect(calls).toEqual([{ api: "maps", key: null }]);
    });

    it("タイルは数えない", async () => {
      calls.length = 0;
      expect((await fetchWithKeys(`/v1/tiles/basemap/${SHA}/1/1/0.mvt?key=qa_bad`)).status).toBe(
        200,
      );
      expect(calls).toEqual([]);
    });
  });

  it.each(["size=5000x10", "zoom=30", "markers=abc", "", "scale=3&center=139,35"])(
    "静止画の読めない引数 %s は 400",
    async (query) => {
      const response = await fetchMaps(`/v1/static?${query}`);
      expect(response.status).toBe(400);
    },
  );
});
