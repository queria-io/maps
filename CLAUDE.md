# CLAUDE.md

Queria Maps。maps.queria.io で地図のスタイル・タイル・フォント・スプライトを返す API。

- 直下: Worker が読むタイルセットを作るデータセット（Queria の `maps`）。毎月 `.github/workflows/sync.yml` が作り直す
- `worker/`: Cloudflare Workers の API。データセットのアセットの PMTiles を Range で読む
- `parcel` と `building` は Web メルカトルのズーム 6 の区画ごとに PMTiles を作る。元データを区画別の Parquet に振り分け、区画ごとに FlatGeobuf と PMTiles を作る。区画の中間ファイルは処理後に削除する
- `tilesets.tilesets` の `part` は区画を表す `6/<x>/<y>`。単一ファイルのタイルセットでは NULL
- 筆のポリゴンは `parcel` の `parcel` レイヤーにズーム 14 のみで格納する。属性は `id`・`land_number`・`estimated`・`coverage`・`point_source`・`reason`。worker のスタイルはズーム 16 から描画する
- `geocoder_coverage` は `city`（4〜9）・`small_area`（10〜13）・`point`（14）の 3 レイヤー
- タイルセットの名前（`tilesets.tilesets` の name）と、境界のレイヤー名・`code` の値は外で使われる。変えない
- タイルの URL `/v1/tiles/<name>/<version>/{z}/{x}/{y}.mvt` のバージョンは、単一ファイルではアセットの SHA-256、区画に分けたタイルセットでは区画とアセットの SHA-256 の組を並べた文字列の SHA-256
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
uv sync
scripts/build.sh   # タイルセットを作って fdl commit（pmtiles・tippecanoe が要る）
MAPS_TILESETS=geocoder_coverage scripts/build.sh   # 名前を挙げたタイルセットだけ作り直し、ほかは公開中のものを引き継ぐ
cd worker && pnpm test && pnpm typecheck && pnpm check
```
