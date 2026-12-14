# CLAUDE.md

Queria Maps。maps.queria.io で地図のスタイル・タイル・フォント・スプライトを返す API。

- 直下: Worker が読むタイルセットを作るデータセット（Queria の `maps`）。毎月 `.github/workflows/sync.yml` が作り直す
- `worker/`: Cloudflare Workers の API。データセットのアセットの PMTiles を Range で読む
- `parcel` と `building` は Web メルカトルのズーム 8 の区画ごとに、対象地物を FlatGeobuf に書き出して PMTiles を作る。筆は市区町村の外接矩形（`tilesets.extents`）から対象の市区町村を選ぶ。区画の中間ファイルは処理後に削除する
- `tilesets.tilesets` はタイルセットごとの本体 PMTiles、`tilesets.tileset_sections` は `8/<x>/<y>` ごとの PMTiles を指す。本体の `sections` メタデータは区画をアセットの SHA-256 に対応させる
- 筆のポリゴンは `parcel` の `parcel` レイヤーにズーム 14 のみで格納する。属性は `id`・`land_number`・`estimated`・`coverage`・`point_source`・`reason`。worker のスタイルはズーム 16 から描画する
- `geocoder_coverage` は `city`（4〜9）・`small_area`（10〜13）・`point`（14）の 3 レイヤー
- タイルセットの名前（`tilesets.tilesets` の name）と、境界のレイヤー名・`code` の値は外で使われる。変えない
- タイルの URL `/v1/tiles/<name>/<sha256>/{z}/{x}/{y}.mvt` は本体 PMTiles の SHA-256 を使う。区画がある場合は、その本体が指す区画からタイルを読む
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
uv sync
scripts/build.sh   # タイルセットを作って fdl commit（pmtiles・tippecanoe が要る）
MAPS_TILESETS=geocoder_coverage scripts/build.sh   # 名前を挙げたタイルセットだけ作り直し、ほかは公開中のものを引き継ぐ
cd worker && pnpm test && pnpm typecheck && pnpm check
```
