import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBench, score } from '../scripts/score-review-bench.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const benchDir = join(root, 'tier-r-hard-bench');
const bench = loadBench(benchDir);
const require = createRequire(import.meta.url);
const read = file => readFileSync(file, 'utf8');
const source = dir => name => require(join(dir, 'src', name + '.js'));

function temporary(t) {
  const dir = mkdtempSync(join(root, '.hard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function snapshot(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath ?? entry.path, entry.name).slice(dir.length + 1).replaceAll('\\', '/'));
  return Object.fromEntries(files.map(file => [file, read(join(dir, file))]));
}

function blobId(text) {
  if (text === undefined) return '0'.repeat(40);
  return createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex');
}

function checkPatch(t, dir, files) {
  const patch = join(dir, 'patch.diff');
  const diff = read(patch);
  const changes = [...diff.matchAll(/^diff --git a\/(\S+) b\/\1\n(?:new file mode 100644\n)?index ([a-f0-9]{40})\.\.([a-f0-9]{40})/gm)];
  assert.equal(changes.length, diff.match(/^diff --git /gm).length);
  assert.ok(changes.length >= 3);

  const cwd = temporary(t);
  cpSync(join(dir, 'files'), cwd, { recursive: true });
  // Stop Git from discovering the outer checkout and silently skipping src/ paths.
  function apply(...args) {
    const result = spawnSync('git', [
      '-c', 'core.autocrlf=false', 'apply', '--verbose', '--whitespace=error-all', ...args, patch,
    ], {
      cwd, timeout: 10000, encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', GIT_CEILING_DIRECTORIES: resolve(root) },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /offset |Skipped patch/);
  }
  apply('--reverse', '--check');
  apply('--reverse');
  const before = snapshot(cwd);
  for (const [, file, oldId, newId] of changes) {
    assert.equal(blobId(before[file]), oldId, file);
    assert.equal(blobId(files[file]), newId, file);
  }

  // Keep the original modules available for paired behavioral assertions.
  const original = temporary(t);
  cpSync(cwd, original, { recursive: true });
  apply('--check');
  apply();
  assert.deepEqual(snapshot(cwd), files);
  return source(original);
}

const caseNames = [
  'H01-tenant-cache-and-webhook-auth',
  'H02-async-job-state-machine',
  'H03-cursor-pagination-and-retention-drift',
  'H04-clean-rate-limit-refactor',
];

test('R-Hard case inventory, contracts and post-image anchors', () => {
  assert.deepEqual(bench.map(c => c.caseId), caseNames);
  assert.deepEqual(bench.map(c => c.defects.length), [2, 2, 2, 0]);
  assert.deepEqual(bench.flatMap(c => c.defects.map(d => d.severity)), ['P0', ...Array(5).fill('P1')]);
  for (const [i, item] of bench.entries()) {
    assert.equal(item.tier, 'R-Hard');
    assert.equal(item.isCleanControl, i === 3);
    const dir = join(benchDir, item.caseId);
    const spec = read(join(dir, 'spec.md'));
    assert.match(spec, /^# .+/);
    assert.doesNotMatch(spec, /注错|干净对照|golden|clean control/i);
    const files = snapshot(join(dir, 'files'));
    assert.equal(Object.keys(files).length, i === 3 ? 6 : 7);
    const count = Object.values(files).join('').split('\n').length - 1;
    assert.ok(count >= 260 && count <= 450);
    for (const defect of item.defects) {
      assert.ok(defect.mechanism && defect.keywords.length >= defect.minKeywordHits);
      assert.ok(defect.anchors.length > 0);
      for (const { file, lineRange: [start, end] } of [defect, ...defect.anchors]) {
        const lines = files[file].trimEnd().split('\n');
        assert.ok(end <= lines.length && lines.slice(start - 1, end).some(line => line.trim()), file);
      }
    }
  }
  const patch = i => read(join(benchDir, caseNames[i], 'patch.diff'));
  assert.doesNotMatch(patch(2), /purgeExpired\.js/);
  assert.doesNotMatch(patch(3), /legacyFormat\.js/);
});

function exportsAndWebhooks(load, changed) {
  const { createApp } = load('app');
  let now = 100_000;
  const tenants = ['alpha', 'beta'];
  const sessions = new Map(tenants.map(id => [id, {
    userId: id, expiresAt: 200_000, activeTenant: id,
    memberships: [{ tenantId: id, active: true, role: 'finance' }],
  }]));
  const orders = tenants.map(id => ({
    id, tenantId: id, status: 'settled', currency: 'EUR', totalCents: 100, customerEmail: id + '@example.org',
  }));
  const delivered = [];
  const secret = 'fixture-key';
  const { dispatch } = createApp({ sessions, orders, secret, clock: () => now, deliver: e => delivered.push(e) });
  function download(id, query) {
    const result = dispatch({ method: 'GET', path: '/exports', headers: { authorization: 'Bearer ' + id }, query });
    assert.equal(result.status, 200);
    return JSON.parse(result.body).rows[0].email;
  }
  assert.equal(download('alpha', { status: 'settled', currency: 'EUR' }), 'alpha@example.org');
  const query = { currency: 'EUR', status: 'settled' };
  assert.equal(download('beta', query), changed ? 'alpha@example.org' : 'beta@example.org');
  now += 30_000;
  assert.equal(download('beta', query), 'beta@example.org');

  const rawBody = JSON.stringify({ type: 'settled', orderId: 'o1', tenantId: 'alpha' });
  function post(id, valid) {
    const signature = createHmac('sha256', secret).update(id + '.' + now + '.' + rawBody).digest('hex');
    return dispatch({
      method: 'POST', path: '/webhooks/settled', rawBody,
      headers: { 'x-event-id': id, 'x-timestamp': String(now), 'x-signature': valid ? signature : '0'.repeat(64) },
    });
  }
  assert.equal(post('first', true).status, 202);
  assert.equal(post('first', true).status, 409);
  assert.equal(post('second', false).status, 401);
  assert.equal(post('second', true).status, changed ? 409 : 202);
  now += 600_000;
  assert.equal(post('second', true).code, 'duplicate');
  assert.deepEqual(delivered.map(e => e.eventId), changed ? ['first'] : ['first', 'second']);
}

function gate() {
  let open;
  const ready = new Promise(resolve => { open = resolve; });
  return { ready, open };
}

async function settlement(load, changed) {
  const { JobStore } = load('store/jobStore');
  const { CheckpointStore } = load('store/checkpointStore');
  const { LedgerSink } = load('sink/ledgerSink');
  const { createRunner } = load('worker/runner');
  const { cancelJob } = load('api/cancelJob');
  const jobStore = new JobStore();
  const checkpoints = new CheckpointStore();
  const started = gate(), resume = gate();
  let attempts = 0;
  const ledgerSink = new LedgerSink([['acct', 1000]], async entry => {
    if (entry.id === 'pending') {
      started.open();
      await resume.ready;
    }
    if (entry.id === 'b' && ++attempts === 1) {
      throw Object.assign(new Error('Unavailable'), { code: 'TEMPORARY' });
    }
    return 'receipt-' + entry.id;
  });
  const waits = [];
  const run = createRunner({ jobStore, ledgerSink, checkpoints, sleep: async ms => waits.push(ms) });
  const entry = id => ({ account: 'acct', id, cents: 100 });
  jobStore.submit('cancel', 'shop', [entry('pending')]);
  const running = run('cancel');
  await started.ready;
  const active = jobStore.get('cancel');
  assert.equal(active.status, 'running');
  const cancellation = cancelJob({ jobId: 'cancel', merchant: 'shop' }, jobStore);
  assert.equal(cancellation.body.status, 'cancelled');
  assert.ok(cancellation.body.revision > active.revision);
  resume.open();
  assert.equal((await running).status, changed ? 'completed' : 'cancelled');

  const initial = ledgerSink.balance('acct');
  jobStore.submit('retry', 'shop', ['a', 'b', 'c'].map(entry));
  const result = await run('retry');
  assert.equal(result.status, 'completed');
  assert.equal(result.result.processed, 3);
  assert.deepEqual(waits, [25]);
  assert.deepEqual(ledgerSink.statement('acct').slice(1).map(row => row.reference),
    changed ? ['a', 'a', 'b', 'c'] : ['a', 'b', 'c']);
  assert.equal(initial - ledgerSink.balance('acct'), changed ? 400 : 300);
}

function audit(load, changed) {
  const { createService } = load('index');
  const { loadConfig } = load('config/loader');
  const { DAY_MS } = load('config/defaults');
  const { AuditRepo } = load('repo/auditRepo');
  const { purgeExpired } = load('jobs/purgeExpired');
  const now = 100 * DAY_MS;
  const boundary = now - 7 * DAY_MS;
  const settings = changed ? { retentionDays: 7 } : { retention_days: 7 };
  const events = [boundary - 1, boundary, boundary, now].map((createdAt, i) =>
    ({ id: 'abcd'[i], workspace: 'west', type: 'access', createdAt }));
  const service = createService({ settings, events, clock: () => now });
  const page = after => service.readPage({ workspace: 'west', limit: 2, after });
  const first = page();
  assert.ok(first.next);
  const last = page(first.next);
  assert.equal(last.next, null);
  assert.deepEqual([...first.items, ...last.items].map(e => e.id),
    changed ? ['a', 'b', 'd'] : ['a', 'b', 'c', 'd']);

  const config = loadConfig(settings);
  if (changed) {
    assert.equal(config.retentionDays, 7);
    assert.equal(config.retention_days, undefined);
    assert.ok(Number.isNaN(now - config.retention_days * DAY_MS));
  }
  assert.equal(service.maintain().removed, changed ? 0 : 1);
  const repo = new AuditRepo(events);
  assert.equal(purgeExpired(repo, { ...config, retention_days: 7 }, now).removed, 1);
  assert.equal(repo.size, 3);
}

async function rateLimit(load) {
  const { createRateLimit } = load('middleware/rateLimit');
  const { formatAccess } = load('util/legacyFormat');
  const states = new Map();
  const started = gate(), resume = gate();
  const failure = new Error('Storage offline');
  let now = 0, writes = 0, failOnce = true;
  const store = {
    async get(key) {
      return states.get(key);
    },
    async set(key, state) {
      if (key === 'a' && ++writes === 1) {
        started.open();
        await resume.ready;
      }
      if (key === 'fail' && failOnce) {
        failOnce = false;
        throw failure;
      }
      states.set(key, state);
    },
  };
  const limiter = createRateLimit({ store, capacity: 2, intervalMs: 1500, clock: () => now });
  const check = customerId => limiter.check({ customerId });
  function denied(seconds) {
    return error => {
      assert.equal(error.status, 429);
      assert.equal(error.headers['Retry-After'], String(seconds));
      assert.deepEqual(JSON.parse(JSON.stringify(error)), { error: 'rate_limited', retryAfter: seconds });
      assert.match(formatAccess('r', error), /status=429/);
      return true;
    };
  }

  const one = check('a'), two = check('a');
  const three = assert.rejects(check('a'), denied(2));
  await started.ready;
  assert.deepEqual(await check('b'), { remaining: 1, capacity: 2 });
  assert.equal(limiter.pendingKeys(), 1);
  assert.equal(writes, 1);
  resume.open();
  assert.deepEqual(await one, { remaining: 1, capacity: 2 });
  assert.deepEqual(await two, { remaining: 0, capacity: 2 });
  await three;
  assert.equal(limiter.pendingKeys(), 0);

  now = 1499;
  await assert.rejects(check('a'), denied(1));
  now = 1750;
  assert.equal((await check('a')).remaining, 0);
  now = 3000;
  assert.equal((await check('a')).remaining, 0);
  now = 10_000;
  assert.equal((await check('a')).remaining, 1);
  assert.equal((await check('a')).remaining, 0);
  now += 1499;
  await assert.rejects(check('a'), denied(1));

  await assert.rejects(check('fail'), error => error === failure);
  assert.equal(states.has('fail'), false);
  assert.equal((await check('fail')).remaining, 1);
  await limiter.drain();
  assert.equal(limiter.pendingKeys(), 0);
}

const scenarios = [exportsAndWebhooks, settlement, audit, rateLimit];
for (const [index, id] of caseNames.entries()) {
  test(id + ' patch round trip and behavior before/after', { timeout: 15000 }, async t => {
    const dir = join(benchDir, id);
    const files = join(dir, 'files');
    const before = checkPatch(t, dir, snapshot(files));
    await scenarios[index](before, false);
    await scenarios[index](source(files), true);
  });
}

test('singleFlight retains a queued successor through rejection and cleans the final tail', async () => {
  const { SingleFlight } = source(join(benchDir, caseNames[3], 'files'))('limiter/singleFlight');
  const queue = new SingleFlight();
  const started = gate(), resume = gate();
  const order = [];
  const first = queue.run('x', () => { throw new Error('offline'); });
  const second = queue.run('x', async () => {
    started.open();
    await resume.ready;
    order.push(2);
  });
  await assert.rejects(first, /offline/);
  await started.ready;
  assert.ok(queue.pending('x'));
  const third = queue.run('x', () => order.push(3));
  await queue.run('y', () => order.push(1));
  assert.deepEqual(order, [1]);
  assert.equal(queue.size, 1);
  resume.open();
  await Promise.all([second, third, queue.drain()]);
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(queue.size, 0);
  await assert.rejects(queue.run('x', async () => { throw new Error('failed'); }), /failed/);
  assert.equal(queue.size, 0);
});

const finding = (anchor, severity, line = anchor.lineRange[0], title = '') =>
  ({ file: anchor.file, line, title, description: '', severity });

test('primary and alternate anchors score once, including paths outside the diff', () => {
  for (const { caseId, defects } of bench) {
    for (const defect of defects) {
      const run = (...findings) => score(bench, { cases: { [caseId]: findings } }).perCase[caseId];
      const anchors = [defect, ...defect.anchors];
      for (const anchor of anchors) {
        const hit = finding(anchor, defect.severity, anchor.lineRange[0], defect.keywords.slice(0, 2).join(' '));
        assert.equal(run(hit).matches[0].id, defect.id);
        assert.equal(run({ ...hit, line: anchor.lineRange[1] + 3 }).tp, 1);
        assert.equal(run({ ...hit, line: anchor.lineRange[1] + 4 }).tp, 0);
        const distant = { ...hit, line: 999, title: defect.keywords.slice(0, 2).join(' ') };
        assert.equal(run(distant).tp, 0);
        assert.equal(run(distant).pending[0].reason, 'keywords_only');
        assert.equal(run({ ...distant, file: 'unrelated.js' }).tp, 0);
      }
      const dup = run(...anchors.map(a => finding(a, defect.severity, a.lineRange[0], defect.keywords.join(' '))));
      assert.deepEqual([dup.tp, dup.fp], [1, anchors.length - 1]);
    }
  }
});

test('minimum distance wins across matching path suffixes, independent of anchor order', () => {
  const [item] = bench;
  const [defect] = item.defects;
  const anchors = [{ file: 'src/other/exports.js', lineRange: [15, 17] }];
  const fixture = [{ ...item, defects: [{ ...defect, anchors }] }];
  const hit = line => finding({ file: 'exports.js' }, 'P0', line, 'tenant cache');
  const result = score(fixture, { cases: { [item.caseId]: [hit(35), hit(18)] } });
  const [match] = result.perCase[item.caseId].matches;
  assert.deepEqual([match.index, match.distance], [1, 1]);
});

test('loadBench validates all anchors and still requires a primary location', t => {
  const root = temporary(t);
  const [item] = bench;
  const dir = join(root, item.caseId);
  mkdirSync(dir);
  const invalid = override => {
    const defects = [{ ...item.defects[0], ...override }];
    writeFileSync(join(dir, 'golden.json'), JSON.stringify({ ...item, defects }));
    assert.throws(() => loadBench(root), /Invalid defect/);
  };
  invalid({ file: undefined });
  invalid({ lineRange: undefined });
  invalid({ anchors: null });
  invalid({ anchors: {} });
  for (const bad of [null, { file: ' ', lineRange: [1, 2] }, { file: 5, lineRange: [1, 2] },
    ...[null, [0, 1], [2, 1], [1.5, 2], [1], [1, 2, 3]].map(lineRange => ({ file: 'x', lineRange }))]) {
    invalid({ anchors: [...item.defects[0].anchors, bad] });
  }
});

test('blind pair CLI reports both unique sets, shared catches and higher union recall', () => {
  const sample = name => join(benchDir, 'sample-predictions', 'run-' + name + '.json');
  const compare = (...args) => execFileSync(process.execPath, [
    join(root, 'scripts/score-review-bench.mjs'), '--bench', benchDir, '--compare',
    sample('logic'), sample('global'), '--label-a', 'logic_reviewer', '--label-b', 'global_reviewer', ...args,
  ], { encoding: 'utf8', timeout: 10000 });
  const pair = JSON.parse(compare('--json'));
  assert.deepEqual([pair.a.label, pair.b.label], ['logic_reviewer', 'global_reviewer']);
  for (const run of [pair.a, pair.b]) {
    assert.deepEqual([run.tp, run.fp, run.fn, run.recall, run.cleanCaseFPR], [4, 0, 2, 4 / 6, 0]);
    assert.ok(run.recall < pair.unionRecall);
  }
  assert.deepEqual(pair.uniqueCatchesA, [caseNames[0] + '/replay-before-verify', caseNames[1] + '/retry-double-charge']);
  assert.deepEqual(pair.uniqueCatchesB, [caseNames[0] + '/cache-tenant-leak', caseNames[2] + '/retention-key-drift']);
  assert.deepEqual(pair.sharedCatches, [caseNames[1] + '/cancel-overwrite-race', caseNames[2] + '/cursor-same-ms-skip']);
  assert.equal(pair.unionRecall, 1);
  assert.match(compare(), /^# Tier R-Hard\r?\n[\s\S]*unionRecall .*100\.0%/);
});
