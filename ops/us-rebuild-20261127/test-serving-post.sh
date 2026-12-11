#!/bin/zsh -f
# Throwaway-DB test of the P1 block's steps (serving-post.ts indexes/check and the limited serving build).
# Usage, from the repository root: zsh -f ops/us-rebuild-20261127/test-serving-post.sh <empty-temp-dir>
set -u
T=${1:?temp dir}; [ -d "$T" ] && [ -z "$(ls -A "$T")" ] || { echo "need an empty temp dir"; exit 1; }
DB="$T/us.db"; OPS=ops/us-rebuild-20261127; fails=0
run() { env -i PATH="$PATH" HOME="$HOME" USE_LOCAL_DB=1 SKIP_SCHEMA_ENSURE=1 STOCKBOARD_DB_ROLE=us-analytics \
  US_ANALYTICS_DB_PATH="$DB" STOCKBOARD_DB_PATH="$DB" SERVING_POST_EXPECT_DB="$DB" "$@"; }
expect() { local want=$1 label=$2; shift 2; out=$(run "$@" 2>&1); code=$?
  if { [ "$want" = ok ] && [ $code = 0 ]; } || { [ "$want" = fail ] && [ $code != 0 ]; }; then echo "PASS $label"; else echo "FAIL $label (exit $code)"; fails=$((fails+1)); fi
  print -r -- "$out" | grep -E "SERVING_|interrupt|setup|drop-evidence" | sed "s/^/    /" | head -n 6; }
expect ok   "fixture setup" npx tsx $OPS/test-serving-post.ts setup "$DB"
expect ok   "full serving build (as the rebuild runs it)" env SERVING_DATE_LIMIT=0 SERVING_SUMMARY_DATE_CHUNK=40 npx tsx scripts/build-serving-backtest.ts
expect ok   "check passes on the complete build" npx tsx $OPS/serving-post.ts check
expect ok   "interrupt: keep the newest 600 dates" npx tsx $OPS/test-serving-post.ts interrupt "$DB" 600
expect fail "check fails while the indexes are missing" npx tsx $OPS/serving-post.ts check
expect fail "indexes refuses a different expected DB" env SERVING_POST_EXPECT_DB="$T/other.db" npx tsx $OPS/serving-post.ts indexes
expect ok   "indexes" npx tsx $OPS/serving-post.ts indexes
expect ok   "indexes again (IF NOT EXISTS)" npx tsx $OPS/serving-post.ts indexes
expect fail "check fails while evidence is missing" npx tsx $OPS/serving-post.ts check
expect ok   "P1 serving build from evidence, 600 dates" env SERVING_DATE_LIMIT=600 SERVING_EVIDENCE_DATE_LIMIT=10 SERVING_SUMMARY_DATE_CHUNK=40 SERVING_START_STAGE=evidence npx tsx scripts/build-serving-backtest.ts
expect ok   "check passes after P1" npx tsx $OPS/serving-post.ts check
expect ok   "drop the evidence of one of the newest dates" npx tsx $OPS/test-serving-post.ts drop-evidence "$DB"
expect fail "check fails when one newest date lacks evidence" npx tsx $OPS/serving-post.ts check
expect ok   "P1 serving build again restores it" env SERVING_DATE_LIMIT=600 SERVING_EVIDENCE_DATE_LIMIT=10 SERVING_SUMMARY_DATE_CHUNK=40 SERVING_START_STAGE=evidence npx tsx scripts/build-serving-backtest.ts
expect ok   "check passes again" npx tsx $OPS/serving-post.ts check
expect ok   "interrupt again: keep only the newest 400 dates" npx tsx $OPS/test-serving-post.ts interrupt "$DB" 400
expect ok   "indexes" npx tsx $OPS/serving-post.ts indexes
expect ok   "P1 serving build again" env SERVING_DATE_LIMIT=600 SERVING_EVIDENCE_DATE_LIMIT=10 SERVING_SUMMARY_DATE_CHUNK=40 SERVING_START_STAGE=evidence npx tsx scripts/build-serving-backtest.ts
expect fail "check fails with 400 dates (horizon 200 lists fewer than 400)" npx tsx $OPS/serving-post.ts check
[ $fails = 0 ] && echo "TEST_SERVING_POST_OK" || echo "TEST_SERVING_POST_FAILED $fails"
