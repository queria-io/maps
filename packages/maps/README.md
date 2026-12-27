# @queria-io/maps

日本の地図を数行で出す JavaScript ライブラリ。Google Maps の JavaScript API と同じ感覚で、地図・ピン・吹き出し・場所の検索・経路・到達圏・地域コードでの塗り分けが使える。地図は [maps.queria.io](https://maps.queria.io/v1/styles/light.json)、検索は places.queria.io、経路は routes.queria.io を使う。どれもオープンデータから作っている。

## HTML だけで使う

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@queria-io/maps/dist/queria-maps.js"></script>

<queria-map key="qa_…" center="35.681,139.767" zoom="15" search style="height: 400px">
  <queria-marker position="35.681,139.767" title="東京駅">東京駅の丸の内口</queria-marker>
</queria-map>
```

- `queria-map` の属性: `center`（緯度,経度）・`zoom`・`map-style`（`light`・`dark`・`photo`・`auto`。`auto` は端末のダークモードに合わせる。あとから変えるとピンと塗りを残したまま背景だけ替わる）・`loading`（`lazy` でページが地図の近くまでスクロールされてから作る。img の loading と同じ）・`layers`（重ねる公的データ。例 `zoning,flood`）・`poi`（店の業種を絞る。例 `food,medical`。人のいない設備〔ATM・駐車場など〕の `facility` は名指ししたときだけ出る）・`poi-card`（`panel` で店の詳細を地図の左の欄に出す）・`search`（検索欄を出す）・`click`（地面を押したときの動き。`profile` で地点と町丁目のカード、`nearby` で周りの場所の一覧）・`key`
- `queria-marker` の属性: `position`（緯度,経度）・`title`・`color`。中の文字はクリックで吹き出しに出る

## JavaScript で使う

```bash
npm install @queria-io/maps
```

```ts
import { InfoWindow, Map, Marker, SearchBox } from "@queria-io/maps";

const map = new Map("map", { key: "qa_…", center: { latitude: 35.681, longitude: 139.767 }, zoom: 14 });
new Marker({ position: { latitude: 35.681, longitude: 139.767 }, title: "東京駅", info: "東京駅" }).addTo(map);
map.addControl(new SearchBox(map), "top-left");

// 地域コードで塗り分けて凡例を出す
await map.paintAreas({ level: "city", name: "人口", values: { "13101": 68000, "13102": 170000 } });

// 経路と到達圏
const start = { latitude: 35.681, longitude: 139.767 };
const end = { latitude: 35.6852, longitude: 139.7528 };
const { route } = await map.showRoute([start, end], { mode: "walk" });
console.log(route.properties.minutes, route.properties.distance);
console.log(route.properties.legs[0].distance, route.properties.points[0]?.snap_distance);
const { isochrone } = await map.showIsochrone(start, { minutes: 10 });
console.log(isochrone.properties.spacing);
```

経路の `distance` は全体の道のり、`legs[].distance` は区間ごとの道のり、`points[].snap_distance` は入力地点から道に寄せた地点までの直線距離です。到達圏の `spacing` は輪郭を引く格子の間隔です。いずれも単位はメートルです。

ページに明暗の切り替えがあるときは、地図を作り直さずに `map.setStyle("dark")` で背景だけを替えます。塗り分け・GeoJSON・経路と、`map.maplibre` に足したソースとレイヤーは残ります。ページの下の方の地図は `await nearViewport(element)` のあとで作ると、開いた時点で読み込みません。

バンドラ（Vite など）で使うとき、MapLibre のワーカーのファイル（`maplibre-gl/dist/maplibre-gl-worker.mjs`）がバンドルの横に置かれない場合は、公開のフォルダに写して `setWorkerUrl("/maplibre-gl-worker.mjs")` を地図を作る前に呼んでください。CDN の `queria-maps.js` は同じフォルダのワーカーを読むので要りません。

検索欄は失敗しても画面に何も出さず、理由をコンソールに出します。見せ方はページごとに決めてください。

```ts
import { PlacesError, SearchBox } from "@queria-io/maps";

map.addControl(
  new SearchBox(map, {
    onError: (e) => {
      if (e instanceof PlacesError && e.code === "rate_limited") showToast("混み合っています");
    },
  }),
);
```

| Google Maps | @queria-io/maps |
| --- | --- |
| `new google.maps.Map(el, { center, zoom })` | `new Map(el, { center, zoom, style })` |
| `Marker`・`AdvancedMarkerElement` | `Marker` |
| `InfoWindow` | `InfoWindow` |
| Places Autocomplete | `SearchBox`・`searchPlaces()` |
| Directions | `map.showRoute()`・`findRoute()` |
| 境界のデータで塗る | `map.paintAreas()` |
| Data layer | `map.addGeoJSON()` |
| `<gmp-map>` | `<queria-map>` |

- 座標は `{ latitude, longitude }`
- スタイルは `light`・`dark`・`photo`（国土地理院の航空写真の上に地名）
- `layers` で公的データを文字の下に重ねる: `zoning`（用途地域）・`land_price`（地価公示・地価調査）・`mesh_250m`（250m メッシュの人口）・`poi`（店と施設。寄るほど増える）・`flood`（洪水浸水想定区域）・`tsunami_inundation`（津波浸水想定）・`storm_surge_inundation`（高潮浸水想定区域）・`pluvial_flood_inundation`（内水浸水想定区域）・`landslide_hazard_area`（土砂災害警戒区域・特別警戒区域）・`large_fill_area`（大規模盛土造成地）・`location_optimization`（立地適正化計画の居住誘導区域・都市機能誘導区域）・`traffic_volume`（道路の交通量と混雑度）・`medical_institution`・`school`・`public_facility`・`welfare`（医療機関・学校・公共施設・福祉施設）・`elementary_school_district`・`junior_high_school_district`（小学校区・中学校区）・`did`（人口集中地区）・`future_population_mesh_250m`（250m メッシュの将来推計人口の増減）・`mesh_100m`（100m メッシュの土地利用）。例 `new Map(el, { layers: ["zoning"] })`
- `poi` の店を押すと、名前・種類・住所・営業時間・電話・サイトのカードを開く。`new Map(el, { layers: ["poi"], poi: { groups: ["food"], onClick: (place) => …, card: false } })` で業種を絞り、押したときの動きを変えられる。`card: "panel"` にすると詳細を地図の左の欄（幅 600px 未満の地図では下から出るシート）に出す。`render` でカードの中身を作り替えられる（例: `render: (place) => { const card = placeCard(place); card.append(myLink(place)); return card; }`）
- 駅と公共施設（役所・病院・学校など）は places.queria.io の場所から描いてあり、押すと `poi` の店と同じカードを開く
- 地図の上のものを Queria のデータの ID で受け取れる。`await map.featuresAt({ latitude: 35.6736, longitude: 139.7518 })` は、その地点の場所（駅・公共施設・`poi` の店）の `place_id` と、建物の ID（`building`。Overture の GERS ID で、ズーム 16 から）、筆（`parcel`。`id` はアドレス・ベース・レジストリの町字キー 13 桁と地番 ID 15 桁をつないだもので geocoder の `address.parcels` と同じ、`land_number`、位置が推定なら `estimated: true`。ズーム 16 から）、地域コード（`prefecture`・`city`・`small_area`）を返す（例 `{ places: [{ id, name: "霞ヶ関駅", kind: "station", type: "train_station" }], building: "…", areas: { prefecture: "13", city: "13101", small_area: "13101005001" } }`）。押すたびに受け取るなら `new Map(el, { click: (features, at) => … })`。ID は places・geocoder・profile の API にそのまま渡せる。地点は地図に映っている範囲で指定する
- `click` で地面（場所の記号の無い所）を押したときの動きを選ぶ。何も書かなければ何も起きない。カードは地図の左（幅 600px 未満の地図では下から出るシート）に出す
  - `click: "profile"`（HTML なら `<queria-map click="profile">`）: その地点の用途地域・浸水（洪水・内水・高潮・津波）・土砂災害・液状化・標高と、その町丁目の人口・世帯・65 歳以上の割合・最寄り駅・地価を全国での位置（上位・下位何 %）とあわせて出し、市区町村の昼間人口と昼夜間人口比を添える。中身は profile.queria.io の `/v1/points` と `/v1/areas`（町丁目と市区町村）で、押すたびに 3 回呼ぶ。カードだけ作るなら `profileCard(await readProfile({ latitude, longitude }, { area: 小地域コード, city: 市区町村コード }))`
  - `click: "nearby"`（`<queria-map click="nearby">`）: 押した地点から 300m 以内の駅・店・施設を近い順に 10 件並べ、押すとその場所のカードを開く（places.queria.io の `/v1/nearby`）
  - `click: (features, at) => …`: その地点の ID（`featuresAt` と同じ）を受け取り、動きを自分で決める
- 下にある MapLibre の地図は `map.maplibre`。このライブラリに無い操作はそちらで行う
- キー（`qa_…`）なしで使えるのは、背景地図と、その上に描く自分のデータ（ピン・塗り分け・GeoJSON）だけ。`layers`・場所の検索とカード・経路・到達圏・`click` のカードにはキーが要る。キーは [queria.io](https://queria.io/settings/developer-keys) で作り、使うページの Origin を登録する。`new Map(el, { key })`（HTML なら `key` 属性）に 1 回渡せば、全部に付く

## MapLibre の地図に行のデータを重ねる

`addMapLayers`・`colorScale`・`legendElement` は、自分で作った MapLibre の地図に、地域コード・緯度と経度（既定は `latitude`・`longitude` の列）・GeoJSON の列を持つ行を色付きで重ねる。

## 出典

地図は © OpenStreetMap contributors（ODbL）、駅と公共施設は Queria Places、境界は国土数値情報（国土交通省）と e-Stat（総務省統計局）、航空写真は地理院タイル。重ねる公的データは都市計画決定GISデータ・不動産情報ライブラリ（国土交通省）、国勢調査（総務省統計局）、ハザードマップポータルサイト。地図の右下に出る。

## ライセンス

[MIT](LICENSE)。
