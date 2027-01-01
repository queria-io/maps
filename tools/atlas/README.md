# Atlas の非公開ビルド

[Atlas private](../../.github/workflows/atlas-private.yml) は毎月3日10時17分（日本時間）に起動する。UTCで実行日の2日前の [Protomaps](https://docs.protomaps.com/basemaps/downloads) から、同じETagを使って次の2ファイルを作る。指定した日付の原典が取得できない場合は処理を止める。

- world.pmtiles は z0〜14 の水域・境界・地名・主要道路・駅名。
- detail.pmtiles は z14 の国内周辺の矩形にある細街路・鉄道・一般施設など。国境による切り抜きは行わない。

既存のタイルセットの同期、カタログ更新、Workerのデプロイは行わない。出典は各ファイルのメタデータに収録している。

## 設定

標準の Ubuntu ランナーで実行する。GitHub Environment の atlas-private は既定ブランチのみに制限し、次のシークレットを設定する。

- ATLAS_BUCKET は専用の非公開R2バケット。公開ドメインを接続しない。
- ATLAS_ENDPOINT はR2のS3互換エンドポイント。
- ATLAS_ACCESS_KEY_ID と ATLAS_SECRET_ACCESS_KEY は対象バケットのオブジェクト読み書きに限定した認証情報。

## 更新と復旧

Actions の Atlas private から Run workflow で実行する。day は UTC の YYYYMMDD。再実行時は必要に応じて明示する。生成ごとに run ID と試行番号を組み合わせた別の保存先を使う。

| mode | 動作 |
|---|---|
| build | 検査済みの世代に切り替える。現在より古い原典への更新は拒否する。 |
| rollback | 直前の世代を検査して現在の世代と入れ替える。再実行すると元に戻る。day は使わない。 |
| exercise | 新世代に更新し、直前の世代に戻し、再び新世代を選ぶ。比較元がある場合だけ使う。 |

世界版は32MiBずつ送信し、索引が完成したら先頭パートを送る。国内詳細は全タイルを展開して検査する。両ファイルともR2から全パートを再取得してSHA-256を照合し、サンプル座標を展開する。

読み手は preview/atlas/current.json の active が示す pair.json を一度読み、両方のキーをその組から取得する。ファイル名や最終更新時刻から最新版を推定しない。ポインタの更新には ETag の一致を要求する。切り替え後にも読み戻す。通信障害などで切り替え結果が不明なら、再実行前に active と previous を確認する。

世代は自動削除しない。保管量は成功した世代ごとに増える。失敗時は完了済みオブジェクトが残ることがある。整理時は参照先と復旧先を保護し、進行中のジョブと読み手がないことを確認する。

## テスト

Python 3.13 の仮想環境でこのディレクトリから実行する。単体テストはR2への接続を必要としない。

```sh
python -m pip install --only-binary=:all: --require-hashes -r requirements.txt
python -m unittest discover
```
