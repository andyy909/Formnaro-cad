// Budget, Verbrauchs-Ledger und Abo-Sicht des KI-Labors: Grenzen, Summen, Fehlerpfade.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import budgetModule from '../backend/ai-trial-budget.cjs';
import ledgerModule from '../backend/ai-usage-ledger.cjs';
import subscriptionModule from '../backend/ai-subscription-usage.cjs';
import timingModule from '../backend/ai-monitor-timing.cjs';

const { trialBudget } = budgetModule;
const { createAIUsageLedger, categoryFor } = ledgerModule;
const { subscriptionUsage } = subscriptionModule;
const { REVIEW_TIMEOUT_MS, MAX_REVIEW_ATTEMPTS, DIAGNOSTIC_STEP_TIMEOUT_MS, PRACTICE_STEP_TIMEOUT_MS } = timingModule;

const temp = (fn) => async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-lab-budget-'));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const config = { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', authMode: 'api-key' };

test('trialBudget reserves at most a third of the total and always leaves execution time', () => {
  const budget = trialBudget(new AbortController().signal, 300, { reserveMs: 180 });
  assert.equal(budget.totalMs, 300);
  assert.equal(budget.reservedMs, 100);
  assert.notEqual(budget.executionSignal, budget.finalSignal);
  assert.equal(budget.executionSignal.aborted, false);
  assert.equal(budget.finalSignal.aborted, false);

  // A large total keeps the configured reserve instead of the third.
  assert.equal(trialBudget(new AbortController().signal, 900000, { reserveMs: 110000 }).reservedMs, 110000);
  // Exactly one third stays a third.
  assert.equal(trialBudget(new AbortController().signal, 300000, { reserveMs: 110000 }).reservedMs, 100000);
});

test('trialBudget rounds the reserve down and disables it for tiny budgets', () => {
  assert.equal(trialBudget(new AbortController().signal, 3).reservedMs, 1);
  assert.equal(trialBudget(new AbortController().signal, 2).reservedMs, 0);
  assert.equal(trialBudget(new AbortController().signal, 1).reservedMs, 0);

  const tiny = trialBudget(new AbortController().signal, 2);
  assert.equal(tiny.executionSignal, tiny.finalSignal);

  const noReserve = trialBudget(new AbortController().signal, 60000, { reserveMs: 0 });
  assert.equal(noReserve.reservedMs, 0);
  assert.equal(noReserve.executionSignal, noReserve.finalSignal);

  const finalOnly = trialBudget(new AbortController().signal, 60000, { full: false, reserveMs: 20000 });
  assert.equal(finalOnly.reservedMs, 0);
  assert.equal(finalOnly.executionSignal, finalOnly.finalSignal);
});

test('trialBudget propagates a cancelled parent to both signals', () => {
  const parent = new AbortController();
  const budget = trialBudget(parent.signal, 60000, { reserveMs: 10000 });
  assert.equal(budget.finalSignal.aborted, false);
  parent.abort();
  assert.equal(budget.finalSignal.aborted, true);
  assert.equal(budget.executionSignal.aborted, true);
});

test('trialBudget rejects zero, negative, fractional and non-finite budgets', () => {
  const signal = new AbortController().signal;
  for (const totalMs of [0, -1, -1000, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => trialBudget(signal, totalMs), /Ungültiges Versuchsbudget/, String(totalMs));
  }
  for (const reserveMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, '110000', null]) {
    assert.throws(() => trialBudget(signal, 60000, { reserveMs }), /Ungültiges Versuchsbudget/, String(reserveMs));
  }
});

test('trialBudget rejects totals above the timer limit instead of expiring after 1 ms', () => {
  // Node timers hold 31 bits. Longer delays fire after 1 ms.
  for (const totalMs of [2 ** 31, 3e9, 2 ** 32, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => trialBudget(new AbortController().signal, totalMs), /Ungültiges Versuchsbudget/, String(totalMs));
  }
  const longest = trialBudget(new AbortController().signal, 2 ** 31 - 1);
  assert.equal(longest.totalMs, 2 ** 31 - 1);
  assert.equal(longest.finalSignal.aborted, false);
});

