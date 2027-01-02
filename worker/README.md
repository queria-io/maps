# Worker

maps.queria.io の Worker。Queria の maps データセット（このリポジトリの直下で作る）のタイルセットを `{z}/{x}/{y}.mvt` のタイルで返し、地図のスタイル・フォント・スプライトも返す。

## URL

```
https://maps.queria.io/v1/styles/{light,dark,photo,minimal-light,minimal-dark,minimal-photo}.json?layers=<zoning,land_price,mesh_250m,poi,flood,tsunami_inundation,…>&poi=<food,medical,…>
https://maps.queria.io/v1/tilesets/<タイルセット名>.json
https://maps.queria.io/v1/extents.json
https://maps.queria.io/v1/tiles/<タイルセット名>/<sha256>/<z>/<x>/<y>.mvt
https://maps.queria.io/v1/tiles/<タイルセット名>/<z>/<x>/<y>.mvt
https://maps.queria.io/v1/arcgis/<レイヤー名>/VectorTileServer
https://maps.queria.io/v1/tiles/{basemap,boundaries}/<アーカイブ名>/<z>/<x>/<y>.mvt
https://maps.queria.io/v1/embed?q=<場所の名前>&center=<緯度,経度>&zoom=<ズーム>&marker=<緯度,経度>&style=<light|dark|photo|minimal-light|minimal-dark|minimal-photo>&layers=<…>&poi=<…>
https://maps.queria.io/v1/static?center=<緯度,経度>&zoom=<ズーム>&size=<幅x高さ>&scale=<1|2>&markers=<緯度,経度|…>&style=<light|dark|photo|minimal-light|minimal-dark|minimal-photo>&layers=<…>&poi=<…>
https://maps.queria.io/v1/fonts/<fontstack>/<range>.pbf
https://maps.queria.io/v1/sprites/<名前>
```

