# Codex レビューの後回し（記録）

| 日付 | 場所 | 指摘の内容 | 後回しの理由 |
|---|---|---|---|
| 2026-12-13 | `scripts/create-sma-release-preflight-proof.ts:110,122,126,188`、`scripts/test-release-proof-tools.ts:66,85,105` | `US_EMPTY_ENDED_MAX` を 3 にしたのに、説明の文が「1〜2 件」のまま（Codex、低） | オーナーの決め（12/12）で、直しは上限の 1 か所だけにした。上限の行に 2 → 3 の注記がある。動きは変わらない。次にこの道具を main に入れるときに、文を「1〜US_EMPTY_ENDED_MAX 件」に直す |
