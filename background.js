/*
 * PartnerFX background service worker — drives batch runs:
 * navigates one tab through a list of agents; the content script on each
 * page compares / fills / saves and reports back here.
 */
importScripts('lib/core.js', 'lib/store.js');

const P = self.PFX;
const Store = self.PFXStore;
const WATCHDOG = 'pfx-batch-watchdog';
const JOB_TIMEOUT_MS = 90 * 1000;

async function getBatch() {
  return (await chrome.storage.local.get('batch')).batch || null;
}
async function setBatch(batch) {
  await chrome.storage.local.set({ batch });
  // let the running page update its banner
  if (batch && batch.tabId) chrome.tabs.sendMessage(batch.tabId, { type: 'batch:update', batch }).catch(() => {});
}

async function navigateToCurrent(batch) {
  const job = batch.jobs[batch.index];
  const url = P.siteAgentUrl(batch.site, job.agentId, batch.refUrl);
  batch.phase = 'apply';
  batch.jobStartedAt = Date.now();
  await setBatch(batch);
  chrome.alarms.create(WATCHDOG, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
  await chrome.tabs.update(batch.tabId, { url });
}

/** Keep the last runs so the Results tab can show earlier ones. */
const RUNS_MAX = 30;
async function archiveRun(batch) {
  const { runs = [] } = await chrome.storage.local.get('runs');
  runs.unshift({
    id: Store.uid(),
    at: batch.startedAt,
    finishedAt: batch.finishedAt,
    mode: batch.mode,
    scheduled: !!batch.scheduled,
    siteId: batch.site.id,
    siteName: batch.site.name,
    stopped: batch.phase === 'stopped',
    total: batch.jobs.length,
    results: batch.results,
  });
  await chrome.storage.local.set({ runs: runs.slice(0, RUNS_MAX) });
}

/** End of a batch (finished, stopped or tab closed). */
async function finishBatch(batch, phase) {
  batch.running = false;
  batch.finishedAt = Date.now();
  batch.phase = phase;
  await setBatch(batch);
  chrome.alarms.clear(WATCHDOG);
  await archiveRun(batch);
  if (batch.scheduled) return scheduledNext(batch);
  chrome.action.setBadgeText({ text: phase === 'done' ? '✓' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
}

async function advance(batch) {
  batch.index++;
  if (batch.index >= batch.jobs.length) return finishBatch(batch, 'done');
  chrome.action.setBadgeText({ text: String(batch.jobs.length - batch.index) });
  chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
  await setBatch(batch);
  const settings = await Store.getSettings();
  setTimeout(async () => {
    const b = await getBatch();
    if (b && b.running && b.index === batch.index) navigateToCurrent(b);
  }, settings.navDelayMs || 1500);
}

async function recordResult(batch, result) {
  const job = batch.jobs[batch.index];
  // after a successful fill, remember the agent's template (for "saved agents" and the daily audit)
  if (batch.mode === 'fill' && (result.status === 'saved' || result.status === 'match')) {
    const ui = await Store.getUiState();
    const map = Object.assign({}, ui.agentTemplates || {});
    map[P.agentMapKey(batch.site.id, job.agentId)] = job.templateId;
    await Store.setUiState({ agentTemplates: map });
  }
  batch.results.push(
    Object.assign(
      {
        agentId: job.agentId,
        templateName: job.templateName,
        at: Date.now(),
      },
      result
    )
  );
  await advance(batch);
}

async function startBatch(msg) {
  const site = (await Store.getSites()).find((x) => x.id === (msg.siteId || 'oneroyal'));
  if (!site) return { ok: false, errors: ['الشركة غير موجودة'] };
  const templates = P.templatesForSite(await Store.getTemplates(), site.id);
  const jobs = [];
  const errors = [];
  for (const j of msg.jobs) {
    const tpl = j.templateId
      ? templates.find((t) => t.id === j.templateId)
      : j.templateName
      ? templates.find((t) => t.name.trim().toLowerCase() === j.templateName.trim().toLowerCase())
      : templates.find((t) => t.id === msg.defaultTemplateId);
    if (!tpl) {
      errors.push('الوكيل ' + j.agentId + ': القالب «' + (j.templateName || '؟') + '» غير موجود لهذه الشركة');
      continue;
    }
    jobs.push({ agentId: j.agentId, templateId: tpl.id, templateName: tpl.name });
  }
  if (errors.length) return { ok: false, errors };
  if (!jobs.length) return { ok: false, errors: ['القائمة فارغة'] };
  if (!P.siteAgentUrl(site, '1', msg.refUrl)) return { ok: false, errors: ['حدد «رابط التشغيل الجماعي» لهذه الشركة في تبويب الشركات'] };

  let tabId = msg.tabId;
  if (!tabId) {
    const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
    tabId = tab.id;
  }
  const prev = await getBatch();
  if (prev && prev.running) return { ok: false, errors: ['يوجد تشغيل جماعي قيد العمل — أوقفه أولاً'] };
  const batch = {
    running: true,
    mode: msg.mode === 'audit' ? 'audit' : 'fill',
    tabId,
    site,
    refUrl: msg.refUrl && P.matchSite(msg.refUrl, [site]) ? msg.refUrl : null,
    jobs,
    index: 0,
    phase: 'apply',
    results: [],
    startedAt: Date.now(),
    scheduled: !!msg.scheduled,
  };
  chrome.action.setBadgeText({ text: String(jobs.length) });
  chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
  await navigateToCurrent(batch);
  return { ok: true, total: jobs.length };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case 'open:manager':
        if (msg.hash) chrome.tabs.create({ url: chrome.runtime.getURL('manager/manager.html') + msg.hash });
        else chrome.runtime.openOptionsPage();
        return { ok: true };

      case 'schedule:run':
        return runScheduledAudit(true);

      case 'schedule:update':
        await scheduleDaily();
        return { ok: true };

      case 'sheet:sync':
        return syncSheet();

      case 'batch:start':
        return startBatch(msg);

      case 'batch:stop': {
        const b = await getBatch();
        if (b && b.running) await finishBatch(b, 'stopped');
        chrome.alarms.clear(WATCHDOG);
        chrome.action.setBadgeText({ text: '' });
        return { ok: true };
      }

      case 'batch:ready': {
        const b = await getBatch();
        if (!b || !b.running || !sender.tab || sender.tab.id !== b.tabId) return null;
        const job = b.jobs[b.index];
        if (!job || job.agentId !== msg.agentId || (msg.siteId && msg.siteId !== b.site.id)) return null;
        const template = (await Store.getTemplates()).find((t) => t.id === job.templateId);
        if (!template) {
          await recordResult(b, { status: 'error', message: 'القالب حُذف أثناء التشغيل' });
          return null;
        }
        return {
          index: b.index,
          total: b.jobs.length,
          mode: b.mode,
          phase: b.phase,
          template,
          settings: await Store.getSettings(),
        };
      }

      case 'batch:phase': {
        const b = await getBatch();
        if (b && b.running && sender.tab && sender.tab.id === b.tabId) {
          b.phase = msg.phase;
          b.jobStartedAt = Date.now();
          await setBatch(b);
        }
        return { ok: true };
      }

      case 'batch:result': {
        const b = await getBatch();
        if (!b || !b.running || !sender.tab || sender.tab.id !== b.tabId) return { ok: false };
        const job = b.jobs[b.index];
        if (!job || job.agentId !== msg.agentId) return { ok: false };
        await recordResult(b, {
          agentName: msg.agentName || '',
          status: msg.status,
          message: msg.message || '',
          summary: msg.summary || null,
          diffs: msg.diffs || [],
          applied: msg.applied || 0,
        });
        return { ok: true };
      }
    }
    return null;
  })().then(sendResponse);
  return true; // async response
});

