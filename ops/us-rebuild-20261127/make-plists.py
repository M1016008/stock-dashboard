# Builds the one-off rebuild and watchdog plists from the weekly-optimization plist.
# --check: rebuild them in memory and compare with the files here (prints PLISTS_MATCH or exits 1).
import plistlib, sys, os
SRC = os.path.expanduser('~/Library/LaunchAgents/com.stockboard.weekly-optimization.plist')
OUT = '/Users/yoshio/dev/stock-dashboard/.claude/worktrees/us-rebuild-ebd9fe7/ops/us-rebuild-20261127'
REL = '/Users/yoshio/dev/stock-dashboard-release-7df6c23'
WT = '/Users/yoshio/dev/stock-dashboard/.claude/worktrees/us-rebuild-ebd9fe7'
LOGS = '/Users/yoshio/Library/Logs/StockBoard'
TMP = '/Volumes/OWC Express 1M2 80G/stockboard-data/us/.us-rebuild-20261127-tmp'
# Where the files are written/compared (the paths inside the plists always use OUT and WT). --check compares with OUT
# by default; writing needs US_REBUILD_PLIST_OUT_DIR, so a run can never rewrite the running rebuild's copy by accident.
OUT_DIR = os.environ.get('US_REBUILD_PLIST_OUT_DIR', OUT if '--check' in sys.argv else '')
if not OUT_DIR:
    sys.exit('set US_REBUILD_PLIST_OUT_DIR to write the plists (OUT is the running rebuild worktree)')
w = plistlib.load(open(SRC, 'rb'))
cmd = w['ProgramArguments'][2]
assert cmd.count(f'cd "{REL}"') == 1 and cmd.endswith(' && npm run batch:weekly-optimize')
cmd = cmd.replace(f'cd "{REL}"', f'cd "{WT}"').replace(
    ' && npm run batch:weekly-optimize',
    f' && export US_PROMOTED_BACKUP_RETENTION=1 && export SQLITE_TMPDIR="{TMP}" && export US_SIGNAL_RETURN_TMPDIR="{TMP}"'
    ' && npm run batch:weekly-optimize')
r = {
    'Label': 'com.stockboard.us-rebuild-20261127',
    'EnvironmentVariables': dict(w['EnvironmentVariables']),
    'LowPriorityIO': True, 'Nice': 10, 'ProcessType': 'Background',
    'ProgramArguments': ['/bin/zsh', '-lc', cmd],
    'RunAtLoad': False,
    'StandardErrorPath': f'{LOGS}/us-rebuild-20261127.err',
    'StandardOutPath': f'{LOGS}/us-rebuild-20261127.log',
    'WorkingDirectory': WT,
}
assert (w['LowPriorityIO'], w['Nice'], w['ProcessType']) == (True, 10, 'Background')
CHECK = '--check' in sys.argv
mismatch = []
def emit(obj, name):
    data = plistlib.dumps(obj)
    if CHECK:
        if open(f'{OUT_DIR}/{name}', 'rb').read() != data:
            mismatch.append(name)
    else:
        open(f'{OUT_DIR}/{name}', 'wb').write(data)
emit(r, 'com.stockboard.us-rebuild-20261127.plist')
# Resume after a stop with the faster forward_extrema rewrite (2026-11-29): a larger SQLite page cache,
# secondary indexes built once at the end, and the first run's full-baseline decisions repeated.
fast = dict(r, ProgramArguments=['/bin/zsh', '-lc', cmd.replace(
    ' && npm run batch:weekly-optimize',
    ' && export STOCKBOARD_DB_CACHE_MB=256 && export US_ML_FORWARD_EXTREMA_DEFER_INDEXES=1'
    ' && export US_FOUNDATION_RESUME_FULL_BASELINE=1 && npm run batch:weekly-optimize')])
assert fast['ProgramArguments'][2].count('US_ML_FORWARD_EXTREMA_DEFER_INDEXES=1') == 1
emit(fast, 'com.stockboard.us-rebuild-20261127-fast.plist')
# Restart after the 2026-11-30 stop (draft 2026-12-01): no timed writes to the shared source DB (the JP daily
# update failed on them), a lease covering the run, forward_returns/forward_extrema kept (both finished in this
# shadow), and the universe health check pinned to the cutoff of the last universe sync (2026-11-28 run).
fast2 = dict(fast, ProgramArguments=['/bin/zsh', '-lc', fast['ProgramArguments'][2].replace(
    ' && npm run batch:weekly-optimize',
    ' && export US_FOUNDATION_DB_HEARTBEAT_MINUTES=0 && export US_FOUNDATION_LOCK_LEASE_HOURS=240'
    ' && export US_FOUNDATION_SKIP_FORWARD_RETURNS=1 && export US_FOUNDATION_SKIP_FORWARD_EXTREMA=1'
    ' && export US_UNIVERSE_ACTIVITY_CUTOFF=2026-11-15 && npm run batch:weekly-optimize')])
