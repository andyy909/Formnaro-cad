// Tokenpreise und Tarifkatalog: Cache-/Reasoning-Anteile, Rundung, Grenzen und Ablehnungen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import pricesModule from '../backend/ai-token-prices.cjs';
import catalogModule from '../backend/ai-rate-catalog.cjs';

const { estimateTokenCost, rateFor } = pricesModule;
const { validateRates, loadLocalRates, catalogRate } = catalogModule;

const sonnet = { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5' };
const custom = { baseUrl: 'https://other.example/v1', model: 'my-model', authMode: 'api-key', customPricing: { model: 'my-model', input: 1, output: 2 } };

test('cache reads are billed at the cached rate and stay exact', () => {
  const cost = estimateTokenCost({ usage: {} }, sonnet, { inputTokens: 1000, outputTokens: 500, cachedInputTokens: 400 });
  const expected = (600 * 2 + 400 * 0.1 + 500 * 10) / 1e6;
  assert.equal(cost.min, expected);
  assert.equal(cost.max, expected);
  assert.equal(cost.cacheAssumed, false);
  assert.equal(cost.rateDate, '2026-10-31');
  assert.equal(cost.tier, 'standard');
  assert.equal(cost.longContext, false);
  assert.match(cost.excluded, /Taxes/);
});

test('an unreported cache share yields a min/max band and is flagged', () => {
  const cost = estimateTokenCost({ usage: {} }, sonnet, { inputTokens: 1000, outputTokens: 500, cachedInputTokens: null });
  const uncached = (1000 * 2 + 500 * 10) / 1e6;
  const fullyCached = (1000 * 0.1 + 500 * 10) / 1e6;
  assert.equal(cost.min, fullyCached);
  assert.equal(cost.max, uncached);
  assert.equal(cost.cacheAssumed, true);
  assert.ok(cost.max > cost.min);
});

test('reported cache tokens are clamped to the billable base', () => {
  const cost = estimateTokenCost({ usage: {} }, sonnet, { inputTokens: 100, outputTokens: 0, cachedInputTokens: 500 });
  assert.equal(cost.min, 100 * 0.1 / 1e6);
  assert.equal(cost.max, 100 * 0.1 / 1e6);
  assert.equal(cost.cacheAssumed, false);
});

test('both Claude cache-write TTL rates are charged once each', () => {
  const usage = { cache_creation_input_tokens: 1000, cache_creation: { ephemeral_1h_input_tokens: 400 } };
  const cost = estimateTokenCost({ usage }, sonnet, { inputTokens: 1000, outputTokens: 0, cachedInputTokens: 0 });
  const expected = (600 * 2.5 + 400 * 4) / 1e6;
  assert.equal(cost.min, expected);
  assert.equal(cost.max, expected);
});

test('a write without a published write rate is refused instead of guessed', () => {
  const config = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-sol', customPricing: { model: 'gpt-6.2-sol', input: 1, output: 2 } };
  const data = { usage: { input_tokens_details: { cache_write_tokens: 10 } } };
  assert.equal(estimateTokenCost(data, config, { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0 }), null);
});

test('missing token counts fall back to runtime cost, zero stays zero', () => {
  const api = { baseUrl: 'https://api.mistral.ai/v1', model: 'mistral-medium-3.5', authMode: 'api-key' };
  assert.equal(estimateTokenCost({ usage: {} }, api, { inputTokens: null, outputTokens: null, cachedInputTokens: null }), null);

  const vibe = { ...api, authMode: 'mistral-vibe' };
  const runtime = estimateTokenCost({ usage: {}, vibeCostUSD: 0.5 }, vibe, { inputTokens: null, outputTokens: null, cachedInputTokens: null });
  assert.equal(runtime.min, 0.5);
  assert.equal(runtime.max, 0.5);
  assert.equal(runtime.runtimeEstimate, true);
  assert.equal(runtime.cacheAssumed, false);

  const zero = estimateTokenCost({ usage: {} }, custom, { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 });
  assert.equal(zero.min, 0);
  assert.equal(zero.max, 0);
  assert.equal(zero.source, 'user');
});

test('large token counts stay finite and non-finite counts never become a price', () => {
  const huge = estimateTokenCost({ usage: {} }, { ...custom, customPricing: { model: 'my-model', input: 3, output: 5 } }, { inputTokens: 1e9, outputTokens: 1e9, cachedInputTokens: 0 });
  assert.equal(huge.min, 8000);
  assert.equal(huge.max, 8000);
  assert.ok(Number.isFinite(huge.min));

  const priced = { ...custom, customPricing: { model: 'my-model', input: 3, output: 5 } };
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
    assert.equal(estimateTokenCost({ usage: {} }, priced, { inputTokens: bad, outputTokens: 5, cachedInputTokens: 0 }), null, String(bad));
    assert.equal(estimateTokenCost({ usage: {} }, priced, { inputTokens: 5, outputTokens: bad, cachedInputTokens: 0 }), null, String(bad));
    // An unreadable cache count is unknown, exactly like null.
    assert.deepEqual(
      estimateTokenCost({ usage: {} }, priced, { inputTokens: 1000, outputTokens: 5, cachedInputTokens: bad }),
      estimateTokenCost({ usage: {} }, priced, { inputTokens: 1000, outputTokens: 5, cachedInputTokens: null }),
      String(bad),
    );
  }
});

