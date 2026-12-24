import { readFileSync } from "node:fs";

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig, type Plugin } from "vitest/config";

/** Lets the test PMTiles and Parquet files (test/fixture*) be imported as ArrayBuffers */
const binaryFixture: Plugin = {
  name: "binary-fixture",
  load(id) {
    if (!/\.(pmtiles|parquet)$/.test(id)) return null;
    const base64 = readFileSync(id).toString("base64");
    return `export default Uint8Array.from(atob("${base64}"), (c) => c.charCodeAt(0)).buffer;`;
  },
};

export default defineConfig({
  plugins: [
    binaryFixture,
    cloudflareTest({
      // Read cloudflare.config.ts in mode test (the same compatibility date and bindings as production)
      config: true,
      // data-gateway, places, the geocoder and key checks are not in the tests, so replace them. data-gateway returns an empty response,
      // and the key check passes every call as a trial (key tests swap env.KEYS)
      miniflare: {
        // places finds only "東京駅", rejects "上限" with a limit (429) and answers "新宿駅" only to a call with Referer
        serviceBindings: {
          DATA_GATEWAY: () => new Response("Not Found", { status: 404 }),
          PLACES: (request) => {
            const params = new URL(request.url).searchParams;
            const q = params.get("q");
            // Like places, answer in English unless Japanese is asked for
            const ja = params.get("language") === "ja";
            if (q === "上限") return Response.json({ error: "rate_limited" }, { status: 429 });
            if (q === "新宿駅") {
              return request.headers.has("referer")
                ? Response.json({
                    results: [{ name: "新宿駅", address: null, longitude: 139.7, latitude: 35.69 }],
                  })
                : Response.json({ error: "origin_not_allowed" }, { status: 403 });
            }
            const results =
              q === "東京駅"
                ? [
                    {
                      name: ja ? "東京駅" : "Tokyo Station",
                      address: ja ? "東京都千代田区丸の内一丁目" : "Chiyoda-ku, Tokyo",
                      longitude: 139.767,
                      latitude: 35.681,
                    },
                  ]
                : [];
            return Response.json({ results });
          },
          // The geocoder answers only an address that places does not have
          GEOCODER: (request) => {
            const address = new URL(request.url).searchParams.get("address");
            const results =
              address === "東京都千代田区紀尾井町1-3"
                ? [
                    {
                      full_address: "東京都千代田区紀尾井町1-3",
                      latitude: 35.68,
                      longitude: 139.737,
                    },
                  ]
                : [];
            return Response.json({ address, results });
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
