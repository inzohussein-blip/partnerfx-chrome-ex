(async () => {
  const P = self.PFX;
  const $ = (s) => document.querySelector(s);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const status = $('#status');

  const send = (msg) => chrome.tabs.sendMessage(tab.id, msg).catch(() => null);
  const agentId = tab && tab.url ? P.agentIdFromUrl(tab.url) : null;

  if (!agentId) {
    status.innerHTML = '<span class="warn">هذه ليست صفحة وكيل.</span><br>افتح صفحة <b>optional-sharing/&lt;رقم الوكيل&gt;</b> في بوابة الوكيل.';
    $('#panel').disabled = true;
    $('#diag').disabled = !(tab && /oneroyal\.com/.test(tab.url || ''));
  } else {
    const info = await send({ type: 'page:info' });
    if (!info) {
      status.innerHTML = '<span class="warn">الإضافة لم تُحمّل في الصفحة بعد.</span> أعد تحميل الصفحة (F5) ثم حاول مجدداً.';
    } else {
      status.innerHTML =
        'الوكيل: <b>#' + agentId + '</b> ' + (info.agent.name ? '— ' + info.agent.name : '') + '<br>' +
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
