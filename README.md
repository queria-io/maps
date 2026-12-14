# Queria Maps

maps.queria.io の地図のスタイル・タイルと、それを使うライブラリ。

- 直下: タイルセットのデータセット（Queria の [maps](https://queria.io/datasets/queria/maps)）。背景地図（`basemap`）と、地域コードで塗り分ける境界（`boundaries`）などの PMTiles を毎月作り直す
- `packages/maps/`: npm の [@queria-io/maps](packages/maps/README.md)。Google Maps の JavaScript API と同じ使い方で日本の地図を出すライブラリ
- `worker/`: maps.queria.io の Worker（[worker/README.md](worker/README.md)）

筆のポリゴンは `parcel` タイルセットの `parcel` レイヤー（ズーム 14 のみ）から取得できます。属性は `id`・`land_number`・`estimated`・`coverage`・`point_source`・`reason` です。`geocoder_coverage` タイルセットは、照合範囲を市区町村・小地域で集計した `city`・`small_area` レイヤーと、位置を示す `point` レイヤーを提供します。

`tilesets.tilesets` はタイルセットごとに 1 行を持ち、`sha256` に本体 PMTiles アセットのハッシュを格納します。`parcel` と `building` は Web メルカトルのズーム 8 の区画ごとにタイルを収めます。区画の PMTiles は `tilesets.tileset_sections` にあり、本体の `sections` メタデータにも `8/<x>/<y>` からアセットの SHA-256 への対応が入っています。タイルの URL は各タイルセットの TileJSON から取得できます。
