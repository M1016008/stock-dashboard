# 軽い配置（release-web-light）の決まり

画面だけの変更（判定が LIGHT）を、定期処理を止めずに Web と類似の検索へ入れる道具の使い方です。
設計は報告フォルダの `dev-20261219/plans-20261221/light-deploy-design-20261221.md`（12/22 のオーナーの答え: 案 A・O6 はする・予約は運用の会話から）。

## いつ使えるか

- `scripts/classify-release-diff.ts` の判定が **LIGHT** のときだけ（準備のときと当日の 2 回、同じ結果であること）。
- FULL のとき、FULL の配置の後に戻すときは、今までの手順書（O1〜O10）を使う。
- 今の道具（`deploy-web-analog-only.ts`・`create-sma-release-preflight-proof.ts`・`lib/release/*`）は変えていない。軽い配置の道具は、それらを子の処理として呼ぶだけ。

## 3 つの入口

| 入口 | すること | 本番 |
|---|---|---|
| `--prepare` | 判定 → 束 → `.env.local` なしのビルド → 名札 → 型検査 → 戻すためのビルド（今の版の写しに base の名札）→ 練習（前へ・戻す・失敗）→ 準備の記録 `prepare-record.json` | 替えない（作業の場所と束の場所にだけ書く） |
| `--deploy --approval=<file>` | 承認と準備の記録の突き合わせ → 当日の判定 → 時刻の窓 → いつもどおりの確かめ → 1 回だけの印 → O4b → web-health を止める → 証明 → 配置 → (H) → 5 分の見張り → O6 → web-health を戻す | 替える |
| `--rollback --approval=<file>` | 上と同じ確かめ → O4b → release ディレクトリを base に → 戻すためのビルドを同じ道具で入れる | 替える |

当日は、準備で作った候補の checkout（準備の記録の `toolDir`。`node_modules` は候補の束）から `/usr/local/bin/node --import tsx scripts/release-web-light.ts --deploy --approval=/絶対パス/approval.json` の形で打つ。LIGHT なら `scripts/` の道具は base と候補で同じ（判定の 1）。release ディレクトリの中からは打たない。

## 承認ファイル（1 回の配置に 1 つ。オーナーが中身を見て承認する）

```json
{
  "kind": "stockboard-light-release-approval-v1",
  "action": "deploy",
  "candidate": "<40 桁>",
  "base": "<40 桁: 今の本番>",
  "prepareRecordPath": "<準備の記録の絶対パス>",
  "prepareRecordSha256": "<準備の記録の sha256>",
  "classificationSha256": "<判定の結果の sha256>",
  "window": { "start": "2026-12-27T13:00:00+09:00", "end": "2026-12-27T15:00:00+09:00" },
  "expiresAt": "2026-12-27T15:00:00+09:00",
  "maxRuns": 1
}
```

- 時刻は時差を付けて書く（付けないと止まる）。`window.end` は `expiresAt` より後にしない。
- 同じ承認は 1 回だけ（準備の場所の `claims/` に印を残す。失敗しても打ち直さない）。空白・キーの順・時刻の書き方を変えても同じ承認として止まる。
- 承認ファイルと同じフォルダに `STOP_LIGHT_RELEASE` を置くと、予約の時刻になっても動かない。

## 止まる所（何も替えずに止まる）

- 承認ファイルの形・commit・準備の記録・判定の sha256 が合わない。
- 当日の道具の checkout（準備の記録の `toolDir`）が、準備のときと違う（HEAD が候補でない・変更がある）。
- 当日の判定が LIGHT でない、または準備のときと違う。
- 時刻の窓（案 A）:
  - 決まった時間: 平日 16:30〜18:20・21:00〜21:55（日本株の日次）、火〜土 06:30〜13:10（米国株）、平日 22:30〜24:00（ML の学習）。
  - 読み込まれている処理の時刻（plist の StartCalendarInterval）の前後 15 分。配置にかかる 20 分の間、ずっと当たらないこと。
  - 間隔で動く処理（data-freshness-guard 15 分・kabutan-material-news 1 時間など）が、証明と配置の 8 分の間に始まりそうなら待つ（次の時刻はログの更新時刻から見る。目安）。
  - 窓の中で待つのは承認の窓の終わりまで。それでも見つからなければ止まる。
  - 週次の Backup の日は、道具は知らない（手で打つ塊のため）。承認の窓を決めるときに避ける。
- いつもどおりでない: release ディレクトリの HEAD・状態・BUILD_ID・束のリンク、配置の記録の残り、FAILED_SAFE・PROBE_UNCERTAIN、ロック、書き手の処理、本体の空き 52 GiB 未満、OWC の空き 500 GiB 未満、TIME_WAIT 5,000 以上、web-health が読み込まれていない、入れる版・戻す版のビルドの名札が準備のときと違う・無い。鮮度・health は証明の道具が確かめる。
- やめる印と時刻の窓は、1 回だけの印を取る直前にもう一度見る（待たずに止まる）。

## 途中で止まったとき（道具がしてよいのは今の道具の「自分で前の版に戻す」だけ）

- O4b のリンクを戻すのは、配置が本番を変えていないとき（配置の前に止まった、`PRECHECK_FAILED` で BUILD_ID が前のまま・リンクが無い）だけ。`--rollback` では release ディレクトリも候補に戻す。
- web-health を戻すのは、Web と類似の検索の health が 200 で、配置の道具が `HOLD` でないときだけ。そうでなければ止めたまま知らせる。
- trigger-historical-scan（条件トリガーの仕事を受ける常駐の処理）は止めない（12/25 オーナー決定）。いつも `running` なので、配置の道具の前後の比べはそのまま通る。止まっているときは、launchd が配置の間に起こし直しうるので、`running` に戻るまで待つ。配置の間に落ちたら、配置は前の版に戻る（安全側の失敗として受け入れる）。
- SITE_DOWN の手当て（手順書の手当て 1・2）はしない。止めたまま知らせる。
- 配置が SUCCESS の後（(H)・5 分の見張り・O6）で止まったときは、Web と類似の検索は候補、release ディレクトリは base のまま。戻すなら、別の承認ファイル（`action: rollback`）で `--rollback` を打つ（release ディレクトリが base のときは checkout しない）。web-health が止まったまま（SITE_DOWN・HOLD）のときは `--rollback` も状態の確かめで止まるので、手順書の手当てに移る。

## 知らせ（標準出力の 1 行）

`LIGHT_RELEASE_START` / `LIGHT_RELEASE_DONE` / `LIGHT_RELEASE_STOP` の後に `step=`（どこで）、`web=`（今の Web の BUILD_ID）、`detail=`。準備は `LIGHT_PREPARE_DONE record=… sha256=… classification=…`。