- スタイルは Worker が作る。背景地図と境界のタイルは今の main のタイルセットを指す。`photo` は国土地理院の航空写真（シームレス空中写真）を地理院のサーバーから読み、その上に地名・道路名などの文字だけを重ねる
- 筆のポリゴンは `parcel` タイルセットのズーム 14 のタイルを拡大し、スタイルではズーム 16 から描画する。地物の属性は `id`・`land_number`・`estimated`・`level`・`coverage`・`point_source`・`reason`
- 駅と公共施設（役所・裁判所・警察署・消防署・図書館・病院・学校・大学・博物館）は places.queria.io の場所から描き、地物に `id`（place_id）・`name`・`kind`・`type` を持たせる（タイルセット `landmark`）。駅はズーム 12 から、役所・病院などは 14 から、学校・博物館は 15 から。役所は国土数値情報の一覧と Wikidata にある場所だけ（ほかの出典は部署・窓口・催しも役所として持つため）。背景地図の OpenStreetMap の駅・役所・学校・図書館・博物館の記号は出さない。`landmark` のタイルセットが無いあいだは OpenStreetMap の記号のまま
- `minimal-light`・`minimal-dark` はデータを重ねるための下地で、陸・水・境界・地名だけを描く。`minimal-photo` は航空写真に地名だけを重ねる。道路（`road`）・鉄道と駅（`railway`）・建物（`building`）・目印の施設（`landmark`）は `layers` に書いたものだけを足す。ほかのスタイルは 4 つとも描く
- どのスタイルにも、道路と重ねたデータの上・文字の下に、空のレイヤー `queria-data` がある。自分の面や線は `map.addLayer(layer, "queria-data")` で入れると、スタイルを替えても地名の下に入る
- `layers` のデータは、元の表の名前（`nlftp.hazard.flood_inundation_areas` など、SQL に書く名前）で指定する。短い名前（`flood` など）も使える。一覧は `/v1/layers.json`。レイヤーごとに、説明・データの時点・収録範囲・使い分け（日本語と英語）、出典、タイルセットと表示するズーム、タイルの作成日（`tiles_date`）、データのある都道府県（`prefecture_codes`）か市区町村の数（`cities`）、凡例を返す。スタイルの `metadata["queria:legends"]` にも、そのスタイルで重ねたデータの凡例が入る。表の説明と出典は queria.io のデータセットにある
- `layers` はカンマ区切りで公的データを重ねる。道路や建物の上、文字の下に、並べた順で重ねる。知らない名前は 400
  - `poi`: 店と施設（places.queria.io の場所）。業種ごとの色と絵柄の丸いアイコン（絵柄は [Maki](https://github.com/mapbox/maki)、CC0）で、ズーム 15 から横に同じ色で名前を出す。重なる場所は大きい施設を残して隠す。ズーム 10 から病院・大学・百貨店など、12 からチェーン・学校・スーパーなど、14 から全部（店の多い都心は 14・15 では間引き、16 で全部）。`poi=food,medical` のように業種で絞れる（food・grocery・retail・medical・care・education・public・lodging・leisure・beauty・finance・auto・services・other・facility）。facility は人のいない設備（ATM・駐車場・宅配ロッカー・自動販売機など）で、`poi=` で名指ししたときだけ出す。背景地図の OpenStreetMap の店のアイコンは出さない。アイコンの画像は `/v1/sprites/poi` で Worker が返す（`scripts/poi-sprite.mjs` で作る）
  - `nlftp_hazard` には一覧のほかに多段階の浸水想定・急傾斜地崩壊危険区域・地すべり防止区域・砂防指定地・災害危険区域・低地（凹地）のレイヤーがあり、スタイルには入れていない。TileJSON から読んで自分で塗れる
- `/v1/embed` は iframe に入れる地図のページ。`q` は Worker が places（service binding）で探し、最初の場所に寄せてピンを立てる。places に無いとき（丁目・番地までの住所）は geocoder の `/v1/forward` で引く。places・geocoder の呼び出しは要求のキーと IP で数える（検索語付きのページはキャッシュしない）。places か geocoder が断った・答えなかったページはピンなしで返し、キャッシュに置かない。地図はブラウザの MapLibre が描く。`layers=poi` の店は押すと名前を出す。引数が読めなければ 400
- `/v1/static` は地図の PNG。Cloudflare の Browser Rendering で MapLibre に描かせて撮る。大きさは 50〜1280、ピンは 50 個まで。配信拠点では描画条件のハッシュをキーに最大30日キャッシュする。認証を済ませてから再利用し、静止画と埋め込みページの利用者には no-store で返す
- `/v1/tilesets/<タイルセット名>.json` は TileJSON 3.0.0。`tiles` は公開中の本体 PMTiles の SHA-256 を含む URL を指す。ズーム範囲、地理的範囲、レイヤー、出典は本体のヘッダーとメタデータから取得する。データセットの main が進めば、デプロイなしで新しい本体を指す
- `/v1/tiles/<タイルセット名>/<z>/<x>/<y>.mvt`（`.pbf` も可）は `<sha256>` を含まない固定の URL で、今の main のタイルを返す。QGIS などデスクトップの GIS に登録して使う。タイルセットを作り直すと中身が変わるので 5 分だけキャッシュさせる。キーが要る（下の「キー」）
- `/v1/arcgis/<レイヤー名>/VectorTileServer` は `layers` のレイヤー 1 つを ArcGIS のベクタータイルサービスとして返す。`…/VectorTileServer` がサービスの説明、`…/tile/<z>/<y>/<x>.pbf` がタイル（y と x の順に注意）、`…/resources/styles/root.json` がそのレイヤーだけのスタイル（Queria の地図と同じ色）
- `/v1/extents.json` は都道府県・市区町村コードごとの範囲 `[西, 南, 東, 北]`（データセットの tilesets.extents）。スタイルの `metadata["queria:bbox"]` がこれを指し、ライブラリがコードで地図を寄せるのに使う
- `parcel` と `building` は、URL が指す本体の `sections` メタデータからズーム 8 の区画別 PMTiles を選ぶ。以前の本体を指す URL も、その本体の区画からタイルを返す。タイルは `immutable` で返す。対応する区画が無い座標やズーム 8 未満は本文が空の 200 を返す
- アセットは `https://data.queria.io/datasets/queria/maps/assets/<sha256>` にある。PMTiles を Range で読み、読んだ範囲は拠点のキャッシュに置く
- データセットの表（`tilesets.tilesets`・`tilesets.extents`）も拠点のキャッシュに 1 日、バージョンの一覧と目録は 60 秒置く

R2 に置いた日付入りの PMTiles のタイルは `/v1/tiles/{basemap,boundaries}/<アーカイブ名>/<z>/<x>/<y>.mvt` で返す。同じタイルは `https://assets.queria.io/{basemap,boundaries}/tiles/<アーカイブ名>/<z>/<x>/<y>.mvt` でも返す。

- `<アーカイブ名>` は日付入りの PMTiles の名前。同じ URL の中身は変わらないので、タイルは `immutable` で返す
- スタイルは 5 分、フォントとスプライトは 1 日キャッシュさせる。`If-None-Match` が `ETag` と同じなら 304
- タイルの実体が無い場所 (海・範囲外) は本文の空な 200
- 無いアーカイブ、`/v1/` の外の道は 404 (`Cache-Control: no-store`)
- アーカイブが読めないときは 500 (`Cache-Control: no-store`)
- 地図の読み込み（スタイル・TileJSON・埋め込み）は 1 回ごとに API キーを照合して数える（`Authorization: Bearer`。`key` の問い合わせは Origin を登録したブラウザ用のキーだけ）。重ねる層（`layers`・`poi`）の無い背景地図のスタイルはキーなしで読める。断るときのエラーは下の「キーのエラー」。タイル・フォント・スプライトは数えない。ただし固定 URL のタイルと ArcGIS のタイルはキーが要り、続けて読むタイルを 1 つのセッション（50 枚か 3 分ごとに 1 回）として数える。ArcGIS のサービスの説明は地図の読み込みと同じく 1 回ごとに数える
- どの応答にも `Access-Control-Allow-Origin: *` を付ける

## Atlas の世界地図

`ATLAS_ENABLED` は本番と stg の両方で既定値が `0` です。環境ごとに `1` を設定した場合だけ、浅葱・紺青と `atlas`・`atlas_detail` の TileJSON、固定 URL、SHA-256 付き URL が使えます。無効時はキー照合やキャッシュ参照の前に 404 を返します。FDL のファイル自体の公開範囲は配布先で管理します。

有効時も既存の日本地図と同じキー照合を行います。キーなしの背景スタイルは照合対象外です。キー付きのスタイル、追加レイヤー付きのスタイル、TileJSON、固定 URL のタイルを照合します。Atlas のスタイル、TileJSON、固定 URL のタイルは更新時と復旧時の世代を揃えるため毎回目録を確認します。SHA-256 付きタイルはキャッシュを利用できます。

世界地図を有効にする前に、既存のタイルセットと `atlas`、`atlas_detail` を同じバージョンに収録します。既存の日本地図のスタイルと URL は変わりません。

- `/v1/styles/asagi.json`（浅葱）と `/v1/styles/konjo.json`（紺青）の地名は `lang=ja`、`lang=en`（既定）、`lang=local` で切り替えます。追加データは `queria-data` の直前に挿入します。
- `detail=jp`（既定）では、ズーム 15 から細街路、建物、目印、都道府県・市区町村・小地域の境界などを、ズーム 16 から筆を表示します。日本地図の背景タイルは読みません。
- `layers` には重ねるデータの表名か短い名前を指定します。背景の構成要素（`building` など）は指定できません。`poi` で業種を絞るときは `layers` に `poi` を含めます。`detail=off` は世界地図だけを表示し、データの重ね合わせは受け付けません。
- 日本語の地名は空文字を飛ばし、`name:ja`、`name`、`name:en` の順に選びます。
- 国内の行政界は `boundaries` のハッシュ付きタイル URL に `?layer=prefecture`、`?layer=city` または `?layer=small_area` を付け、指定したレイヤーの地物と属性をそのまま返します。省略時は従来どおり全レイヤーを返します。
- `/v1/tilesets/atlas.json` はズーム 0〜14 の 1 つの URL を返します。本体はズーム 0〜11 です。12、13 はそれぞれ 1 ファイル、14 は北西・南西・南東・北東の 4 ファイルから同じ XYZ で読みます。`/v1/tilesets/atlas_detail.json` は国内詳細のズーム 14 を返します。
- Atlas 用のタイルセット表が削除情報のない単一の Parquet で、マニフェストに SHA-256 があり、32 MiB 以下のときは直接読み込みます。長さ・ハッシュ・行数が一致しなければ失敗します。条件を満たさない場合は従来のカタログ経由で読みます。世界と国内のアーカイブのメタデータは並列で取得します。
- スタイルは本体の `atlas.detail` と国内詳細の SHA-256 が一致するときだけ返します。スタイルは `private, no-store` です。Atlas のスタイルを要求するたびに目録を直接確認し、世代が変わると新しい表を読んでから応答します。開いている画面にはスタイルの再読み込みが必要です。旧 URL はファイルの保持中、旧本体の `atlas` メタデータが指すファイルを読みます。

## キーのエラー

本文は `{"error":{"code","message"}}` です。`code` で分岐してください。

| ステータス | `code`                                | 内容                                                                                       |
| ---------- | ------------------------------------- | ------------------------------------------------------------------------------------------ |
| 400        | `invalid_request`                     | Origin を登録していないキーを `key` の問い合わせで送った（地図だけを許可したキーは送れる） |
| 401        | `invalid_key`                         | キーが無いか、正しくない                                                                   |
| 401        | `key_expired`                         | キーの有効期限が切れた                                                                     |
| 403        | `key_suspended`・`origin_not_allowed` | 止めたキーか、キーに登録していない Origin                                                  |
| 403        | `api_not_allowed`                     | キーでこの API を許可していない                                                            |
| 429        | `rate_limited`                        | 呼び出しの回数が上限を超えた（`Retry-After` に待つ秒数）                                   |
| 429        | `quota_exceeded`                      | アカウントの月間枠を使い切った（`Retry-After` に翌月 1 日までの秒数）                      |
| 500        | `internal`                            | キーを照合できない                                                                         |

## レイヤーを足す

1. `main.py` の `DATASET_TILESETS` に、タイルにする表と列を書く。属性の説明を `models/tilesets/mart/tilesets.fdl.yml` に足す
2. `worker/src/layers.ts` に、表の名前・色・凡例・説明・収録範囲・使い分け・見本の場所を書く

スタイル・凡例・ArcGIS のサービス・`/v1/layers.json` は `layers.ts` から作る。タイルを公開してから Worker をデプロイする。先に Worker を出すと、タイルの無いレイヤーを描こうとする。

## 開発とデプロイ

```bash
pnpm install
pnpm test && pnpm typecheck && pnpm check
pnpm run deploy       # 本番（maps.queria.io）
pnpm run deploy:stg   # stg（maps.stg.queria.io）
```

Cloudflare の Workers Builds が、`production` ブランチへの push で本番（`queria-basemap`）に、`main` への push で stg（`queria-basemap-stg`、https://maps.stg.queria.io）にデプロイします。stg は誰でも呼べますが、stg の Queria で発行した API キーが要ります。キーは stg の Queria で照合し、場所の検索は `queria-places-stg` を呼びます。データは本番と同じ data.queria.io の公開データセットを読みます。stg は assets.queria.io の経路を持ちません。
