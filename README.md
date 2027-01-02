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

ワークフロー `Apply` は毎月 3 日午前 3 時（日本時間）に、入力が変わったタイルセットを作り直します。公開データセットの更新が成功したときと更新対象がなかったときは、続けて非公開の検証用データセットを作ります。検証用データセットには公開データセットの全タイルセットと、世界地図の `atlas`、国内詳細の `atlas_detail` を収録します。検証用データセットの更新や復旧は公開データセットに影響しません。

手動実行の既定は検証用データセットだけを更新する `operation=private` です。更新とロールバックの手順は [非公開ビルド](tools/atlas/README.md) を参照してください。

公開データセットを手動で更新するときは `operation=apply` を選びます。`tilesets` に対象の名前を空白で区切って指定できます（空なら全部）。`force` を有効にすると、入力が同じでも作り直します。対象から外れたタイルセットは公開中のものを引き継ぎます。1 回の実行では、開始時に公開されていた元データのバージョンだけを読みます。

`parcel` と `building` は区画ごとに、ほかのタイルセットは 1 つずつ、別々のジョブで作ります。全部のジョブが成功したら 1 つのバージョンとして公開します。

`tilesets.tilesets.input_digest` は、元の表のファイルと作成条件を表す SHA-256 です。公開中の値と一致するタイルセットは作り直しません。元の表が同じ行のまま書き直された場合も、ファイルが変わるので作り直します。`basemap` は Protomaps のビルドの日付で判定するので、毎月作り直します。

`tilesets.tileset_sections.input_digest` は、区画ごとの入力と作成条件を表す SHA-256 です。公開中の値と一致する区画は、同じアセットを使います。筆は重なる市区町村のコードと、そのコードを含み得る入力ファイルを使って判定します。建物は入力表全体のファイルを使います。対象から外れた区画と、作成時にタイルができなかった区画は一覧に含めません。

## Atlas の非公開検証

### ローカルでの生成と復旧

専用の作業ツリーに共通ビルドを `shared/` として配置します。`scripts/atlas-preview.sh` は保存先をローカルに限定して、通常と同じ `scripts/build.sh`、dbt の 3 モデル、FDL v2 を使います。作業ツリー外の同じファイルシステムに、原典の変換結果と FDL ストアの両方を置く容量を確保してください。新しい世代を 1 回作る場合、既存のストアに加えて 42 GiB 以上を見込みます。ローカルのストアに保存した世代は自動削除しません。

```sh
export FDL_V2=/absolute/path/to/venv/bin/fdl
export FDL_V2_STORE=/absolute/path/to/private-store
# tools/atlas/requirements.txt を導入した Python 3.13、pmtiles、tippecanoe、uv を使用
scripts/atlas-preview.sh --generate 20261230
scripts/atlas-preview.sh --generate 20261231
scripts/atlas-preview.sh --rollback
```

生成済みの一式を使う場合は `scripts/atlas-preview.sh --atlas /path/to/split --source-date 20261231` で登録します。公開データセットの全タイルセットを一緒に登録するには、空のストアで上の手順の代わりに次を実行します。作業ツリー、入力、ストアは同じファイルシステムに配置します。

```sh
.venv/bin/python tools/atlas/import_maps.py /path/to/new-base
scripts/atlas-preview.sh --atlas /path/to/split --source-date 20261231 --maps /path/to/new-base
```

ローカルの `--rollback` は有効な過去の FDL バージョンを新しい順に調べ、現在と異なる直前の組を新しいバージョンとして登録します。もう一度実行すると切り替え前の組に戻ります。ほかのタイルセットと地域の範囲は最新版を維持します。非公開 R2 のロールバックではタイルセット全体を切り替えます。

### 登録前のファイルだけを確認する

独立した作業ディレクトリで、[生成した 8 ファイル](tools/atlas/README.md) を既存の 2 表にまとめます。`atlas` の本体はズーム 0〜11 の `low.pmtiles` で、`atlas_detail` は国内詳細の `detail.pmtiles` です。`tilesets.tileset_sections` にズーム 12・13 とズーム 14 の北西、南西、南東、北東を 1 行ずつ登録します。2 表の `sha256` が 8 ファイルを参照します。

```sh
uv run python main.py --atlas /path/to/split --source-date 20261230
uv run python main.py --atlas /path/to/next --source-date 20261231 --base /path/to/current/data
uv run python main.py --restore-atlas /path/to/previous/data --base /path/to/current/data
uv run python -m unittest test_atlas_catalog
```

- 各コマンドは検証用の `data/` に書き出します。初回は空のディレクトリで実行し、既存の地図と組み合わせる場合は初回から `--base` を渡します。これらのコマンドは外部への書き込みを行いません。
- `--atlas` はズーム範囲、ファイルサイズ、PMTiles の構造、原典の日付と記録された ETag、本体が指す 7 ファイルの SHA-256 を検査します。入力と同じファイルシステムではハードリンクを使うため、入力ファイルは上書きせず世代ごとに別のディレクトリに保存します。
- 更新と復旧では `--base` の `tiles.jsonl`、`tile_sections.jsonl`、`extents.csv` から対象外の地図と行政区域の範囲を引き継ぎます。復旧時は前の 2 表の 8 行が同じ世代に属することを確かめ、既存のアセットを参照します。検証用 FDL で両方の表を同じバージョンに登録し、復旧先のファイルが残っていることを確認してから切り替えます。

### 配布前の照合

読み取り専用の認証で `ATLAS_DIRECT=1 python tools/atlas/export_pair.py <検査済み世代のSHA-256> <新しいディレクトリ>` を実行します。目録、出典、8 本のハッシュを照合し、取得中に世代が変わった場合は停止します。

`atlas_promote.py` は FDL ビルド内で、取得先、検査済みの世代の SHA-256、配布先の親コミット ID を受け取ります。親コミット、既存タイルの集合、8 本のハッシュ、出典と目録が一致するときだけ次の版を構成します。定期実行ではこの移行を行いません。

## Atlas の配布物と出典

非公開の検証用 FDL では、同じ版の目録から `atlas-files.csv` と `atlas-NOTICE.md` を選びます。CSV の `path` はデータセットのルートからの相対パスです。各ファイルを `filename` の名前で保存し、バイト数と SHA-256 を照合します。途中で最新版が変わっても同じ目録を使います。

世界背景は `low.pmtiles`（z0〜11）、`z12.pmtiles`、`z13.pmtiles` と、z14 の `q0.pmtiles`（北西）、`q1.pmtiles`（南西）、`q2.pmtiles`（南東）、`q3.pmtiles`（北東）の 7 本です。z14 の XYZ では x が 8192 未満なら西、y が 8192 未満なら北です。`detail.pmtiles` は日本周辺に重ねる独立した z14 のソースです。一般の PMTiles ビューアでは、low を開いてもほかのファイルに切り替わりません。

[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) · [Protomaps](https://protomaps.com/) · [Natural Earth](https://www.naturalearthdata.com/)

Queria が Protomaps の日次版から地物・属性を選び、ズームと地域で分割し、日本周辺の詳細を抽出しています。8 本に含む OpenStreetMap 由来のデータベースには [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) を適用します。原典日、利用条件、再配布時の通知は各版の `atlas-NOTICE.md` で確認できます。

## ライセンス

- `packages/maps/`（npm の `@queria-io/maps`）: [MIT](packages/maps/LICENSE)
- それ以外のソフトウェア: [FSL-1.1-MIT](LICENSE.md)
- タイルセットのデータにはそれぞれの原典の利用条件が適用されます。
