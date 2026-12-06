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
  const url = P.agentUrl(batch.baseUrl, job.agentId);
  batch.phase = 'apply';
  batch.jobStartedAt = Date.now();
  await setBatch(batch);
  chrome.alarms.create(WATCHDOG, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
  await chrome.tabs.update(batch.tabId, { url });
}

async function advance(batch) {
  batch.index++;
  if (batch.index >= batch.jobs.length) {
    batch.running = false;
    batch.finishedAt = Date.now();
    batch.phase = 'done';
    await setBatch(batch);
    chrome.alarms.clear(WATCHDOG);
    chrome.action.setBadgeText({ text: '✓' });
    chrome.action.setBadgeBackgroundColor({ color: '#16a34a' });
    return;
  }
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
  const templates = await Store.getTemplates();
  const settings = await Store.getSettings();
  const jobs = [];
  const errors = [];
  for (const j of msg.jobs) {
    const tpl = j.templateName
      ? templates.find((t) => t.name.trim().toLowerCase() === j.templateName.trim().toLowerCase())
      : templates.find((t) => t.id === msg.defaultTemplateId);
    if (!tpl) {
      errors.push('الوكيل ' + j.agentId + ': القالب «' + (j.templateName || '؟') + '» غير موجود');
      continue;
    }
    jobs.push({ agentId: j.agentId, templateId: tpl.id, templateName: tpl.name });
  }
  if (errors.length) return { ok: false, errors };
  if (!jobs.length) return { ok: false, errors: ['القائمة فارغة'] };

  let tabId = msg.tabId;
  if (!tabId) {
    const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
    tabId = tab.id;
  }
  const batch = {
    running: true,
    mode: msg.mode === 'audit' ? 'audit' : 'fill',
    tabId,
    baseUrl: msg.baseUrl || settings.baseUrl,
    jobs,
    index: 0,
    phase: 'apply',
    results: [],
    startedAt: Date.now(),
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
        chrome.runtime.openOptionsPage();
        return { ok: true };

      case 'batch:start':
        return startBatch(msg);

      case 'batch:stop': {
        const b = await getBatch();
        if (b && b.running) {
          b.running = false;
          b.phase = 'stopped';
          b.finishedAt = Date.now();
          await setBatch(b);
        }
        chrome.alarms.clear(WATCHDOG);
        chrome.action.setBadgeText({ text: '' });
        return { ok: true };
      }

      case 'batch:ready': {
        const b = await getBatch();
        if (!b || !b.running || !sender.tab || sender.tab.id !== b.tabId) return null;
        const job = b.jobs[b.index];
        if (!job || job.agentId !== msg.agentId) return null;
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
    b.running = false;
    b.phase = 'stopped';
    b.finishedAt = Date.now();
    await setBatch(b);
    chrome.alarms.clear(WATCHDOG);
    chrome.action.setBadgeText({ text: '' });
  }
});
