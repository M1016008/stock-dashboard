# Codex レビューの後回し（記録）

| 日付 | 場所 | 指摘の内容 | 後回しの理由 |
|---|---|---|---|
| 2026-12-20 | `scripts/batch-us-ohlcv.ts:479`（PR #160） | 失敗が全部「終わった銘柄」で、成功も deferred も 0 の回は、終了コードが 0 なのに run の状態が `partial` でなく `failed` になる（Codex R1、P2） | 起きるのは `TICKERS`・`US_OHLCV_LIMIT` で終わった銘柄だけを動かす回に限られ、日次の全銘柄の回は成功があるので `partial`。次の回の再試行（`update-us-latest.ts:135`）は `failed` と `partial` を同じに扱うので、動きは変わらない。状態の決め方（`usOhlcvRunStatus`）を変えるときに合わせて直す |
| 2026-12-20 | `scripts/test-timeframes.ts:166`（PR #162） | 月足の試験は変換の関数とソースの文字を見るだけで、`/api/history/...?period=all&interval=M&asOfDate=` の応答（月の最後の日・件数・基準日より後を含めない）を通しで確かめていない（Codex R1、P3） | `interval=M` の道は PR の前からあるもので、PR は呼ぶ側を足しただけ。画面（隔離した開発環境）では月足の全期間と `interval=M` の呼び出しを確かめた。履歴の API の試験を足すときに、`interval=M` と `asOfDate` の組み合わせを入れる |
