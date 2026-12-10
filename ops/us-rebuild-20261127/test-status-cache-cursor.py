# Test for the status-cache cursor in scripts/batch-ml-physics-status-evaluate.ts (2026-12-10).
# Usage: python3 -I ops/us-rebuild-20261127/test-status-cache-cursor.py  (run from the worktree root; uses a temp DB only)
# 1. The script's cursor condition is the row value "(f.ticker, f.date) > (?, ?)", not the OR form.
# 2. With that condition SQLite seeks the (feature_set, ticker, date) index to the cursor (query plan).
# 3. Paging with it returns every missing row exactly once and in the same order as the OR form, with the date floor,
#    other feature sets, rows already cached before the run, and statuses written after each page (as the script does).
# 4. The work per page no longer grows with the cursor position (SQLite VM steps, early vs late cursor).
import os
import re
import sqlite3
import sys
import tempfile

SCRIPT = 'scripts/batch-ml-physics-status-evaluate.ts'
src = open(SCRIPT, encoding='utf-8').read()
found = re.findall(r"where\.push\('(\(f\.ticker, f\.date\) > \(\?, \?\))'\)", src)
assert found == ['(f.ticker, f.date) > (?, ?)'], 'the script does not use the row-value cursor'
assert 'f.ticker > ? OR (f.ticker = ? AND f.date > ?)' not in src, 'the OR cursor is still in the script'
assert re.search(r'args\.push\(cursor\.ticker, cursor\.date\)', src), 'the cursor arguments do not match the row value'
NEW = found[0]
OLD = '(f.ticker > ? OR (f.ticker = ? AND f.date > ?))'

def query(cursor_sql):
    return f'''
    SELECT f.ticker, f.date, f.feature_json
    FROM ml_feature_vectors_v2 f INDEXED BY ml_feature_vectors_v2_feature_ticker_date_idx
    WHERE f.feature_set = ? AND f.date >= ? AND {cursor_sql} AND NOT EXISTS (
      SELECT 1 FROM ml_physics_feature_statuses s
      WHERE s.feature_set = f.feature_set AND s.ticker = f.ticker AND s.date = f.date)
    ORDER BY f.ticker ASC, f.date ASC
    LIMIT ?'''

def first_page_sql():
    return query('1 = 1')