test('usage ledger sums mixed API and subscription rows exactly', temp((dir) => {
  const file = path.join(dir, 'usage.json');
  const ledger = createAIUsageLedger({ file });
  const base = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 40, reasoningTokens: 5, estimatedCostUSD: { min: 0.125, max: 0.25 } };
  assert.equal(ledger.record({ usage: base, config, provider: 'deepseek', taskId: 'a', args: { prompt: 'Erstelle einen Halter' } }), true);
  assert.equal(ledger.record({ usage: { ...base, inputTokens: 200, outputTokens: 20, cachedInputTokens: 80, reasoningTokens: 7, estimatedCostUSD: { min: 0.5, max: 0.75 } }, config, provider: 'deepseek', taskId: 'b', args: { prompt: 'Erstelle einen Halter' } }), true);
  assert.equal(ledger.record({ usage: base, config: { ...config, authMode: 'chatgpt' }, provider: 'chatgpt', taskId: 'c', args: { prompt: 'Zeig mir das Menü' } }), true);

  const stats = ledger.statistics();
  const create = stats.rows.find((row) => row.category === 'create').api;
  assert.equal(create.requests, 2);
  assert.equal(create.tasks, 2);
  assert.equal(create.inputTokens, 300);
  assert.equal(create.outputTokens, 30);
  assert.equal(create.cachedInputTokens, 120);
  assert.equal(create.reasoningTokens, 12);
  assert.equal(create.costMinUSD, 0.625);
  assert.equal(create.costMaxUSD, 1);
  assert.equal(create.pricedRequests, 2);
  assert.equal(create.unpricedRequests, 0);

  const help = stats.rows.find((row) => row.category === 'help').subscription;
  assert.equal(help.requests, 1);
  assert.equal(help.tasks, 1);
  assert.equal(help.costMinUSD, 0.125);
  assert.equal(stats.rows.reduce((sum, row) => sum + row.api.requests + row.subscription.requests, 0), 3);
  assert.equal(stats.models.length, 2);
}));

test('usage ledger counts a repeated task once and reopens with identical sums', temp((dir) => {
  const file = path.join(dir, 'usage.json');
  const ledger = createAIUsageLedger({ file });
  const usage = { inputTokens: 10, outputTokens: 2, cachedInputTokens: 0, reasoningTokens: 0, estimatedCostUSD: { min: 0.01, max: 0.02 } };
  assert.equal(ledger.record({ usage, config, provider: 'deepseek', taskId: 'same', args: { prompt: 'Erstelle etwas' } }), true);
  assert.equal(ledger.record({ usage, config, provider: 'deepseek', taskId: 'same', args: { prompt: 'Verschiebe die Platte' } }), true);

  const reopened = createAIUsageLedger({ file }).statistics();
  const row = reopened.rows.find((entry) => entry.category === 'create').api;
  assert.equal(row.requests, 2);
  assert.equal(row.tasks, 1, 'the second answer of the same task must not count as a new task');
  assert.equal(row.inputTokens, 20);
}));

test('usage ledger treats zero as known and negatives or non-finite values as missing', temp((dir) => {
  const ledger = createAIUsageLedger({ file: path.join(dir, 'usage.json') });
  ledger.record({ usage: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0, estimatedCostUSD: { min: 0, max: 0 } }, config, provider: 'x', args: { prompt: 'Hallo' } });
  ledger.record({ usage: { inputTokens: -5, outputTokens: Number.NaN, cachedInputTokens: Number.POSITIVE_INFINITY, reasoningTokens: -1, estimatedCostUSD: { min: -1, max: 2 } }, config, provider: 'x', args: { prompt: 'Hallo' } });
  const row = ledger.statistics().rows.find((entry) => entry.category === 'other').api;
  assert.equal(row.requests, 2);
  assert.equal(row.inputTokens, 0);
  assert.equal(row.outputTokens, 0);
  assert.equal(row.cachedInputTokens, 0);
  assert.equal(row.reasoningTokens, 0);
  assert.equal(row.inputMissing, 1);
  assert.equal(row.outputMissing, 1);
  assert.equal(row.cacheMissing, 1);
  assert.equal(row.reasoningMissing, 1);
  assert.equal(row.pricedRequests, 1);
  assert.equal(row.unpricedRequests, 1);
  assert.equal(row.costMinUSD, 0);
  assert.equal(row.costMaxUSD, 0);
}));

test('usage ledger rejects unknown periods instead of silently aggregating everything', temp((dir) => {
  const ledger = createAIUsageLedger({ file: path.join(dir, 'usage.json') });
  for (const period of ['week', 'TODAY', '', null, 30]) {
    assert.throws(() => ledger.statistics({ period }), /Ungültiger Statistikzeitraum/, String(period));
  }
  assert.equal(ledger.statistics({ period: 'all' }).available, true);
}));

test('usage ledger refuses oversized or malformed files without overwriting them', temp((dir) => {
  const oversized = path.join(dir, 'large.json');
  fs.writeFileSync(oversized, Buffer.alloc(8 * 1024 * 1024 + 1, 0x20));
  const ledger = createAIUsageLedger({ file: oversized });
  assert.equal(ledger.record({ usage: {}, config, provider: 'x', args: {} }), false);
  const stats = ledger.statistics();
  assert.equal(stats.available, false);
  assert.match(stats.warning, /nicht gelesen/);
  assert.equal(fs.statSync(oversized).size, 8 * 1024 * 1024 + 1);

  const invalid = path.join(dir, 'invalid.json');
  fs.writeFileSync(invalid, JSON.stringify({ format: 'Formnaro-KI-Verbrauch', version: 1, rows: [{ day: '2026-1-1', provider: 'x', model: 'm', authMode: 'api-key', category: 'edit' }] }));
  assert.equal(createAIUsageLedger({ file: invalid }).statistics().available, false);
  assert.notEqual(fs.readFileSync(invalid, 'utf8'), '');
}));