test('custom pricing is bound to its model and unknown providers or models have no rate', () => {
  const rate = rateFor(custom, 0);
  assert.equal(rate.input, 1);
  assert.equal(rate.output, 2);
  assert.equal(rate.manual, true);
  assert.equal(rate.source, 'user');
  assert.equal(rate.rateDate, 'user');
  assert.equal(rateFor({ ...custom, model: 'another-model' }, 0), null);
  assert.equal(rateFor({ baseUrl: 'https://unknown.example/v1', model: 'my-model' }, 0), null);
  assert.equal(rateFor({ baseUrl: 'https://api.anthropic.com/v1', model: 'claude-unknown' }, 0), null);
});

const valid = (models = { m: { input: 1, output: 2 } }, overrides = {}) => ({
  version: 1,
  providers: {
    'api.openai.com': {
      source: 'https://developers.openai.com/api/docs/pricing',
      verified: '2026-11-20',
      models,
      ...overrides,
    },
  },
});

test('validateRates accepts a current catalog and a resolvable alias', () => {
  const providers = validateRates(valid({ real: { input: 1, output: 2, cached: 0.1 }, alias: 'real' }), '2026-11-30');
  assert.equal(providers['api.openai.com'].models.alias, 'real');
  assert.equal(validateRates(valid({ m: { input: 0, output: 10000, write5: 0, write60: 1, peakMultiplier: 1 } }), '2026-11-20')['api.openai.com'].verified, '2026-11-20');
});

test('validateRates rejects unknown providers and untrusted or stale sources', () => {
  const today = '2026-11-30';
  const bad = [
    { version: 2, providers: {} },
    { providers: {} },
    { version: 1, providers: { 'api.example.com': { source: 'https://example.com/', verified: today, models: {} } } },
    valid(undefined, { source: 'http://developers.openai.com/x' }),
    valid(undefined, { source: 'https://user:secret@developers.openai.com/x' }),
    valid(undefined, { source: 'https://developers.openai.com:8443/x' }),
    valid(undefined, { source: 'https://openai.com.evil.example/x' }),
    valid(undefined, { verified: '2026-11-19' }),
    valid(undefined, { verified: '2026-12-01' }),
    valid(undefined, { verified: '2026-02-30' }),
    valid(undefined, { verified: '30.11.2026' }),
    valid(undefined, { models: undefined }),
  ];
  for (const value of bad) assert.throws(() => validateRates(value, today), /Ungültige Tarifdatei|Unbekannter Anbieter/, JSON.stringify(value).slice(0, 120));
});

test('validateRates rejects bad model names, dangling aliases and impossible prices', () => {
  const today = '2026-11-30';
  const badModels = [
    { 'bad/name': { input: 1, output: 2 } },
    { '': { input: 1, output: 2 } },
    { alias: 'missing' },
    { m: null },
    { m: { input: -1, output: 2 } },
    { m: { input: 1, output: Number.NaN } },
    { m: { input: 1, output: 10001 } },
    { m: { input: 1, output: 2, unknown: 1 } },
    { m: { input: 1, output: 2, peakMultiplier: 0.5 } },
    { m: { input: '1', output: 2 } },
  ];
  for (const models of badModels) assert.throws(() => validateRates(valid(models), today), /Ungültiger Tokenpreis|Ungültige Modellkennung|Tarifalias/, JSON.stringify(models));
});

test('local rates override the bundle, apply peak multipliers once and can be cleared', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-rate-'));
  const file = path.join(dir, 'KI-Tarife.json');
  const missing = path.join(dir, 'missing.json');
  const config = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-test-peak' };
  try {
    const entry = {
      source: 'https://developers.openai.com/api/docs/pricing',
      verified: '2026-11-21',
      models: { 'gpt-test-peak': { input: 1, output: 2, cached: 0.1, peakMultiplier: 1.5 } },
    };
    fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ version: 1, providers: { 'api.openai.com': entry } }));
    assert.equal(loadLocalRates(file, '2026-11-21'), true);
    assert.equal(catalogRate('api.openai.com', 'gpt-test-peak').peakMultiplier, 1.5);

    const cost = estimateTokenCost({ usage: {} }, config, { inputTokens: 1000, outputTokens: 0, cachedInputTokens: 0 });
    assert.equal(cost.min, 0.001);
    assert.equal(cost.max, 0.0015);
    assert.equal(cost.rateDate, '2026-11-21');

    // A missing local file restores the bundled rate.
    assert.equal(loadLocalRates(missing, '2026-11-21'), false);
    assert.equal(catalogRate('api.openai.com', 'gpt-test-peak'), null);

    // Files above the size limit are ignored, not parsed.
    fs.writeFileSync(file, 'x'.repeat(128 * 1024 + 1));
    assert.equal(loadLocalRates(file, '2026-11-21'), false);
    assert.equal(catalogRate('api.openai.com', 'gpt-test-peak'), null);
  } finally {
    loadLocalRates(path.join(dir, 'missing.json'));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
