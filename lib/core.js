/*
 * PartnerFX core logic — pure functions shared by the content script,
 * the manager page and the Node tests. No DOM / chrome.* access here.
 */
(function (root) {
  'use strict';

  // ---------- numbers ----------

  function toWesternDigits(s) {
    return String(s)
      .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  }

  function toArabicDigits(s) {
    return String(s).replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)));
  }

  /**
   * Parse a number as the portal shows it: may use Arabic-Indic digits,
   * a comma or Arabic decimal separator ("٠,٠٠٠٠٠٠", "0,5", "1.25", "٠٫٥").
   */
  function parseNumber(raw) {
    if (raw === null || raw === undefined) return NaN;
    let s = toWesternDigits(String(raw))
      .replace(/٫/g, '.') // Arabic decimal separator
      .replace(/[٬  \s']/g, '') // Arabic thousands sep, spaces
      .replace(/^\+/, '');
    if (s === '') return NaN;
    const lastComma = s.lastIndexOf(',');
    const lastDot = s.lastIndexOf('.');
    if (lastComma !== -1 && lastDot !== -1) {
      // Both present: the last one is the decimal separator.
      if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (lastComma !== -1) {
      // Only commas: the portal uses comma as decimal separator.
      if ((s.match(/,/g) || []).length > 1) return NaN;
      s = s.replace(',', '.');
    }
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
    return Number(s);
  }

  /** Round to `decimals` places and drop float noise. */
  function round(n, decimals) {
    const d = decimals === undefined ? 6 : decimals;
    const f = Math.pow(10, d);
    return Math.round((n + Number.EPSILON) * f) / f;
  }

  /** Plain decimal string without exponent, using the given separator. */
  function formatNumber(n, sep, decimals) {
    let s = round(n, decimals).toFixed(decimals === undefined ? 6 : decimals);
    if (s.indexOf('.') !== -1) s = s.replace(/0+$/, '').replace(/\.$/, '');
    if (s === '-0') s = '0';
    if (sep === ',') return s.replace('.', ',');
    if (sep === '\u066B') return toArabicDigits(s.replace('.', '\u066B'));
    return s;
  }

  function nearlyEqual(a, b, decimals) {
    return Math.abs(round(a, decimals) - round(b, decimals)) < 1e-9;
  }

  /**
   * Template value: a plain number ("0.5", "0,5") or a percentage of the
   * field's max ("50%").
   */
  function resolveTemplateValue(raw, max) {
    const s = toWesternDigits(String(raw === undefined ? '' : raw)).trim();
    if (s === '') return { error: 'قيمة فارغة' };
    if (/[%٪]$/.test(s)) {
      const pct = parseNumber(s.replace(/[%٪]$/, ''));
      if (isNaN(pct)) return { error: 'نسبة غير صالحة: ' + raw };
      if (typeof max !== 'number' || isNaN(max)) {
        return { error: 'لا يمكن حساب النسبة بدون حد أقصى (max)' };
      }
      return { value: round((pct / 100) * max) };
    }
    const n = parseNumber(s);
    if (isNaN(n)) return { error: 'رقم غير صالح: ' + raw };
    return { value: n };
  }

  // ---------- keys / labels ----------

  const MAX_RE = /\(\s*max\s*[:：]\s*([^)]*)\)/i;

  function extractMax(label) {
    const m = MAX_RE.exec(toWesternDigits(label || ''));
    if (!m) return NaN;
    return parseNumber(m[1]);
  }

  /** Human-readable key: label without "(max: …)" and with tidy spacing. */
  function cleanLabel(label) {
    return String(label || '')
      .replace(new RegExp(MAX_RE.source, 'gi'), '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Comparison key: case/space/digit insensitive. */
  function normalizeKey(s) {
    return toWesternDigits(cleanLabel(s))
      .replace(/\s*([\\/|])\s*/g, '$1')
      .toLowerCase();
  }

  function isGlob(key) {
    return /[*?]/.test(key);
  }

  function globToRegExp(key) {
    const norm = normalizeKey(key);
    const re = norm
      .replace(/[.+^${}()[\]\\|/]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    return new RegExp('^' + re + '$');
  }

  /** Separator between a sharing-scheme (section) title and a field key. */
  const SECTION_SEP = ' :: ';

  /**
   * All names a field can be addressed by, from short to fully qualified:
   *   label · heading · section :: label · section :: heading
   */
  function fieldKeys(field) {
    const out = [];
    const add = (k) => {
      if (k && out.indexOf(k) === -1) out.push(k);
    };
    add(field.key);
    add(field.fullKey);
    if (field.section) {
      add(field.section + SECTION_SEP + field.key);
      if (field.fullKey) add(field.section + SECTION_SEP + field.fullKey);
    }
    return out;
  }

  /** Does the rule key match this page field (by any of its names)? */
  function ruleMatchesField(rule, field) {
    const keys = fieldKeys(field).map(normalizeKey);
    if (isGlob(rule.key)) {
      const re = globToRegExp(rule.key);
      return keys.some((k) => re.test(k));
    }
    const rk = normalizeKey(rule.key);
    return keys.indexOf(rk) !== -1;
  }

  /** Exact rules win over glob rules; among globs the first listed wins. */
  function findRule(rules, field) {
    let glob = null;
    for (const rule of rules || []) {
      if (!rule || !rule.key) continue;
      if (!ruleMatchesField(rule, field)) continue;
      if (!isGlob(rule.key)) return rule;
      if (!glob) glob = rule;
    }
    return glob;
  }

  // ---------- comparison ----------

  /**
   * Compare page fields with a template.
   * fields: [{key, fullKey, max, raw}]
   * Returns {rows, missing, summary}
   *   row.status: same | diff | over-max | invalid | no-rule
   *   missing: exact template rules that matched no field on the page.
   */
  function compareFields(fields, template, opts) {
    const decimals = (opts && opts.decimals) || 6;
    const rules = (template && template.rules) || [];
    const used = new Set();
    const rows = fields.map((field, index) => {
      const current = parseNumber(field.raw);
      const rule = findRule(rules, field);
      const row = { index, field, current, rule: rule || null, target: null, status: 'no-rule', message: '' };
      if (!rule) return row;
      used.add(rule);
      const res = resolveTemplateValue(rule.value, field.max);
      if (res.error) {
        row.status = 'invalid';
        row.message = res.error;
        return row;
      }
      row.target = res.value;
      if (!isNaN(field.max) && typeof field.max === 'number' && res.value > field.max + 1e-12) {
        row.status = 'over-max';
        row.message = 'القيمة أكبر من الحد الأقصى ' + field.max;
        return row;
      }
      if (res.value < 0) {
        row.status = 'invalid';
        row.message = 'قيمة سالبة';
        return row;
      }
      row.status = !isNaN(current) && nearlyEqual(current, res.value, decimals) ? 'same' : 'diff';
      return row;
    });
    const missing = rules.filter((r) => r && r.key && !isGlob(r.key) && !used.has(r));
    const summary = { total: rows.length, same: 0, diff: 0, 'over-max': 0, invalid: 0, 'no-rule': 0, missing: missing.length };
    rows.forEach((r) => summary[r.status]++);
    return { rows, missing, summary };
  }

  // ---------- template text format ----------

  /**
   * One rule per line:  key = value   or   key<TAB>value  (Excel paste).
   * Lines starting with # are comments. "(max: …)" in keys is ignored.
   */
  function parseRulesText(text) {
    const rules = [];
    const errors = [];
    String(text || '')
      .split(/\r?\n/)
      .forEach((line, i) => {
        const t = line.trim();
        if (!t || t.startsWith('#')) return;
        let key, value;
        if (t.indexOf('\t') !== -1) {
          const parts = t.split('\t').map((p) => p.trim()).filter((p) => p !== '');
          value = parts.pop();
          key = parts.join(' ');
        } else if (t.indexOf('=') !== -1) {
          const at = t.lastIndexOf('=');
          key = t.slice(0, at).trim();
          value = t.slice(at + 1).trim();
        } else {
          errors.push('السطر ' + (i + 1) + ': لا يوجد فاصل (= أو Tab)');
          return;
        }
        key = cleanLabel(key);
        if (!key || value === undefined || value === '') {
          errors.push('السطر ' + (i + 1) + ': مفتاح أو قيمة فارغة');
          return;
        }
        const check = resolveTemplateValue(value, /%|٪/.test(value) ? 1 : undefined);
        if (check.error) {
          errors.push('السطر ' + (i + 1) + ': ' + check.error);
          return;
        }
        rules.push({ key, value: String(value) });
      });
    return { rules, errors };
  }

  function rulesToText(rules) {
    return (rules || []).map((r) => r.key + ' = ' + r.value).join('\n');
  }

  /**
   * Build template rules from fields read off a page. Each field gets the
   * shortest name that is unique on the page (label, heading, or one
   * qualified with the section title).
   */
  function rulesFromFields(fields, include) {
    const levels = [
      (f) => f.key,
      (f) => f.fullKey,
      (f) => (f.section ? f.section + SECTION_SEP + f.key : ''),
      (f) => (f.section && f.fullKey ? f.section + SECTION_SEP + f.fullKey : ''),
    ];
    const counts = levels.map((lv) => {
      const c = {};
      fields.forEach((f) => {
        const k = lv(f);
        if (k) c[normalizeKey(k)] = (c[normalizeKey(k)] || 0) + 1;
      });
      return c;
    });
    return fields
      .filter((f) => !isNaN(parseNumber(f.raw)) && (!include || include(f)))
      .map((f) => {
        let key = '';
        for (let i = 0; i < levels.length && !key; i++) {
          const k = levels[i](f);
          if (k && counts[i][normalizeKey(k)] === 1) key = k;
        }
        return { key: cleanLabel(key || levels.map((lv) => lv(f)).filter(Boolean).pop()), value: formatNumber(parseNumber(f.raw), '.') };
      });
  }

  /** Ready-made "agent gets N% of every field's max" template. */
  function percentTemplate(name, pct) {
    return {
      name,
      rules: [{ key: '*', value: pct + '%' }],
      notes: 'الوكيل يأخذ ' + pct + '% من الحد الأقصى لكل حقل',
    };
  }

  const DEFAULT_TEMPLATES = [percentTemplate('رئيسي 70%', 70), percentTemplate('رئيسي 80%', 80)];

  /**
   * Batch list: one agent per line: "657418" or "657418, template name"
   * (also ; or Tab). Returns [{agentId, templateName|null}].
   */
  function parseBatchList(text) {
    const jobs = [];
    const errors = [];
    String(text || '')
      .split(/\r?\n/)
      .forEach((line, i) => {
        const t = toWesternDigits(line).trim();
        if (!t || t.startsWith('#')) return;
        const m = /^(\d+)\s*(?:[,;\t]\s*(.+))?$/.exec(t);
        if (!m) {
          errors.push('السطر ' + (i + 1) + ': صيغة غير صحيحة');
          return;
        }
        jobs.push({ agentId: m[1], templateName: m[2] ? m[2].trim() : null });
      });
    return { jobs, errors };
  }

  // ---------- companies (site profiles) ----------

  /**
   * A site profile describes one company's partner portal:
   *   pattern   agent page URL with {id} for the agent number and * as wildcard
   *             e.g. https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/{id}
   *   batchUrl  URL opened for an agent during batch runs, with {id}
   * Optional per-company overrides: saveButtonPattern, saveButtonSelector,
   * fieldSelector (CSS selector of the commission inputs).
   */
  const DEFAULT_SITES = [
    {
      id: 'oneroyal',
      name: 'OneRoyal',
      pattern: 'https://*.oneroyal.com/*/optional-sharing/{id}',
      batchUrl: 'https://vc.cabinet.oneroyal.com/ar/partner/optional-sharing/{id}/',
      saveButtonPattern: '',
      saveButtonSelector: '',
      fieldSelector: '',
      builtin: true,
    },
  ];

  const escRe = (s) => s.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '[^?#]*?');

  /** /^(before)(\d+)(after + rest)$/ or null if the pattern is invalid. */
  function sitePatternToRegExp(pattern) {
    const parts = String(pattern || '').trim().split('{id}');
    if (parts.length !== 2 || !/^https?:\/\//i.test(parts[0])) return null;
    return new RegExp('^(' + escRe(parts[0]) + ')(\\d+)(' + escRe(parts[1].replace(/\/$/, '')) + '(?:[/?#].*)?)$', 'i');
  }

  function validateSite(site) {
    const errs = [];
    if (!site.name || !String(site.name).trim()) errs.push('اسم الشركة مطلوب');
    if (!sitePatternToRegExp(site.pattern)) errs.push('نمط الرابط يجب أن يبدأ بـ https:// ويحتوي {id} مرة واحدة');
    if (site.batchUrl && (String(site.batchUrl).split('{id}').length !== 2 || !/^https?:\/\//i.test(site.batchUrl))) errs.push('رابط التشغيل الجماعي يجب أن يحتوي {id}');
    if (!originForSite(site)) errs.push('النطاق غير صالح (يمكن استخدام * في بداية النطاق فقط مثل https://*.example.com)');
    return errs;
  }

  /** Host permission pattern for a profile, e.g. https://*.example.com/* */
  function originForSite(site) {
    const m = /^(https?):\/\/([^/?#]+)/i.exec(String((site && site.pattern) || ''));
    if (!m) return null;
    const host = m[2].toLowerCase();
    if (!/^(\*\.)?[a-z0-9.-]+(:\d+)?$/.test(host)) return null;
    return m[1].toLowerCase() + '://' + host + '/*';
  }

  /** Which company + agent does this URL belong to? */
  function matchSite(url, sites) {
    for (const site of sites || DEFAULT_SITES) {
      const re = sitePatternToRegExp(site.pattern);
      const m = re && re.exec(String(url || ''));
      if (m) return { site, agentId: m[2] };
    }
    return null;
  }

  /** URL of another agent on the same company: reuse the open page's URL when possible. */
  function siteAgentUrl(site, agentId, refUrl) {
    const re = sitePatternToRegExp(site.pattern);
    const m = re && refUrl && re.exec(refUrl);
    if (m) return m[1] + agentId + m[3];
    if (site.batchUrl) return site.batchUrl.replace('{id}', agentId);
    return null;
  }

  /** Propose a pattern from a sample agent URL: last number in the path → {id}. */
  function suggestSitePattern(sampleUrl) {
    let u;
    try {
      u = new URL(sampleUrl);
    } catch (e) {
      return null;
    }
    const segs = u.pathname.split('/');
    let idx = -1;
    segs.forEach((seg, i) => {
      if (/^\d+$/.test(seg)) idx = i;
    });
    if (idx === -1) return null;
    const batchSegs = segs.slice();
    batchSegs[idx] = '{id}';
    const patSegs = batchSegs.slice(0, idx + 1);
    const host = u.host.split('.');
    const name = host.length > 2 ? host[host.length - 2] : host[0];
    return {
      name: name.charAt(0).toUpperCase() + name.slice(1),
      pattern: u.protocol + '//' + u.host + patSegs.join('/'),
      batchUrl: u.protocol + '//' + u.host + batchSegs.join('/'),
      sampleId: segs[idx],
    };
  }

  function agentIdFromUrl(url, sites) {
    const m = matchSite(url, sites);
    return m ? m.agentId : null;
  }

  /** Settings with the company's own overrides applied. */
  function effectiveSettings(settings, site) {
    const out = Object.assign({}, settings);
    ['saveButtonPattern', 'saveButtonSelector', 'fieldSelector'].forEach((k) => {
      if (site && site[k]) out[k] = site[k];
    });
    return out;
  }

  /** Templates usable on a company: shared ones (no siteId) and its own. */
  function templatesForSite(templates, siteId) {
    return (templates || []).filter((t) => !t.siteId || t.siteId === siteId);
  }

  const DEFAULT_SETTINGS = {
    saveButtonPattern: 'حفظ|تحديث|تأكيد|إرسال|ارسال|save|update|submit|confirm|apply',
    saveButtonSelector: '',
    decimalSeparator: 'auto', // auto | . | ,
    saveWaitMs: 4000,
    fieldWaitMs: 15000,
    navDelayMs: 1500,
  };

  const api = {
    toWesternDigits,
    toArabicDigits,
    SECTION_SEP,
    fieldKeys,
    percentTemplate,
    DEFAULT_TEMPLATES,
    parseNumber,
    round,
    formatNumber,
    nearlyEqual,
    resolveTemplateValue,
    extractMax,
    cleanLabel,
    normalizeKey,
    isGlob,
    globToRegExp,
    ruleMatchesField,
    findRule,
    compareFields,
    parseRulesText,
    rulesToText,
    rulesFromFields,
    parseBatchList,
    agentIdFromUrl,
    DEFAULT_SITES,
    sitePatternToRegExp,
    validateSite,
    originForSite,
    matchSite,
    siteAgentUrl,
    suggestSitePattern,
    effectiveSettings,
    templatesForSite,
    DEFAULT_SETTINGS,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PFX = api;
})(typeof self !== 'undefined' ? self : this);
