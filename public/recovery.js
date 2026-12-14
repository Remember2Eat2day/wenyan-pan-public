'use strict';
(() => {
  const vault = window.WenyanVault;
  if (!vault) return;
  let warned = false;
  function warn() {
    if (warned) return;
    warned = true;
    const message = '系统密钥保护不可用或凭据无法解密。请重新填写密钥，本次不写入明文。';
    if (typeof toast === 'function') toast(message, 'warn', 9000);
  }
  // 只缓存最近一次加密。勾选「记住」只允许保存系统密文。
  let last;
  function pack(channel) {
    if (!channel || typeof channel !== 'object') return channel;
    const out = { ...channel, extraHeaders:'', apiKey: '', recognition: { ...channel.recognition, apiKey: '' } };
    delete out.sealedKeys;
    const primary = channel.apiKey || '';
    const recognition = channel.recognition?.apiKey || '';
    const headers = channel.extraHeaders || '';
    if (channel.sealedKeys && channel.rememberKey && !primary && !recognition && !headers) {
      return {...out, sealedKeys:channel.sealedKeys};
    }
    if (!channel.rememberKey || (!primary && !recognition && !headers)) {
      last = null;
      return out;
    }
    const value = JSON.stringify({ primary, recognition, headers });
    try {
      const sealed = last?.value === value ? last.sealed : vault.seal(value);
      if (!sealed) throw Error();
      last = { value, sealed };
      out.sealedKeys = sealed;
    } catch (_) {
      out.rememberKey = false;
      warn();
    }
    return out;
  }
  function unpack(channel) {
    if (!channel || typeof channel !== 'object') return channel;
    const out = { ...channel, recognition: { ...channel.recognition } };
    delete out.sealedKeys;
    if (!channel.rememberKey) {
      out.apiKey = out.recognition.apiKey = '';
    } else if (channel.sealedKeys) {
      try {
        const value = vault.open(channel.sealedKeys);
        const keys = JSON.parse(value);
        out.apiKey = keys.primary;
        out.extraHeaders = keys.headers ?? channel.extraHeaders ?? '';
        out.recognition.apiKey = keys.recognition;
      } catch (_) {
        out.apiKey = out.recognition.apiKey = '';
        out.sealedKeys = channel.sealedKeys;
        warn();
      }
    }
    return out;
  }
  const profiles = (list, action) => Array.isArray(list) ? list.map(p =>
    p && p.channel ? { ...p, channel: (action === 'pack' ? pack : unpack)(p.channel) } : p) : list;
  window.WenyanRecovery = { pack, unpack, profiles };

  function migrate(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      let changed = false;
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item?.channel?.apiKey || item?.channel?.recognition?.apiKey || item?.channel?.extraHeaders) {
          item.channel = pack(unpack(item.channel));
          changed = true;
        }
      }
      if (changed) localStorage.setItem(key, JSON.stringify(value));
    } catch (_) { warn(); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    migrate(LS_KEY);
    migrate(CHANNEL_PROFILES_KEY);
    const api = window.WenyanArchive;
    const host = document.getElementById('archiveBox');
    if (!api?.recovery || !host) return;
    const box = document.createElement('details');
    box.id = 'archiveRecovery';
    box.innerHTML = '<summary style="cursor:pointer">备份与恢复</summary>' +
      '<div class="muted" role="status" style="overflow-wrap:anywhere"></div>' +
      '<label class="field"><span>每个任务自动保留的版本数</span>' +
      '<select aria-label="历史版本数"><option>3</option><option>10</option><option>30</option></select></label>' +
      '<div class="muted" data-path style="overflow-wrap:anywhere"></div>' +
      '<div class="btn-row wrap"><button type="button" class="btn btn-ghost btn-sm" data-choose>选择备份位置</button>' +
      '<button type="button" class="btn btn-ghost btn-sm" data-refresh>刷新并检查</button></div>' +
      '<label class="field"><span>备份已归档的任务（含现存原图）</span><select data-task></select></label>' +
      '<button type="button" class="btn btn-sm" data-backup>立即备份</button>' +
      '<label class="field"><span>恢复到新任务，保留原档</span><select data-item></select></label>' +
      '<button type="button" class="btn btn-sm" data-restore>恢复副本</button>' +
      '<p class="muted">自动版本共用原图。手动备份和工作目录的 .trash 含学生数据，请妥善保管并按需清理。系统只加密记住的接口密钥。</p>';
    host.appendChild(box);
    const get = sel => box.querySelector(sel);
    const status = get('[role=status]');
    const keep = get('select'), tasks = get('[data-task]'), items = get('[data-item]');
    const backup = get('[data-backup]'), restore = get('[data-restore]');
    const date = at => new Date(at).toLocaleString('zh-CN');
    const kinds = { revision: '历史', trash: '回收站', backup: '备份' };
    let busy = false;
    async function run(action, extra = {}) {
      if (busy) return;
      busy = true;
      status.textContent = '正在处理…';
      const controls = box.querySelectorAll('button,select');
      controls.forEach(control => { control.disabled = true; });
      let ready = false;
      try {
        let message = '';
        if (action !== 'scan') {
          if (action === 'backup' && typeof flushArchiveSave === 'function') {
            await flushArchiveSave();
            if (archiveDirty || archiveFlushing) throw Error('当前任务仍在保存，请稍后重试');
          }
          const out = await api.recovery({ action, ...extra });
          if (action === 'restore') {
            await refreshArchiveTasks();
            message = out.imagesCleaned ? '已恢复成绩，原图已清理。' : '已恢复为新任务，请到任务列表查看。';
          } else if (action === 'backup') message = '备份完成。';
        }
        const data = await api.recovery({ action: 'scan' });
        keep.value = String(data.keep);
        get('[data-path]').textContent = '备份位置 ' + data.destination;
        tasks.replaceChildren(...data.tasks.map(t => new Option(t.examName + ' · ' + t.id, t.id)));
        items.replaceChildren(...data.items.map(i => new Option(
          kinds[i.kind] + ' · ' + i.examName + ' · ' + date(i.at) + ' · ' + i.id, i.token)));
        keep.parentElement.hidden = !data.sqlite;
        status.textContent = message + (data.sqlite ? 'SQLite 历史版本。' : '当前仅保留最近一次 JSON 快照。') +
          data.warnings.join('。');
        ready = true;
      } catch (e) {
        status.textContent = e.message || '操作失败，请重新选择工作目录';
      } finally {
        controls.forEach(control => { control.disabled = false; });
        backup.disabled = !ready || !tasks.value;
        restore.disabled = !ready || !items.value;
        busy = false;
      }
    }
    box.ontoggle = () => { if (box.open) run('scan'); };
    get('[data-choose]').onclick = () => run('configure', { choose: true });
    get('[data-refresh]').onclick = () => run('scan');
    keep.onchange = () => run('configure', { keep: Number(keep.value) });
    backup.onclick = () => run('backup', { id: tasks.value });
    restore.onclick = () => run('restore', { token: items.value });
  });
})();
