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
  assert.equal(P.agentIdFromUrl('https://vc.cabinet.oneroyal.com/en/partner/optional-sharing/657418?x=1'), '657418');
  assert.equal(P.agentIdFromUrl('https://vc.cabinet.oneroyal.com/ar/partner/ib-list/'), null);
});

test('section-qualified keys and percent templates', () => {
  const S1 = 'Classic & Cent 64% on FX etc & 107% on Gold';
  const S2 = 'ECN -> $7 Commission / $2.5 Rebate (36%) & Prime -> $3.5 Commission / $1.25 Rebate (36%)';
  const f = [
    { section: S1, key: 'Classic Cryptos\\Classic Crypto 1', fullKey: 'MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 1', max: 9, raw: '٠٫٠٠٠٠٠٠' },
    { section: S2, key: 'Classic Cryptos\\Classic Crypto 1', fullKey: 'MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 1', max: 36, raw: '٢٥٫٢' },
    { section: S2, key: 'Classic Cryptos\\Classic Crypto 1', fullKey: 'MT5_Live1 / Classic Cryptos\\Classic Crypto 1', max: 36, raw: '0' },
    { section: S1, key: 'XAUUSDs', fullKey: 'MT5 RoyalPlatforms-Real / MT5 RoyalPlatforms-Real / Classic Metals\\Classic Metals 1', max: 15, raw: '0' },
  ];
  // 70% of max everywhere
  let r = P.compareFields(f, P.percentTemplate('x', 70));
  assert.deepEqual(r.rows.map((x) => x.target), [6.3, 25.2, 25.2, 10.5]);
  assert.deepEqual(r.rows.map((x) => x.status), ['diff', 'same', 'diff', 'diff']);
  // section-specific override
  r = P.compareFields(f, { rules: [{ key: 'ECN* :: *', value: '80%' }, { key: '*', value: '70%' }] });
  assert.deepEqual(r.rows.map((x) => x.target), [6.3, 28.8, 28.8, 10.5]);
  // exact section-qualified rule
  r = P.compareFields(f, { rules: [{ key: S1 + ' :: Classic Cryptos\\Classic Crypto 1', value: '1' }] });
  assert.deepEqual(r.rows.map((x) => x.status), ['diff', 'no-rule', 'no-rule', 'no-rule']);
  // capture picks unique names
  const keys = P.rulesFromFields(f).map((x) => x.key);
  assert.deepEqual(keys, [
    S1 + ' :: Classic Cryptos\\Classic Crypto 1',
    S2 + ' :: MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 1',
    'MT5_Live1 / Classic Cryptos\\Classic Crypto 1',
    'XAUUSDs',
  ]);
  // round-trip through text
  const back = P.parseRulesText(P.rulesToText(P.rulesFromFields(f))).rules;
  assert.equal(back.length, 4);
  assert.equal(P.formatNumber(25.2, '٫'), '٢٥٫٢');
});

test('company profiles', () => {
  const site = P.DEFAULT_SITES[0];
  assert.equal(
    P.siteAgentUrl(site, '1', 'https://vc.cabinet.oneroyal.com/en/partner/optional-sharing/657418/'),
    'https://vc.cabinet.oneroyal.com/en/partner/optional-sharing/1/'
  );
  assert.equal(P.siteAgentUrl(site, '5', null), 'https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/5/');
  assert.equal(P.originForSite(site), 'https://*.oneroyal.com/*');
  const other = { id: 'x', name: 'X', pattern: 'https://portal.example.com/*/ib/{id}/commissions', batchUrl: 'https://portal.example.com/en/ib/{id}/commissions' };
  assert.deepEqual(P.validateSite(other), []);
  const sites = P.DEFAULT_SITES.concat([other]);
  const m = P.matchSite('https://portal.example.com/ar/ib/42/commissions?tab=1', sites);
  assert.equal(m.site.id, 'x');
  assert.equal(m.agentId, '42');
  assert.equal(P.matchSite('https://portal.example.com/ar/ib/42/profile', sites), null);
  assert.equal(P.siteAgentUrl(other, '7', 'https://portal.example.com/ar/ib/42/commissions?tab=1'), 'https://portal.example.com/ar/ib/7/commissions?tab=1');
  assert.ok(P.validateSite({ name: '', pattern: 'portal/{id}' }).length >= 2);
  const sug = P.suggestSitePattern('https://partners.acme-fx.com/en/agents/9876/rebates');
  assert.deepEqual(sug, {
    name: 'Acme-fx',
    pattern: 'https://partners.acme-fx.com/en/agents/{id}',
    batchUrl: 'https://partners.acme-fx.com/en/agents/{id}/rebates',
    sampleId: '9876',
  });
  assert.equal(P.effectiveSettings({ saveButtonPattern: 'a' }, { saveButtonPattern: 'b' }).saveButtonPattern, 'b');
  assert.equal(P.templatesForSite([{ id: 1 }, { id: 2, siteId: 'x' }, { id: 3, siteId: 'y' }], 'x').length, 2);
});

