# Queria Maps

maps.queria.io の地図のスタイル・タイルと、それを使うライブラリ。

- 直下: タイルセットのデータセット（Queria の [maps](https://queria.io/datasets/queria/maps)）。背景地図（`basemap`）と、地域コードで塗り分ける境界（`boundaries`）などの PMTiles を収録しています
- `packages/maps/`: npm の [@queria-io/maps](packages/maps/README.md)。Google Maps の JavaScript API と同じ使い方で日本の地図を出すライブラリ
- `worker/`: maps.queria.io の Worker（[worker/README.md](worker/README.md)）

筆のポリゴンは `parcel` タイルセットの `parcel` レイヤー（ズーム 14 のみ）から取得できます。属性は `id`・`land_number`・`estimated`・`level`・`coverage`・`point_source`・`reason` です。推定の筆は、`level` が `sheet` か `block` で、境が建物を切っていない（`crosses_building` が true でない）ものだけを収録します。市区町村が公開している地番図が `municipal_parcel` にある市区町村では、推定の筆を収録しません。`geocoder_coverage` タイルセットは、照合範囲を市区町村・小地域で集計した `city`・`small_area` レイヤーと、位置を示す `point` レイヤーを提供します。

市区町村が公開している地番図は `municipal_parcel` タイルセットの `municipal_parcel` レイヤー（ズーム 14 のみ）から取得できます。属性は `local_government_code`・`town`・`land_number`・`source_url`（配布元のファイル）です。Queria の `municipal_chiban` に収録した市区町村だけが対象です。

建物ごとの推計人口は `building_population` タイルセットから取得できます。`density` レイヤー（ズーム 3〜12）は区画ごとの合計を 8 段階で、`building` レイヤー（ズーム 13 のみ）は建物ごとの人口の区分を、`y2020`・`y2025` 属性に入れています。1 棟ごとの人数は入っていません。

`tilesets.tilesets` はタイルセットごとに 1 行を持ち、`sha256` に本体 PMTiles アセットのハッシュを格納します。`parcel` と `building` は Web メルカトルのズーム 8 の区画ごとにタイルを収めます。区画の PMTiles は `tilesets.tileset_sections` にあり、本体の `sections` メタデータにも `8/<x>/<y>` からアセットの SHA-256 への対応が入っています。タイルの URL は各タイルセットの TileJSON から取得できます。

## 毎月の更新

[Apply](https://github.com/queria-io/maps/blob/main/.github/workflows/sync.yml) は毎月3日午前3時（日本時間）に、入力が変わったタイルセットを作り直します。手動実行では `tilesets` に対象の名前を空白で区切って指定できます（空なら全部）。`force` を有効にすると、入力が同じでも作り直します。対象から外れたタイルセットは公開中のものを引き継ぎます。1 回の実行では、開始時に公開されていた元データのバージョンだけを読みます。

`parcel` と `building` は区画ごとに、ほかのタイルセットは 1 つずつ、別々のジョブで作ります。全部のジョブが成功したら 1 つのバージョンとして公開します。

`tilesets.tilesets.input_digest` は、元の表のファイルと作成条件を表す SHA-256 です。公開中の値と一致するタイルセットは作り直しません。元の表が同じ行のまま書き直された場合も、ファイルが変わるので作り直します。`basemap` は Protomaps のビルドの日付で判定するので、毎月作り直します。

`tilesets.tileset_sections.input_digest` は、区画ごとの入力と作成条件を表す SHA-256 です。公開中の値と一致する区画は、同じアセットを使います。筆は重なる市区町村のコードと、そのコードを含み得る入力ファイルを使って判定します。建物は入力表全体のファイルを使います。対象から外れた区画と、作成時にタイルができなかった区画は一覧に含めません。

## ライセンス

- `packages/maps/`（npm の `@queria-io/maps`）: [MIT](packages/maps/LICENSE)
- それ以外: [FSL-1.1-MIT](LICENSE.md)

## 地点図の背景

`basemap` を更新すると、同じアセットから `basemap-lite` も作成します。手動実行で `basemap-lite` を指定した場合も、両方をまとめて更新します。地点図用の背景には水域・河川、行政界、国・地域・自治体の地名を収め、陸地はスタイルの背景色で表します。道路や建物を表示する場合は通常の `basemap` を使ってください。

手元のアーカイブから軽量版だけを作るには次を実行します。公開処理はありません。

```sh
uv run scripts/basemap_lite.py basemap.pmtiles basemap-lite.pmtiles
pmtiles verify basemap-lite.pmtiles
```
