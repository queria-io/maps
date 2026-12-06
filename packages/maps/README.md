# @queria-io/maps

Queria の地図を MapLibre で使うためのライブラリ。地図のスタイルと、行のデータを地図に重ねる関数を持つ。

- 地域コード（都道府県・市区町村・町丁目）で境界を塗り分ける
- 経度・緯度の点や、GeoJSON の形を描く
- 列の値で色を付け、凡例を出す

```bash
npm install @queria-io/maps maplibre-gl
```

```ts
import maplibregl from "maplibre-gl";
import { addMapLayers, legendElement, MAP_STYLES } from "@queria-io/maps";

const map = new maplibregl.Map({ container: "map", style: MAP_STYLES.light, center: [139.7, 35.7], zoom: 9 });
map.on("load", async () => {
  const rows = [
    { code: "13101", population: 68000 },
    { code: "13102", population: 170000 },
  ];
  const { layers, bounds } = await addMapLayers(map, [{ layer: { area: "city", code: "code", color: "population" }, rows }]);
  const legend = legendElement(layers, "light");
  if (legend) map.getContainer().append(legend);
  if (bounds) map.fitBounds(bounds, { padding: 24 });
});
```

- `MAP_STYLES`: `light`・`dark` のスタイルの URL（`https://maps.queria.io/v1/styles/`）。境界のソース（`boundarySource(area)`）を持つ
- `addMapLayers(map, layers)`: 行を地図に重ねる。`area` と `code`（地域コード）、`lng` と `lat`、`geometry`（GeoJSON の列）のどれかで場所を決める
- `areaCode(area, value)`: 数値になって先頭の 0 が落ちたコードや、検査数字つきの 6 桁の団体コードを、境界のタイルの形に直す
- `colorScale`・`legendElement`・`PALETTES`: 色の付け方と凡例

`maplibre-gl` は 4 以降を利用者の側で入れる。