test('agent list detection', () => {
  const site = P.DEFAULT_SITES[0];
  const base = 'https://vc.cabinet.oneroyal.com/ar/partner/';
  let r = P.agentsFromLinks(
    [
      { href: base + 'optional-sharing/657418/', text: 'مشاركة' },
      { href: base + 'ib/657418/', text: 'MAJD SALLOUM' },
      { href: base + 'optional-sharing/655971/', text: '' },
      { href: base + 'optional-sharing/657418/', text: 'x' },
    ],
    site
  );
  assert.equal(r.source, 'agent-links');
  assert.deepEqual(r.agents.map((a) => a.id), ['657418', '655971']);
  r = P.agentsFromLinks(
    [
      { href: base + 'ib-details/111/', text: 'A' },
      { href: base + 'ib-details/222/', text: 'B' },
      { href: base + 'ib-details/333/', text: 'C' },
      { href: base + 'reports/2026/', text: 'R' },
    ],
    site
  );
  assert.equal(r.source, 'link-group');
  assert.deepEqual(r.agents.map((a) => a.id + a.name), ['111A', '222B', '333C']);
  assert.equal(r.pattern, 'https://vc.cabinet.oneroyal.com/ar/partner/ib-details/{id}/');
  const t = P.agentsFromTable(['الاسم', 'رقم الحساب', 'الرصيد'], [
    ['MAJD', '٦٥٧٤١٨', '10.5'],
    ['ALI', '655971', '20'],
    ['ALI', '655971', '20'],
  ]);
  assert.deepEqual(t, [{ id: '657418', name: 'MAJD' }, { id: '655971', name: 'ALI' }]);
  assert.deepEqual(P.agentsFromTable(['a', 'b'], [['x', '1.5']]), []);
});

test('sheets csv', () => {
  const rows = P.parseCsv('\ufefffield,رئيسي 70%,خاص\r\n*,70%,\r\n"Classic Metals\\Classic Metals 2","1,5",2\n# note,,\n');
  assert.deepEqual(rows[2], ['Classic Metals\\Classic Metals 2', '1,5', '2']);
  const w = P.templatesFromSheet(rows);
  assert.equal(w.layout, 'wide');
  assert.deepEqual(w.templates, [
    { name: 'رئيسي 70%', siteName: '', rules: [{ key: '*', value: '70%' }, { key: 'Classic Metals\\Classic Metals 2', value: '1,5' }] },
    { name: 'خاص', siteName: '', rules: [{ key: 'Classic Metals\\Classic Metals 2', value: '2' }] },
  ]);
  const l = P.templatesFromSheet(P.parseCsv('template,field,value,company\nA,*,80%,Acme\nA,X,abc,Acme\nB,Y,1,'));
  assert.equal(l.layout, 'long');
  assert.deepEqual(l.templates.map((t) => [t.name, t.siteName, t.rules.length]), [['A', 'Acme', 1], ['B', '', 1]]);
  assert.equal(l.errors.length, 1);
  const csv = P.templatesToCsv(w.templates);
  assert.deepEqual(P.templatesFromSheet(P.parseCsv(csv)).templates, w.templates);
  assert.equal(P.sheetCsvUrl('https://docs.google.com/spreadsheets/d/AbC-1_x/edit#gid=123'), 'https://docs.google.com/spreadsheets/d/AbC-1_x/export?format=csv&gid=123');
  assert.equal(P.sheetCsvUrl('https://docs.google.com/spreadsheets/d/e/2PACX-1v/pubhtml'), 'https://docs.google.com/spreadsheets/d/e/2PACX-1v/pub?output=csv');
  assert.equal(P.sheetCsvUrl('nope'), null);
});

test('daily schedule', () => {
  const now = new Date(2026, 11, 6, 10, 0).getTime();
  assert.equal(new Date(P.nextDailyRun(now, 9)).getDate(), 7);
  assert.equal(new Date(P.nextDailyRun(now, 11)).getHours(), 11);
  assert.equal(new Date(P.nextDailyRun(now, 11)).getDate(), 6);
});