// First install: add the ready-made 70% / 80% templates.
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason !== 'install') return;
  const existing = await Store.getTemplates();
  if (existing.length) return;
  for (const t of P.DEFAULT_TEMPLATES) await Store.upsertTemplate(t);
});

// A job that never reports (page error, login expired…) is skipped.
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== WATCHDOG) return;
  const b = await getBatch();
  if (!b || !b.running) {
    chrome.alarms.clear(WATCHDOG);
    return;
  }
  if (Date.now() - (b.jobStartedAt || 0) > JOB_TIMEOUT_MS) {
    await recordResult(b, {
      status: 'timeout',
      message: b.phase === 'verify' ? 'تم الضغط على حفظ لكن لم يتم التحقق (انتهت المهلة)' : 'انتهت المهلة — لم تُحمّل الصفحة أو لم تُكتشف الحقول',
    });
  }
});

// If the user closes the batch tab, stop the batch.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const b = await getBatch();
  if (b && b.running && b.tabId === tabId) {
    b.closedTab = true;
    await finishBatch(b, 'stopped');
    chrome.action.setBadgeText({ text: '' });
  }
});

// ---------------------------------------------------------------------------
// Other companies: the content script is registered at runtime for the
// domains of the company profiles the user added and granted access to.
// ---------------------------------------------------------------------------
const DYN_ID = 'pfx-companies';

