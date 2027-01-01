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

## 2世代の保持

更新の検査と切り替えが完了したら、active と previous の組を再検査し、両世代の pair.json と、そこから参照するすべてのファイルを残す。ファイルを別世代と共有している場合も参照が残る限り保護する。ロールバックで順序が逆になっても保護する対象は同じ。ロールバック後に更新したときは、その時点の active が次の復旧先になる。

削除するのは preview/atlas/ の下にある数値の実行IDと試行番号からなるディレクトリ内の world.pmtiles、detail.pmtiles、pair.json に限る。外部から取り込んだ別の場所の原典やファイルは消さない。古い世代を参照する読み手は、再取得時に current.json を読み直す。

- 生成や検査に失敗したとき、復旧先がまだないとき、手動の rollback では削除しない。exercise は新世代を再選択した後に整理する。
- 同時書き込みを避けるため、更新と復旧は必ず同じ Actions の concurrency グループで実行する。削除ごとに参照先と ETag を照合し、変更があれば中断する。
- 削除中のエラーでは更新済みの参照先を維持し、ジョブは失敗として報告する。中断した世代の保存済みファイルは次の更新成功時に再び整理する。未確定の分割アップロードはこの対象に含まない。

## テスト

Python 3.13 の仮想環境でこのディレクトリから実行する。単体テストはR2への接続を必要としない。

```sh
python -m pip install --only-binary=:all: --require-hashes -r requirements.txt
python -m unittest discover
```

R2での試験には専用バケットに限定したS3認証と ATLAS_BUCKET、ATLAS_ENDPOINT を設定し、生成済みの世界版と国内詳細を指定する。実タイルの一部を抜き出し、retention-test/ の下に試験ごとに固有の領域を作る。生成中断、ハッシュ不一致、復旧、世代削除を試し、最後にこの試験領域だけを空にする。

```sh
python exercise_retention.py world-medium.pmtiles domestic-detail.pmtiles
```
