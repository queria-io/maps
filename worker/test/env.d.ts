// cloudflare:test / cloudflare:workers の型に、この Worker のバインディングと export を与える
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
