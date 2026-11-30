// Plan-Effektivität, Serien-Integrität, Vorprüfung und Bewertungsgrenzen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import planModule from '../backend/ai-test-lab-plan.cjs';
import effectiveModule from '../backend/ai-test-lab-effective-plan.cjs';
import preflightModule from '../backend/ai-test-lab-preflight.cjs';
import statsModule from '../backend/ai-lab-stats.cjs';

const { expandPlan } = planModule;
const { resolveEffectivePlan, findStartedSeries, matchSeriesRows } = effectiveModule;
const { runPreflight } = preflightModule;
const { wilson, compareRates, perSuccess } = statsModule;

const BASE = { name: 'Integrität', caseIds: ['drill'], variants: ['C'], efforts: ['low'], images: ['none'] };
const temporary = (fn) => async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-lab-plan-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('resolveEffectivePlan drops unsupported levels and reports them exactly', () => {
  const input = { ...BASE, name: 'Effektiv', efforts: ['low', 'high'] };
  const result = resolveEffectivePlan(input, { campaign: true, supported: ['low'] });
  assert.deepEqual(result.efforts, ['low']);
  assert.deepEqual(result.droppedEfforts, ['high']);
  assert.deepEqual(result.plan.efforts, ['low']);
  assert.equal(result.trials, 1);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].effort, 'low');
  assert.equal(result.maxProviderRequests, 124);
  assert.equal(result.planHash.length, 64);
});

test('resolveEffectivePlan leaves the plan untouched outside campaigns or without a support list', () => {
  const input = { ...BASE, efforts: ['low', 'high'] };
  for (const options of [{ supported: ['low'] }, { campaign: true }, { campaign: true, supported: null }]) {
    const result = resolveEffectivePlan(input, options);
    assert.deepEqual(result.efforts, ['low', 'high'], JSON.stringify(options));
    assert.deepEqual(result.droppedEfforts, [], JSON.stringify(options));
    assert.equal(result.trials, 2);
  }
});

test('resolveEffectivePlan refuses a plan whose levels are all unsupported', () => {
  assert.throws(
    () => resolveEffectivePlan({ ...BASE, efforts: ['max'] }, { campaign: true, supported: ['low', 'high'] }),
    /Keine der geplanten Denkstufen/,
  );
  assert.throws(
    () => resolveEffectivePlan({ ...BASE, efforts: ['low'] }, { campaign: true, supported: [] }),
    /Keine der geplanten Denkstufen/,
  );
  assert.throws(() => resolveEffectivePlan({ ...BASE, efforts: undefined }, {}), TypeError);
});

function seriesFixture() {
  const expanded = expandPlan({ ...BASE, name: 'Serie' });
  const spec = { ...expanded.rows[0], seriesId: 's1', planHash: expanded.planHash };
  const series = { id: 's1', plan: expanded.plan, planHash: expanded.planHash, plannedTrials: 1, rows: [spec] };
  return { expanded, spec, series };
}

test('matchSeriesRows accepts one complete, matched series with exact integrity counts', () => {
  const { expanded, spec, series } = seriesFixture();
  const result = matchSeriesRows(expanded, [{ id: 'r1', spec }], series, new Set());
  assert.equal(result.ok, true);
  assert.equal(result.seriesId, 's1');
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].id, 'r1');
  assert.deepEqual(result.integrity, { expected: 1, found: 1, missing: 0, duplicate: 0, foreign: 0, unattributed: 0, receiptMatches: true });
});

