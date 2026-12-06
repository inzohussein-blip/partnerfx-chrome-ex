// End-to-end test for v1.3: collecting agent numbers from the IB list page,
// the daily audit (run on demand) with its notification, and Google Sheets sync.
// Run: node tests/e2e-auto.js   (needs Playwright + Chromium)
const path = require('path');
const os = require('os');
const fs = require('fs');
const { chromium } = require('playwright');
const assert = require('assert/strict');

const SRC = path.resolve(__dirname, '..');
const SHOT_DIR = process.env.SHOT_DIR || path.join(os.tmpdir(), 'pfx-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

// copy + pre-grant Google Sheets (a headless test cannot click the permission prompt)
const EXT = fs.mkdtempSync(path.join(os.tmpdir(), 'pfx-ext-'));
fs.cpSync(SRC, EXT, { recursive: true, filter: (p) => !/node_modules|\.git$|dist/.test(p) });
const mf = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
mf.host_permissions.push('https://docs.google.com/*', 'https://*.googleusercontent.com/*');
fs.writeFileSync(path.join(EXT, 'manifest.json'), JSON.stringify(mf, null, 2));

const BASE = 'https://vc.cabinet.oneroyal.com/ar/partner/';
const FIELDS = [['Classic\\FX', 10], ['Classic\\Gold', 20]];
const db = {
  701: { name: 'IB ONE', values: [0, 0] },
  702: { name: 'IB TWO', values: [1, 1] },
  703: { name: 'IB THREE', values: [5, 5] },
};

const listPage = () => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body>
  <nav><a href="${BASE}optional-sharing/999/">رابط في القائمة الجانبية</a></nav>
  <h2>قائمة IB</h2>
  <table><thead><tr><th>الرقم</th><th>الاسم</th><th></th></tr></thead><tbody>
  ${Object.keys(db).map((id) => `<tr><td>${id}</td><td>${db[id].name}</td><td><a href="/ar/partner/optional-sharing/${id}/">مشاركة اختيارية</a></td></tr>`).join('')}
  </tbody></table></body></html>`;

const agentPage = (id) => `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"></head><body>
  <ol class="breadcrumb"><li>الصفحة الرئيسية</li><li>قائمة IB</li><li>${db[id].name}</li></ol>
  <form method="post"><h3>Main scheme</h3>
  ${FIELDS.map(([l, m], i) => `<div><label for="f${i}">${l} (max: ${m})</label><input id="f${i}" name="f${i}" type="text" value="${db[id].values[i]}"> point/lot</div>`).join('')}
  <button type="submit">حفظ</button></form></body></html>`;

const SHEET_CSV = 'field,شيت 50%,شيت ذهب\r\n*,50%,\r\nClassic\\Gold,,15\r\n';

async function waitFor(mgr, fn, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await mgr.evaluate(fn);
    if (v) return v;
    await mgr.waitForTimeout(400);
  }
  throw new Error('timeout waiting');
}

(async () => {
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'pfx-prof-')), {
    headless: true,
    channel: 'chromium',
    args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT],
    viewport: { width: 1400, height: 900 },
  });
  let sheetHits = 0;
  await ctx.route('https://docs.google.com/**', (route) => {
    sheetHits++;
    route.fulfill({ status: 200, contentType: 'text/csv; charset=utf-8', body: SHEET_CSV });
  });
  await ctx.route('https://vc.cabinet.oneroyal.com/**', (route) => {
    const req = route.request();
    if (/ib-list/.test(req.url())) return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: listPage() });
    const id = (/optional-sharing\/(\d+)/.exec(req.url()) || [])[1];
    if (!db[id]) return route.fulfill({ status: 404, body: 'nf' });
    if (req.method() === 'POST') {
      const form = new URLSearchParams(req.postData());
      db[id].values = FIELDS.map((_, i) => Number(form.get('f' + i)));
    }
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: agentPage(id) });
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const extId = sw.url().split('/')[2];
  const MGR = `chrome-extension://${extId}/manager/manager.html`;

  // ---- 1. collect agents from the IB list ----
  const list = await ctx.newPage();
  await list.goto(BASE + 'ib-list/');
  const launcher = list.locator('#pfx-collector >> css=#launcher');
  await launcher.waitFor();
  assert.match(await launcher.innerText(), /\(3\)/); // the nav link (999) is ignored
  await launcher.click();
  await list.locator('#pfx-collector >> css=#add').click();
  await list.waitForTimeout(300);
  await list.screenshot({ path: path.join(SHOT_DIR, '7-ib-list.png') });
  const mgr = await ctx.newPage();
  await mgr.goto(MGR);
  const collected = await mgr.evaluate(async () => (await chrome.storage.local.get('collected')).collected.oneroyal);
  assert.deepEqual(collected.map((a) => a.id), ['701', '702', '703']);
  assert.equal(collected[0].name, 'IB ONE');
  console.log('collected:', collected.map((a) => a.id + ' ' + a.name));

  // ---- 2. batch from the collected list (deep link) ----
  await mgr.goto(MGR + '#batch?collected=oneroyal');
  await mgr.reload();
  await mgr.waitForFunction(() => document.querySelector('#batchList').value.trim().length > 0);
  assert.equal(await mgr.inputValue('#batchList'), '701\n702\n703');
  const tpls = await mgr.evaluate(async () => (await chrome.storage.local.get('templates')).templates);
  await mgr.selectOption('#batchTpl', tpls.find((t) => t.name === 'رئيسي 70%').id);
  await mgr.selectOption('#batchMode', 'fill');
  mgr.once('dialog', (d) => d.accept());
  await mgr.click('#batchStart');
  const b = await waitFor(mgr, async () => {
    const x = (await chrome.storage.local.get('batch')).batch;
    return x && !x.running && x;
  });
  console.log('fill:', b.results.map((r) => r.agentId + ' ' + r.status));
  assert.ok(b.results.every((r) => r.status === 'saved'));
  assert.deepEqual(db[702].values, [7, 14]);

  // ---- 3. daily audit: someone changes 702 in the portal ----
  db[702].values = [7, 9];
  await mgr.goto(MGR + '#auto');
  await mgr.reload();
  await mgr.check('#schEnabled');
  await mgr.selectOption('#schHour', '6');
  await mgr.click('#schSave');
  await mgr.waitForTimeout(500);
  const alarm = await mgr.evaluate(() => chrome.alarms.get('pfx-daily'));
  assert.ok(alarm && new Date(alarm.scheduledTime).getHours() === 6, 'daily alarm at 06:00');
  console.log('next audit:', new Date(alarm.scheduledTime).toString());
  const winsBefore = await mgr.evaluate(async () => (await chrome.windows.getAll()).length);
  await mgr.click('#schRun');
  const run = await waitFor(mgr, async () => {
    const { runs = [], schedRun } = await chrome.storage.local.get(['runs', 'schedRun']);
    return !schedRun && runs[0] && runs[0].scheduled && runs[0];
  });
  console.log('audit:', run.results.map((r) => r.agentId + ' ' + r.status));
  assert.deepEqual(run.results.map((r) => r.status), ['match', 'different', 'match']);
  assert.deepEqual(db[702].values, [7, 9]); // audit never writes
  const notes = await mgr.evaluate(() => new Promise((r) => chrome.notifications.getAll(r)));
  console.log('notifications:', Object.keys(notes));
  assert.equal(Object.keys(notes).length, 1);
  await mgr.waitForTimeout(500);
  assert.equal(await mgr.evaluate(async () => (await chrome.windows.getAll()).length), winsBefore, 'audit window closed');
  await mgr.goto(MGR + '#results');
  await mgr.reload();
  await mgr.waitForTimeout(300);
  await mgr.selectOption('#resRun', run.id);
  await mgr.waitForTimeout(300);
  assert.match(await mgr.textContent('#resSummary'), /يوجد فروقات: 1/);
  await mgr.screenshot({ path: path.join(SHOT_DIR, '8-audit-results.png') });

  // ---- 4. Google Sheets sync ----
  await mgr.goto(MGR + '#auto');
  await mgr.reload();
  await mgr.fill('#shUrl', 'https://docs.google.com/spreadsheets/d/abc123/edit#gid=0');
  await mgr.click('#shSave');
  const st = await waitFor(mgr, async () => (await chrome.storage.local.get('sheetStatus')).sheetStatus);
  console.log('sheet:', st.message, 'hits:', sheetHits);
  assert.ok(st.ok, st.message);
  let all = await mgr.evaluate(async () => (await chrome.storage.local.get('templates')).templates);
  const s50 = all.find((t) => t.name === 'شيت 50%');
  assert.deepEqual(s50.rules, [{ key: '*', value: '50%' }]);
  assert.equal(s50.source, 'sheet');
  assert.ok(all.find((t) => t.name === 'شيت ذهب'));
  assert.ok(all.find((t) => t.name === 'رئيسي 70%')); // local templates untouched
  await mgr.waitForTimeout(300);
  await mgr.screenshot({ path: path.join(SHOT_DIR, '9-auto-settings.png') });
  // the sheet drops a template → removed locally on the next sync
  const before = sheetHits;
  await ctx.unroute('https://docs.google.com/**');
  await ctx.route('https://docs.google.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/csv', body: 'field,شيت 50%\r\n*,55%\r\n' }));
  const r2 = await mgr.evaluate(() => chrome.runtime.sendMessage({ type: 'sheet:sync' }));
  console.log('resync:', r2.message);
  all = await mgr.evaluate(async () => (await chrome.storage.local.get('templates')).templates);
  assert.ok(!all.find((t) => t.name === 'شيت ذهب'));
  assert.equal(all.find((t) => t.name === 'شيت 50%').id, s50.id); // id kept
  assert.equal(all.find((t) => t.name === 'شيت 50%').rules[0].value, '55%');
  assert.ok(before >= 1);

  console.log('\nE2E auto OK');
  await ctx.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
