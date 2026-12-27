# CLAUDE.md

Queria Maps。maps.queria.io で地図のスタイル・タイル・フォント・スプライトを返す API。

- 直下: Worker が読むタイルセットを作るデータセット（Queria の `maps`）。毎月3日に`.github/workflows/sync.yml` が、入力が変わったタイルセットを作り直す
- `worker/`: Cloudflare Workers の API。データセットのアセットの PMTiles を Range で読む
- `parcel` と `building` は Web メルカトルのズーム 8 の区画ごとに、対象地物を FlatGeobuf に書き出して PMTiles を作る。筆は市区町村の外接矩形（`tilesets.extents`）から対象の市区町村を選ぶ。区画の中間ファイルは処理後に削除する
- `tilesets.tilesets` はタイルセットごとの本体 PMTiles、`tilesets.tileset_sections` は `8/<x>/<y>` ごとの PMTiles を指す。本体の `sections` メタデータは区画をアセットの SHA-256 に対応させる
- 筆のポリゴンは `parcel` の `parcel` レイヤーにズーム 14 のみで格納する。属性は `id`・`land_number`・`estimated`・`level`・`coverage`・`point_source`・`reason`。推定の筆は `level` が `sheet` か `block` で `crosses_building` が true でないものだけを入れ、`municipal_chiban` に地番図がある市区町村では入れない。worker のスタイルはズーム 16 から描画する
- `municipal_parcel` は市区町村が公開した地番図（`municipal_chiban`）をズーム 14 のみで格納する。属性は `local_government_code`・`town`・`land_number`・`source_url`
- `geocoder_coverage` は `city`（4〜9）・`small_area`（10〜13）・`point`（14）の 3 レイヤー
- `building_population` は建物ごとの推計人口（`population_estimates`）。ズーム 3〜12 の `density` は区画ごとの合計の明るさ（0〜7）、13 の `building` は 1 棟ずつの人数の区分（0〜4）。属性は `y2020`・`y2025`。1 棟の人数はタイルに入れない。区分の境と段の数は queria.io の画面と同じにする
- `layers` で重ねるデータの定義（表・色・凡例・説明・収録範囲・使い分け）は `worker/src/layers.ts` だけに書く。queria.io の開発者ページも `/v1/layers.json` を読む
- タイルセットの名前（`tilesets.tilesets` の name）と、境界のレイヤー名・`code` の値は外で使われる。変えない
- タイルの URL `/v1/tiles/<name>/<sha256>/{z}/{x}/{y}.mvt` は本体 PMTiles の SHA-256 を使う。区画がある場合は、その本体が指す区画からタイルを読む
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
uv sync
scripts/build.sh   # タイルセットを作って fdl commit（pmtiles・tippecanoe が要る）
MAPS_TILESETS=geocoder_coverage scripts/build.sh   # 名前を挙げたタイルセットだけ作り直し、ほかは公開中のものを引き継ぐ
cd worker && pnpm test && pnpm typecheck && pnpm check
```

## 計画とビルド

リポジトリ直下で実行します。計画と区画の作成には tippecanoe、tile-join、pmtiles が必要です。

```bash
MAPS_TILESETS="parcel building" uv run python main.py --plan --force
MAPS_TILESETS=parcel uv run python main.py --sections "8/225/100 8/226/100"
uv run python main.py --tileset land_price
MAPS_TILESETS=parcel uv run python main.py --assemble /path/to/artifacts
uv run python -m unittest test_section_sync
```

- `--plan` は公開中のタイルセット・区画と入力を比較して matrix を出力します。`--force` を付けると全部が対象です。区画あたりの所要時間を筆45分、建物11分と見積もり、合計300分以内に分けます。読むデータセットの `metadata.db` を `data/inputs/` に保存し、同じ実行のほかのジョブはこのバージョンを読みます。
- `--tileset` は区画に分けないタイルセットを 1 つ作ります。`data/result.json`・`data/assets/`・`data/extents.csv`（`boundaries` だけ）を `maps-<名前>/` に保存します。
- タイルセットが読む表は `OVERLAYS`・`DATASET_TILESETS`・`BOUNDARIES`・`COVERAGE_TABLES` に書きます。更新の判定に使うので、SQL が読む表をすべて挙げます。
- `--sections` には計画の1ジョブ分の `sections` を渡します。`--key` に計画の `key` を渡すと入力を検査します。`data/inputs/` があればそのバージョンを、無ければ公開中のものを読みます。`data/result.json` と `data/assets/` をジョブごとに `maps-<key>/` に保存します。
- `--assemble` は計画と同じ `MAPS_TILESETS` と `--force` の設定で実行します。各 `maps-<key>/` を置いた親ディレクトリを渡すと、アセットを `data/assets/` に移し、本体と一覧を作ります。dbt と公開処理は実行しません。
- 計画と集約は DuckLake の現行ファイル、削除ファイル、列定義、インライン変更を読みます。筆のコード列に統計がないファイルは全区画に含めます。日付やパスを固定できない作業用ディレクトリは要約に含めません。
- Actions では区画の artifact を3日間保存します。共有ワークフローが `SYNC_MODE` で計画のハッシュを受け取り、同じ実行の artifact を順に取得して集約し、dbt と fdl を実行します。入力のデータセットのバージョンも artifact（`maps-inputs`）に固定するので、実行中にデータセットが更新されても止まりません。失敗時は保存期間内に失敗ジョブを再実行できます。新しい入力で作る場合と保存期間が過ぎた場合は計画から実行します。