test('matchSeriesRows counts duplicates and foreign rows without accepting the series', () => {
  const { expanded, spec, series } = seriesFixture();
  const duplicate = matchSeriesRows(expanded, [{ id: 'r1', spec }, { id: 'r2', spec }], series, new Set());
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.integrity.duplicate, 1);
  assert.equal(duplicate.integrity.found, 1);
  assert.equal(duplicate.rows.length, 1);

  const foreignHash = matchSeriesRows(expanded, [{ id: 'r1', spec: { ...spec, planHash: 'deadbeef' } }], series, new Set());
  assert.equal(foreignHash.ok, false);
  assert.equal(foreignHash.integrity.foreign, 1);
  assert.equal(foreignHash.integrity.found, 0);

  const foreignCondition = matchSeriesRows(expanded, [{ id: 'r1', spec: { ...spec, effort: 'high' } }], series, new Set());
  assert.equal(foreignCondition.integrity.foreign, 1);
  assert.equal(foreignCondition.integrity.missing, 1);
});

test('matchSeriesRows separates unattributed and already known records', () => {
  const { expanded, spec, series } = seriesFixture();
  const unattributed = matchSeriesRows(expanded, [{ id: 'r1', spec: { ...spec, seriesId: 'other' } }, { id: 'r2', spec }], series, new Set());
  assert.equal(unattributed.integrity.unattributed, 1);
  assert.equal(unattributed.integrity.found, 1);
  assert.equal(unattributed.ok, true, 'rows of another series do not block a complete, matched series');

  const withoutSeries = matchSeriesRows(expanded, [{ id: 'r1', spec }], null, new Set());
  assert.equal(withoutSeries.integrity.unattributed, 1);
  assert.equal(withoutSeries.integrity.receiptMatches, false);

  const known = matchSeriesRows(expanded, [{ id: 'r1', spec }], series, new Set(['r1']));
  assert.equal(known.integrity.unattributed, 0);
  assert.equal(known.integrity.missing, 1);
  assert.equal(known.ok, false);
});

test('matchSeriesRows rejects a receipt whose totals or row set disagree with the plan', () => {
  const { expanded, spec, series } = seriesFixture();
  const wrongTotal = matchSeriesRows(expanded, [{ id: 'r1', spec }], { ...series, plannedTrials: 2 }, new Set());
  assert.equal(wrongTotal.integrity.receiptMatches, false);
  assert.equal(wrongTotal.ok, false);

  const duplicateReceipt = matchSeriesRows(expanded, [{ id: 'r1', spec }], { ...series, plannedTrials: 2, rows: [spec, spec] }, new Set());
  assert.equal(duplicateReceipt.integrity.receiptMatches, false);

  const wrongHash = matchSeriesRows(expanded, [{ id: 'r1', spec }], { ...series, planHash: '0'.repeat(64) }, new Set());
  assert.equal(wrongHash.ok, false);
  assert.equal(wrongHash.integrity.receiptMatches, false);
});

function writeSeries(dir, id, plan, mutate = (value) => value) {
  const file = path.join(dir, `Serie-${id}.json`);
  const value = mutate({ format: 'FormnaroLabSeries', version: 1, id, plan: plan.plan, planHash: plan.planHash, plannedTrials: plan.trials, rows: plan.rows });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  return file;
}

test('findStartedSeries returns the single valid receipt with a matching plan hash', temporary((dir) => {
  const id = crypto.randomUUID();
  const plan = expandPlan({ ...BASE, name: 'Serie' });
  writeSeries(dir, id, plan);
  const found = findStartedSeries(dir, new Set(), 'Serie');
  assert.equal(found.id, id);
  assert.equal(found.planHash, plan.planHash);
  assert.equal(found.plannedTrials, 1);
}));

test('findStartedSeries ignores previously known, corrupted, stale and duplicated receipts', temporary((dir) => {
  const first = crypto.randomUUID();
  const plan = expandPlan({ ...BASE, name: 'Serie' });
  const file = writeSeries(dir, first, plan);
  assert.equal(findStartedSeries(dir, new Set([path.basename(file)]), 'Serie'), undefined);

  writeSeries(dir, crypto.randomUUID(), plan, () => '{not json');
  writeSeries(dir, crypto.randomUUID(), plan, (value) => ({ ...value, planHash: '0'.repeat(64) }));
  writeSeries(dir, crypto.randomUUID(), plan, (value) => ({ ...value, format: 'Other' }));
  assert.equal(findStartedSeries(dir, new Set([path.basename(file)]), 'Serie'), undefined, 'no corrupted or false receipt may count');

  const second = crypto.randomUUID();
  writeSeries(dir, second, plan);
  assert.equal(findStartedSeries(dir, new Set(), 'Serie'), undefined, 'two matching receipts are ambiguous');
}));

