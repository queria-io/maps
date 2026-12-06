# Queria Maps

maps.queria.io の地図のスタイル・タイルと、それを使うライブラリ。

- 直下: タイルセットのデータセット（Queria の [maps](https://queria.io/datasets/queria/maps)）。背景地図（`basemap`）と、地域コードで塗り分ける境界（`boundaries`）の PMTiles を毎月作り直す
- `packages/maps/`: npm の [@queria-io/maps](packages/maps/README.md)。Queria の地図のスタイルと、地域コードで塗る・点や GeoJSON を重ねる関数
- `worker/`: maps.queria.io の Worker（[worker/README.md](worker/README.md)）
