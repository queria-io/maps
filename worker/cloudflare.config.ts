// Worker for assets.queria.io/basemap/tiles/ and /boundaries/tiles/. Serves PMTiles in R2 (queria-assets) as tiles (README.md).
//
// assets.queria.io is an R2 custom domain; only this path goes through the Worker. Other
// files (such as the PMTiles themselves) are returned by R2 directly.
// maps.queria.io is the custom domain of this Worker and serves map styles, tiles, fonts and sprites under /v1/
//
// --mode picks where it goes
// - none (production for cf deploy and cf build, development for cf dev, test for vitest): production (maps.queria.io)
// - stg: stg (maps.stg.queria.io). pnpm run deploy:stg
import { bindings, defineConfig, triggers } from "cf/config";

const compatibilityDate = "2025-12-01";
// @cloudflare/puppeteer in /v1/static reads node:fs etc.
const compatibilityFlags = ["nodejs_compat"];
const entrypoint = "src/index.ts";
// 呼び出しのログ (URL に場所の名前や地点が入る) は残さない
const observability = {
  enabled: true,
  redactQueryString: true,
  logs: { invocationLogs: false },
  issues: { enabled: true },
};
// Tileset dataset. Reads the latest version of data.queria.io/datasets/queria/maps/ (src/dataset.ts)
const DATASET = bindings.text("queria/maps");
// data.queria.io is a Worker route in the same zone, so call it by service binding, not fetch.
// The Internal entrypoint is for Queria API Workers; it reads public data without a token
const DATA_GATEWAY = bindings.worker({ worker: "queria-data-gateway", exportName: "Internal" });
// Browser that renders /v1/static images (Browser Rendering)
const BROWSER = bindings.browser({});
const BUCKET = bindings.r2({ name: "queria-assets" });

export default defineConfig(({ mode }) => {
  switch (mode) {
    // stg (maps.stg.queria.io). Keys are checked by queria-api-keys-stg and embed's q by
    // queria-places-stg and queria-geocoder-stg. Reads the same public datasets on data.queria.io as production (read only).
    // No assets.queria.io routes in stg
    case "stg":
      return {
        worker: {
          name: "queria-basemap-stg",
          compatibilityDate,
          compatibilityFlags,
          entrypoint,
          workersDev: false,
          previewUrls: false,
          observability,
          domains: ["maps.stg.queria.io"],
          env: {
            ATLAS_ENABLED: bindings.text("0"),
            DATASET,
            DATA_GATEWAY,
            KEYS: bindings.worker({ worker: "queria-api-keys-stg" }),
            PLACES: bindings.worker({ worker: "queria-places-stg" }),
            GEOCODER: bindings.worker({ worker: "queria-geocoder-stg" }),
            BROWSER,
            BUCKET,
          },
        },
      };
    case undefined:
    case "production":
    case "development":
    case "test":
      return {
        worker: {
          name: "queria-basemap",
          compatibilityDate,
          compatibilityFlags,
          entrypoint,
          workersDev: false,
          previewUrls: false,
          observability,
          domains: ["maps.queria.io"],
          triggers: [
            triggers.fetch({ pattern: "assets.queria.io/basemap/tiles/*", zone: "queria.io" }),
            triggers.fetch({ pattern: "assets.queria.io/boundaries/tiles/*", zone: "queria.io" }),
          ],
          env: {
            ATLAS_ENABLED: bindings.text("0"),
            DATASET,
            DATA_GATEWAY,
            // API key check (src/api/keys.ts). Calls without a key are counted against a per-IP trial limit
            KEYS: bindings.worker({ worker: "queria-api-keys" }),
            // Look up embed's q (findPlace in src/index.ts)
            PLACES: bindings.worker({ worker: "queria-places" }),
            // Embed's q as an address when places finds no place (down to block and lot numbers)
            GEOCODER: bindings.worker({ worker: "queria-geocoder" }),
            BROWSER,
            BUCKET,
          },
        },
      };
    // An unknown mode (a typo) does not deploy the production Worker
    default:
      throw new Error(`Unknown mode: ${mode}`);
  }
});
