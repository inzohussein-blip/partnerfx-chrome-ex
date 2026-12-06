(async () => {
  'use strict';
  const P = self.PFX;
  const Store = self.PFXStore;
  const $ = (s) => document.querySelector(s);

  const STATUS_TEXT = {
    match: 'مطابق',
    different: 'يوجد فروقات',
    saved: 'تم الحفظ',
    'verify-failed': 'فشل التحقق',
    error: 'خطأ',
    timeout: 'انتهت المهلة',
  };

  let templates = [];
  let selectedId = null;
  let sites = [];
  let selectedSiteId = null;
  const siteName = (id) => (sites.find((x) => x.id === id) || {}).name || '';

  function fillSiteSelect(sel, withAll) {
    const cur = sel.value;
    sel.innerHTML = '';
    if (withAll) sel.appendChild(new Option('كل الشركات', ''));
    sites.forEach((x) => sel.appendChild(new Option(x.name, x.id)));
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }

  function showTab(name) {
    document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
    if (name === 'batch') refreshTabs();
  }

  // ---------------- tabs ----------------
  document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

  const flash = (el, text, color) => {
    el.textContent = text;
    el.style.color = color || '#166534';
    clearTimeout(el._t);
    el._t = setTimeout(() => (el.textContent = ''), 4000);
  };

  // ---------------- templates ----------------
  async function loadTemplates() {
    templates = (await Store.getTemplates()).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
    renderList();
    renderBatchTemplates();
  }

  function renderList() {
    const ul = $('#tplList');
    ul.innerHTML = '';
    if (!templates.length) {
      ul.innerHTML = '<li style="color:#6b7280;cursor:default">لا توجد قوالب بعد</li>';
    }
    templates.forEach((t) => {
      const li = document.createElement('li');
      li.className = t.id === selectedId ? 'active' : '';
      const name = document.createElement('span');
      name.textContent = t.name;
      const n = document.createElement('small');
      n.textContent = (t.siteId ? siteName(t.siteId) + ' · ' : '') + (t.rules || []).length + ' قاعدة';
      li.append(name, n);
      li.addEventListener('click', () => select(t.id));
      ul.appendChild(li);
    });
    const tpl = templates.find((t) => t.id === selectedId);
    $('#editorEmpty').hidden = !!tpl || selectedId === 'new';
    $('#editorForm').hidden = !(tpl || selectedId === 'new');
    $('#tplDel').disabled = $('#tplDup').disabled = !tpl;
  }

  function select(id) {
    selectedId = id;
    const tpl = templates.find((t) => t.id === id);
    $('#tplName').value = tpl ? tpl.name : '';
    $('#tplSite').value = (tpl && tpl.siteId) || '';
    $('#tplRules').value = !tpl ? '' : tpl.text || (tpl.notes ? '# ' + tpl.notes + '\n' : '') + P.rulesToText(tpl.rules);
    $('#tplErrors').textContent = '';
    renderList();
    if (id === 'new') $('#tplName').focus();
  }

  $('#tplNew').addEventListener('click', () => select('new'));

  $('#tplPct').addEventListener('click', async () => {
    const raw = prompt('نسبة الوكيل من الحد الأقصى (max) لكل الحقول، مثال: 70', '70');
    if (raw === null) return;
    const pct = P.parseNumber(raw.replace(/[%٪]/g, ''));
    if (isNaN(pct) || pct < 0 || pct > 100) return alert('أدخل نسبة بين 0 و 100');
    const tpl = P.percentTemplate('رئيسي ' + pct + '%', pct);
    let name = tpl.name;
    for (let i = 2; templates.some((t) => t.name === name); i++) name = tpl.name + ' (' + i + ')';
    const saved = await Store.upsertTemplate(Object.assign(tpl, { name }));
    await loadTemplates();
    select(saved.id);
  });

  $('#tplSave').addEventListener('click', async () => {
    const name = $('#tplName').value.trim();
    const { rules, errors } = P.parseRulesText($('#tplRules').value);
    const errs = [];
    if (!name) errs.push('اكتب اسماً للقالب');
    if (templates.some((t) => t.id !== selectedId && t.name.trim().toLowerCase() === name.toLowerCase())) errs.push('يوجد قالب بنفس الاسم');
    if (!rules.length) errs.push('القالب لا يحتوي على قواعد');
    errs.push(...errors);
    $('#tplErrors').textContent = errs.join('\n');
    if (errs.length) return;
    const text = $('#tplRules').value;
    const notes = (text.match(/^#\s*(.+)$/m) || [])[1] || '';
    const siteId = $('#tplSite').value || undefined;
    const saved = await Store.upsertTemplate({ id: selectedId === 'new' ? undefined : selectedId, name, rules, notes, text, siteId });
    selectedId = saved.id;
    await loadTemplates();
    select(saved.id);
    flash($('#tplMsg'), 'تم الحفظ ✓ (' + rules.length + ' قاعدة)');
  });

  $('#tplDup').addEventListener('click', async () => {
    const tpl = templates.find((t) => t.id === selectedId);
    if (!tpl) return;
    const copy = await Store.upsertTemplate({ name: tpl.name + ' (نسخة)', rules: tpl.rules.slice() });
    await loadTemplates();
    select(copy.id);
  });

  $('#tplDel').addEventListener('click', async () => {
    const tpl = templates.find((t) => t.id === selectedId);
    if (!tpl || !confirm('حذف القالب «' + tpl.name + '»؟')) return;
    await Store.deleteTemplate(tpl.id);
    selectedId = null;
    await loadTemplates();
  });

  $('#tplExport').addEventListener('click', () => {
    const data = JSON.stringify({ app: 'partnerfx', version: 1, exportedAt: new Date().toISOString(), templates }, null, 2);
    download('partnerfx-templates-' + new Date().toISOString().slice(0, 10) + '.json', data, 'application/json');
  });

  $('#tplImport').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const list = Array.isArray(data) ? data : data.templates;
      if (!Array.isArray(list)) throw new Error('ملف غير صالح');
      const all = await Store.getTemplates();
      let added = 0;
      let updated = 0;
      for (const t of list) {
        if (!t || !t.name || !Array.isArray(t.rules)) continue;
        const rules = t.rules.filter((r) => r && r.key && r.value !== undefined).map((r) => ({ key: String(r.key), value: String(r.value) }));
        const existing = all.find((x) => x.name.trim().toLowerCase() === t.name.trim().toLowerCase());
        if (existing) {
          existing.rules = rules;
          existing.text = typeof t.text === 'string' ? t.text : undefined;
          existing.updatedAt = Date.now();
          updated++;
        } else {
          all.push({ id: Store.uid(), name: t.name, rules, text: typeof t.text === 'string' ? t.text : undefined, updatedAt: Date.now() });
          added++;
        }
      }
      await Store.saveTemplates(all);
      await loadTemplates();
      alert('تم الاستيراد: ' + added + ' جديد، ' + updated + ' محدّث');
    } catch (err) {
      alert('فشل الاستيراد: ' + err.message);
    }
  });

  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---------------- batch ----------------
  function renderBatchTemplates() {
    const sel = $('#batchTpl');
    const cur = sel.value;
    sel.innerHTML = '<option value="">— اختر —</option>';
    P.templatesForSite(templates, $('#batchSite').value).forEach((t) => sel.appendChild(new Option(t.name, t.id)));
    if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }

  $('#batchSite').addEventListener('change', () => {
    renderBatchTemplates();
    refreshTabs();
  });

  async function refreshTabs() {
    const sel = $('#batchTab');
    const site = sites.find((x) => x.id === $('#batchSite').value);
    const origin = site && P.originForSite(site);
    let tabs = [];
    try {
      tabs = origin ? await chrome.tabs.query({ url: origin }) : [];
    } catch (e) {
      tabs = [];
    }
    sel.innerHTML = '';
    tabs.forEach((t) => sel.appendChild(new Option('تبويب البوابة: ' + (t.title || t.url).slice(0, 50), String(t.id))));
    sel.appendChild(new Option('فتح تبويب جديد', ''));
  }

  $('#batchStart').addEventListener('click', async () => {
    const { jobs, errors } = P.parseBatchList($('#batchList').value);
    const errs = errors.slice();
    if (!jobs.length) errs.push('أدخل رقم وكيل واحد على الأقل');
    const defaultTemplateId = $('#batchTpl').value;
    if (jobs.some((j) => !j.templateName) && !defaultTemplateId) errs.push('اختر القالب الافتراضي');
    const mode = $('#batchMode').value;
    $('#batchErrors').textContent = errs.join('\n');
    if (errs.length) return;
    if (mode === 'fill' && !confirm('سيتم تعديل وحفظ عمولات ' + jobs.length + ' وكيل. متابعة؟')) return;

    const tabId = Number($('#batchTab').value) || null;
    let refUrl = null;
    if (tabId) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab) refUrl = tab.url; // keep the same language / host
      if (tab) chrome.tabs.update(tabId, { active: true });
    }
    const siteId = $('#batchSite').value;
    const res = await chrome.runtime.sendMessage({ type: 'batch:start', jobs, defaultTemplateId, mode, tabId, refUrl, siteId });
    if (!res || !res.ok) {
      $('#batchErrors').textContent = ((res && res.errors) || ['تعذر البدء']).join('\n');
      return;
    }
    renderProgress();
  });

  $('#batchLoadSaved').addEventListener('click', async () => {
    const siteId = $('#batchSite').value;
    const map = (await Store.getUiState()).agentTemplates || {};
    const lines = [];
    Object.entries(map).forEach(([key, tplId]) => {
      const m = /^(?:(.+):)?(\d+)$/.exec(key);
      if (!m || (m[1] || 'oneroyal') !== siteId) return;
      const t = templates.find((x) => x.id === tplId);
      if (t) lines.push(m[2] + ', ' + t.name);
    });
    if (!lines.length) return ($('#batchErrors').textContent = 'لا يوجد وكلاء محفوظون لهذه الشركة بعد — يُحفظ الوكيل وقالبه عند التعبئة من لوحة الصفحة.');
    $('#batchErrors').textContent = '';
    $('#batchList').value = lines.join('\n');
  });

  $('#batchStop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'batch:stop' }));

  async function renderProgress() {
    const b = await Store.getBatch();
    const el = $('#batchProgress');
    if (!b) {
      el.textContent = '';
      return;
    }
    if (b.running) el.textContent = 'قيد التشغيل: ' + (b.index + 1) + ' / ' + b.jobs.length + ' — الوكيل ' + b.jobs[b.index].agentId;
    else el.textContent = (b.phase === 'stopped' ? 'تم الإيقاف' : 'انتهى') + ' — ' + b.results.length + ' / ' + b.jobs.length + ' (انظر تبويب النتائج)';
    $('#batchStart').disabled = !!b.running;
    $('#batchStop').disabled = !b.running;
  }

  // ---------------- results ----------------
  async function renderResults() {
    const b = await Store.getBatch();
    const tb = $('#resTable tbody');
    tb.innerHTML = '';
    if (!b || !b.results.length) {
      $('#resSummary').textContent = 'لا توجد نتائج بعد.';
      return;
    }
    const counts = {};
    b.results.forEach((r) => (counts[r.status] = (counts[r.status] || 0) + 1));
    $('#resSummary').textContent =
      'الوضع: ' + (b.mode === 'audit' ? 'مقارنة فقط' : 'تعبئة + حفظ') + ' — ' +
      Object.keys(counts).map((k) => (STATUS_TEXT[k] || k) + ': ' + counts[k]).join('، ') +
      (b.running ? ' — (قيد التشغيل)' : '');
    b.results.forEach((r, i) => {
      const tr = document.createElement('tr');
      const td = (v) => {
        const d = document.createElement('td');
        if (v instanceof Node) d.appendChild(v);
        else d.textContent = v;
        tr.appendChild(d);
        return d;
      };
      td(String(i + 1));
      td(r.agentId + (r.agentName ? ' — ' + r.agentName : ''));
      td(r.templateName || '');
      const st = document.createElement('span');
      st.className = 'st ' + r.status;
      st.textContent = STATUS_TEXT[r.status] || r.status;
      td(st);
      const det = document.createElement('div');
      if (r.message) det.append(r.message);
      if (r.diffs && r.diffs.length) {
        const d = document.createElement('details');
        const s = document.createElement('summary');
        s.textContent = r.diffs.length + ' فرق';
        const ul = document.createElement('ul');
        r.diffs.forEach((x) => {
          const li = document.createElement('li');
          li.textContent = x.key + ': ' + (x.current === null ? '—' : x.current) + ' → ' + (x.target === null ? '—' : x.target) + ' [' + x.status + ']';
          ul.appendChild(li);
        });
        d.append(s, ul);
        det.appendChild(d);
      }
      td(det);
      tb.appendChild(tr);
    });
  }

  $('#resCsv').addEventListener('click', async () => {
    const b = await Store.getBatch();
    if (!b || !b.results.length) return;
    const esc = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const lines = [['agent_id', 'agent_name', 'template', 'status', 'message', 'field', 'current', 'target', 'field_status'].map(esc).join(',')];
    b.results.forEach((r) => {
      const base = [r.agentId, r.agentName, r.templateName, STATUS_TEXT[r.status] || r.status, r.message];
      if (r.diffs && r.diffs.length) r.diffs.forEach((d) => lines.push(base.concat([d.key, d.current, d.target, d.status]).map(esc).join(',')));
      else lines.push(base.concat(['', '', '', '']).map(esc).join(','));
    });
    download('partnerfx-results-' + new Date().toISOString().slice(0, 16).replace(':', '') + '.csv', '﻿' + lines.join('\r\n'), 'text/csv');
  });

  $('#resClear').addEventListener('click', async () => {
    const b = await Store.getBatch();
    if (b && b.running) return alert('أوقف التشغيل أولاً');
    await chrome.storage.local.remove('batch');
    renderResults();
    renderProgress();
  });

  // ---------------- settings ----------------
  const SET_FIELDS = {
    setSavePattern: 'saveButtonPattern',
    setSaveSelector: 'saveButtonSelector',
    setSep: 'decimalSeparator',
    setSaveWait: 'saveWaitMs',
    setFieldWait: 'fieldWaitMs',
    setNavDelay: 'navDelayMs',
  };

  async function loadSettings() {
    const s = await Store.getSettings();
    Object.entries(SET_FIELDS).forEach(([id, k]) => ($('#' + id).value = s[k]));
  }

  $('#setSave').addEventListener('click', async () => {
    const s = {};
    Object.entries(SET_FIELDS).forEach(([id, k]) => {
      const el = $('#' + id);
      s[k] = el.type === 'number' ? Number(el.value) || P.DEFAULT_SETTINGS[k] : el.value.trim();
    });
    try {
      new RegExp(s.saveButtonPattern, 'i');
    } catch (e) {
      return flash($('#setMsg'), 'نص زر الحفظ ليس تعبيراً نمطياً صالحاً', '#991b1b');
    }
    await Store.saveSettings(s);
    flash($('#setMsg'), 'تم الحفظ ✓');
  });

  $('#setReset').addEventListener('click', async () => {
    await Store.saveSettings({});
    await loadSettings();
    flash($('#setMsg'), 'تمت الاستعادة');
  });

  // ---------------- backups ----------------
  async function renderHistory() {
    const tb = $('#histTable tbody');
    tb.innerHTML = '';
    const hist = await Store.getHistory();
    if (!hist.length) {
      tb.innerHTML = '<tr><td colspan="6" style="color:#6b7280">لا توجد نسخ احتياطية بعد.</td></tr>';
      return;
    }
    hist.forEach((h) => {
      const tr = document.createElement('tr');
      [new Date(h.at).toLocaleString('ar'), h.siteName || siteName(h.siteId), h.agentId + (h.agentName ? ' — ' + h.agentName : ''), h.templateName || '', String(h.rules.length)].forEach((v) => {
        const td = document.createElement('td');
        td.textContent = v;
        tr.appendChild(td);
      });
      const td = document.createElement('td');
      const asTpl = document.createElement('button');
      asTpl.textContent = 'حفظ كقالب';
      asTpl.addEventListener('click', async () => {
        const name = 'استعادة ' + h.agentId + ' — ' + new Date(h.at).toLocaleDateString('ar');
        const t = await Store.upsertTemplate({ name, rules: h.rules, siteId: h.siteId || undefined, notes: 'القيم السابقة للوكيل ' + h.agentId + ' قبل تطبيق ' + (h.templateName || 'قالب') });
        await loadTemplates();
        showTab('templates');
        select(t.id);
      });
      const del = document.createElement('button');
      del.textContent = 'حذف';
      del.className = 'danger';
      del.addEventListener('click', () => Store.deleteHistory(h.id));
      td.append(asTpl, ' ', del);
      tr.appendChild(td);
      tb.appendChild(tr);
    });
  }

  // ---------------- companies ----------------
  async function loadSites() {
    sites = await Store.getSites();
    fillSiteSelect($('#tplSite'), true);
    fillSiteSelect($('#batchSite'), false);
    renderBatchTemplates();
    renderSiteList();
  }

  function renderSiteList() {
    const ul = $('#siteList');
    ul.innerHTML = '';
    sites.forEach((x) => {
      const li = document.createElement('li');
      li.className = x.id === selectedSiteId ? 'active' : '';
      const n = document.createElement('span');
      n.textContent = x.name;
      const sm = document.createElement('small');
      sm.textContent = x.builtin ? 'مدمجة' : '';
      li.append(n, sm);
      li.addEventListener('click', () => selectSite(x.id));
      ul.appendChild(li);
    });
  }

  const SITE_FIELDS = { siteName: 'name', sitePattern: 'pattern', siteBatchUrl: 'batchUrl', siteSavePattern: 'saveButtonPattern', siteSaveSelector: 'saveButtonSelector', siteFieldSelector: 'fieldSelector' };

  function selectSite(id, preset) {
    selectedSiteId = id;
    const x = sites.find((y) => y.id === id) || preset || {};
    Object.entries(SITE_FIELDS).forEach(([el, k]) => ($('#' + el).value = x[k] || ''));
    $('#siteDel').disabled = !sites.find((y) => y.id === id) || !!x.builtin;
    $('#sitePattern').disabled = !!x.builtin;
    $('#siteErrors').textContent = '';
    renderSiteList();
  }

  $('#siteNew').addEventListener('click', () => selectSite('new'));

  $('#siteSuggest').addEventListener('click', () => {
    const sug = P.suggestSitePattern($('#siteSample').value.trim());
    if (!sug) return ($('#siteErrors').textContent = 'لم أجد رقم وكيل في الرابط. الصق رابط صفحة عمولات وكيل محدد.');
    if (selectedSiteId !== 'new' && !(sites.find((y) => y.id === selectedSiteId) || {}).builtin) {
      // editing a custom company: keep its name
      sug.name = $('#siteName').value || sug.name;
    } else selectedSiteId = 'new';
    selectSite(selectedSiteId, sug);
    if (!$('#siteName').value) $('#siteName').value = sug.name;
    $('#sitePattern').value = sug.pattern;
    $('#siteBatchUrl').value = sug.batchUrl;
    $('#siteErrors').textContent = 'رقم الوكيل في الرابط: ' + sug.sampleId + ' — تحقق من النمط ثم احفظ.';
  });

  // must stay synchronous up to permissions.request (needs the click gesture)
  $('#siteSave').addEventListener('click', () => {
    const x = {};
    Object.entries(SITE_FIELDS).forEach(([el, k]) => (x[k] = $('#' + el).value.trim()));
    const existing = sites.find((y) => y.id === selectedSiteId);
    if (existing && existing.builtin) x.pattern = existing.pattern;
    const errs = P.validateSite(x);
    try {
      if (x.saveButtonPattern) new RegExp(x.saveButtonPattern, 'i');
      if (x.saveButtonSelector) document.querySelector(x.saveButtonSelector);
      if (x.fieldSelector) document.querySelector(x.fieldSelector);
    } catch (e) {
      errs.push('تعبير نمطي أو محدد CSS غير صالح');
    }
    $('#siteErrors').textContent = errs.join('\n');
    if (errs.length) return;
    const origin = P.originForSite(x);
    const needPerm = !/oneroyal\.com/.test(origin);
    const perm = needPerm ? chrome.permissions.request({ origins: [origin] }) : Promise.resolve(true);
    perm.then(async (granted) => {
      const site = Object.assign({}, existing || {}, x, { id: existing ? existing.id : Store.uid() });
      const own = (await chrome.storage.local.get('sites')).sites || [];
      const list = own.filter((y) => y.id !== site.id).concat([site]);
      await Store.saveSites(list);
      await loadSites();
      selectSite(site.id);
      flash($('#siteMsg'), granted ? 'تم الحفظ ✓ — أعد تحميل صفحة البوابة' : 'تم الحفظ، لكن لم يُمنح إذن الوصول للموقع — لن تعمل الإضافة هناك', granted ? '#166534' : '#991b1b');
    });
  });

  $('#siteDel').addEventListener('click', async () => {
    const x = sites.find((y) => y.id === selectedSiteId);
    if (!x || x.builtin || !confirm('حذف الشركة «' + x.name + '»؟ (القوالب لا تُحذف)')) return;
    const own = (await chrome.storage.local.get('sites')).sites || [];
    await Store.saveSites(own.filter((y) => y.id !== x.id));
    const o = P.originForSite(x);
    if (o && !sites.some((y) => y.id !== x.id && P.originForSite(y) === o)) chrome.permissions.remove({ origins: [o] }).catch(() => {});
    selectedSiteId = null;
    await loadSites();
    selectSite(sites[0].id);
  });

  // ---------------- live updates ----------------
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.templates) loadTemplates();
    if (changes.history) renderHistory();
    if (changes.sites) loadSites();
    if (changes.batch) {
      renderProgress();
      renderResults();
    }
  });

  await loadSites();
  await loadTemplates();
  await loadSettings();
  await refreshTabs();
  renderProgress();
  renderResults();
  renderHistory();
  selectSite(sites[0].id);
  if (templates.length) select(templates[0].id);

  // deep link from the popup: manager.html#sites?add=<url>
  const hm = /^#(\w+)(?:\?add=(.*))?$/.exec(location.hash);
  if (hm) {
    showTab(hm[1]);
    if (hm[2]) {
      $('#siteSample').value = decodeURIComponent(hm[2]);
      $('#siteSuggest').click();
    }
  }
})();