assert fast2['ProgramArguments'][2].count('US_FOUNDATION_DB_HEARTBEAT_MINUTES=0') == 1
emit(fast2, 'com.stockboard.us-rebuild-20261127-fast2.plist')
# Restart after the 2026-12-02 stop: prices stay at 2026-11-27 while the clock moves on, so the analytics
# validation must expect that date instead of the latest US trading day from the clock, and the shadow baseline's
# RL-policy and physics-status evaluations are dated 2026-11-27 so the pre-promotion check finds one at or before it.
fast3 = dict(fast2, ProgramArguments=['/bin/zsh', '-lc', fast2['ProgramArguments'][2].replace(
    ' && npm run batch:weekly-optimize',
    ' && export US_ANALYTICS_EXPECTED_DATE=2026-11-27 && export US_FOUNDATION_EVALUATION_DATE=2026-11-27'
    ' && npm run batch:weekly-optimize')])
assert fast3['ProgramArguments'][2].count('US_ANALYTICS_EXPECTED_DATE=2026-11-27') == 1
assert fast3['ProgramArguments'][2].count('US_FOUNDATION_EVALUATION_DATE=2026-11-27') == 1
emit(fast3, 'com.stockboard.us-rebuild-20261127-fast3.plist')
# Restart option prepared 2026-12-04 (owner decides on 12/5): the physics vector rewrite drops its two date-first
# indexes and builds them once afterwards, and the Classic labels and training that already finished in this shadow
# are kept when the shadow proves it (lib/ml/us-rebuild-finished-steps.ts); otherwise they are redone as before.
fast4 = dict(fast3, ProgramArguments=['/bin/zsh', '-lc', fast3['ProgramArguments'][2].replace(
    ' && npm run batch:weekly-optimize',
    ' && export US_ML_PHYSICS_DEFER_DATE_INDEXES=1 && export US_FOUNDATION_SKIP_ML_LABELS=1'
    ' && export US_FOUNDATION_SKIP_ML_TRAIN=1 && npm run batch:weekly-optimize')])
assert fast4['ProgramArguments'][2].count('US_ML_PHYSICS_DEFER_DATE_INDEXES=1') == 1
assert fast4['ProgramArguments'][2].count('US_FOUNDATION_SKIP_ML_TRAIN=1') == 1
emit(fast4, 'com.stockboard.us-rebuild-20261127-fast4.plist')
# Restart after the 12/5 0:26 physics out-of-memory stop (owner approved A+B, 2026-12-05): fast4 plus an 8 GB heap
# for the physics feature children only (scripts/run-us-ml-job.ts; every other step keeps the 3 GB default), and
# the physics job loads only the sectors it needs.
fast5 = dict(fast4, ProgramArguments=['/bin/zsh', '-lc', fast4['ProgramArguments'][2].replace(
    ' && npm run batch:weekly-optimize',
    ' && export US_ML_PHYSICS_MAX_OLD_SPACE_MB=8192 && npm run batch:weekly-optimize')])
assert fast5['ProgramArguments'][2].count('US_ML_PHYSICS_MAX_OLD_SPACE_MB=8192') == 1
assert 'NODE_OPTIONS' not in fast5['ProgramArguments'][2]
assert fast5['ProgramArguments'][2].count('US_ML_PHYSICS_DEFER_DATE_INDEXES=1') == 1
emit(fast5, 'com.stockboard.us-rebuild-20261127-fast5.plist')
# Restart prepared 2026-12-06 night (owner: stop at 12/7 07:30 if the shadow proof has not finished): fast5 plus the
# Classic labels/training taken as finished from the rebuild log, which the restart block checks (U2-FAST6), instead of
# the shadow proof that ran past 30 hours.
fast6 = dict(fast5, ProgramArguments=['/bin/zsh', '-lc', fast5['ProgramArguments'][2].replace(
    ' && npm run batch:weekly-optimize',
    ' && export US_FOUNDATION_CLASSIC_PROOF=rebuild-log && npm run batch:weekly-optimize')])
assert fast6['ProgramArguments'][2].count('US_FOUNDATION_CLASSIC_PROOF=rebuild-log') == 1
assert fast6['ProgramArguments'][2].count('US_FOUNDATION_SKIP_ML_LABELS=1') == 1
emit(fast6, 'com.stockboard.us-rebuild-20261127-fast6.plist')
# Restart after the 2026-12-08 21:57 stop (owner chose F1, 2026-12-09): fast6 plus the full-history short labels and
# RL states taken as finished from the rebuild log (checked by the restart block, U2-FAST7), and the RL policy scored
# from the last RL-state date only: the pre-promotion check and the US ML health gate need a current evaluation whose
# end date equals that date, not a full-history one (RL is being retired, PR #153). F1+ (owner, 2026-12-09): the physics
# status evaluation and the walk-forward physics evaluation use the weekly window (420 days; years 2025-2026 trained from
# 2024-01-01, what the weekly run computes for prices up to 2026-11-27) instead of full history (days of work).
fast7 = dict(fast6, ProgramArguments=['/bin/zsh', '-lc', fast6['ProgramArguments'][2].replace(
    ' && npm run batch:weekly-optimize',
    ' && export US_FOUNDATION_SKIP_SHORT_LABELS=1 && export US_FOUNDATION_RL_START_DATE=2026-11-19'
    ' && export US_FOUNDATION_STATUS_RECENT_DAYS=420 && export US_ML_PHYSICS_EVAL_TRAIN_START_DATE=2024-01-01'
    ' && export US_ML_PHYSICS_EVAL_START_YEAR=2025 && export US_ML_PHYSICS_EVAL_END_YEAR=2026'
    ' && npm run batch:weekly-optimize')])