def build(path, n_tickers, n_dates):
    db = sqlite3.connect(path)
    db.executescript('''
    CREATE TABLE ml_feature_vectors_v2 (
      ticker TEXT NOT NULL, date TEXT NOT NULL, feature_set TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      stage_code TEXT, feature_json TEXT NOT NULL, vector_json TEXT NOT NULL, computed_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (ticker, date, feature_set));
    CREATE INDEX ml_feature_vectors_v2_date_idx ON ml_feature_vectors_v2(feature_set, date);
    CREATE INDEX ml_feature_vectors_v2_ticker_date_idx ON ml_feature_vectors_v2(ticker, date);
    CREATE INDEX ml_feature_vectors_v2_feature_ticker_date_idx ON ml_feature_vectors_v2(feature_set, ticker, date);
    CREATE TABLE ml_physics_feature_statuses (
      feature_set TEXT NOT NULL, ticker TEXT NOT NULL, date TEXT NOT NULL, status_label TEXT NOT NULL,
      target_direction TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (feature_set, ticker, date));
    ''')
    dates = ['%04d-%02d-%02d' % (2020 + i // 336, 1 + (i // 28) % 12, 1 + i % 28) for i in range(0, 3 * n_dates, 3)]  # sorted
    tickers = ['T%03d' % i for i in range(n_tickers)] + ['T010-P-A', 'T010.U', 'a-lower']  # odd names sort between others
    rows = []
    for t in tickers:
        for j, d in enumerate(dates):
            if (hash(t) + j) % 7 == 0:  # gaps: not every ticker has every date
                continue
            rows.append((t, d, 'ma_physics_v4', '{}', '[]'))
            if j % 5 == 0:
                rows.append((t, d, 'other_set', '{}', '[]'))
    db.executemany('INSERT INTO ml_feature_vectors_v2 (ticker, date, feature_set, feature_json, vector_json) VALUES (?,?,?,?,?)', rows)
    # rows already cached before the run (an earlier, stopped run): every 4th row of the set
    cached = [(t, d) for (t, d, fs, _, _) in rows if fs == 'ma_physics_v4' and (hash(t) + hash(d)) % 4 == 0]
    db.executemany("INSERT INTO ml_physics_feature_statuses (feature_set, ticker, date, status_label, target_direction) VALUES ('ma_physics_v4', ?, ?, 'x', 'up')", cached)
    db.commit()
    db.execute('ANALYZE')
    db.commit()
    return db, rows, set(cached)

def page_through(db, cursor_sql, cursor_args, start, page):
    out, cursor = [], None
    while True:
        if cursor is None:
            got = db.execute(first_page_sql(), ('ma_physics_v4', start, page)).fetchall()
        else:
            got = db.execute(query(cursor_sql), ('ma_physics_v4', start, *cursor_args(cursor), page)).fetchall()
        if not got:
            break
        out += [(t, d) for t, d, _ in got]
        db.executemany("INSERT OR IGNORE INTO ml_physics_feature_statuses (feature_set, ticker, date, status_label, target_direction) VALUES ('ma_physics_v4', ?, ?, 'y', 'up')", [(t, d) for t, d, _ in got])
        db.commit()
        cursor = (got[-1][0], got[-1][1])
        if len(got) < page:
            break
    return out

def vm_steps(db, sql, args):
    n = [0]
    def tick():
        n[0] += 1
        return 0
    db.set_progress_handler(tick, 100)
    db.execute(sql, args).fetchall()
    db.set_progress_handler(None, 0)
    return n[0]

with tempfile.TemporaryDirectory() as tmp:
    db, rows, cached = build(os.path.join(tmp, 'small.db'), 30, 90)
    plan = ' | '.join(r[3] for r in db.execute('EXPLAIN QUERY PLAN ' + query(NEW), ('ma_physics_v4', '2021-01-01', 'T100', '2021-06-01', 1000)))
    assert '(feature_set=? AND (ticker,date)>(?,?))' in plan, plan
    print('plan:', plan)

    start = '2020-02-01'
    expected = sorted((t, d) for (t, d, fs, _, _) in rows if fs == 'ma_physics_v4' and d >= start and (t, d) not in cached)
    results = {}
    for name, sql, cargs in (('new', NEW, lambda c: (c[0], c[1])), ('old', OLD, lambda c: (c[0], c[0], c[1]))):
        db.execute("DELETE FROM ml_physics_feature_statuses WHERE status_label = 'y'")
        db.commit()
        for page in (1, 7, 1000):
            db.execute("DELETE FROM ml_physics_feature_statuses WHERE status_label = 'y'")
            db.commit()
            got = page_through(db, sql, cargs, start, page)
            assert got == expected, f'{name} page={page}: {len(got)} rows vs {len(expected)} expected'
            results[(name, page)] = len(got)
    print('paging: same rows, once each, same order for both forms and page sizes 1/7/1000:', len(expected), 'rows')

    db.close()
    db, rows, cached = build(os.path.join(tmp, 'big.db'), 200, 672)
    start = '2021-03-01'
    early = vm_steps(db, query(NEW), ('ma_physics_v4', start, 'T005', '2021-06-01', 1000))
    late = vm_steps(db, query(NEW), ('ma_physics_v4', start, 'T190', '2021-06-01', 1000))
    old_early = vm_steps(db, query(OLD), ('ma_physics_v4', start, 'T005', 'T005', '2021-06-01', 1000))
    old_late = vm_steps(db, query(OLD), ('ma_physics_v4', start, 'T190', 'T190', '2021-06-01', 1000))
    print(f'VM steps x100 (early cursor / late cursor): new {early}/{late}, old {old_early}/{old_late}')
    assert late <= early * 1.5 + 50, 'the new form still grows with the cursor position'
    assert old_late > old_early * 3, 'the reference (old form) did not show the growth; the test data is too small'
    db.close()
print('STATUS_CURSOR_TEST_OK sqlite', sqlite3.sqlite_version)
