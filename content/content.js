/*
 * PartnerFX content script — runs on the partner portal.
 * Reads the commission fields of an agent page (optional-sharing/<id>),
 * compares them with a template, fills differences and drives batch runs.
 */
(() => {
  'use strict';
  if (window.__pfxLoaded) return;
  window.__pfxLoaded = true;

  const P = self.PFX;
  const Store = self.PFXStore;

  const state = {
    settings: Object.assign({}, P.DEFAULT_SETTINGS),
    templates: [],
    templateId: '',
    fields: [],
    result: null,
    onlyDiff: false,
    autoSave: false,
    url: location.href,
    batch: null, // {index,total,mode} while a batch job runs here
    sites: P.DEFAULT_SITES,
  };

  /** Company profile + agent number of the current page, or null. */
  const here = () => P.matchSite(location.href, state.sites);
  const currentAgentId = () => (here() || {}).agentId || null;

  // ======================================================================
  // DOM scanning
  // ======================================================================

  const SKIP_TYPES = new Set(['hidden', 'checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'image', 'password', 'search', 'email', 'date', 'color', 'range']);
  let host = null; // panel host element

  const isVisible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const textOf = (el) => ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const hasMax = (t) => /\(\s*max\s*[:：]/i.test(t);

  function candidateInputs(root) {
    let sel = 'input, textarea';
    if (!root && state.settings.fieldSelector) sel = state.settings.fieldSelector;
    let list;
    try {
      list = (root || document).querySelectorAll(sel);
    } catch (e) {
      list = (root || document).querySelectorAll('input, textarea');
    }
    return Array.from(list).filter(
      (el) => !SKIP_TYPES.has((el.type || '').toLowerCase()) && isVisible(el) && !(host && host.contains(el))
    );
  }

  /** Number of field inputs under el, stopping early once it passes `limit`. */
  function countInputs(el, limit) {
    const lim = limit || 1;
    let n = 0;
    for (const i of el.querySelectorAll('input, textarea')) {
      if (SKIP_TYPES.has((i.type || '').toLowerCase()) || !isVisible(i)) continue;
      if (++n > lim) break;
    }
    return n;
  }

  const isUnit = (t) => /^(point\s*\/\s*lot|points?|pips?|%|usd|\$|lot)$/i.test(t);
  const isFillAll = (t) => /^(fill all( fields)?|ملء الكل|تعبئة الكل)$/i.test(t);
  const isPlatformHeading = (t) => /^MT\s?\d/i.test(t);

  /** Largest ancestor (up to 5 levels) that contains this input only. */
  function soloContainer(input) {
    let el = input.parentElement;
    let best = null;
    for (let i = 0; i < 5 && el && el !== document.body; i++) {
      if (countInputs(el) > 1) break;
      best = el;
      el = el.parentElement;
    }
    return best;
  }

  function labelCandidates(input, solo) {
    const c = [];
    if (input.labels) for (const l of input.labels) c.push(textOf(l));
    if (solo) {
      solo.querySelectorAll('.input-group-text, .input-group-append, .input-group-prepend, label, span, td, th, div, p').forEach((el) => {
        if (!el.contains(input) && !el.querySelector('input, textarea')) c.push(textOf(el));
      });
      c.push(textOf(solo));
    }
    ['aria-label', 'title', 'data-label', 'placeholder', 'name'].forEach((a) => {
      const v = input.getAttribute(a);
      if (v) c.push(v.trim());
    });
    return c.filter(Boolean);
  }

  function findLabel(input, solo) {
    const c = labelCandidates(input, solo);
    // Shortest text that carries "(max: …)" = the input-group label itself.
    const withMax = c.filter((t) => hasMax(t) && t.length < 300).sort((a, b) => a.length - b.length);
    return withMax[0] || c.find((t) => t.length < 200) || '';
  }

  const headingOk = (t, label) => t && t.length < 250 && t !== label && !hasMax(t) && !isUnit(t) && !isFillAll(t);

  /**
   * Title shown above the field, e.g. "MT5 RoyalPlatforms-Real / Classic Cryptos\Classic Crypto 1".
   * For "Fill all fields" groups (one heading over several symbol inputs)
   * every input of the group gets the group heading.
   */
  function findHeading(input, solo, label) {
    if (solo) {
      const inside = Array.from(solo.querySelectorAll('h1,h2,h3,h4,h5,h6,strong,b,.title,.card-title,label,div,p,span'))
        .filter((el) => !el.querySelector('input, textarea'))
        .map(textOf)
        .filter((t) => headingOk(t, label));
      const h = inside.find(isPlatformHeading) || inside.find((t) => t.indexOf(' / ') !== -1);
      if (h) return h;
    }
    const start = solo || input.parentElement;
    let s = start && start.previousElementSibling;
    for (let k = 0; s && k < 15; k++, s = s.previousElementSibling) {
      const hasInput = s.querySelector && s.querySelector('input, textarea, select');
      if (hasInput) {
        // a sibling field with a heading of its own ends the search
        if (k > 0 && !/^(button|a)$/i.test(s.tagName) && Array.from(s.querySelectorAll('h1,h2,h3,h4,h5,h6')).length) break;
        continue;
      }
      if (/^(button|a)$/i.test(s.tagName)) continue;
      const t = textOf(s);
      if (headingOk(t, label)) return t;
    }
    return '';
  }

  /**
   * Sharing-scheme titles, e.g. "Classic & Cent 64% on FX etc & 107% on Gold".
   * Returns a function giving the scheme title that precedes a field.
   */
  function sectionResolver(inputs) {
    if (!inputs.length) return () => '';
    // container that holds all fields
    let box = inputs[0].parentElement;
    const last = inputs[inputs.length - 1];
    while (box && !box.contains(last)) box = box.parentElement;
    if (!box) return () => '';
    const titles = [];
    const seen = new Set();
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.currentNode; el; el = walker.nextNode()) {
      if (el.matches('input, textarea, select, button, a, script, style, label') || el.querySelector('input, textarea, select')) continue;
      if (!el.matches('h1,h2,h3,h4,h5,h6,legend,.card-header,.card-title,.panel-heading,.section-title,.title,strong,b')) {
        // other elements count only when visually prominent
        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!own) continue;
        const cs = getComputedStyle(el);
        if (parseFloat(cs.fontSize) < 18 && Number(cs.fontWeight) < 600) continue;
      }
      const t = textOf(el);
      if (!t || t.length < 5 || t.length > 250 || hasMax(t) || isUnit(t) || isFillAll(t) || isPlatformHeading(t)) continue;
      if (seen.has(el)) continue;
      // keep the outermost element of a title (skip nested spans of an h3)
      if (titles.length && titles[titles.length - 1].el.contains(el)) continue;
      seen.add(el);
      titles.push({ el, text: t });
    }
    // only titles that are directly followed by fields are scheme titles
    return (input) => {
      let found = '';
      for (const t of titles) {
        if (t.el.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING) found = t.text;
        else break;
      }
      return found;
    };
  }

  function scanFields() {
    let fields = candidateInputs().map((el) => {
      const solo = soloContainer(el);
      const label = findLabel(el, solo);
      const unit = solo ? Array.from(solo.querySelectorAll('span, div, small')).map(textOf).find(isUnit) || '' : '';
      return {
        el,
        label,
        key: P.cleanLabel(label),
        fullKey: P.cleanLabel(findHeading(el, solo, label)),
        max: P.extractMax(label),
        unit,
        raw: el.value,
        readOnly: !!(el.readOnly || el.disabled),
      };
    });
    fields = fields.filter((f) => f.key);
    const withMax = fields.filter((f) => !isNaN(f.max));
    if (withMax.length) fields = withMax;
    const sectionOf = sectionResolver(fields.map((f) => f.el));
    fields.forEach((f) => {
      f.section = sectionOf(f.el);
      if (f.fullKey && P.normalizeKey(f.fullKey) === P.normalizeKey(f.key)) f.fullKey = '';
    });
    return fields;
  }

  async function waitForFields(timeoutMs) {
    const end = Date.now() + (timeoutMs || 15000);
    let last = -1;
    let stable = 0;
    while (Date.now() < end) {
      const f = scanFields();
      // wait until the field count stops changing (page finished rendering)
      if (f.length && f.length === last) {
        if (++stable >= 2) return f;
      } else stable = 0;
      last = f.length;
      await sleep(500);
    }
    return scanFields();
  }

  function agentInfo() {
    const h = here();
    const id = h ? h.agentId : null;
    const crumbs = document.querySelectorAll('.breadcrumb li, .breadcrumb-item, nav[aria-label*="breadcrumb" i] li');
    const name = crumbs.length ? textOf(crumbs[crumbs.length - 1]) : '';
    return { id, name, siteId: h ? h.site.id : '', siteName: h ? h.site.name : '' };
  }

  // ======================================================================
  // Writing values
  // ======================================================================

  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    el.focus({ preventScroll: true });
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    el.blur();
  }

  const AR_SEP = '\u066B';

  function separatorFor(el) {
    const pref = state.settings.decimalSeparator;
    if (pref === '.' || pref === ',' || pref === AR_SEP) return pref;
    if ((el.type || '').toLowerCase() === 'number') return '.';
    const raw = el.value || '';
    if (raw.indexOf(AR_SEP) !== -1) return AR_SEP;
    const v = P.toWesternDigits(raw);
    if (v.indexOf(',') !== -1 && v.indexOf('.') === -1) return ',';
    return '.';
  }

  /** Write a number; if the input rejects it, retry with the other separators. */
  function writeNumber(el, target) {
    const first = separatorFor(el);
    const order = [first].concat(['.', ',', AR_SEP].filter((x) => x !== first));
    for (const sep of order) {
      setNativeValue(el, P.formatNumber(target, sep));
      if (P.nearlyEqual(P.parseNumber(el.value), target)) return true;
    }
    return false;
  }

  function applyResult(result) {
    let applied = 0;
    const failed = [];
    for (const row of result.rows) {
      if (row.status !== 'diff') continue;
      const f = row.field;
      if (f.readOnly || !document.contains(f.el)) {
        failed.push(f.key + ' (غير قابل للتعديل)');
        continue;
      }
      if (writeNumber(f.el, row.target)) applied++;
      else failed.push(f.key);
    }
    return { applied, failed };
  }

  function findSaveButton() {
    const s = state.settings;
    if (s.saveButtonSelector) {
      try {
        const b = document.querySelector(s.saveButtonSelector);
        if (b) return b;
      } catch (e) {
        /* invalid selector */
      }
    }
    let re;
    try {
      re = new RegExp(s.saveButtonPattern, 'i');
    } catch (e) {
      re = new RegExp(P.DEFAULT_SETTINGS.saveButtonPattern, 'i');
    }
    const cands = Array.from(document.querySelectorAll('button, input[type=submit], input[type=button], a.btn, [role=button]')).filter(
      (b) => isVisible(b) && !b.disabled && re.test(textOf(b) || b.value || '')
    );
    const form = state.fields[0] && state.fields[0].el.form;
    return (form && cands.find((b) => b.form === form || form.contains(b))) || cands[0] || null;
  }

  function pageMessages() {
    const pick = (sel) =>
      Array.from(document.querySelectorAll(sel))
        .filter((el) => isVisible(el) && !(host && host.contains(el)))
        .map(textOf)
        .filter(Boolean)
        .slice(0, 3)
        .join(' | ');
    return {
      error: pick('.alert-danger, .invalid-feedback, .toast-error, .swal2-icon-error ~ .swal2-html-container, .error-message, .text-danger'),
      success: pick('.alert-success, .toast-success, .swal2-icon-success ~ .swal2-html-container, .swal2-success ~ .swal2-title'),
    };
  }

  // ======================================================================
  // Highlighting on the page
  // ======================================================================

  function ensurePageStyle() {
    if (document.getElementById('pfx-page-style')) return;
    const st = document.createElement('style');
    st.id = 'pfx-page-style';
    st.textContent = `
      [data-pfx-status]{outline-offset:1px !important; transition: outline-color .2s}
      [data-pfx-status="same"]{outline:2px solid #16a34a !important}
      [data-pfx-status="diff"]{outline:2px solid #f59e0b !important; background:#fffbeb !important}
      [data-pfx-status="over-max"],[data-pfx-status="invalid"]{outline:2px solid #dc2626 !important}
      [data-pfx-status="applied"]{outline:2px solid #2563eb !important; background:#eff6ff !important}
      [data-pfx-flash]{box-shadow:0 0 0 6px rgba(37,99,235,.35) !important}`;
    document.head.appendChild(st);
  }

  function clearMarks() {
    document.querySelectorAll('[data-pfx-status]').forEach((el) => el.removeAttribute('data-pfx-status'));
  }

  function markRows(rows, appliedSet) {
    ensurePageStyle();
    clearMarks();
    rows.forEach((r) => {
      if (r.status === 'no-rule') return;
      r.field.el.setAttribute('data-pfx-status', appliedSet && appliedSet.has(r) ? 'applied' : r.status);
    });
  }

  // ======================================================================
  // Core actions
  // ======================================================================

  function currentTemplate() {
    return state.templates.find((t) => t.id === state.templateId) || null;
  }

  function runCompare() {
    state.fields = scanFields();
    const tpl = currentTemplate();
    if (!tpl) {
      state.result = null;
      clearMarks();
      render();
      return null;
    }
    state.result = P.compareFields(state.fields, tpl);
    markRows(state.result.rows);
    render();
    return state.result;
  }

  async function runApply({ save } = {}) {
    const res = runCompare();
    if (!res) return log('اختر قالباً أولاً', 'warn');
    if (!res.summary.diff) {
      log('لا توجد فروقات — القيم مطابقة للقالب ✓', 'ok');
      return { applied: 0, failed: [] };
    }
    const diffRows = res.rows.filter((r) => r.status === 'diff');
    await backupBefore(res, (currentTemplate() || {}).name);
    const out = applyResult(res);
    await rememberAgentTemplate();
    refreshUndo();
    const appliedSet = new Set(diffRows.filter((r) => P.nearlyEqual(P.parseNumber(r.field.el.value), r.target)));
    markRows(res.rows, appliedSet);
    renderTable(res, appliedSet);
    let msg = 'تمت تعبئة ' + out.applied + ' حقل';
    if (out.failed.length) msg += ' — فشل: ' + out.failed.join('، ');
    if (res.summary['over-max'] || res.summary.invalid) msg += ' — تم تخطي حقول تتجاوز الحد/غير صالحة';
    log(msg, out.failed.length ? 'warn' : 'ok');
    if (save && out.applied) await clickSave();
    return out;
  }

  /** Store the current values of the fields about to change (for undo). */
  async function backupBefore(res, templateName) {
    const changing = new Set(res.rows.filter((r) => r.status === 'diff').map((r) => r.field));
    if (!changing.size) return null;
    const info = agentInfo();
    return Store.addHistory({
      siteId: info.siteId,
      siteName: info.siteName,
      agentId: info.id,
      agentName: info.name,
      templateName: templateName || '',
      rules: P.rulesFromFields(state.fields, (f) => changing.has(f)),
    });
  }

  async function runUndo() {
    const info = agentInfo();
    const b = await Store.lastBackup(info.siteId, info.id);
    if (!b) return log('لا توجد نسخة احتياطية لهذا الوكيل', 'warn');
    const when = new Date(b.at).toLocaleString('ar');
    if (!confirm('استعادة القيم السابقة لـ ' + b.rules.length + ' حقل من نسخة ' + when + '؟')) return;
    state.fields = scanFields();
    const res = P.compareFields(state.fields, { rules: b.rules });
    const out = applyResult(res);
    const appliedSet = new Set(res.rows.filter((r) => r.status === 'diff' && P.nearlyEqual(P.parseNumber(r.field.el.value), r.target)));
    markRows(res.rows, appliedSet);
    state.result = res;
    renderTable(res, appliedSet);
    await Store.deleteHistory(b.id);
    log('تمت استعادة ' + out.applied + ' حقل من نسخة ' + when + (state.autoSave ? '' : ' — اضغط «حفظ الصفحة» لتثبيتها'), 'ok');
    if (state.autoSave && out.applied) await clickSave();
    refreshUndo();
  }

  async function refreshUndo() {
    if (!shadow) return;
    const info = agentInfo();
    const b = info.id ? await Store.lastBackup(info.siteId, info.id) : null;
    const btn = $('#undo');
    btn.disabled = !b;
    btn.title = b ? 'آخر نسخة: ' + new Date(b.at).toLocaleString('ar') + ' — ' + b.rules.length + ' حقل' : 'لا توجد نسخة احتياطية';
  }

  async function clickSave() {
    const btn = findSaveButton();
    if (!btn) {
      log('لم يتم العثور على زر الحفظ — اضغطه يدوياً أو حدد الزر من صفحة الإعدادات', 'warn');
      return false;
    }
    btn.scrollIntoView({ block: 'center', behavior: 'smooth' });
    btn.click();
    log('تم الضغط على زر الحفظ: «' + (textOf(btn) || btn.value) + '»', 'ok');
    return true;
  }

  async function captureAsTemplate() {
    const fields = scanFields();
    if (!fields.length) return log('لم يتم العثور على حقول عمولة في الصفحة', 'warn');
    const info = agentInfo();
    const name = prompt('اسم القالب الجديد (سيأخذ القيم الحالية لـ ' + fields.length + ' حقل):', 'قالب من الوكيل ' + (info.name || info.id));
    if (!name) return;
    const tpl = await Store.upsertTemplate({ name: name.trim(), rules: P.rulesFromFields(fields), siteId: info.siteId });
    state.templates = P.templatesForSite(await Store.getTemplates(), info.siteId);
    state.templateId = tpl.id;
    await Store.setUiState({ lastTemplateId: tpl.id });
    log('تم حفظ القالب «' + tpl.name + '» (' + tpl.rules.length + ' قاعدة)', 'ok');
    runCompare();
  }

  /** agent → template mapping key (company-qualified). */
  const agentMapKey = P.agentMapKey;

  async function rememberAgentTemplate() {
    const info = agentInfo();
    if (!info.id || !state.templateId) return;
    const ui = await Store.getUiState();
    const map = Object.assign({}, ui.agentTemplates || {});
    map[agentMapKey(info.siteId, info.id)] = state.templateId;
    await Store.setUiState({ agentTemplates: map, lastTemplateId: state.templateId });
  }

  // ======================================================================
  // Panel UI (Shadow DOM so the portal CSS does not leak in)
  // ======================================================================

  let shadow = null;
  let panelOpen = false;
  const $ = (sel) => shadow.querySelector(sel);

  const STATUS = {
    same: ['مطابق', 'same'],
    diff: ['مختلف', 'diff'],
    'over-max': ['يتجاوز الحد', 'bad'],
    invalid: ['غير صالح', 'bad'],
    'no-rule': ['خارج القالب', 'muted'],
  };

  function buildUi() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'pfx-host';
    host.style.cssText = 'all:initial; position:fixed; z-index:2147483646; inset:auto;';
    document.documentElement.appendChild(host);
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
<style>
  :host{all:initial}
  *{box-sizing:border-box;font-family:Tahoma,"Segoe UI",Arial,sans-serif}
  .launcher{position:fixed;left:18px;bottom:18px;background:#111;color:#fbbf24;border:2px solid #fbbf24;border-radius:24px;padding:10px 16px;font-size:14px;font-weight:bold;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.25)}
  .launcher:hover{background:#000}
  .panel{position:fixed;left:16px;top:70px;bottom:16px;width:480px;max-width:calc(100vw - 32px);background:#fff;color:#111;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.3);display:flex;flex-direction:column;direction:rtl;font-size:13px;overflow:hidden;border:1px solid #ddd}
  .panel[hidden]{display:none}
  header{background:#111;color:#fff;padding:10px 14px;display:flex;align-items:center;gap:8px;border-bottom:3px solid #fbbf24}
  header b{color:#fbbf24}
  header .agent{flex:1;font-size:12px;opacity:.9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  header button{background:none;border:0;color:#fff;font-size:18px;cursor:pointer}
  .body{padding:12px 14px;overflow:auto;flex:1}
  .row{display:flex;gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap}
  select{flex:1;min-width:0;padding:6px;border:1px solid #ccc;border-radius:6px;font-size:13px}
  button.btn{padding:7px 10px;border-radius:6px;border:1px solid #d1d5db;background:#f9fafb;cursor:pointer;font-size:12.5px}
  button.btn:hover{background:#f3f4f6}
  button.primary{background:#fbbf24;border-color:#f59e0b;font-weight:bold}
  button.primary:hover{background:#f59e0b}
  button.dark{background:#111;color:#fff;border-color:#111}
  button:disabled{opacity:.5;cursor:default}
  label.chk{display:flex;align-items:center;gap:4px;font-size:12px;color:#374151}
  .chips{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0}
  .chip{padding:3px 8px;border-radius:10px;font-size:12px;background:#f3f4f6}
  .chip.same{background:#dcfce7;color:#166534}.chip.diff{background:#fef3c7;color:#92400e}.chip.bad{background:#fee2e2;color:#991b1b}.chip.muted{background:#f3f4f6;color:#6b7280}
  table{width:100%;border-collapse:collapse;font-size:12px}
  th,td{padding:5px 4px;border-bottom:1px solid #eee;text-align:right;vertical-align:top}
  th{background:#fafafa;position:sticky;top:-12px}
  td.k{direction:ltr;text-align:left;word-break:break-word}
  td.n{direction:ltr;text-align:left;font-family:Consolas,monospace;white-space:nowrap}
  tr{cursor:pointer}
  tr:hover td{background:#f9fafb}
  tr.sec td{background:#111;color:#fbbf24;font-weight:bold;direction:ltr;text-align:left;cursor:default;position:sticky;top:14px}
  tr.diff td{background:#fffbeb}tr.bad td{background:#fef2f2}tr.applied td{background:#eff6ff}
  .st{font-size:11px;padding:1px 6px;border-radius:8px;white-space:nowrap}
  .st.same{background:#dcfce7;color:#166534}.st.diff{background:#fef3c7;color:#92400e}.st.bad{background:#fee2e2;color:#991b1b}.st.muted{background:#f3f4f6;color:#6b7280}.st.applied{background:#dbeafe;color:#1e40af}
  .log{padding:8px 14px;border-top:1px solid #eee;font-size:12px;min-height:34px;background:#fafafa}
  .log.ok{color:#166534}.log.warn{color:#92400e}.log.err{color:#991b1b}
  .missing{margin-top:10px;font-size:12px;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:6px 8px}
  .missing ul{margin:4px 0 0;padding-inline-start:18px;direction:ltr;text-align:left}
  .batch{background:#111;color:#fbbf24;padding:6px 14px;font-size:12px;display:flex;gap:8px;align-items:center}
  .batch[hidden]{display:none}
  .batch span{flex:1}
  .hint{color:#6b7280;font-size:12px;margin:8px 0}
  a{color:#2563eb;cursor:pointer}
</style>
<button class="launcher" id="launcher" title="PartnerFX">⚙ قوالب العمولات</button>
<div class="panel" id="panel" hidden>
  <header><b>PartnerFX</b><span class="agent" id="agent"></span><button id="close" title="إغلاق">✕</button></header>
  <div class="batch" id="batch" hidden><span id="batchText"></span><button class="btn" id="batchStop">إيقاف الدفعة</button></div>
  <div class="body">
    <div class="row">
      <select id="tpl"></select>
      <button class="btn" id="manage" title="إدارة القوالب">إدارة</button>
    </div>
    <div class="row">
      <button class="btn dark" id="compare">مقارنة</button>
      <button class="btn primary" id="apply">تعبئة الفروقات</button>
      <button class="btn" id="save">حفظ الصفحة</button>
      <button class="btn" id="capture" title="إنشاء قالب من القيم الحالية لهذا الوكيل">التقاط كقالب</button>
      <button class="btn" id="undo" disabled>↶ تراجع</button>
    </div>
    <div class="row">
      <label class="chk"><input type="checkbox" id="autoSave"> حفظ تلقائي بعد التعبئة</label>
      <label class="chk"><input type="checkbox" id="onlyDiff"> عرض الفروقات فقط</label>
    </div>
    <div class="chips" id="chips"></div>
    <div id="tableWrap"></div>
    <div id="missing"></div>
  </div>
  <div class="log" id="log"></div>
</div>`;

    $('#launcher').addEventListener('click', () => togglePanel(true));
    $('#close').addEventListener('click', () => togglePanel(false));
    $('#manage').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'open:manager' }));
    $('#tpl').addEventListener('change', async (e) => {
      state.templateId = e.target.value;
      await Store.setUiState({ lastTemplateId: state.templateId });
      runCompare();
    });
    $('#compare').addEventListener('click', () => {
      const r = runCompare();
      if (r) log('تمت المقارنة: ' + r.summary.diff + ' فرق من ' + r.summary.total + ' حقل', r.summary.diff ? 'warn' : 'ok');
      else if (!state.templateId) log('اختر قالباً للمقارنة', 'warn');
    });
    $('#apply').addEventListener('click', () => runApply({ save: state.autoSave }));
    $('#save').addEventListener('click', clickSave);
    $('#capture').addEventListener('click', captureAsTemplate);
    $('#undo').addEventListener('click', runUndo);
    $('#autoSave').addEventListener('change', async (e) => {
      state.autoSave = e.target.checked;
      await Store.setUiState({ autoSave: state.autoSave });
    });
    $('#onlyDiff').addEventListener('change', (e) => {
      state.onlyDiff = e.target.checked;
      render();
    });
    $('#batchStop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'batch:stop' }));
  }

  function togglePanel(open) {
    panelOpen = open === undefined ? !panelOpen : open;
    $('#panel').hidden = !panelOpen;
    $('#launcher').style.display = panelOpen ? 'none' : '';
    Store.setUiState({ panelOpen });
    if (panelOpen) runCompare();
  }

  function render() {
    if (!shadow) return;
    const info = agentInfo();
    $('#agent').textContent = (info.siteName ? info.siteName + ' · ' : '') + 'الوكيل #' + (info.id || '?') + (info.name ? ' — ' + info.name : '');
    const sel = $('#tpl');
    sel.innerHTML = '';
    const none = new Option(state.templates.length ? '— اختر قالباً —' : '— لا توجد قوالب، أنشئ واحداً —', '');
    sel.appendChild(none);
    state.templates
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'ar'))
      .forEach((t) => sel.appendChild(new Option(t.name + ' (' + (t.rules || []).length + ')', t.id)));
    sel.value = state.templateId || '';
    $('#autoSave').checked = state.autoSave;
    $('#onlyDiff').checked = state.onlyDiff;
    $('#apply').disabled = !state.templateId;
    renderTable(state.result);
  }

  function renderTable(res, appliedSet) {
    const chips = $('#chips');
    const wrap = $('#tableWrap');
    const miss = $('#missing');
    chips.innerHTML = '';
    wrap.innerHTML = '';
    miss.innerHTML = '';
    if (!res) {
      const n = state.fields.length;
      wrap.innerHTML = '<p class="hint">' + (n ? 'تم العثور على ' + n + ' حقل عمولة في الصفحة. اختر قالباً للمقارنة، أو اضغط «التقاط كقالب» لحفظ القيم الحالية كقالب.' : 'لم يتم العثور على حقول عمولة في هذه الصفحة بعد.') + '</p>';
      return;
    }
    const s = res.summary;
    const chip = (cls, txt) => {
      const c = document.createElement('span');
      c.className = 'chip ' + cls;
      c.textContent = txt;
      chips.appendChild(c);
    };
    chip('', 'الحقول: ' + s.total);
    chip('same', 'مطابق: ' + s.same);
    chip('diff', 'مختلف: ' + s.diff);
    if (s['over-max'] + s.invalid) chip('bad', 'أخطاء: ' + (s['over-max'] + s.invalid));
    if (s['no-rule']) chip('muted', 'خارج القالب: ' + s['no-rule']);
    if (s.missing) chip('bad', 'غير موجود بالصفحة: ' + s.missing);

    const table = document.createElement('table');
    table.innerHTML = '<thead><tr><th>الحقل</th><th>الحالي</th><th>القالب</th><th>الحالة</th></tr></thead>';
    const tb = document.createElement('tbody');
    let lastSection = null;
    res.rows.forEach((r) => {
      const applied = appliedSet && appliedSet.has(r);
      if (state.onlyDiff && r.status === 'same' && !applied) return;
      if (state.onlyDiff && r.status === 'no-rule') return;
      if (r.field.section !== lastSection) {
        lastSection = r.field.section;
        const sr = document.createElement('tr');
        sr.className = 'sec';
        const sc = document.createElement('td');
        sc.colSpan = 4;
        sc.textContent = r.field.section || '—';
        sr.appendChild(sc);
        tb.appendChild(sr);
      }
      const [txt, cls] = applied ? ['تمت التعبئة', 'applied'] : STATUS[r.status];
      const tr = document.createElement('tr');
      tr.className = applied ? 'applied' : cls;
      const td = (c, v) => {
        const d = document.createElement('td');
        d.className = c;
        d.textContent = v;
        tr.appendChild(d);
        return d;
      };
      const k = td('k', displayName(r.field) + (isNaN(r.field.max) ? '' : '  (max ' + r.field.max + (r.field.unit ? ' ' + r.field.unit : '') + ')'));
      k.title = [r.field.section, r.field.fullKey, r.field.key].filter(Boolean).join('\n') + (r.rule ? '\nالقاعدة: ' + r.rule.key + ' = ' + r.rule.value : '');
      td('n', isNaN(r.current) ? r.field.raw || '—' : P.formatNumber(r.current, '.'));
      td('n', r.target === null ? (r.rule ? String(r.rule.value) : '—') : P.formatNumber(r.target, '.') + (/%|٪/.test(String(r.rule && r.rule.value)) ? '  (' + r.rule.value + ')' : ''));
      const st = td('', '');
      const b = document.createElement('span');
      b.className = 'st ' + (applied ? 'applied' : cls);
      b.textContent = txt;
      if (r.message) b.title = r.message;
      st.appendChild(b);
      tr.addEventListener('click', () => flash(r.field.el));
      tb.appendChild(tr);
    });
    table.appendChild(tb);
    wrap.appendChild(table);

    if (res.missing.length) {
      miss.className = 'missing';
      miss.innerHTML = '<b>قواعد في القالب لا يوجد لها حقل في هذه الصفحة:</b>';
      const ul = document.createElement('ul');
      res.missing.forEach((m) => {
        const li = document.createElement('li');
        li.textContent = m.key + ' = ' + m.value;
        ul.appendChild(li);
      });
      miss.appendChild(ul);
    } else miss.className = '';
  }

  function flash(el) {
    if (!el) return;
    ensurePageStyle();
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.setAttribute('data-pfx-flash', '1');
    setTimeout(() => el.removeAttribute('data-pfx-flash'), 1500);
  }

  function log(msg, kind) {
    if (!shadow) return;
    const l = $('#log');
    l.textContent = msg;
    l.className = 'log ' + (kind || '');
  }

  function renderBatchBanner() {
    if (!shadow) return;
    const b = state.batch;
    $('#batch').hidden = !b;
    if (b) $('#batchText').textContent = 'دفعة تلقائية (' + (b.mode === 'audit' ? 'مقارنة فقط' : 'تعبئة وحفظ') + '): ' + (b.index + 1) + ' / ' + b.total;
  }

  // ======================================================================
  // Batch worker: the background page navigates the tab, we do the work
  // ======================================================================

  async function batchStep() {
    const h = here();
    if (!h) return;
    const agentId = h.agentId;
    let job;
    try {
      job = await chrome.runtime.sendMessage({ type: 'batch:ready', agentId, siteId: h.site.id });
    } catch (e) {
      return;
    }
    if (!job || !job.template) return;

    state.batch = { index: job.index, total: job.total, mode: job.mode };
    state.settings = P.effectiveSettings(Object.assign({}, P.DEFAULT_SETTINGS, job.settings || {}), h.site);
    state.templates = P.templatesForSite(await Store.getTemplates(), h.site.id);
    state.templateId = job.template.id;
    buildUi();
    togglePanel(true);
    renderBatchBanner();
    log('جارٍ انتظار تحميل الحقول…');

    const report = (status, extra) =>
      chrome.runtime.sendMessage(Object.assign({ type: 'batch:result', agentId, agentName: agentInfo().name, status }, extra || {}));

    const fields = await waitForFields(state.settings.fieldWaitMs);
    if (!fields.length) return report('error', { message: 'لم يتم العثور على حقول العمولة في الصفحة' });
    state.fields = fields;
    const res = P.compareFields(fields, job.template);
    state.result = res;
    markRows(res.rows);
    render();
    const base = { summary: res.summary, diffs: diffList(res) };

    if (job.phase === 'verify') {
      // The page reloaded after saving: confirm the stored values now match.
      return report(res.summary.diff ? 'verify-failed' : 'saved', Object.assign(base, { message: res.summary.diff ? 'بعد الحفظ ما زالت هناك فروقات' : 'تم الحفظ والتحقق بعد إعادة التحميل' }));
    }
    if (job.mode === 'audit') return report(res.summary.diff || res.summary.missing ? 'different' : 'match', base);
    if (!res.summary.diff) return report('match', Object.assign(base, { message: 'مطابق — لا حاجة للتعديل' }));

    await backupBefore(res, job.template.name);
    const out = applyResult(res);
    const appliedSet = new Set(res.rows.filter((r) => r.status === 'diff' && P.nearlyEqual(P.parseNumber(r.field.el.value), r.target)));
    markRows(res.rows, appliedSet);
    renderTable(res, appliedSet);
    if (!out.applied) return report('error', Object.assign(base, { message: 'تعذرت تعبئة الحقول: ' + out.failed.join('، ') }));

    await chrome.runtime.sendMessage({ type: 'batch:phase', phase: 'verify' });
    await sleep(300);
    if (!(await clickSave())) {
      await chrome.runtime.sendMessage({ type: 'batch:phase', phase: 'apply' });
      return report('error', Object.assign(base, { message: 'تمت التعبئة لكن لم يتم العثور على زر الحفظ' }));
    }
    await sleep(state.settings.saveWaitMs);
    // Still here → the page did not reload (AJAX save). Check messages.
    const msgs = pageMessages();
    const after = P.compareFields(scanFields(), job.template);
    let status = 'saved';
    let message = 'تمت تعبئة ' + out.applied + ' حقل والضغط على حفظ';
    if (msgs.error) {
      status = 'error';
      message = 'رسالة خطأ من البوابة: ' + msgs.error;
    } else if (after.summary.diff) {
      status = 'verify-failed';
      message = 'ما زالت هناك فروقات بعد الحفظ';
    } else if (msgs.success) message += ' — ' + msgs.success;
    if (out.failed.length) message += ' — فشل: ' + out.failed.join('، ');
    report(status, Object.assign(base, { applied: out.applied, message }));
  }

  function diffList(res) {
    return res.rows
      .filter((r) => r.status !== 'same' && r.status !== 'no-rule')
      .map((r) => ({ key: (r.field.section ? r.field.section + P.SECTION_SEP : '') + displayName(r.field), current: isNaN(r.current) ? r.field.raw : r.current, target: r.target, status: r.status }))
      .concat(res.missing.map((m) => ({ key: m.key, current: null, target: m.value, status: 'missing' })));
  }

  /** Structure report the user can paste back to the developer. */
  function diagnose() {
    const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…[+' + (s.length - n) + ']' : s);
    const fields = scanFields();
    const inputs = candidateInputs().slice(0, 40).map((el) => ({
      tag: el.tagName.toLowerCase(),
      type: el.type,
      id: el.id,
      name: el.name,
      cls: el.className,
      value: el.value,
      label: clip(findLabel(el, soloContainer(el)), 120),
    }));
    const sampleHtml = fields.slice(0, 2).map((f) => {
      const c = soloContainer(f.el) || f.el.parentElement;
      const box = (c && c.parentElement) || c;
      return clip(box ? box.outerHTML.replace(/\s{2,}/g, ' ') : '', 3000);
    });
    const re = new RegExp(state.settings.saveButtonPattern || 'x', 'i');
    const buttons = Array.from(document.querySelectorAll('button, input[type=submit], input[type=button], a.btn'))
      .filter((b) => isVisible(b) && !(host && host.contains(b)))
      .map((b) => ({ text: clip(textOf(b) || b.value || '', 60), type: b.type || '', cls: b.className, matchesSave: re.test(textOf(b) || b.value || '') }))
      .slice(0, 40);
    const save = findSaveButton();
    return {
      version: chrome.runtime.getManifest().version,
      url: location.pathname,
      htmlLang: document.documentElement.lang,
      detectedFields: fields.length,
      sections: Array.from(new Set(fields.map((f) => f.section))).map((sec) => ({ title: sec, fields: fields.filter((f) => f.section === sec).length })),
      fields: fields
        .filter((f, i) => i < 10 || /fill|metals 1/i.test(f.fullKey) || i % 100 === 0)
        .slice(0, 30)
        .map((f) => ({ section: f.section, key: f.key, fullKey: f.fullKey, max: f.max, unit: f.unit, raw: f.raw, type: f.el.type, readOnly: f.readOnly })),
      inputs,
      buttons,
      saveButton: save ? textOf(save) || save.value : null,
      forms: document.forms.length,
      sampleHtml,
      // list pages (e.g. «قائمة IB»): what the agent collector found, and sample links/tables
      collector: typeof window.__pfxCollectorInfo === 'function' ? window.__pfxCollectorInfo() : null,
      links: fields.length
        ? undefined
        : Array.from(document.querySelectorAll('a[href]'))
            .filter((a) => isVisible(a))
            .slice(0, 60)
            .map((a) => ({ path: clip(a.getAttribute('href') || '', 120), text: clip(textOf(a), 50) })),
      tables: fields.length
        ? undefined
        : Array.from(document.querySelectorAll('table')).slice(0, 3).map((t) => ({
            headers: Array.from(t.querySelectorAll('thead th, thead td')).map((x) => clip(textOf(x), 40)),
            rows: t.querySelectorAll('tbody tr').length,
            firstRow: clip(textOf(t.querySelector('tbody tr')), 200),
          })),
    };
  }

  // ======================================================================
  // Boot / lifecycle
  // ======================================================================

  /** "heading" or "heading › label" when the label is not part of the heading (symbol groups). */
  function displayName(f) {
    if (!f.fullKey) return f.key;
    return P.normalizeKey(f.fullKey).endsWith(P.normalizeKey(f.key)) ? f.fullKey : f.fullKey + ' › ' + f.key;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function loadData() {
    state.sites = await Store.getSites();
    const h = here();
    state.settings = P.effectiveSettings(await Store.getSettings(), h && h.site);
    state.templates = P.templatesForSite(await Store.getTemplates(), h ? h.site.id : '');
    const ui = await Store.getUiState();
    state.autoSave = !!ui.autoSave;
    state.panelWasOpen = !!ui.panelOpen;
    const id = h && h.agentId;
    const mapped = id && ui.agentTemplates && ui.agentTemplates[agentMapKey(h.site.id, id)];
    const pick = [state.templateId, mapped, ui.lastTemplateId].find((x) => x && state.templates.some((t) => t.id === x));
    state.templateId = pick || '';
  }

  async function onPage() {
    state.sites = await Store.getSites();
    if (!here()) {
      if (host) host.style.display = 'none';
      return;
    }
    await loadData();
    buildUi();
    host.style.display = '';
    state.fields = scanFields();
    render();
    refreshUndo();
    if (state.panelWasOpen) {
      // reopen after a reload (e.g. after saving) and compare once fields are rendered
      togglePanel(true);
      waitForFields(state.settings.fieldWaitMs).then(() => runCompare());
    }
    batchStep();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'panel:toggle') {
      if (!here()) {
        sendResponse({ ok: false, reason: 'not-agent-page' });
        return;
      }
      buildUi();
      host.style.display = '';
      togglePanel(true);
      sendResponse({ ok: true });
    } else if (msg.type === 'page:info') {
      const f = scanFields();
      sendResponse({ agent: agentInfo(), fieldCount: f.length, sample: f.slice(0, 5).map((x) => ({ key: x.key, fullKey: x.fullKey, max: x.max, raw: x.raw })) });
    } else if (msg.type === 'page:fields') {
      sendResponse(scanFields().map((f) => ({ section: f.section, key: f.key, fullKey: f.fullKey, max: f.max, unit: f.unit, raw: f.raw })));
    } else if (msg.type === 'page:diagnose') {
      sendResponse(diagnose());
    } else if (msg.type === 'batch:update') {
      state.batch = msg.batch && msg.batch.running ? state.batch : null;
      renderBatchBanner();
    }
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.history) refreshUndo();
    if (changes.sites) {
      onPage();
      return;
    }
    if (changes.templates || changes.settings) {
      loadData().then(() => (state.result ? runCompare() : render()));
    }
  });

  // SPA navigation support
  setInterval(() => {
    if (location.href !== state.url) {
      state.url = location.href;
      state.result = null;
      clearMarks();
      onPage();
    }
  }, 1000);

  onPage();

  // exposed for debugging from DevTools console
  window.__pfx = { scanFields, runCompare, state };
})();
