// End-to-end test: loads the unpacked extension in Chromium and runs it against a
// mock of the portal's optional-sharing page (structure taken from the real page text:
// two sharing schemes, Arabic digits with "٫", point/lot and % units, a
// "Fill all fields" symbol group, and the same field repeated per server).
// Run: node tests/e2e.js      (needs Playwright + Chromium)
const path = require('path');
const os = require('os');
const fs = require('fs');
const { chromium } = require('playwright');
const assert = require('assert/strict');

const EXT = path.resolve(__dirname, '..');
const BASE = 'https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/';
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'pfx-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const S1 = 'Classic & Cent 64% on FX etc & 107% on Gold';
const S2 = 'ECN -> $7 Commission / $2.5 Rebate (36%) & Prime -> $3.5 Commission / $1.25 Rebate (36%)';
// [section, heading, label, max, unit, group?]
const FIELDS = [
  [S1, 'MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 1', 'Classic Cryptos\\Classic Crypto 1', 9, 'point/lot'],
  [S1, 'MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 2', 'Classic Cryptos\\Classic Crypto 2', 90, 'point/lot'],
  [S1, 'MT5 RoyalPlatforms-Real / Classic Futures\\Classic Commodities\\Classic Commodities 1', 'Classic Futures\\Classic Commodities\\Classic Commodities 1', 1.5, 'point/lot'],
  [S1, 'MT5 RoyalPlatforms-Real / Classic Futures\\Classic Energies\\Classic Energies 2', 'Classic Futures\\Classic Energies\\Classic Energies 2', 0.9, 'point/lot'],
  [S1, 'MT5_Live3 / Fixed Cent0 Energies', 'Fixed Cent0 Energies', 9, 'point/lot'],
  [S1, 'MT5 RoyalPlatforms-Real / MT5 RoyalPlatforms-Real / Classic Metals\\Classic Metals 1', 'GAUUSDs', 15, 'point/lot', 'g1'],
  [S1, 'MT5 RoyalPlatforms-Real / MT5 RoyalPlatforms-Real / Classic Metals\\Classic Metals 1', 'XAUUSDs', 15, 'point/lot', 'g1'],
  [S1, 'MT5 RoyalPlatforms-Real / MT5 RoyalPlatforms-Real / Classic Metals\\Classic Metals 1', 'XPTUSDs', 9, 'point/lot', 'g1'],
  [S2, 'MT4 RoyalPlatforms-Real / Asian Indices', 'Asian Indices', 36, '%'],
  [S2, 'MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 1', 'Classic Cryptos\\Classic Crypto 1', 36, '%'],
  [S2, 'MT 5 Live Server / Classic Cryptos\\Classic Crypto 1', 'Classic Cryptos\\Classic Crypto 1', 36, '%'],
  [S2, 'MT5_Live1 / Classic Cryptos\\Classic Crypto 1', 'Classic Cryptos\\Classic Crypto 1', 36, '%'],
  [S2, 'MT4 RoyalPlatforms-Real / US Shares', 'US Shares', 36, '%'],
];
const N = FIELDS.length;
const db = {
  657418: { name: 'MAJD SALLOUM', values: Array(N).fill(0) },
  655971: { name: 'TEST AGENT', values: Array(N).fill(1) },
};
const AR = (s) => s.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
const fmt = (v) => AR(v.toFixed(6).replace('.', '٫'));
const parse = (v) => Number(String(v).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 1632).replace(/[٫,]/, '.'));

function fieldHtml(i, label, max, unit, v) {
  return `<div class="form-group"><div class="input-group">
      <div class="input-group-prepend"><span class="input-group-text">${label} (max: ${max})</span></div>
      <input type="text" class="form-control" name="f${i}" value="${fmt(v)}">
      <div class="input-group-append"><span class="input-group-text">${unit}</span></div>
    </div></div>`;
}

