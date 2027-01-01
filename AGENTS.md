<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## データソース方針 (Phase 3.5 以降)

このプロジェクトは市場ごとに承認済みの一次ソースを固定する。

- **日本株の第一参照**: J-Quants API。現在は Standard プラン (過去 10 年分を取得可能)。
  2016-11-10 より前の株価データは、以前の Premium 契約時に取得・保存したもの。
  プラン変更後もこのデータを利用してよいことは、オーナーが確認済み (2026-11-10)。
- **米国株の第一参照**: Tiingo EOD。企業開示・SIC分類は SEC EDGAR / Companyfacts
- **補完ソース: 下表の取得元はオーナー申告により各社から承認取得済み (Finnhub・Kabutan・JPX・FMP は 2026-11-09、会社四季報は 2026-11-11。証拠の所在は未記載)**。
  契約書やメール等の証拠の所在は、オーナーから提示された時点で追記する。
  - 承認範囲: 外部閲覧 (friend-readonly-gateway) について、極少人数 (上司 1 名) への表示を各社から承認済み。
  - 承認範囲外: それ以外の公開・再配信。新しい有料契約、追加課金とあわせて、オーナーの明示承認が必要。
  - キー・契約の有無や Production での稼働状況は日々変わるため、ここには書かず `docs/operations/STATUS.md` に記録する。

  | 取得元 | 用途と Endpoint の範囲 (現行実装) |
  | --- | --- |
  | Finnhub | 米国株の決算カレンダー。`/api/v1/calendar/earnings` のみ (`lib/finnhub.ts`) |
  | Kabutan | テーマ: アクセスランキング `/info/accessranking/3_2` から各テーマ `/themes/...` を取得 (`scripts/batch-kabutan-themes.ts`)。材料ニュース: `/news/marketnews/?category=...` と記事 `/news/marketnews/?b=...` を取得 (`scripts/batch-kabutan-material-news.ts`)。銘柄ページ (`/stock/?code=...`) はリンクとして解析・表示するだけで取得しない |
  | JPX | JPX 公式サイトからの直接取得 (J-Quants 経由とは別): (1) 決算発表予定 `/listing/event-schedules/financial-announcement/` (`lib/jpx-earnings.ts`)、(2) 上場銘柄一覧 `/markets/statistics-equities/misc/.../data_j.xlsx` (`scripts/audit-large-holder-instruments.ts`)、(3) `scripts/audit-large-holder-regulatory-current.ts --phase-16a8` 実行時のみ、REIT 銘柄一覧ページ `/equities/products/reits/issues/`、優先株 PDF `/equities/products/preferred-stocks/issues/...pdf`、`www2.jpx.co.jp/disc/...pdf` を規制範囲の証拠として取得。それ以外の ETF/ETN 銘柄一覧ページなどは出典リンクとして表示するだけで取得しない |
  | FMP | 次回決算日 (`earnings-calendar`) と Sector/Industry (`profile`) のアダプタ (`lib/fmp.ts`、`/stable`)。表示はゲート `FMP_DISPLAY_LICENSE_APPROVED` で制御する |
  | 会社四季報 (東洋経済新報社) | 業種の 60 分類 (`stock_classification.major_category`)。StockBoard の外のツールが作る CSV (`/Volumes/OWC Express 1M2 80G/会社四季報CSV/会社四季報_最新.csv`) を、classification-sync (`scripts/sync-classification-csv.ts`) が取り込む。同じ CSV から業種細分類 (`sub_industry`) と四季報プロフィール (`stock_shikiho_profiles`) も取り込む。承認の条件は「数名での利用に限る」。その条件のもとで、(1) 四季報オンラインからのツールによる自動取得、(2) 60 分類以外の項目 (細分類、四季報プロフィール) の利用、(3) それらの外部閲覧 (Gateway) での上司 1 名への表示、の 3 点を承認済み (オーナー申告、2026-11-11)。数名での利用を超える公開・再配信は承認範囲外 |
  | 日経（日本経済新聞社、indexes.nikkei.co.jp） | 日経平均株価の内訳の計算に使う。日次の終値の CSV `/nkave/historical/nikkei_stock_average_daily_jp.csv` と、株価換算係数の一覧の CSV `/nkave/archives/file/nikkei_225_price_adjustment_factor_jp.csv` を、平日 21:10 の回で 1 日 1 回取得 (`scripts/batch-index-breakdown.ts`、`INDEX_BREAKDOWN_ENABLED=1` のときだけ)。ページ（HTML）は取得しない。ファイルそのものは配らない。許可は済み（オーナー申告、2026-12-30、④の会話を通して） |