function fakeChild(handler, closeResult = { code: 0, signal: null, forced: false }) {
  const state = { cancelled: false, closed: false, calls: [] };
  const child = {
    cancel() { state.cancelled = true; },
    async call(method, args) { state.calls.push({ method, args }); return handler(method, args); },
    async close() { state.closed = true; return closeResult; },
  };
  return { child, state };
}

test('runPreflight records a rejected native preview as a failed check and writes the receipt', temporary(async (dir) => {
  const before = { scene: { revision: 1, selectionTargets: [{ rootId: 'part' }], selection: ['part'] }, project: { nodes: [{ id: 'part' }] } };
  const { child, state } = fakeChild((method, args) => {
    if (method === 'setup') return before;
    if (method === 'snapshot') return before;
    if (method === 'rpc') throw Error('native preview rejected');
    return undefined;
  });
  const paths = [], progress = [];
  const result = await runPreflight({ app: {}, directory: dir, openChild: ({ directory }) => { paths.push(directory); return child; }, signal: new AbortController().signal, onProgress: (row) => progress.push(row) });
  assert.equal(result.format, 'FormnaroLabPreflight');
  assert.equal(result.passed, false);
  assert.equal(result.cloudRequests, 0);
  assert.equal(result.checks.length, 2);
  assert.equal(result.checks[0].name, 'Vorprüfung abgeschlossen');
  assert.equal(result.checks[0].details, 'native preview rejected');
  assert.equal(result.checks[1].passed, true);
  assert.equal(progress.length, 2);
  assert.match(path.basename(paths[0]), /^sandbox-[a-f0-9-]{36}$/);
  assert.equal(state.closed, true);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'Vorpruefung.json'), 'utf8'));
  assert.deepEqual(saved.checks, result.checks);
}));

test('runPreflight flags a modified model before a failing apply', temporary(async (dir) => {
  const before = { scene: { revision: 1, selectionTargets: [{ rootId: 'part' }], selection: ['part'] }, project: { nodes: [{ id: 'part' }] } };
  const { child } = fakeChild((method, args) => {
    if (method === 'setup') return before;
    if (method === 'snapshot') return { ...before, project: { nodes: [{ id: 'changed' }] } };
    if (method === 'rpc' && args.method === 'preview') return { previewId: 'p1', revision: 2 };
    if (method === 'rpc') throw Error('apply rejected');
    return undefined;
  });
  const result = await runPreflight({ app: {}, directory: dir, openChild: () => child, signal: new AbortController().signal });
  assert.equal(result.checks[0].passed, false);
  assert.match(result.checks[0].name, /Vorschau verändert bestätigtes Modell nicht/);
  assert.equal(result.checks[1].details, 'apply rejected');
  assert.equal(result.passed, false);
}));

test('runPreflight reports an already aborted signal as a normal failed receipt', temporary(async (dir) => {
  const { child } = fakeChild(() => { throw Error('must not be called'); });
  const controller = new AbortController();
  controller.abort();
  const result = await runPreflight({ app: {}, directory: dir, openChild: () => child, signal: controller.signal });
  assert.equal(result.passed, false);
  assert.equal(result.checks.length, 2);
  assert.equal(result.checks[0].name, 'Vorprüfung abgeschlossen');
  assert.equal(result.checks[0].details, 'Abgebrochen');
  assert.equal(result.checks[1].name, 'Testfenster regulär geschlossen');
  assert.equal(fs.existsSync(path.join(dir, 'Vorpruefung.json')), true);
}));

