// Give this Worker's bindings and exports to the cloudflare:test / cloudflare:workers types
declare namespace Cloudflare {
  interface Env {
    BUCKET: R2Bucket;
  }
  interface GlobalProps {
    mainModule: typeof import("../src/index");
  }
}

declare module "*.pmtiles" {
  const data: ArrayBuffer;
  export default data;
}

declare module "*.parquet" {
  const data: ArrayBuffer;
  export default data;
}
