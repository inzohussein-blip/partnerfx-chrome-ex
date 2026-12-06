/* Thin wrapper over chrome.storage.local shared by all extension pages. */
(function (root) {
  'use strict';
  const S = chrome.storage.local;

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  const Store = {
    uid,
    async getTemplates() {
      const { templates } = await S.get('templates');
      return Array.isArray(templates) ? templates : [];
    },
    async saveTemplates(templates) {
      await S.set({ templates });
    },
    async upsertTemplate(tpl) {
      const all = await Store.getTemplates();
      const t = Object.assign({}, tpl, { updatedAt: Date.now() });
      if (!t.id) t.id = uid();
      const i = all.findIndex((x) => x.id === t.id);
      if (i === -1) all.push(t);
      else all[i] = t;
      await Store.saveTemplates(all);
      return t;
    },
    async deleteTemplate(id) {
      const all = await Store.getTemplates();
      await Store.saveTemplates(all.filter((t) => t.id !== id));
    },
    async getSettings() {
      const { settings } = await S.get('settings');
      return Object.assign({}, root.PFX.DEFAULT_SETTINGS, settings || {});
    },
    async saveSettings(settings) {
      await S.set({ settings });
    },
    async getUiState() {
      const { ui } = await S.get('ui');
      return ui || {};
    },
    async setUiState(patch) {
      const ui = Object.assign(await Store.getUiState(), patch);
      await S.set({ ui });
    },
    /** Company profiles; the built-in OneRoyal profile is always present. */
    async getSites() {
      const { sites } = await S.get('sites');
      const list = Array.isArray(sites) ? sites.slice() : [];
      root.PFX.DEFAULT_SITES.forEach((d) => {
        const i = list.findIndex((x) => x.id === d.id);
        if (i === -1) list.unshift(Object.assign({}, d));
        else list[i] = Object.assign({}, d, list[i], { builtin: true });
      });
      return list;
    },
    async saveSites(sites) {
      await S.set({ sites });
    },
    // ---- backups taken before every fill (for undo) ----
    HISTORY_MAX: 300,
    async getHistory() {
      const { history } = await S.get('history');
      return Array.isArray(history) ? history : [];
    },
    async addHistory(entry) {
      const all = await Store.getHistory();
      const e = Object.assign({ id: uid(), at: Date.now() }, entry);
      all.unshift(e);
      await S.set({ history: all.slice(0, Store.HISTORY_MAX) });
      return e;
    },
    async deleteHistory(id) {
      const all = await Store.getHistory();
      await S.set({ history: all.filter((h) => h.id !== id) });
    },
    async lastBackup(siteId, agentId) {
      return (await Store.getHistory()).find((h) => h.siteId === siteId && h.agentId === agentId) || null;
    },
    async getBatch() {
      const { batch } = await S.get('batch');
      return batch || null;
    },
  };

  root.PFXStore = Store;
})(typeof self !== 'undefined' ? self : this);