test('runPreflight cancels the child when the signal aborts between checks', temporary(async (dir) => {
  const before = { scene: { revision: 1, selectionTargets: [{ rootId: 'part' }], selection: ['part'] }, project: { nodes: [{ id: 'part' }] } };
  const { child, state } = fakeChild((method, args) => {
    if (method === 'setup') return before;
    if (method === 'snapshot') return before;
    if (method === 'rpc' && args.method === 'preview') return { previewId: 'p1', revision: 2 };
    throw Error('unexpected rpc');
  });
  const controller = new AbortController();
  const result = await runPreflight({
    app: {}, directory: dir, openChild: () => child, signal: controller.signal,
    onProgress: () => { if (!controller.signal.aborted) controller.abort(); },
  });
  assert.equal(state.cancelled, true, 'the abort listener must cancel the child process');
  assert.equal(result.checks.at(-2).details, 'Abgebrochen');
  assert.equal(result.checks.at(-1).passed, true);
  assert.equal(result.checks.length, 3);
}));

test('runPreflight keeps a forced child exit as its own failed check', temporary(async (dir) => {
  const { child, state } = fakeChild(() => { throw Error('boom'); }, { code: 1, signal: null, forced: true });
  const result = await runPreflight({ app: {}, directory: dir, openChild: () => child, signal: new AbortController().signal });
  const close = result.checks.at(-1);
  assert.equal(close.name, 'Testfenster regulär geschlossen');
  assert.equal(close.passed, false);
  assert.deepEqual(close.details, { code: 1, signal: null, forced: true });
  assert.equal(state.closed, true);
  assert.equal(result.passed, false);
}));

test('perSuccess rejects impossible inputs instead of producing credit or NaN', () => {
  for (const input of [{ passed: -1 }, { passed: 1.5 }, { passed: Number.NaN }, { passed: 2, costMin: -1 }, { passed: 2, costMin: 2, costMax: 1 }, { passed: 2, costMax: Number.POSITIVE_INFINITY }, { passed: 2, totalMs: -1 }]) {
    assert.throws(() => perSuccess(input), RangeError, JSON.stringify(input));
  }
  const defaults = perSuccess({ passed: 1 });
  assert.deepEqual(defaults, { costMin: 0, costMax: 0, priceUnknown: false, seconds: 0 });
});

test('perSuccess keeps exact large quotients', () => {
  const result = perSuccess({ passed: 1e6, costMin: 0.5, costMax: 1, totalMs: 2e6 });
  assert.equal(result.costMin, 0.5 / 1e6);
  assert.equal(result.costMax, 1 / 1e6);
  assert.equal(result.seconds, 0.002);
  assert.equal(result.priceUnknown, false);
  assert.equal(perSuccess({ passed: 1, priceUnknown: true, costMin: 0, costMax: 0 }).priceUnknown, true);
});

test('wilson and compareRates stay bounded on extreme and invalid samples', () => {
  const huge = wilson(1e6, 1e6);
  assert.ok(huge.low >= 0 && huge.low < 1);
  assert.ok(huge.high <= 1 && huge.high > 0.999999);
  assert.equal(wilson(0, 1e6).low, 0);
  assert.equal(wilson(0, 0), null);
  assert.equal(compareRates({ passed: 1e6, total: 1e6 }, { passed: 0, total: 1e6 }).relation, 'first-higher');
  for (const [first, second] of [[{}, { passed: 1, total: 1 }], ['x', { passed: 1, total: 1 }]]) {
    assert.throws(() => compareRates(first, second), /Quote|ganze|passed/);
  }
  assert.throws(() => wilson(1, 2, 0), RangeError);
  assert.throws(() => wilson(1, 2, Number.POSITIVE_INFINITY), RangeError);
});
