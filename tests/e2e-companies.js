// End-to-end test for a second company (different domain and URL layout),
// backups / undo, and batch runs on that company.
// Run: node tests/e2e-companies.js   (needs Playwright + Chromium)
const path = require('path');
const os = require('os');
const fs = require('fs');
const { chromium } = require('playwright');
const assert = require('assert/strict');

const SRC = path.resolve(__dirname, '..');
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'pfx-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

// Copy the extension and pre-grant the test domain, because a headless test
// cannot click Chrome's permission prompt. Everything else is unchanged.
const EXT = fs.mkdtempSync(path.join(os.tmpdir(), 'pfx-ext-'));
fs.cpSync(SRC, EXT, { recursive: true, filter: (p) => !/node_modules|\.git$|dist/.test(p) });
const mf = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
mf.host_permissions.push('https://portal.acme-fx.com/*');
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(mf, null, 2));

const FIELDS = [
  ['Standard\\FX Majors', 10],
  ['Standard\\Gold', 20],
  ['Pro\\Indices', 5],
];
const db = { 42: { name: 'ALPHA IB', values: [1, 2, 3] }, 43: { name: 'BETA IB', values: [0, 0, 0] } };

function page(id) {
  const a = db[id];
  const rows = FIELDS.map(
    ([label, max], i) => `<tr><td><label for="c${i}">${label} (max: ${max})</label></td>
      <td><input id="c${i}" name="c${i}" type="number" step="any" value="${a.values[i]}"> USD/lot</td></tr>`
  ).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
    <nav class="breadcrumb"><li>Home</li><li>Agents</li><li>${a.name}</li></nav>
    <h2>Rebate plan</h2><form method="post"><table>${rows}</table><input type="submit" value="Save changes"></form></body></html>`;
}

async function waitBatchDone(mgr) {
  const t0 = Date.now();
  await mgr.waitForTimeout(800);
  while (Date.now() - t0 < 60000) {
    const b = await mgr.evaluate(async () => (await chrome.storage.local.get('batch')).batch);
    if (b && !b.running) return b;
    await mgr.waitForTimeout(500);
  }
  throw new Error('batch timeout');
}

(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'pfx-prof-')), {
    headless: true,
    channel: 'chromium',
    args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
    viewport: { width: 1400, height: 900 },
  });
  await ctx.route('https://portal.acme-fx.com/**', async (route) => {
    const req = route.request();
    const id = (/\/agents\/(\d+)\//.exec(req.url()) || [])[1];
    if (!db[id]) return route.fulfill({ status: 404, body: 'nf' });
    if (req.method() === 'POST') {
      const form = new URLSearchParams(req.postData());
      db[id].values = FIELDS.map((_, i) => Number(form.get('c' + i)));
    }
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page(id) });
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const extId = sw.url().split('/')[2];

  // ---- add the company from a sample URL (popup deep link) ----
  const mgr = await ctx.newPage();
  await mgr.goto(`chrome-extension://${extId}/manager/manager.html#sites?add=` + encodeURIComponent('https://portal.acme-fx.com/en/agents/42/rebates'));
  await mgr.waitForTimeout(300);
  assert.equal(await mgr.inputValue('#sitePattern'), 'https://portal.acme-fx.com/en/agents/{id}');
  assert.equal(await mgr.inputValue('#siteBatchUrl'), 'https://portal.acme-fx.com/en/agents/{id}/rebates');
  await mgr.fill('#siteName', 'Acme FX');
  await mgr.click('#siteSave');
  await mgr.waitForFunction(() => /تم الحفظ/.test(document.querySelector('#siteMsg').textContent));
  console.log('site msg:', await mgr.textContent('#siteMsg'));
  await mgr.screenshot({ path: path.join(SHOT_DIR, '5-companies.png') });
  const siteId = await mgr.evaluate(async () => (await chrome.storage.local.get('sites')).sites[0].id);
  // dynamic content script registered for the company domain
  await mgr.waitForTimeout(500);
  const regs = await mgr.evaluate(() => chrome.scripting.getRegisteredContentScripts());
  console.log('registered:', regs.map((r) => r.matches));
  assert.ok(regs.some((r) => r.matches.includes('https://portal.acme-fx.com/*')));

  // ---- fill 70% on the company page, then undo ----
  const p = await ctx.newPage();
  await p.goto('https://portal.acme-fx.com/en/agents/42/rebates');
  await p.locator('#pfx-host >> css=#launcher').click();
  const head = await p.locator('#pfx-host >> css=#agent').innerText();
  console.log('panel header:', head);
  assert.match(head, /Acme FX/);
  assert.match(head, /42/);
  const tpls = await mgr.evaluate(async () => (await chrome.storage.local.get('templates')).templates);
  const t70 = tpls.find((t) => t.name === 'رئيسي 70%').id;
  await p.locator('#pfx-host >> css=#tpl').selectOption(t70);
  await p.waitForTimeout(300);
  await p.locator('#pfx-host >> css=#apply').click();
  await p.waitForTimeout(300);
  assert.deepEqual(await p.$$eval('form input[type=number]', (e) => e.map((x) => x.value)), ['7', '14', '3.5']);
  await Promise.all([p.waitForNavigation(), p.locator('#pfx-host >> css=#save').click()]);
  assert.deepEqual(db[42].values, [7, 14, 3.5]);
  console.log('saved 70%:', db[42].values);
  const hist = await mgr.evaluate(async () => (await chrome.storage.local.get('history')).history);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].siteId, siteId);
  assert.deepEqual(hist[0].rules.map((r) => r.value), ['1', '2', '3']);

  await p.waitForTimeout(1000);
  p.once('dialog', (d) => d.accept());
  await p.locator('#pfx-host >> css=#undo').click();
  await p.waitForTimeout(300);
  assert.deepEqual(await p.$$eval('form input[type=number]', (e) => e.map((x) => x.value)), ['1', '2', '3']);
  await Promise.all([p.waitForNavigation(), p.locator('#pfx-host >> css=#save').click()]);
  assert.deepEqual(db[42].values, [1, 2, 3]);
  console.log('after undo:', db[42].values);

  // ---- batch on the company: saved agents + 80% ----
  await mgr.bringToFront();
  await mgr.reload();
  await mgr.click('nav button[data-tab=batch]');
  await mgr.selectOption('#batchSite', siteId);
  await mgr.click('#batchLoadSaved');
  const loaded = await mgr.inputValue('#batchList');
  console.log('saved agents:', JSON.stringify(loaded));
  assert.equal(loaded, '42, رئيسي 70%');
  await mgr.fill('#batchList', '42\n43');
  const t80 = tpls.find((t) => t.name === 'رئيسي 80%').id;
  await mgr.selectOption('#batchTpl', t80);
  await mgr.selectOption('#batchMode', 'fill');
  await mgr.waitForTimeout(300);
  mgr.once('dialog', (d) => d.accept());
  await mgr.click('#batchStart');
  const b = await waitBatchDone(mgr);
  console.log('batch:', b.results.map((r) => `${r.agentId} ${r.agentName} ${r.status}`));
  assert.ok(b.results.every((r) => r.status === 'saved'));
  assert.deepEqual(db[42].values, [8, 16, 4]);
  assert.deepEqual(db[43].values, [8, 16, 4]);

  await mgr.click('nav button[data-tab=history]');
  await mgr.waitForTimeout(300);
  const histRows = await mgr.$$eval('#histTable tbody tr', (r) => r.length);
  console.log('backup rows:', histRows);
  assert.equal(histRows, 2); // batch backups for 42 and 43 (the manual one was used by the undo)
  await mgr.screenshot({ path: path.join(SHOT_DIR, '6-history.png') });

  console.log('\nE2E companies OK');
  await ctx.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
