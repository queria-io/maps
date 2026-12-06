# CLAUDE.md

Queria Maps。maps.queria.io で地図のスタイル・タイル・フォント・スプライトを返す API。

- `worker/`: Cloudflare Workers の API。R2 の PMTiles を Range で読む
- タイルの URL には中身のバージョンを入れ、同じ URL の中身を変えない
- `main` への直接コミットはしない。PR にして出し、マージは人間が行う。コミットメッセージは Conventional Commits

```bash
cd worker && pnpm test && pnpm typecheck && pnpm check
```
