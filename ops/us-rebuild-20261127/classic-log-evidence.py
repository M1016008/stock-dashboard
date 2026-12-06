# Evidence in the rebuild log that the full-history Classic labels and training finished in the shadow (U2-FAST6,
# 2026-12-07). Reads the log only. Prints CLASSIC_LOG_OK and exits 0 when all three records are there, in one run:
#   1. the label step synced every chunk up to the last year (incremental_upsert=off, chunks 1..N done, synced N),
#   2. training passed 823/823 (3rd epoch and evaluate) and wrote exactly one set of 14 models in the whole log,
#   3. the candidates step started after it;
# and nothing after the label step re-ran a feature chunk, the label step or training. Otherwise prints
# CLASSIC_LOG_MISSING with the reasons and exits 1.
# Usage: python3 -I classic-log-evidence.py <log> <train version> <pages> <last label chunk end date>
import re
import sys

HORIZONS = (5, 10, 20, 40, 60, 90, 200)
H = '/'.join(str(h) for h in HORIZONS)
RUN_START = '[weekly-optimization] START us-features-models: npm run batch:us-ml-weekly-efficient'


def check(lines, version, pages, labels_end):
    reasons = []
    results = [(i, m) for i, line in enumerate(lines) if (m := re.match(r'ml train horizon=(\d+) direction=(up|down): rows=', line))]
    pairs = sorted((int(m.group(1)), m.group(2)) for _, m in results)
    if pairs != sorted((h, d) for h in HORIZONS for d in ('up', 'down')):
        return ['train: the log holds %d model lines, not one set of 14' % len(results)]
    first, last = results[0][0], results[-1][0]
    starts = [i for i, line in enumerate(lines) if line == RUN_START]
    run = max((i for i in starts if i < first), default=None)
    if run is None:
        return ['train: no us-features-models run start before the model lines']
    end = next((i for i in range(run + 1, len(lines)) if lines[i].startswith('[weekly-optimization] START ')), len(lines))
    if last >= end:
        return ['train: the model lines are not all in one run']
    seg = range(run, end)

    def find(pattern, lo, hi):
        return [i for i in range(lo, hi) if re.search(pattern, lines[i])]

    label_starts = find(r'^ml labels start: horizons=%s, tickers=all, .*incremental_upsert=off' % H, run, first)
    synced = find(r'^ml labels synced: horizons=%s, start=-, end=-, recent_days=-, chunks=(\d+)$' % H, run, first)
    if len(label_starts) != 1 or len(synced) != 1 or not label_starts[0] < synced[0]:
        reasons.append('labels: not one full-history label start (incremental_upsert=off) and sync before training in that run')
    else:
        n = int(re.search(r'chunks=(\d+)$', lines[synced[0]]).group(1))
        done = {}
        for i in range(label_starts[0], synced[0]):
            m = re.match(r'ml labels chunk (\d+) done: horizons=%s, start=\S+, end=(\S+)$' % H, lines[i])
            if m:
                done[int(m.group(1))] = m.group(2)
        if sorted(done) != list(range(1, n + 1)):
            reasons.append('labels: chunks done %d of %d' % (len(done), n))
        elif done[n] != labels_end:
            reasons.append('labels: the last chunk ends %s, not %s' % (done[n], labels_end))
    train = find(r'^ml train: version=%s, mode=all_paged, label_source=extrema, .*start=1900-01-01, end=auto, horizons=%s$'
                 % (re.escape(version), H), run, first)
    if len(train) != 1 or not synced or train[0] < synced[-1]:
        reasons.append('train: not one full-history training start (version %s) after the label sync' % version)
    else:
        for name in ('epoch=3/3', 'evaluate'):
            if len(find(r'^ml train multi %s: page=%d/%d, ' % (name, pages, pages), train[0], first)) != 1:
                reasons.append('train: %s did not reach page %d/%d' % (name, pages, pages))
    candidates = find(r'^> stock-dashboard@0\.1\.0 batch:ml-candidates$', last, end)
    if not candidates or not find(r'^ml candidates \d{4}-\d{2}-\d{2}: ', candidates[0], end):
        reasons.append('candidates: the candidates step did not start after training in that run')
    # Nothing after the label step may have rewritten labels or models: no label or training run, and no feature chunk
    # that ran (the feature step also writes label rows) instead of being skipped by its checkpoint.
    after = label_starts[0] if label_starts else run
    for i in range(after + 1, len(lines)):
        line = lines[i]
        if i not in seg and (line.startswith('ml labels start:') or line.startswith('ml train:')):
            reasons.append('later: line %d reruns labels or training' % (i + 1))
        if re.match(r'batch:ml-features chunk \d+/\d+: ', line) and not line.endswith('(checkpoint complete, skipped)'):
            reasons.append('later: line %d runs a feature chunk after the label step' % (i + 1))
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
