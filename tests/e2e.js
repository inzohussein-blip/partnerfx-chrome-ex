// End-to-end test: loads the unpacked extension in Chromium and runs it against a
// mock of the portal page (layout taken from a screenshot of the real page).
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

const AR = (s) => s.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
const FIELDS = [
  ['MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 1', 'Classic Cryptos\\Classic Crypto 1', 9],
  ['MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 2', 'Classic Cryptos\\Classic Crypto 2', 90],
  ['MT5 RoyalPlatforms-Real / Classic Cryptos\\Classic Crypto 3', 'Classic Cryptos\\Classic Crypto 3', 900],
  ['MT5 RoyalPlatforms-Real / Classic Energies', 'Classic Energies', 9],
  ['MT5 RoyalPlatforms-Real / Classic ETFs\\Classic EU ETF', 'Classic ETFs\\Classic EU ETF', 90],
];
// "server" state per agent; agent 657418 uses text inputs with Arabic digits,
// agent 655971 uses type=number inputs.
const db = {
  657418: { name: 'MAJD SALLOUM', type: 'text', values: [0, 0, 0, 0, 0] },
  655971: { name: 'TEST AGENT', type: 'number', values: [1, 2, 3, 4, 5] },
};
const parse = (v) => Number(String(v).replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 1632).replace(',', '.'));

