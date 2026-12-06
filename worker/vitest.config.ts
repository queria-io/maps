import { readFileSync } from "node:fs";

import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig, type Plugin } from "vitest/config";

/** テストの PMTiles (test/fixture.pmtiles) を ArrayBuffer として import できるようにする */
const pmtilesFixture: Plugin = {
  name: "pmtiles-fixture",
  load(id) {
    if (!id.endsWith(".pmtiles")) return null;
    const base64 = readFileSync(id).toString("base64");
    return `export default Uint8Array.from(atob("${base64}"), (c) => c.charCodeAt(0)).buffer;`;
  },
};

export default defineConfig({
  plugins: [
    pmtilesFixture,
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // data-gateway・places・キーの照合はテストに無いので置き換える。data-gateway は何も無い応答を返し、
      // 照合はどの呼び出しも試用として通す (キーの試験は env.KEYS を差し替えて行う)
      miniflare: {
        // places は「東京駅」だけを見つけ、「上限」は上限 (429) で断る
        serviceBindings: {
          DATA_GATEWAY: () => new Response("Not Found", { status: 404 }),
          PLACES: (request) => {
            const q = new URL(request.url).searchParams.get("q");
            if (q === "上限") return Response.json({ error: "rate_limited" }, { status: 429 });
            const places =
              q === "東京駅"
                ? [
                    {
                      name: "東京駅",
                      address: "東京都千代田区丸の内一丁目",
                      lng: 139.767,
                      lat: 35.681,
                    },
                  ]
                : [];
            return Response.json({ places });
          },
        },
        workers: [
          {
            name: "queria-api-keys",
            modules: true,
            script: `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async check() { return { ok: true, tier: "trial" }; }
}`,
          },
        ],
      },
    }),
  ],
});
