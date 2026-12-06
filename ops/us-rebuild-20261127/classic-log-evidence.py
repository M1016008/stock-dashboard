# Evidence in the rebuild log that the full-history Classic labels and training finished in the shadow (U2-FAST6,
# 2026-12-07). Reads the log only. Prints CLASSIC_LOG_OK and exits 0 when all three records are there, in one run:
#   1. the label step synced every chunk up to the last year (incremental_upsert=off, chunks 1..N done, synced N),
#   2. training passed 823/823 (3rd epoch and evaluate) and wrote exactly one set of 14 models in the whole log,
#   3. the candidates step started after it;
# nothing after the label step re-ran a feature chunk, the label step or training; and the shadow proof has not
# answered yet (no 'not proven' and no '(proven)' line). Otherwise prints CLASSIC_LOG_MISSING with the reasons, exit 1.
# Usage: python3 -I classic-log-evidence.py <log> <train version> <pages> <last label chunk end date>
import re
import sys

HORIZONS = (5, 10, 20, 40, 60, 90, 200)
H = '/'.join(str(h) for h in HORIZONS)
RUN_START = '[weekly-optimization] START us-features-models: npm run batch:us-ml-weekly-efficient'


def check(lines, version, pages, labels_end):
    reasons = []
    # The shadow proof must not have answered: after a result the normal path applies (owner, 2026-12-06), so a
    # 'not proven' (labels/training are redone) or a '(proven)' (fast6 is not used) stops the restart.
    for i, line in enumerate(lines):
        if 'Classic steps not proven finished' in line or re.search(r'Classic (labels|training) of this shadow \(proven', line):
            reasons.append('proof: line %d already holds the shadow proof result' % (i + 1))
    results = [(i, m) for i, line in enumerate(lines) if (m := re.match(r'ml train horizon=(\d+) direction=(up|down): rows=', line))]
    pairs = sorted((int(m.group(1)), m.group(2)) for _, m in results)
    if pairs != sorted((h, d) for h in HORIZONS for d in ('up', 'down')):
        return reasons + ['train: the log holds %d model lines, not one set of 14' % len(results)]
    first, last = results[0][0], results[-1][0]
    starts = [i for i, line in enumerate(lines) if line == RUN_START]
    run = max((i for i in starts if i < first), default=None)
    if run is None:
        return reasons + ['train: no us-features-models run start before the model lines']
    end = next((i for i in range(run + 1, len(lines)) if lines[i].startswith('[weekly-optimization] START ')), len(lines))
    if last >= end:
        return reasons + ['train: the model lines are not all in one run']

    def find(pattern, lo, hi):
        return [i for i in range(lo, hi) if re.search(pattern, lines[i])]

    # 1. Labels: one full-history start (every key rewritten: no date limits, incremental_upsert=off, changed_only=off),
    # chunks 1..N done exactly once and in order, the last one ending on labels_end, then synced N.
    label_starts = find(r'^ml labels start: horizons=%s, tickers=all, start=-, requested_start=-, recent_start=-, end=-, '
                        r'recent_days=-, chunk_days=\d+, incremental_upsert=off, changed_only=off$' % H, run, first)
    synced = find(r'^ml labels synced: horizons=%s, start=-, end=-, recent_days=-, chunks=(\d+)$' % H, run, first)
    if len(label_starts) != 1 or len(synced) != 1 or not label_starts[0] < synced[0]:
        reasons.append('labels: not one full-history label start (incremental_upsert=off, changed_only=off) and sync before training in that run')
    else:
        n = int(re.search(r'chunks=(\d+)$', lines[synced[0]]).group(1))
        done = []
        for i in range(label_starts[0], synced[0]):
            m = re.match(r'ml labels chunk (\d+) done: horizons=%s, start=\S+, end=(\S+)$' % H, lines[i])
            if m:
                done.append((int(m.group(1)), m.group(2)))
        if [k for k, _ in done] != list(range(1, n + 1)):
            reasons.append('labels: chunks done %s, not 1..%d once each in order' % (','.join(str(k) for k, _ in done) or '-', n))
        elif done[-1][1] != labels_end:
            reasons.append('labels: the last chunk ends %s, not %s' % (done[-1][1], labels_end))
    # 2. Training: one full-history start of the version after the sync, the 3rd epoch and the evaluate pass at
    # pages/pages, then the 14 model lines (counted over the whole log above).
    train = find(r'^ml train: version=%s, mode=all_paged, label_source=extrema, .*start=1900-01-01, end=auto, horizons=%s$'
                 % (re.escape(version), H), run, first)
    launcher = find(r'^> stock-dashboard@\S+ batch:ml-train$', synced[0], train[0]) if len(synced) == 1 and len(train) == 1 else []
    if len(train) != 1 or len(synced) != 1 or train[0] < synced[0]:
        reasons.append('train: not one full-history training start (version %s) after the label sync' % version)
    elif len(launcher) != 1:
        reasons.append('train: %d npm launches of batch:ml-train between the label sync and the training start, not 1' % len(launcher))
    else:
        epoch = find(r'^ml train multi epoch=3/3: page=%d/%d, ' % (pages, pages), train[0], first)
        evaluate = find(r'^ml train multi evaluate: page=%d/%d, ' % (pages, pages), train[0], first)
        if len(epoch) != 1:
            reasons.append('train: epoch=3/3 did not reach page %d/%d' % (pages, pages))
        if len(evaluate) != 1 or (epoch and evaluate[0] < epoch[0]):
            reasons.append('train: evaluate did not reach page %d/%d after the 3rd epoch' % (pages, pages))
    # 3. Candidates started after the models, in the same run.
    candidates = find(r'^> stock-dashboard@0\.1\.0 batch:ml-candidates$', last, end)
    if not candidates or not find(r'^ml candidates \d{4}-\d{2}-\d{2}: ', candidates[0], end):
        reasons.append('candidates: the candidates step did not start after training in that run')
    # Nothing after the label start may have rewritten labels or models: no other label or training start, and no
    # feature run (the feature step also writes label rows) except chunks skipped by their checkpoint.
    after = label_starts[0] if label_starts else run
    keep = {label_starts[0] if label_starts else -1, train[0] if len(train) == 1 else -1}
    for i in range(after, len(lines)):
        line = lines[i]
        if (line.startswith('ml labels start:') or line.startswith('ml train:')) and i not in keep:
            reasons.append('later: line %d starts labels or training again' % (i + 1))
        if re.match(r'batch:ml-features chunk \d+/\d+: ', line) and not line.endswith('(checkpoint complete, skipped)'):
            reasons.append('later: line %d runs a feature chunk after the label step' % (i + 1))
        if re.match(r'^> stock-dashboard@\S+ batch:ml-(features|labels|train)$', line) and not (len(launcher) == 1 and i == launcher[0]):
            reasons.append('later: line %d runs %s after the label step' % (i + 1, line.split()[-1]))
    return reasons


def main():
    if len(sys.argv) != 5:
        sys.exit('usage: classic-log-evidence.py <log> <train version> <pages> <last label chunk end date>')
    path, version, pages, labels_end = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
    with open(path, encoding='utf-8', errors='replace') as f:
        lines = [line.rstrip('\n') for line in f]
    reasons = check(lines, version, pages, labels_end)
    if reasons:
        print('CLASSIC_LOG_MISSING: ' + '; '.join(reasons))
        sys.exit(1)
    print('CLASSIC_LOG_OK version=%s pages=%d/%d labels_end=%s' % (version, pages, pages, labels_end))


if __name__ == '__main__':
    main()
