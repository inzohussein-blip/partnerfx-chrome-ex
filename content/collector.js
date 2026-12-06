/*
 * PartnerFX agent collector — runs on the company portal pages that are NOT an
 * agent commission page (e.g. the IB list). Finds agent numbers on the page
 * (links to agent pages, or an ID column in a table) and lets the user add
 * them to the batch list, page after page.
 */
(() => {
  'use strict';
  if (window.__pfxCollector) return;
  window.__pfxCollector = true;

  const P = self.PFX;
  const Store = self.PFXStore;

  let sites = [];
  let site = null;
  let host = null;
  let shadow = null;
  let found = { source: 'none', agents: [] };
  let open = false;
  const checked = new Set();
  const $ = (s) => shadow.querySelector(s);

  const textOf = (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const isVisible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const inChrome = (el) => !!el.closest('nav, header, aside, footer, .sidebar, .navbar, .breadcrumb, #pfx-host, #pfx-collector');

  function siteForPage() {
    return (
      sites.find((s) => {
        const o = P.originForSite(s);
        return o && new RegExp('^' + o.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*')).test(location.href);
      }) || null
    );
  }

  /** Name shown for a found agent: link text, or its table row. */
  function nameFor(a) {
    const t = textOf(a);
    const row = a.closest('tr, li, .list-group-item, .card');
    if (t && t.length >= 3 && !/^#?\d+$/.test(P.toWesternDigits(t)) && t.length < 60 && !/^(view|edit|عرض|تعديل|مشاركة|details|تفاصيل|open|فتح)/i.test(t)) return t;
    if (!row) return t;
    // a table row: the first cell that looks like a name (has letters, not the link itself)
    const cells = Array.from(row.children).filter((c) => !c.contains(a));
    const named = cells.map(textOf).find((x) => /[A-Za-z\u0600-\u06FF]{2}/.test(x) && x.length < 60 && !/@/.test(x));
    return named || textOf(row).slice(0, 70);
  }

  function scan() {
    const links = Array.from(document.querySelectorAll('a[href]'))
      .filter((a) => isVisible(a) && !inChrome(a))
      .map((a) => ({ href: a.href, text: nameFor(a) }));
    const r = P.agentsFromLinks(links, site);
    if (r.agents.length) return r;
    let best = [];
    document.querySelectorAll('table').forEach((t) => {
      if (!isVisible(t) || inChrome(t)) return;
      let headers = Array.from(t.querySelectorAll('thead th, thead td')).map(textOf);
      let trs = Array.from(t.querySelectorAll('tbody tr'));
      if (!headers.length && trs.length) {
        headers = Array.from(trs[0].children).map(textOf);
        trs = trs.slice(1);
      }
      const rows = trs.map((tr) => Array.from(tr.children).map(textOf));
      const a = P.agentsFromTable(headers, rows);
      if (a.length > best.length) best = a;
    });
    if (best.length) return { source: 'table', agents: best };
    return { source: 'none', agents: [] };
  }

  async function collected() {
    const { collected } = await chrome.storage.local.get('collected');
    return (collected && collected[site.id]) || [];
  }

  async function addAgents(list) {
    const { collected: all = {} } = await chrome.storage.local.get('collected');
    const cur = all[site.id] || [];
    const ids = new Set(cur.map((x) => x.id));
    let added = 0;
    list.forEach((a) => {
      if (ids.has(a.id)) return;
      ids.add(a.id);
      cur.push({ id: a.id, name: a.name || '', at: Date.now() });
      added++;
    });
    all[site.id] = cur;
    await chrome.storage.local.set({ collected: all });
    return { added, total: cur.length };
  }

  function buildUi() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'pfx-collector';
    host.style.cssText = 'all:initial; position:fixed; z-index:2147483646;';
    document.documentElement.appendChild(host);
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
<style>
  *{box-sizing:border-box;font-family:Tahoma,"Segoe UI",Arial,sans-serif}
  .launcher{position:fixed;left:18px;bottom:18px;background:#111;color:#fbbf24;border:2px solid #fbbf24;border-radius:24px;padding:10px 16px;font-size:14px;font-weight:bold;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.25)}
  .panel{position:fixed;left:16px;bottom:16px;width:420px;max-height:75vh;background:#fff;color:#111;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.3);display:flex;flex-direction:column;direction:rtl;font-size:13px;border:1px solid #ddd;overflow:hidden}
  .panel[hidden],.launcher[hidden]{display:none}
  header{background:#111;color:#fff;padding:10px 14px;display:flex;gap:8px;align-items:center;border-bottom:3px solid #fbbf24}
  header b{color:#fbbf24} header span{flex:1;font-size:12px}
  header button{background:none;border:0;color:#fff;font-size:18px;cursor:pointer}
  .body{padding:10px 14px;overflow:auto;flex:1}
  .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
  button.btn{padding:7px 10px;border-radius:6px;border:1px solid #d1d5db;background:#f9fafb;cursor:pointer;font-size:12.5px}
  button.primary{background:#fbbf24;border-color:#f59e0b;font-weight:bold}
  button:disabled{opacity:.5}
  ul{list-style:none;margin:0;padding:0}
  li{padding:4px 0;border-bottom:1px solid #f3f4f6;display:flex;gap:6px;align-items:flex-start}
  li b{direction:ltr;font-family:Consolas,monospace;min-width:64px}
  li span{color:#4b5563;font-size:12px;word-break:break-word}
  li.have{opacity:.55}
  .hint{color:#6b7280;font-size:12px;line-height:1.7}
  .foot{padding:8px 14px;border-top:1px solid #eee;background:#fafafa;font-size:12px}
  .ok{color:#166534}
</style>
<button class="launcher" id="launcher" hidden></button>
<div class="panel" id="panel" hidden>
  <header><b>PartnerFX</b><span id="title">جمع أرقام الوكلاء</span><button id="close">✕</button></header>
  <div class="body">
    <div class="row">
      <label><input type="checkbox" id="all" checked> تحديد الكل</label>
      <button class="btn primary" id="add">إضافة المحدد</button>
    </div>
    <ul id="list"></ul>
    <p class="hint">إذا كانت القائمة على عدة صفحات: اضغط «إضافة المحدد»، ثم انتقل للصفحة التالية وكرّر. أو اختر عرض أكبر عدد من الصفوف في الصفحة إن أمكن.</p>
  </div>
  <div class="foot">
    <div class="row"><span id="total" style="flex:1"></span>
      <button class="btn" id="toBatch">فتح التشغيل الجماعي</button>
      <button class="btn" id="clear">مسح المجمّع</button>
    </div>
    <div id="msg"></div>
  </div>
</div>`;
    $('#launcher').addEventListener('click', () => toggle(true));
    $('#close').addEventListener('click', () => toggle(false));
    $('#all').addEventListener('change', (e) => {
      checked.clear();
      if (e.target.checked) found.agents.forEach((a) => checked.add(a.id));
      renderList();
    });
    $('#add').addEventListener('click', async () => {
      const r = await addAgents(found.agents.filter((a) => checked.has(a.id)));
      $('#msg').innerHTML = '<span class="ok">تمت إضافة ' + r.added + ' وكيل جديد ✓</span>';
      render();
    });
    $('#toBatch').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'open:manager', hash: '#batch?collected=' + site.id }));
    $('#clear').addEventListener('click', async () => {
      if (!confirm('مسح كل الأرقام المجمّعة لـ ' + site.name + '؟')) return;
      const { collected: all = {} } = await chrome.storage.local.get('collected');
      delete all[site.id];
      await chrome.storage.local.set({ collected: all });
      render();
    });
  }

  function toggle(v) {
    open = v;
    render();
  }

  async function renderList() {
    const have = new Set((await collected()).map((x) => x.id));
    const ul = $('#list');
    ul.innerHTML = '';
    found.agents.forEach((a) => {
      const li = document.createElement('li');
      if (have.has(a.id)) li.className = 'have';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = checked.has(a.id);
      cb.addEventListener('change', () => (cb.checked ? checked.add(a.id) : checked.delete(a.id)));
      const b = document.createElement('b');
      b.textContent = a.id;
      const sp = document.createElement('span');
      sp.textContent = (a.name || '') + (have.has(a.id) ? ' (مضاف)' : '');
      li.append(cb, b, sp);
      ul.appendChild(li);
    });
  }

  async function render() {
    if (!host) return;
    const n = found.agents.length;
    $('#launcher').hidden = open || !n;
    $('#launcher').textContent = '⚙ جمع أرقام الوكلاء (' + n + ')';
    $('#panel').hidden = !open;
    if (!open) return;
    $('#title').textContent = site.name + ' — ' + n + ' وكيل في هذه الصفحة' + (found.source === 'table' ? ' (من الجدول)' : '');
    const total = (await collected()).length;
    $('#total').textContent = 'المجمّع حتى الآن: ' + total;
    renderList();
  }

  function rescan() {
    if (!site || P.matchSite(location.href, sites)) {
      found = { source: 'none', agents: [] };
      if (host) host.style.display = 'none';
      return;
    }
    const prev = found.agents.map((a) => a.id).join(',');
    found = scan();
    if (found.agents.map((a) => a.id).join(',') !== prev) {
      checked.clear();
      found.agents.forEach((a) => checked.add(a.id));
    }
    if (found.agents.length) {
      buildUi();
      host.style.display = '';
    } else if (host) host.style.display = 'none';
    render();
  }

  let timer = null;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(rescan, 700);
  };

  async function init() {
    sites = await Store.getSites();
    site = siteForPage();
    rescan();
  }

  new MutationObserver((muts) => {
    if (muts.some((m) => !(host && host.contains(m.target)) && m.target !== host)) later();
  }).observe(document.documentElement, { childList: true, subtree: true });

  chrome.storage.onChanged.addListener((c) => {
    if (c.sites) init();
    if (c.collected && open) render();
  });

  window.__pfxCollectorInfo = () => ({ site: site && site.name, source: found.source, count: found.agents.length, pattern: found.pattern || null, sample: found.agents.slice(0, 10) });

  chrome.runtime.onMessage.addListener((msg, _s, sendResponse) => {
    if (msg.type === 'collector:info') {
      sendResponse(window.__pfxCollectorInfo());
    }
  });

  init();
})();