function page(id) {
  const a = db[id];
  const fmt = (v) => (a.type === 'text' ? AR(v.toFixed(6).replace('.', ',')) : String(v));
  const rows = FIELDS.map(
    ([title, label, max], i) => `
    <h5 class="field-title">${title}</h5>
    <div class="input-group mb-3">
      <input type="${a.type}" step="any" class="form-control" name="f${i}" value="${fmt(a.values[i])}">
      <div class="input-group-append"><span class="input-group-text">${label} (max: ${max})</span></div>
    </div>`
  ).join('');
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Partner</title>
  <style>body{font-family:sans-serif;background:#f3f3f3;margin:0} .top{background:#111;color:#fff;padding:20px}
  .side{position:fixed;right:0;top:60px;width:300px;bottom:0;background:#fff}
  .main{margin-right:320px;padding:20px;max-width:900px}
  .input-group{display:flex;border:1px solid #ddd;background:#fff}.form-control{flex:1;padding:12px;border:0;text-align:left}
  .input-group-text{padding:12px;display:block;border-right:1px solid #ddd}</style></head><body>
  <div class="top">BAREQ / 655971 &nbsp; <a href="#">Log out</a></div>
  <div class="side"><ul><li>TRADE</li><li>حساب</li></ul></div>
  <div class="main">
    <ol class="breadcrumb"><li class="breadcrumb-item">الصفحة الرئيسية</li><li class="breadcrumb-item">قائمة IB</li><li class="breadcrumb-item">${a.name}</li></ol>
    <form method="post"><h3>Classic &amp; Cent 64% on FX etc &amp; 107% on Gold</h3>${rows}
      <button type="submit" class="btn btn-primary">حفظ</button></form>
  </div></body></html>`;
}

(async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfx-prof-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: 'chromium',
    args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
    viewport: { width: 1500, height: 950 },
  });
  let posts = 0;
  await ctx.route('https://vc.cabinet.oneroyal.com/**', async (route) => {
    const req = route.request();
    const id = (/optional-sharing\/(\d+)/.exec(req.url()) || [])[1];
    if (!id || !db[id]) return route.fulfill({ status: 404, body: 'nf' });
    if (req.method() === 'POST') {
      posts++;
      const form = new URLSearchParams(req.postData());
      db[id].values = FIELDS.map((_, i) => parse(form.get('f' + i)));
    }
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page(id) });
  });

  let sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const extId = sw.url().split('/')[2];
  console.log('extension id', extId);

  // seed a template through the manager page UI
  const mgr = await ctx.newPage();
  await mgr.goto(`chrome-extension://${extId}/manager/manager.html`);
  await mgr.click('#tplNew');
  await mgr.fill('#tplName', 'Classic 64%');
  await mgr.fill(
    '#tplRules',
    ['Classic Cryptos\\Classic Crypto 1 = 4,5', 'Classic Cryptos\\Classic Crypto 2 = 50%', 'MT5 RoyalPlatforms-Real / Classic Energies = 2', 'Classic ETFs\\* = 0', 'Classic Cryptos\\Classic Crypto 3 = 0'].join('\n')
  );
  await mgr.click('#tplSave');
  await mgr.waitForSelector('#tplList li.active');
  await mgr.screenshot({ path: path.join(SHOT_DIR, '1-manager.png') });

  // ---- single agent: compare + fill + save ----
  const p = await ctx.newPage();
  await p.goto(BASE + '657418/');
  const launcher = p.locator('#pfx-host >> css=#launcher');
  await launcher.waitFor();
  await launcher.click();
  const sel = p.locator('#pfx-host >> css=#tpl');
  const tplId = await sel.locator('option').nth(1).getAttribute('value');
  await sel.selectOption(tplId);
  await p.waitForTimeout(300);
  const chips = await p.locator('#pfx-host >> css=#chips').innerText();
  console.log('chips:', chips.replace(/\n/g, ' | '));
  assert.match(chips, /مختلف: 3/);
  assert.match(chips, /مطابق: 2/);
  await p.screenshot({ path: path.join(SHOT_DIR, '2-compare.png') });

  await p.locator('#pfx-host >> css=#apply').click();
  await p.waitForTimeout(300);
  const vals = await p.$$eval('form input', (els) => els.map((e) => e.value));
  console.log('filled values:', vals);
  assert.deepEqual(vals, ['4,5', '45', '٠,٠٠٠٠٠٠', '2', '٠,٠٠٠٠٠٠']);
  await p.screenshot({ path: path.join(SHOT_DIR, '3-applied.png') });
  await Promise.all([p.waitForNavigation(), p.locator('#pfx-host >> css=#save').click()]);
  assert.deepEqual(db[657418].values, [4.5, 45, 0, 2, 0]);
  console.log('saved on server:', db[657418].values);

  // ---- batch: fill both agents ----
  db[657418].values = [1, 1, 1, 1, 1];
  await mgr.bringToFront();
  await mgr.click('nav button[data-tab=batch]');
  await mgr.fill('#batchList', '657418\n655971, Classic 64%');
  await mgr.selectOption('#batchTpl', tplId);
  await mgr.selectOption('#batchMode', 'fill');
  await mgr.waitForTimeout(300);
  const opts = await mgr.$$eval('#batchTab option', (o) => o.map((x) => x.value));
  await mgr.selectOption('#batchTab', opts[0]);
  mgr.once('dialog', (d) => d.accept());
  await mgr.click('#batchStart');
  const t0 = Date.now();
  let batch;
  while (Date.now() - t0 < 60000) {
    batch = await mgr.evaluate(async () => (await chrome.storage.local.get('batch')).batch);
    if (batch && !batch.running) break;
    await mgr.waitForTimeout(500);
  }
  console.log('batch results:', batch.results.map((r) => `${r.agentId} ${r.agentName} ${r.status} ${r.message}`));
  assert.equal(batch.results.length, 2);
  assert.ok(batch.results.every((r) => r.status === 'saved'), 'all saved');
  assert.deepEqual(db[657418].values, [4.5, 45, 0, 2, 0]);
  assert.deepEqual(db[655971].values, [4.5, 45, 0, 2, 0]);

  // ---- batch audit: everything should now match ----
  await mgr.selectOption('#batchMode', 'audit');
  await mgr.click('#batchStart');
  const t1 = Date.now();
  await mgr.waitForTimeout(1000);
  while (Date.now() - t1 < 60000) {
    batch = await mgr.evaluate(async () => (await chrome.storage.local.get('batch')).batch);
    if (batch && !batch.running) break;
    await mgr.waitForTimeout(500);
  }
  console.log('audit results:', batch.results.map((r) => `${r.agentId} ${r.status}`));
  assert.ok(batch.results.every((r) => r.status === 'match'));
  await mgr.click('nav button[data-tab=results]');
  await mgr.screenshot({ path: path.join(SHOT_DIR, '4-results.png') });

  console.log('POSTs:', posts, '\nE2E OK — screenshots in', SHOT_DIR);
  await ctx.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