async function syncCompanyScripts() {
  const sites = await Store.getSites();
  const origins = [];
  for (const site of sites) {
    const o = P.originForSite(site);
    if (!o || /oneroyal\.com/.test(o) || origins.includes(o)) continue;
    if (await chrome.permissions.contains({ origins: [o] })) origins.push(o);
  }
  try {
    await chrome.scripting.unregisterContentScripts({ ids: [DYN_ID] });
  } catch (e) {
    /* not registered yet */
  }
  if (!origins.length) return;
  await chrome.scripting.registerContentScripts([
    {
      id: DYN_ID,
      matches: origins,
      js: ['lib/core.js', 'lib/store.js', 'content/content.js', 'content/collector.js'],
      runAt: 'document_idle',
      persistAcrossSessions: true,
    },
  ]);
}

chrome.runtime.onInstalled.addListener(() => {
  syncCompanyScripts();
  scheduleDaily();
});
chrome.runtime.onStartup.addListener(() => {
  syncCompanyScripts();
  scheduleDaily();
});
chrome.permissions.onAdded.addListener(() => syncCompanyScripts());
chrome.permissions.onRemoved.addListener(() => syncCompanyScripts());
chrome.storage.onChanged.addListener((changes) => {
  if (changes.sites) syncCompanyScripts();
});

// ---------------------------------------------------------------------------
// Daily audit: every day at the chosen hour, compare all saved agents
// (agent → template, remembered on every fill) with their template, in a
// separate unfocused window. Nothing is modified. A notification reports
// agents whose commission no longer matches.
// ---------------------------------------------------------------------------
const DAILY = 'pfx-daily';
const SHEET = 'pfx-sheet';

async function scheduleDaily() {
  const st = await Store.getSettings();
  await chrome.alarms.clear(DAILY);
  if (st.scheduleEnabled) chrome.alarms.create(DAILY, { when: P.nextDailyRun(Date.now(), Number(st.scheduleHour) || 0) });
  await chrome.alarms.clear(SHEET);
  if (st.sheetUrl && st.sheetAutoSync) chrome.alarms.create(SHEET, { delayInMinutes: 1, periodInMinutes: 60 });
}

/** Saved agents grouped by company: {siteId: [{agentId, templateId}]} */
async function savedAgentsBySite() {
  const ui = await Store.getUiState();
  const templates = await Store.getTemplates();
  const out = {};
  Object.entries(ui.agentTemplates || {}).forEach(([key, templateId]) => {
    const k = P.parseAgentMapKey(key);
    if (!k || !templates.some((t) => t.id === templateId)) return;
    (out[k.siteId] = out[k.siteId] || []).push({ agentId: k.agentId, templateId });
  });
  return out;
}

async function runScheduledAudit(manual) {
  const cur = await getBatch();
  if (cur && cur.running) {
    if (!manual) chrome.alarms.create(DAILY + '-retry', { delayInMinutes: 15 });
    return { ok: false, errors: ['يوجد تشغيل جماعي قيد العمل'] };
  }
  const groups = await savedAgentsBySite();
  const queue = Object.keys(groups).map((siteId) => ({ siteId, jobs: groups[siteId] }));
  if (!queue.length) return { ok: false, errors: ['لا يوجد وكلاء محفوظون بعد — عبّئ قالباً لوكيل مرة واحدة ليُحفظ'] };
  const win = await chrome.windows.create({ url: 'about:blank', focused: false, width: 1100, height: 800 });
  const tabId = win.tabs[0].id;
  const sched = { windowId: win.id, tabId, queue: queue.slice(1), startedAt: Date.now(), runIds: [] };
  await chrome.storage.local.set({ schedRun: sched });
  const r = await startBatch({ jobs: queue[0].jobs, siteId: queue[0].siteId, mode: 'audit', tabId, scheduled: true });
  if (!r.ok) {
    await chrome.storage.local.remove('schedRun');
    chrome.windows.remove(win.id).catch(() => {});
  }
  return r;
}

