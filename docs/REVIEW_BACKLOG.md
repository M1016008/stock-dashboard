# Codex レビューの後回し（記録）

| 日付 | 場所 | 指摘の内容 | 後回しの理由 |
|---|---|---|---|
| 2026-12-13 | `scripts/create-sma-release-preflight-proof.ts:110,122,126,188`、`scripts/test-release-proof-tools.ts:66,85,105` | `US_EMPTY_ENDED_MAX` を 3 にしたのに、説明の文が「1〜2 件」のまま（Codex、低） | オーナーの決め（12/12）で、直しは上限の 1 か所だけにした。上限の行に 2 → 3 の注記がある。動きは変わらない。次にこの道具を main に入れるときに、文を「1〜US_EMPTY_ENDED_MAX 件」に直す |
| 2026-12-29 | `lib/server/us-data-freshness.ts:86-87`（`usTradingDaysAfter` が使う暦。`scripts/create-sma-release-preflight-proof.ts`） | 元日が土曜のとき、前の金曜（12/31）を休場に数えている。NYSE はこの金曜を休場にしない（同じリポジトリの `lib/sma-dynamics-timeframes.ts:254` はそう扱う）。足りない取引日を 1 日少なく数え、2 取引日足りない銘柄を通しうる（Codex、高） | 次に当たるのは 2027-12-31（2028-01-01 が土曜）で、1 年先。暦は鮮度の判定など他の機能と共有で、直すと影響が広いので、この直し（証明の道具）の範囲の外。2027-12 より前に、暦をそろえる PR を別に作る。そのときに、土曜の元日をまたぐ 2 取引日の形（2027-12-30 → 2028-01-03）が落ちる試験を足す |
| 2026-12-29 | `scripts/create-sma-release-preflight-proof.ts:169` | 空の銘柄が、末尾ではなく前の期間（`US_BACKFILL_EARLY`）や全期間（`US_OHLCV_FORCE_FULL_REFRESH`）を頼んで空になった場合も、持っている最後の日と end_date だけで通しうる（Codex、高） | 判定は DB の状態（持っている最後の日が end_date の 1 取引日以内）を見ていて、どの頼み方で空になっても、末尾の足りない日はこの線の内側になる。日次の回は `US_HISTORY_FROM` が対象の日なので（`scripts/update-us-latest.ts:300,317`、12/29 の回 1635 の payload も historyFrom = 2026-12-28）、前の期間を頼む形になるのは持っている最初の日が対象の日より後の銘柄だけで、そのときは持っている最後の日が end_date より後になり落ちる。念のために payload の historyFrom = 対象の日・forceFullRefresh = false を照らす 1 行を足すかは、次にこの道具を触るときに決める |
