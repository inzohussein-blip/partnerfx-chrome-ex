(async () => {
  const P = self.PFX;
  const $ = (s) => document.querySelector(s);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const status = $('#status');

  const send = (msg) => chrome.tabs.sendMessage(tab.id, msg).catch(() => null);
  const sites = await self.PFXStore.getSites();
  const hit = tab && tab.url ? P.matchSite(tab.url, sites) : null;
  const agentId = hit ? hit.agentId : null;

  if (!agentId) {
    const known = tab && sites.some((s) => {
      const o = P.originForSite(s);
      return o && new RegExp('^' + o.replace(/[.]/g, '\\.').replace(/\*/g, '[^/]*')).test(tab.url || '');
    });
    const col = known ? await send({ type: 'collector:info' }) : null;
    status.innerHTML = known
      ? col && col.count
        ? '<span class="ok">وجدت ' + col.count + ' وكيل في هذه الصفحة ✓</span><br>اضغط زر «جمع أرقام الوكلاء» أسفل يسار الصفحة لإضافتهم للتشغيل الجماعي.'
        : '<span class="warn">هذه ليست صفحة وكيل.</span><br>افتح صفحة عمولات وكيل، أو صفحة «قائمة IB» لجمع أرقام الوكلاء.'
      : '<span class="warn">هذا الموقع غير مضاف.</span><br>إذا كانت هذه صفحة عمولات وكيل لشركة أخرى، أضفها كشركة جديدة.';
    $('#panel').disabled = true;
    $('#diag').disabled = !known;
    if (!known && tab && /^https?:/.test(tab.url || '')) {
      $('#addSite').hidden = false;
      $('#addSite').addEventListener('click', () => {
        chrome.tabs.create({ url: chrome.runtime.getURL('manager/manager.html') + '#sites?add=' + encodeURIComponent(tab.url) });
        window.close();
      });
    }
  } else {
    const info = await send({ type: 'page:info' });
    if (!info) {
      status.innerHTML = '<span class="warn">الإضافة لم تُحمّل في الصفحة بعد.</span> أعد تحميل الصفحة (F5) ثم حاول مجدداً.';
    } else {
      status.innerHTML =
        hit.site.name + ' · الوكيل: <b>#' + agentId + '</b> ' + (info.agent.name ? '— ' + info.agent.name : '') + '<br>' +
        (info.fieldCount
          ? '<span class="ok">تم اكتشاف ' + info.fieldCount + ' حقل عمولة ✓</span>'
          : '<span class="warn">لم يتم اكتشاف حقول العمولة.</span> استخدم «نسخ تشخيص الصفحة» وأرسله للدعم.');
    }
  }

  const { batch } = await chrome.storage.local.get('batch');
  if (batch && batch.running) {
    $('#batch').hidden = false;
    $('#batch').textContent = 'دفعة قيد التشغيل: ' + (batch.index + 1) + ' / ' + batch.jobs.length;
  }

  $('#panel').addEventListener('click', async () => {
    await send({ type: 'panel:toggle' });
    window.close();
  });
  $('#manager').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });
  $('#diag').addEventListener('click', async () => {
    const d = await send({ type: 'page:diagnose' });
    if (!d) {
      status.textContent = 'تعذر التشخيص — أعد تحميل الصفحة ثم حاول مجدداً.';
      return;
    }
    await navigator.clipboard.writeText(JSON.stringify(d, null, 2));
    status.innerHTML = '<span class="ok">تم نسخ التشخيص ✓</span> الصقه في المحادثة مع المطوّر. (يحتوي على أسماء الحقول وقيمها في هذه الصفحة)';
  });
})();