/** Called when one scheduled batch ends: start the next company or report. */
async function scheduledNext(batch) {
  const { schedRun } = await chrome.storage.local.get('schedRun');
  if (!schedRun) return;
  schedRun.results = (schedRun.results || []).concat(batch.results.map((r) => Object.assign({ siteName: batch.site.name }, r)));
  if (batch.phase !== 'stopped' && schedRun.queue.length) {
    const next = schedRun.queue.shift();
    await chrome.storage.local.set({ schedRun });
    const r = await startBatch({ jobs: next.jobs, siteId: next.siteId, mode: 'audit', tabId: schedRun.tabId, scheduled: true });
    if (r.ok) return;
  }
  await chrome.storage.local.remove('schedRun');
  if (!batch.closedTab) chrome.windows.remove(schedRun.windowId).catch(() => {});
  const res = schedRun.results;
  const diff = res.filter((r) => r.status === 'different');
  const bad = res.filter((r) => r.status === 'error' || r.status === 'timeout');
  const st = await Store.getSettings();
  chrome.action.setBadgeText({ text: diff.length + bad.length ? String(diff.length + bad.length) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  if (!diff.length && !bad.length && !st.scheduleNotifyAlways) return;
  let message = 'تم فحص ' + res.length + ' وكيل. ';
  if (diff.length) message += diff.length + ' وكيل عمولته مختلفة عن قالبه: ' + diff.slice(0, 5).map((r) => r.agentId).join('، ') + (diff.length > 5 ? '…' : '') + '. ';
  if (bad.length) message += bad.length + ' تعذر فحصه (تأكد أنك مسجّل الدخول في البوابة).';
  if (!diff.length && !bad.length) message += 'كل العمولات مطابقة ✓';
  chrome.notifications.create('pfx-audit-' + Date.now(), {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: 'PartnerFX — الفحص اليومي',
    message,
    priority: diff.length || bad.length ? 2 : 0,
  });
}

chrome.notifications.onClicked.addListener((id) => {
  if (!id.startsWith('pfx-')) return;
  chrome.tabs.create({ url: chrome.runtime.getURL('manager/manager.html') + '#results' });
  chrome.notifications.clear(id);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === DAILY || alarm.name === DAILY + '-retry') {
    if (alarm.name === DAILY) scheduleDaily(); // next day
    runScheduledAudit(false);
  } else if (alarm.name === SHEET) {
    syncSheet();
  }
});

chrome.storage.onChanged.addListener((changes) => {
  if (!changes.settings) return;
  const a = changes.settings.oldValue || {};
  const b = changes.settings.newValue || {};
  if (['scheduleEnabled', 'scheduleHour', 'sheetUrl', 'sheetAutoSync'].some((k) => a[k] !== b[k])) scheduleDaily();
});

// ---------------------------------------------------------------------------
// Google Sheets: templates are read from a sheet (CSV export). The sheet is
// the source of truth for the templates it contains; local templates with
// other names are untouched.
// ---------------------------------------------------------------------------
async function syncSheet() {
  const st = await Store.getSettings();
  const status = async (ok, message, extra) => {
    const s = Object.assign({ at: Date.now(), ok, message }, extra || {});
    await chrome.storage.local.set({ sheetStatus: s });
    return Object.assign({ ok }, s);
  };
  const url = P.sheetCsvUrl(st.sheetUrl);
  if (!url) return status(false, 'رابط الجدول غير صالح');
  let text;
  try {
    const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
    text = await res.text();
    const type = res.headers.get('content-type') || '';
    if (!res.ok || /text\/html/.test(type) || /^\s*<!doctype html|^\s*<html/i.test(text)) {
      return status(false, 'تعذر قراءة الجدول (' + res.status + '). تأكد من مشاركته مع حسابك في هذا المتصفح أو من نشره كـ CSV.');
    }
  } catch (e) {
    return status(false, 'تعذر الاتصال بالجدول: ' + e.message + ' — هل وافقت على إذن الوصول لـ Google Sheets؟');
  }
  const parsed = P.templatesFromSheet(P.parseCsv(text));
  if (!parsed.templates.length) return status(false, parsed.errors[0] || 'لا توجد قوالب في الجدول');
  const sites = await Store.getSites();
  const all = await Store.getTemplates();
  const errors = parsed.errors.slice();
  let added = 0;
  let updated = 0;
  const seen = new Set();
  for (const t of parsed.templates) {
    let siteId;
    if (t.siteName) {
      const site = sites.find((x) => x.name.trim().toLowerCase() === t.siteName.toLowerCase() || x.id === t.siteName);
      if (!site) {
        errors.push('القالب «' + t.name + '»: الشركة «' + t.siteName + '» غير موجودة');
        continue;
      }
      siteId = site.id;
    }
    const existing = all.find((x) => x.name.trim().toLowerCase() === t.name.toLowerCase());
    const data = { name: t.name, rules: t.rules, siteId, source: 'sheet', text: undefined, notes: 'من Google Sheets', updatedAt: Date.now() };
    if (existing) {
      if (JSON.stringify(existing.rules) !== JSON.stringify(t.rules) || existing.source !== 'sheet' || existing.siteId !== siteId) updated++;
      Object.assign(existing, data);
      seen.add(existing.id);
    } else {
      const n = Object.assign({ id: Store.uid() }, data);
      all.push(n);
      seen.add(n.id);
      added++;
    }
  }
  // templates that came from the sheet earlier but were removed from it
  const kept = all.filter((x) => x.source !== 'sheet' || seen.has(x.id));
  const removed = all.length - kept.length;
  await Store.saveTemplates(kept);
  return status(true, 'تمت المزامنة: ' + parsed.templates.length + ' قالب — جديد ' + added + '، محدّث ' + updated + '، محذوف ' + removed + (errors.length ? ' — تنبيهات: ' + errors.length : ''), { errors: errors.slice(0, 20) });
}