test('usage ledger rejects more than 20000 persisted rows', temp((dir) => {
  const file = path.join(dir, 'rows.json');
  fs.writeFileSync(file, JSON.stringify({ format: 'Formnaro-KI-Verbrauch', version: 1, rows: Array.from({ length: 20001 }, () => ({})) }));
  const stats = createAIUsageLedger({ file }).statistics();
  assert.equal(stats.available, false);
  assert.deepEqual(stats.rows, []);
  assert.match(stats.warning, /nicht gelesen/);
}));

test('subscriptionUsage reports null instead of zero for unreadable statistics', () => {
  const vibe = { authMode: 'mistral-vibe', model: 'fixture' };
  const missing = subscriptionUsage({ config: vibe, statistics: { available: false, rows: [], warning: 'Unreadable' } });
  assert.equal(missing.subscription, true);
  assert.equal(missing.label, 'Mistral Vibe');
  assert.equal(missing.local.available, false);
  assert.equal(missing.local.requests, null);
  assert.equal(missing.local.inputTokens, null);
  assert.equal(missing.local.estimatedAPICostUSD, null);
  assert.equal(missing.local.warning, 'Unreadable');
});

test('subscriptionUsage tolerates a missing statistics object', () => {
  const value = subscriptionUsage({ config: { authMode: 'mistral-vibe', model: 'fixture' } });
  assert.equal(value.local.available, false);
  assert.equal(value.local.requests, null);
  assert.equal(value.period, undefined);
  assert.equal(value.local.warning, '');
  assert.equal(value.account.status, 'not-reported');
  assert.equal(subscriptionUsage({ config: { authMode: 'chatgpt', model: 'fixture' }, statistics: null }).local.available, false);
});

test('subscriptionUsage labels ChatGPT and never invents an account balance', () => {
  const value = subscriptionUsage({
    config: { authMode: 'chatgpt', model: 'gpt-6.2-sol' },
    statistics: {
      available: true,
      period: 'today',
      since: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-11-30T10:00:00.000Z',
      warning: '',
      rows: [
        { subscription: { requests: 1, inputTokens: 10, outputTokens: 2, inputMissing: 0, outputMissing: 1, pricedRequests: 1, costMinUSD: 0.1, costMaxUSD: 0.2, unpricedRequests: 0 } },
        { subscription: { requests: 2, inputTokens: 5, outputTokens: 3, inputMissing: 1, outputMissing: 0, pricedRequests: 0, costMinUSD: 0, costMaxUSD: 0, unpricedRequests: 2 } },
      ],
    },
    account: { status: 'ready', plan: { name: 'Pro' } },
  });
  assert.equal(value.label, 'ChatGPT');
  assert.equal(value.local.requests, 3);
  assert.equal(value.local.inputTokens, 15);
  assert.equal(value.local.outputTokens, 5);
  assert.equal(value.local.inputMissing, 1);
  assert.equal(value.local.outputMissing, 1);
  assert.deepEqual(value.local.estimatedAPICostUSD, { min: 0.1, max: 0.2 });
  assert.equal(value.local.unpricedRequests, 2);
  assert.deepEqual(value.account, { status: 'not-reported' }, 'ChatGPT has no local account read');
  assert.deepEqual(value.quota, { status: 'not-reported' });
});

test('subscriptionUsage only forwards a Mistral Vibe account that was actually read', () => {
  const config = { authMode: 'mistral-vibe', model: 'fixture' };
  const account = { status: 'ready', plan: { name: 'INDIVIDUAL' } };
  const statistics = { available: true, rows: [{ subscription: { requests: 0, inputTokens: 0, outputTokens: 0, pricedRequests: 0 } }] };
  const value = subscriptionUsage({ config, statistics, account });
  assert.equal(value.account, account);
  assert.equal(value.local.estimatedAPICostUSD, null);
  assert.equal(value.local.requests, 0);
  assert.equal(value.local.unpricedRequests, 0);
  assert.equal(subscriptionUsage({ config: { authMode: 'api-key' } }).subscription, false);
  assert.equal(subscriptionUsage({ config: { authMode: 'deepseek' } }).subscription, false);
  assert.throws(() => subscriptionUsage({ config: null }), TypeError);
});

test('monitor timing constants allow both review attempts plus a margin', () => {
  assert.equal(REVIEW_TIMEOUT_MS, 45000);
  assert.equal(MAX_REVIEW_ATTEMPTS, 2);
  assert.equal(DIAGNOSTIC_STEP_TIMEOUT_MS, 95000);
  assert.equal(PRACTICE_STEP_TIMEOUT_MS, 100000);
  assert.equal(DIAGNOSTIC_STEP_TIMEOUT_MS, REVIEW_TIMEOUT_MS * MAX_REVIEW_ATTEMPTS + 5000);
  assert.equal(PRACTICE_STEP_TIMEOUT_MS, REVIEW_TIMEOUT_MS * MAX_REVIEW_ATTEMPTS + 10000);
  assert.ok(PRACTICE_STEP_TIMEOUT_MS > DIAGNOSTIC_STEP_TIMEOUT_MS);
  assert.ok(DIAGNOSTIC_STEP_TIMEOUT_MS > REVIEW_TIMEOUT_MS * MAX_REVIEW_ATTEMPTS);
});