- **上記以外の補完**: 各市場の一次ソースで取得できないデータに限り別ソースを使う。**ただし都度判断・相談**
  (勝手に Yahoo Finance 等にフォールバックしない)
- **Yahoo Finance は使用しない** (Phase 3.5 で完全廃止、lib/yahoo-finance.ts も削除済み)

## 認証

日本株は J-Quants v2 の **API キー方式** (`x-api-key` ヘッダ) を使う。

- 環境変数: `JQUANTS_API_KEY` のみ
- API キーは**有効期限なし** (再発行・削除はダッシュボードで可能)
- v1 のリフレッシュトークン / メアド+パスワード認証は **v2 アカウントでは使えない** ので実装しない

## DB 構成

- **ローカル SQLite (`./data/stockboard.db`)**: Phase 2 以降の大規模データ
  (ohlcv_daily, daily_snapshots, feature_snapshots, forward_returns,
  pattern_stats, stage_transitions, ticker_universe, batch_runs)
- **Turso クラウド**: 既存テーブル (tv_daily_snapshots, sector_master 等) のみ。
  Phase 3 以降の重いデータは Turso クォータ超過のためローカル運用。

バッチスクリプトは `USE_LOCAL_DB=1` でローカル DB を強制する (詳細は `lib/db/client.ts`)。

## 研究資産の封印 (2026-11-09 オーナー指示、2026-11-10 改定)

研究の公正性と株価データ品質を守るため、研究資産の使い方を以下のとおり定める。封印しているのは
「封印中のもの」の B・C だけ。通常の機能開発、データ表示、Production 修復は封印研究の再開とは別扱いで、
ここに触れずに進める。

**経緯 (2026-11-10)**: 旧「A. V6 の実株価 Outcome / Rank Sign 関連処理」は、V6 の実体 (コード・成果物・文書) が
見つからず、オーナーにも記憶がないため、オーナーの判断で廃止し、下の「実株価の過去の結果を使う研究・表示」に置き換えた。

### 実株価の過去の結果を使う研究・表示 (2026-11-10 オーナー指示)

1. 研究データのうち、Discovery 期間 (2022-12-30 まで) の過去の値動きは、読む・集計する・画面に表示することができる。
2. 使うのは、データ品質を確認できた市場・銘柄だけとする。
   - 日本株は、分割・併合の補正の確認を終えてから使う。
   - 米国株は、分割の係数の問題を直すまで使わない。
   - 品質に疑いのある銘柄・イベントは除外する。
3. 画面には「配当を含まない株価の値動き」「過去の参考値であり予測ではない」と必ず明記する。
4. データを見ながら行う分析 (X→Y→X 型の集計など) は「探索」と明記する。
   探索で見つけた仮説を検証する場合は、検証の条件を事前に固定する。
5. Rank Sign は定義が不明なため、作らないことを既定とする。必要になれば改めて定義し、オーナーが判断する。

### 封印中のもの

- **B. Validation / Holdout 期間**: Validation = 2023〜2024 年、Holdout = 2025 年以降。封印を継続し、
  開封にはオーナーの明示承認が必要。Discovery の結果を見て条件を変えること、結果を先読みすることは禁止
  (一次資料: `docs/phase-15d-evaluation-plan.json` の pre-2025 Validation /
  2025-01-06 以降の final test、`research/6stage/event-path-research/README.md` の
  Discovery cutoff 2022-12-30)。
- **C. 事前登録済み研究条件と、その照合に使う資産**: 研究 Contract が参照する研究 DB、Manifest、
  Receipt、Hash を、無断で変更・上書きしない。
  - Contract が参照している既知の資産: `/Volumes/OWC Express 1M2 80G/stockboard-research/six-stage/`
    の E039/E043 event-path store と `v5-max-r016` F1 feature store
    (`lib/research/six-stage-real-data-contract.ts` が hash を照合)、
    Phase 15D の封印モデル (`docs/phase-15f-operations.md`)。
  - 読み込み時の検査は、Manifest に記録された hash 値と期待値の一致、event store のファイルサイズ、
    F1 Manifest ファイルの hash だけ。SQLite 本体の hash は検査しておらず、ファイル権限による保護もない。
    同じサイズのまま中身が変わっても検出できないので、誤って書き込まないこと。
  - **未確認事項**: 「保全確認済みの研究資産 15,890 行」は、2026-11-09 時点で所在と実体を特定できていない。
    推測で場所を記載しない。

### 封印は永久保存ではない

研究処理の封印継続と、研究データの保存・削除は別の判断として扱う。不要な研究データ、失敗した
実験結果、重複 Artifact、再生成可能な中間ファイルは、整理・削除の対象になる。
削除の前に、研究 Contract、Manifest、Receipt、DB の参照関係を確認する。再現できない唯一の
重要資産を削除する場合は、対象を限定してオーナーの承認を得る。

