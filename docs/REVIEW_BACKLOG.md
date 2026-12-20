# Codex レビューの後回し（記録）

| 日付 | 場所 | 指摘の内容 | 後回しの理由 |
|---|---|---|---|
| 2026-12-20 | `scripts/batch-us-ohlcv.ts:479`（PR #160） | 失敗が全部「終わった銘柄」で、成功も deferred も 0 の回は、終了コードが 0 なのに run の状態が `partial` でなく `failed` になる（Codex R1、P2） | 起きるのは `TICKERS`・`US_OHLCV_LIMIT` で終わった銘柄だけを動かす回に限られ、日次の全銘柄の回は成功があるので `partial`。次の回の再試行（`update-us-latest.ts:135`）は `failed` と `partial` を同じに扱うので、動きは変わらない。状態の決め方（`usOhlcvRunStatus`）を変えるときに合わせて直す |
| 2026-12-20 | `scripts/test-timeframes.ts:166`（PR #162） | 月足の試験は変換の関数とソースの文字を見るだけで、`/api/history/...?period=all&interval=M&asOfDate=` の応答（月の最後の日・件数・基準日より後を含めない）を通しで確かめていない（Codex R1、P3） | `interval=M` の道は PR の前からあるもので、PR は呼ぶ側を足しただけ。画面（隔離した開発環境）では月足の全期間と `interval=M` の呼び出しを確かめた。履歴の API の試験を足すときに、`interval=M` と `asOfDate` の組み合わせを入れる |
| 2026-12-20 | `lib/queries/dashboard-trade-signals.ts:1460-1465`（PR #161） | 過去日の表示でメモリに無いとき、DB のキャッシュを読む。その日が最新だったときに書いた中身を、過去日の表示にそのまま使う（日付つきのリンクなどを作り直さない）（Codex R2、P2） | main（v5）でも同じ読み方で、#161 が足した動きではない。過去日を DB に書かないのは #161 の決まりどおり。過去日の中身を最新の中身と分けるときに、キーに「過去日か」を足す |
| 2026-12-20 | `lib/queries/dashboard-trade-signals.ts:353-365`・`:1448-1457`（PR #161） | 売買候補の DB のキャッシュに消す仕組みが無く、最新の日・市場・universe・シナリオ期間ごとに行が増え続ける。v5 の行も残る（Codex R2、P2） | main（v5）でも同じで、#161 は自分で設定した範囲を DB に書かないようにした（増える元を足していない）。表の掃除（古いキーと v5 の行）は、キャッシュの表をまとめて見直すときに行う |
| 2026-12-20 | `components/ui/StageCode.tsx:21-26`（PR #164） | 7 文字以上の stageCode を先頭 6 文字で表示する（前の IntegratedScreener は 6 文字でなければ「—」）。0・7・2.5 などは「不明」にする（前の StageDots はそのまま表示）（Codex R3、P2） | 作る側（`stageChar` など）は 1 文字ずつ 6 つで作り、値は 1〜6 の整数なので、実際には起きない。壊れた値のときの見せ方を決めるときに、6 文字でない文字は全部「—」にそろえる |
| 2026-12-20 | `components/ui/StageCode.tsx:79`（PR #164） | 6 つとも無いときの「—」に `role="img"` が無く、`aria-label`（6ステージ 未計算）が読み上げで無視されることがある（Codex R3、P2） | 読み上げの細かい違いで、見た目と動きは変わらない。読み上げをまとめて見直すときに `role="img"` を足す |
| 2026-12-20 | `app/themes/[themeId]/page.tsx:56`・`components/dashboard/KabutanMaterialNews.tsx:121`（PR #167） | ステージが小数（例 1.6）のとき、色の札は「不明」、下の 6 軸の文字は四捨五入した 2 になり、食い違う（Codex R3、P2） | 値は 1〜6 の整数で、小数は実際には来ない（上の行と同じ）。壊れた値の扱いを StageCode にそろえるときに、文字の側も整数でなければ「-」にする |
