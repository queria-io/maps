# Worker

maps.queria.io の Worker。R2 に置いた背景地図と境界の PMTiles を `{z}/{x}/{y}.mvt` のタイルで返し、地図のスタイル・フォント・スプライトも返す。

## URL

```
https://maps.queria.io/v1/styles/{light,dark}.json
https://maps.queria.io/v1/tiles/{basemap,boundaries}/<アーカイブ名>/<z>/<x>/<y>.mvt
https://maps.queria.io/v1/fonts/<fontstack>/<range>.pbf
https://maps.queria.io/v1/sprites/<名前>
```

同じタイルは `https://assets.queria.io/{basemap,boundaries}/tiles/<アーカイブ名>/<z>/<x>/<y>.mvt` でも返す。

- `<アーカイブ名>` は日付入りの PMTiles の名前。同じ URL の中身は変わらないので、タイルは `immutable` で返す
- スタイルは 5 分、フォントとスプライトは 1 日キャッシュさせる。`If-None-Match` が `ETag` と同じなら 304
- タイルの実体が無い場所 (海・範囲外) は本文の空な 200
- 無いアーカイブ、`/v1/` の外の道は 404 (`Cache-Control: no-store`)
- アーカイブが読めないときは 502 (`Cache-Control: no-store`)
- どの応答にも `Access-Control-Allow-Origin: *` を付ける

## 開発とデプロイ

```bash
pnpm install
pnpm test && pnpm typecheck && pnpm check
pnpm run deploy
```