function page(id) {
  const a = db[id];
  let html = '';
  let section = null;
  let group = null;
  FIELDS.forEach(([sec, heading, label, max, unit, g], i) => {
    if (sec !== section) {
      section = sec;
      group = null;
      html += `<h3 class="sharing-title">${sec.replace(/&/g, '&amp;').replace(/>/g, '&gt;')}</h3>`;
    }
    if (g) {
      if (g !== group) {
        group = g;
        html += `<h5>${heading}</h5><button type="button" class="btn btn-link">Fill all fields</button>`;
      }
      html += fieldHtml(i, label, max, unit, a.values[i]);
    } else {
      group = null;
      html += `<h5>${heading}</h5>` + fieldHtml(i, label, max, unit, a.values[i]);
    }
  });
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Partner</title>
  <style>body{font-family:sans-serif;background:#f3f3f3;margin:0} .top{background:#111;color:#fff;padding:20px}
  .main{margin-right:300px;padding:20px;max-width:1000px} h3{font-size:30px;font-weight:400} h5{font-size:22px;font-weight:400;margin:14px 0 6px}
  .input-group{display:flex;border:1px solid #ddd;background:#fff}.form-control{flex:1;padding:12px;border:0}
  .input-group-text{padding:12px;display:block}</style></head><body>
  <div class="top">BAREQ / 655971 &nbsp; <a href="#">Log out</a></div>
  <div class="main">
    <ol class="breadcrumb"><li class="breadcrumb-item">الصفحة الرئيسية</li><li class="breadcrumb-item">قائمة IB</li><li class="breadcrumb-item">مشاركة اختيارية</li><li class="breadcrumb-item">${a.name}</li></ol>
    <form method="post">${html}<button type="submit" class="btn btn-primary">حفظ</button></form>
  </div></body></html>`;
}

async function waitBatchDone(mgr) {
  const t0 = Date.now();
  await mgr.waitForTimeout(800);
  while (Date.now() - t0 < 90000) {
    const b = await mgr.evaluate(async () => (await chrome.storage.local.get('batch')).batch);
    if (b && !b.running) return b;
    await mgr.waitForTimeout(500);
  }
  throw new Error('batch timeout');
}

const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-9);

(async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfx-prof-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: 'chromium',
    args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
    viewport: { width: 1500, height: 950 },
  });
  await ctx.route('https://vc.cabinet.oneroyal.com/**', async (route) => {
    const req = route.request();
    const id = (/optional-sharing\/(\d+)/.exec(req.url()) || [])[1];
    if (!id || !db[id]) return route.fulfill({ status: 404, body: 'nf' });
    if (req.method() === 'POST') {
      const form = new URLSearchParams(req.postData());
      db[id].values = FIELDS.map((_, i) => parse(form.get('f' + i)));
    }
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page(id) });
  });

  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const extId = sw.url().split('/')[2];

  // default templates are created on install
  const mgr = await ctx.newPage();
  await mgr.goto(`chrome-extension://${extId}/manager/manager.html`);
  await mgr.waitForSelector('#tplList li');
  const names = await mgr.$$eval('#tplList li span', (e) => e.map((x) => x.textContent));
  console.log('templates:', names);
  assert.deepEqual(names.sort(), ['رئيسي 70%', 'رئيسي 80%']);
  await mgr.screenshot({ path: path.join(SHOT_DIR, '1-manager.png') });
  const tpls = await mgr.evaluate(async () => (await chrome.storage.local.get('templates')).templates);
  const t70 = tpls.find((t) => t.name === 'رئيسي 70%').id;
  const t80 = tpls.find((t) => t.name === 'رئيسي 80%').id;

  // ---- detection on one agent page ----
  const p = await ctx.newPage();
  await p.goto(BASE + '657418/');
  await p.locator('#pfx-host >> css=#launcher').click();
  const diag = (
    await mgr.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://vc.cabinet.oneroyal.com/*' });
      return chrome.tabs.sendMessage(tab.id, { type: 'page:fields' });
    })
  ).map((f) => ({ s: f.section, k: f.key, h: f.fullKey, m: f.max, u: f.unit }));
  console.log('fields detected:', diag.length);
  diag.forEach((d) => console.log('  ', d.s.slice(0, 12), '|', d.h, '|', d.k, d.m, d.u));
  assert.equal(diag.length, N);
  assert.ok(diag.every((d, i) => d.s === FIELDS[i][0]), 'sections');
  assert.ok(diag.every((d, i) => d.h === FIELDS[i][1] && d.k === FIELDS[i][2] && d.m === FIELDS[i][3] && d.u === FIELDS[i][4]), 'headings/labels');

  // ---- 70% template: compare, fill, save ----
  await p.locator('#pfx-host >> css=#tpl').selectOption(t70);
  await p.waitForTimeout(300);
  const chips = await p.locator('#pfx-host >> css=#chips').innerText();
  console.log('chips:', chips.replace(/\n/g, ' | '));
  assert.match(chips, new RegExp('مختلف: ' + N));
  await p.locator('#pfx-host >> css=#apply').click();
  await p.waitForTimeout(300);
  const filled = await p.$$eval('form input', (els) => els.map((e) => e.value));
  console.log('filled:', filled.join('  '));
  assert.equal(filled[0], '٦٫٣');
  await p.screenshot({ path: path.join(SHOT_DIR, '2-applied-70.png') });
  await Promise.all([p.waitForNavigation(), p.locator('#pfx-host >> css=#save').click()]);
  const expect70 = FIELDS.map((f) => Math.round(f[3] * 0.7 * 1e6) / 1e6);
  console.log('saved:', db[657418].values.join(', '));
  assert.ok(near(db[657418].values, expect70), 'server values = 70% of max');
  await p.waitForTimeout(800);
  assert.match(await p.locator('#pfx-host >> css=#chips').innerText(), new RegExp('مطابق: ' + N));
  await p.screenshot({ path: path.join(SHOT_DIR, '3-after-save.png') });

  // ---- batch: 80% for both agents ----
  await mgr.bringToFront();
  await mgr.click('nav button[data-tab=batch]');
  await mgr.fill('#batchList', '657418\n655971, رئيسي 80%');
  await mgr.selectOption('#batchTpl', t80);
  await mgr.selectOption('#batchMode', 'fill');
  await mgr.waitForTimeout(300);
  const opts = await mgr.$$eval('#batchTab option', (o) => o.map((x) => x.value));
  await mgr.selectOption('#batchTab', opts[0]);
  mgr.once('dialog', (d) => d.accept());
  await mgr.click('#batchStart');
  let batch = await waitBatchDone(mgr);
  console.log('batch:', batch.results.map((r) => `${r.agentId} ${r.status} ${r.message}`));
  const expect80 = FIELDS.map((f) => Math.round(f[3] * 0.8 * 1e6) / 1e6);
  assert.ok(batch.results.every((r) => r.status === 'saved'));
  assert.ok(near(db[657418].values, expect80) && near(db[655971].values, expect80), 'server values = 80% of max');

  // ---- audit with 70% → every agent differs, nothing is changed ----
  await mgr.fill('#batchList', '657418\n655971');
  await mgr.selectOption('#batchTpl', t70);
  await mgr.selectOption('#batchMode', 'audit');
  await mgr.click('#batchStart');
  batch = await waitBatchDone(mgr);
  console.log('audit:', batch.results.map((r) => `${r.agentId} ${r.status} diffs=${r.diffs.length}`));
  assert.ok(batch.results.every((r) => r.status === 'different' && r.diffs.length === N));
  assert.ok(near(db[657418].values, expect80), 'audit does not modify');
  await mgr.click('nav button[data-tab=results]');
  await mgr.locator('#resTable details').first().evaluate((d) => (d.open = true));
  await mgr.screenshot({ path: path.join(SHOT_DIR, '4-results.png') });

  console.log('\nE2E OK — screenshots in', SHOT_DIR);
  await ctx.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