assert fast7['ProgramArguments'][2].count('US_FOUNDATION_SKIP_SHORT_LABELS=1') == 1
assert fast7['ProgramArguments'][2].count('US_FOUNDATION_CLASSIC_PROOF=rebuild-log') == 1
assert fast7['ProgramArguments'][2].count('US_FOUNDATION_STATUS_RECENT_DAYS=420') == 1
emit(fast7, 'com.stockboard.us-rebuild-20261127-fast7.plist')
# Restart after the 2026-12-11 stop inside serving_backtest_results (owner chose plan 2-B, 2026-12-11): fast7 plus
# skipping the analysis foundation (weekly-ohlcv .. signal-return-stats finished in this run; the newest serving rows,
# their indexes, evidence, details and similar cases are built by the owner's P1 block between the stop and this restart).
fast8 = dict(fast7, ProgramArguments=['/bin/zsh', '-lc', fast7['ProgramArguments'][2].replace(
    ' && npm run batch:weekly-optimize',
    ' && export US_ML_SKIP_ANALYSIS_FOUNDATION=1 && npm run batch:weekly-optimize')])
assert fast8['ProgramArguments'][2].count('US_ML_SKIP_ANALYSIS_FOUNDATION=1') == 1
assert fast8['ProgramArguments'][2].count('US_FOUNDATION_SKIP_SHORT_LABELS=1') == 1
emit(fast8, 'com.stockboard.us-rebuild-20261127-fast8.plist')
d = {
    'Label': 'com.stockboard.us-rebuild-watchdog-20261127',
    # Through /bin/zsh -lc like the other StockBoard jobs (the same launchd/TCC path that already reaches the OWC).
    'ProgramArguments': ['/bin/zsh', '-lc', f'exec /usr/bin/python3 -I "{OUT}/watchdog.py" 300 202612022200 15'],
    'StartInterval': 300, 'RunAtLoad': True, 'Nice': 5,
    'StandardOutPath': f'{LOGS}/us-rebuild-watchdog-20261127.log',
    'StandardErrorPath': f'{LOGS}/us-rebuild-watchdog-20261127.err',
    'WorkingDirectory': '/private/tmp',
}
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127.plist')
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612022200 ', ' 202612042200 ')
assert '202612042200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext.plist')
# Second extension (U-EXT2, 2026-11-30 draft): the same watchdog with the deadline moved to Sunday 12/6 22:00.
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612042200 ', ' 202612062200 ')
assert '202612062200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext2.plist')
# Third extension (U2-FAST3, 2026-12-02): the deadline moved to Tuesday 12/8 22:00 for the late case.
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612062200 ', ' 202612082200 ')
assert '202612082200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext3.plist')
# Fourth extension (U2-FAST5, 2026-12-05): the deadline moved to Saturday 12/12 12:00 after the physics restart.
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612082200 ', ' 202612121200 ')
assert '202612121200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext4.plist')
# Fifth extension (U2-FAST7, 2026-12-09 draft): the deadline moved to Friday 12/11 22:00 for the F1+ restart (likely
# end 12/10 evening, pessimistic 12/11 morning); 22:00 falls after the JP daily update and before the 22:30 ML run.
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612121200 ', ' 202612112200 ')
assert '202612112200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext5.plist')
# Sixth extension (U2-FAST7 moved to 12/10 20:00 after the 12/9 block was missed; owner approved 2026-12-10): the
# deadline moved to Saturday 12/12 22:00 (likely end 12/11 evening, pessimistic 12/12 morning, plus margin).
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612112200 ', ' 202612122200 ')
assert '202612122200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext6.plist')
# Seventh extension (fast7 stopped and restarted on 12/10-11 with the status-cache cursor fix; owner approved plan A
# 2026-12-10): the deadline moved to Sunday 12/13 12:00 (likely end 12/11 night, pessimistic 12/12 morning, plus margin).
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612122200 ', ' 202612131200 ')
assert '202612131200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext7.plist')
# Eighth extension (fast8 restart after the 12/11 serving stop, plan 2-B): the deadline moved to Monday 12/14 12:00
# (pessimistic end 12/13 morning: the US analog full index has no earlier timing; plus margin).
d['ProgramArguments'][2] = d['ProgramArguments'][2].replace(' 202612131200 ', ' 202612141200 ')
assert '202612141200' in d['ProgramArguments'][2]
emit(d, 'com.stockboard.us-rebuild-watchdog-20261127-ext8.plist')
if CHECK:
    print('PLISTS_MATCH' if not mismatch else 'PLISTS_DIFFER ' + ' '.join(mismatch))
    sys.exit(1 if mismatch else 0)
print('written')
