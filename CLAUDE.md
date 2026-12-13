# CLAUDE.md

Queria Maps。maps.queria.io で地図のスタイル・タイル・フォント・スプライトを返す API。

- 直下: Worker が読むタイルセットを作るデータセット（Queria の `maps`）。毎月 `.github/workflows/sync.yml` が作り直す
- `worker/`: Cloudflare Workers の API。データセットのアセットの PMTiles を Range で読む
- 筆のポリゴンは `parcel` の `parcel` レイヤーにズーム 14 のみで格納する。属性は `id`・`land_number`・`estimated`・`coverage`・`point_source`・`reason`。worker のスタイルはズーム 16 から描画する
- `geocoder_coverage` は `city`（4〜9）・`small_area`（10〜13）・`point`（14）の 3 レイヤー
- タイルセットの名前（`tilesets.tilesets` の name）と、境界のレイヤー名・`code` の値は外で使われる。変えない
- タイルの URL には中身のバージョンを入れ、同じ URL の中身を変えない
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
uv sync
scripts/build.sh   # タイルセットを作って fdl commit（pmtiles・tippecanoe が要る）
MAPS_TILESETS=geocoder_coverage scripts/build.sh   # 名前を挙げたタイルセットだけ作り直し、ほかは公開中のものを引き継ぐ
cd worker && pnpm test && pnpm typecheck && pnpm check
```