### 許可されているもの

- 封印資産 (C) を変更しない読み取り専用の参照 (既存の hash 照合付き研究 API など)。
  ただし Validation / Holdout 期間 (B) の値は含まない (開封にはオーナーの明示承認が必要)。
- 封印と無関係な StockBoard の機能開発、データ表示、Production 修復。
- 上記の手順に沿った、不要な研究データの削除可能性の評価。

### 封印 B の解除に必要な条件 (すべて必要)

1. 株価ソースの PIT 整合性の確認。
2. Corporate Action が過去時点で正しく適用されていることの証明。
3. Ticker 変更・再利用、企業 ID、銘柄履歴などの Lineage の確認。
4. データの取得時点・公開時点・Revision / Vintage の確認。
5. 承認済み Source Contract と事前登録済み研究条件との整合性確認。
6. JP / US それぞれの品質 Gate を満たすこと。
7. 封印期間へのアクセス・評価について、オーナーの別途明示承認。

正確な研究契約、評価基準、時点条件は、過去の Manifest と事前登録記録を一次資料として照合する。
技術検証の PASS は封印解除の承認ではない。

## コードを増やさない (2026-11-09・2026-12-09 オーナー指示)

Claude Code・Codex のどちらが作る PR にも当てはめる。

### PR の本文と承認依頼に必ず書くこと
- 足した行・消した行。本体とテストを分ける (`git diff --numstat origin/<base>...HEAD` で数える)。
- 新しく増えたファイル・関数・設定・npm script と、既存のコードで代わりにできなかった理由。
- この変更で要らなくなったコード (無ければ「なし」と書く)。

### 同じ PR で消すもの
- 置き換えた古いコード、使われなくなった設定・npm script・定期処理 (launchd の install のスクリプト)・
  DB の表を作る文と書き込む処理は、同じ PR で消す。
- 消せない理由があるときは、PR の本文に「残したもの・理由・いつ消すか」を書く
  (例: PR #153 で RL の表と旧 `rl_training_states` の writer を残した)。
- DB の表そのものを消すこと (DROP) と、動いている定期処理を外すことは Production の操作なので、
  コードから消すのとは別に、オーナーの承認を取ってから行う。

### 作り方
- 既存の機能・テスト・安全の仕組みは削らない (同じかそれ以上のものに置き換えたときは、古い方を同じ PR で消す)。そのうえで、コードの量と複雑さを増やさない。
- 新しい Framework / Harness / Runner / 状態機械 / Wrapper を作らない。先に既存のコードを使う。
- レビューの指摘に応えるときは、処理を足す前に、作りを簡単にすること、またはリスクを受け入れて記録することを先に考える (小さな指摘は記録に回してよい。大きなリスクを受け入れるかはオーナーが決める)。
- 足す行数と消す行数の合計が始めの見込みの 2 倍を超えたとき、または本番の DB・定期処理・公開の仕組みに手を入れることになったときは、進める前にオーナーに相談する (2026-12-12 オーナー決定)。
- Codex にレビューさせるときは、観点に「既存のコードで代わりにできないか」「要らない処理や消し忘れがないか」を入れる。
- 一回限りの Production 用のスクリプトは安全を優先してよい。リポジトリに残すコードは上を守る。

## 作り置きの定義の版 (2026-12-20 オーナー指示)
- 配信・作り置き・見張りが作るものの作り方を変える PR では、必ずその定義の版を上げる (`SCREENING_SERVING_SOURCE_VERSION`、`TWO_YEAR_LINE_SERVING_DEFINITION_VERSION`、評価額は `valuation-serving.ts` の `definitionSignature()` の版など)。入力が変わらない回は作り直さないので、版を上げないと古い作り方の結果が残る。
- 版の無いもの (historical_universe など) を変える PR では、配置の後に 1 回作り直すコマンド (`ML_FRESHNESS_GUARD_REBUILD_UNIVERSE=1` など) を本文に書く。

## 運用の塊の試験 (2026-12-14 オーナー指示)
- 本番・OWC・SSD を指す塊（オーナーや Claude Code が打つ zsh の手順）の試験で使う偽物（コマンドの出力、manifest・JSON、ファイルの並び・大きさ・横の `-wal`/`-shm`）は、本物の記録の写し（報告フォルダの記録、run.log、manifest の写し、ログ）から作る。想像で作らない。
- 試験の説明に、偽物ごとにどの記録（ファイルと行）から作ったかを書く。本物の記録が無いものは「記録なし（推測）」と書き、承認の依頼で挙げる。
