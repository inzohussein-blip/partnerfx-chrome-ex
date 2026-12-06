// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/core.js');

test('parseNumber handles Arabic digits and comma decimals', () => {
  assert.equal(P.parseNumber('٠,٠٠٠٠٠٠'), 0);
  assert.equal(P.parseNumber('٤,٥'), 4.5);
  assert.equal(P.parseNumber('0,25'), 0.25);
  assert.equal(P.parseNumber('1.25'), 1.25);
  assert.equal(P.parseNumber('٠٫٥'), 0.5);
  assert.equal(P.parseNumber('1.234,5'), 1234.5);
  assert.equal(P.parseNumber('1,234.5'), 1234.5);
  assert.ok(isNaN(P.parseNumber('')));
  assert.ok(isNaN(P.parseNumber('abc')));
});

test('formatNumber', () => {
  assert.equal(P.formatNumber(4.5, '.'), '4.5');
  assert.equal(P.formatNumber(4.5, ','), '4,5');
  assert.equal(P.formatNumber(0.1 + 0.2, '.'), '0.3');
  assert.equal(P.formatNumber(0.000001, '.'), '0.000001');
  assert.equal(P.formatNumber(9, '.'), '9');
});

test('labels and max', () => {
  const l = 'Classic Cryptos\\Classic Crypto 1 (max: 9)';
  assert.equal(P.extractMax(l), 9);
  assert.equal(P.extractMax('X (max: ٩٠٠)'), 900);
  assert.equal(P.cleanLabel(l), 'Classic Cryptos\\Classic Crypto 1');
  assert.equal(P.normalizeKey('  classic cryptos \\ Classic  Crypto 1 '), 'classic cryptos\\classic crypto 1');
});

test('resolveTemplateValue supports percent of max', () => {
  assert.deepEqual(P.resolveTemplateValue('50%', 9), { value: 4.5 });
  assert.deepEqual(P.resolveTemplateValue('4,5'), { value: 4.5 });
  assert.ok(P.resolveTemplateValue('50%').error);
  assert.ok(P.resolveTemplateValue('x').error);
});

const fields = [
  { key: 'Classic Cryptos\\Classic Crypto 1', fullKey: 'MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 1', max: 9, raw: '٠,٠٠٠٠٠٠' },
  { key: 'Classic Cryptos\\Classic Crypto 2', fullKey: 'MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 2', max: 90, raw: '45' },
  { key: 'Classic Cryptos\\Classic Crypto 3', fullKey: '', max: 900, raw: '1' },
  { key: 'Classic Energies', fullKey: 'MT5 RoyalPlatforms-Real / Classic Energies', max: 9, raw: '2' },
  { key: 'Classic ETFs\\Classic EU ETF', fullKey: '', max: 90, raw: '0' },
];

test('compareFields statuses, globs, full keys, missing', () => {
  const tpl = {
    rules: [
      { key: 'Classic Cryptos\\Classic Crypto 1', value: '4.5' }, // diff
      { key: 'classic cryptos \\ classic crypto 2', value: '50%' }, // 45 same
      { key: 'Classic Cryptos\\*', value: '1000' }, // crypto 3 → over max
      { key: 'MT5 RoyalPlatforms-Real / Classic Energies', value: '2,0' }, // same by full key
      { key: 'Classic Metals\\Gold', value: '5' }, // missing
    ],
  };
  const r = P.compareFields(fields, tpl);
  assert.deepEqual(r.rows.map((x) => x.status), ['diff', 'same', 'over-max', 'same', 'no-rule']);
  assert.equal(r.rows[0].target, 4.5);
  assert.equal(r.missing.length, 1);
  assert.equal(r.summary.diff, 1);
  assert.equal(r.summary.missing, 1);
});

test('exact rule beats earlier glob', () => {
  const tpl = { rules: [{ key: '*', value: '0' }, { key: 'Classic Energies', value: '3' }] };
  const r = P.compareFields(fields, tpl);
  assert.equal(r.rows[3].target, 3);
  assert.equal(r.rows[0].target, 0);
});

test('parseRulesText: = and tab, comments, errors', () => {
  const { rules, errors } = P.parseRulesText(
    '# comment\nClassic Cryptos\\Classic Crypto 1 (max: 9) = 4,5\nClassic Energies\t2\nbad line\nX = abc\nY = 10%'
  );
  assert.deepEqual(rules, [
    { key: 'Classic Cryptos\\Classic Crypto 1', value: '4,5' },
    { key: 'Classic Energies', value: '2' },
    { key: 'Y', value: '10%' },
  ]);
  assert.equal(errors.length, 2);
  assert.deepEqual(P.parseRulesText(P.rulesToText(rules)).rules, rules);
});

test('rulesFromFields uses full key on duplicate labels', () => {
  const r = P.rulesFromFields([
    { key: 'A', fullKey: 'Real / A', raw: '1' },
    { key: 'A', fullKey: 'Demo / A', raw: '2' },
    { key: 'B', fullKey: '', raw: '٣,٥' },
  ]);
  assert.deepEqual(r, [
    { key: 'Real / A', value: '1' },
    { key: 'Demo / A', value: '2' },
    { key: 'B', value: '3.5' },
  ]);
});

test('batch list and urls', () => {
  const { jobs, errors } = P.parseBatchList('657418\n٦٥٥٩٧١, Classic 64%\n\nfoo');
  assert.deepEqual(jobs, [
    { agentId: '657418', templateName: null },
    { agentId: '655971', templateName: 'Classic 64%' },
  ]);
  assert.equal(errors.length, 1);
  assert.equal(P.agentIdFromUrl('https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/657418/'), '657418');
  assert.equal(
    P.agentUrl('https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/657418/', '1'),
    'https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/1/'
  );
  assert.equal(P.agentUrl(P.DEFAULT_SETTINGS.baseUrl, '5'), 'https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/5/');
});
