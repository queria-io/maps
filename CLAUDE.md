# CLAUDE.md

Queria Maps。maps.queria.io で地図のスタイル・タイル・フォント・スプライトを返す API。

- 直下: Worker が読むタイルセットを作るデータセット（Queria の `maps`）。毎月 `.github/workflows/sync.yml` が作り直す
- `worker/`: Cloudflare Workers の API。データセットのアセットの PMTiles を Range で読む
- タイルセットの名前（`tilesets.tilesets` の name）と、境界のレイヤー名・`code` の値は外で使われる。変えない
- スタイル・TileJSON が指すタイルの URL には中身のバージョンを入れ、同じ URL の中身を変えない。版を含まない固定の URL（デスクトップの GIS 向け）は短くキャッシュさせる
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
uv sync
scripts/build.sh   # タイルセットを作って fdl commit（pmtiles・tippecanoe が要る）
MAPS_TILESETS=geocoder_coverage scripts/build.sh   # 名前を挙げたタイルセットだけ作り直し、ほかは公開中のものを引き継ぐ
cd worker && pnpm test && pnpm typecheck && pnpm check
```
