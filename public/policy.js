/* 模型调度。独立保存数值和存档 ID，绝不把已展开的接入写回设置或任务包。 */
(() => {
  'use strict';
  const KEY = 'answer-sheet-grader.model-policy.v1';
  const roles = { reviewer: '复评及细则复核', arbiter: '分歧仲裁', assistant: '阅卷助手', analysis: '学情分析' };
  const id = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(v) ? v : '';
  const bounded = (value, min, max, fallback) =>
    value !== '' && value != null && Number.isFinite(+value) ? Math.min(max, Math.max(min, +value)) : fallback;
  const profiles = () => (state.channelProfiles || []).filter(p => p.channel?.channel === 'custom');
  const profile = key => profiles().find(p => p.id === key);
  function clean(raw = {}) {
    return {
      concurrency: Math.floor(bounded(raw.concurrency, 0, 8, 0)),
      rpm: Math.floor(bounded(raw.rpm, 0, 1e7, 0)),
      tpm: Math.floor(bounded(raw.tpm, 0, 1e10, 0)),
      retryDelayMs: Math.floor(bounded(raw.retryDelayMs, 0, 60000, 0)),
      inputPrice: bounded(raw.inputPrice, 0, 1e8, null),
      outputPrice: bounded(raw.outputPrice, 0, 1e8, null),
      reasoning: ['low', 'medium', 'high'].includes(raw.reasoning) ? raw.reasoning : '',
      jsonMode: raw.jsonMode === true,
      backup: id(raw.backup)
    };
  }
  let raw;
  try { raw = JSON.parse(localStorage.getItem(KEY)); } catch {}
  raw = raw || {};
  const prefs = {
    reviewMode: ['fast', 'balanced', 'strict'].includes(raw.reviewMode) ? raw.reviewMode : 'fast',
    reviewGap: bounded(raw.reviewGap, 0, 1000, 2),
    limits: Object.create(null)
  };
  for (const role of Object.keys(roles)) prefs[role] = id(raw[role]);
  for (const [k, v] of Object.entries(raw.limits || {})) {
    if (id(k) && v) prefs.limits[k] = clean(v);
  }
  function options(key, allowBackup = true) {
    const { backup, ...policy } = clean(prefs.limits[key]);
    if (allowBackup && backup && backup !== key && !(key === 'main' && backup === state.channelProfileId)) policy.backup = resolve(backup, false);
    return policy;
  }
  function resolve(key, allowBackup = true) {
    const p = profile(key);
    if (!p) return null;
    const { recognition, ...chan } = p.channel;
    return { ...chan, policy: options(key, allowBackup) };
  }
  function route(channel, role = 'grading', questionProfileId) {
    if (!channel || channel.channel !== 'custom') return channel;
    const roleKey = role === 'review' ? 'reviewer' : role;
    if (Object.hasOwn(roles, roleKey)) {
      const explicit = resolve(prefs[roleKey]);
      if (explicit) return explicit;
    }
    const selected = role === 'question'
      ? profile(questionProfileId) || profiles().find(p => ['baseUrl', 'model', 'endpoint', 'apiKey', 'extraBody'].every(k => p.channel[k] === channel[k]))
      : profile(state.channelProfileId);
    const key = selected && (prefs.limits[selected.id] || role === 'question') ? selected.id : 'main';
    const result = { ...channel, policy: options(key, role !== 'test') };
    const rc = channel.recognition;
    if (role === 'recognition' && rc && (rc.model || rc.baseUrl || rc.apiKey)) {
      result.policy = options('recognition');
      if (rc.baseUrl) {
        result.baseUrl = rc.baseUrl;
        result.endpoint = '';
        let sameHost = false;
        try { sameHost = new URL(channel.endpoint || channel.baseUrl).origin === new URL(rc.baseUrl).origin; } catch {}
        if (!sameHost) result.apiKey = result.extraHeaders = result.extraBody = '';
      }
      if (rc.model) result.model = rc.model;
      if (rc.apiKey) result.apiKey = rc.apiKey;
      delete result.recognition;
    }
    if (role === 'grading' || role === 'test') {
      if (rc && (rc.model || rc.baseUrl || rc.apiKey)) result.policy.recognition = options('recognition', role !== 'test');
    }
    if (role === 'grading') {
      result.reviewMode = prefs.reviewMode;
      result.reviewGap = prefs.reviewGap;
      if (prefs.reviewMode !== 'fast') {
        result.reviewer = resolve(prefs.reviewer);
        result.arbiter = resolve(prefs.arbiter);
      }
    }
    return result;
  }

  function fingerprint() {
    // 使用存档版本检测覆盖保存，避免 URL、Key、请求头和附加请求体进入快照。
    const ids = new Set([prefs.reviewer, prefs.arbiter, state.channelProfileId, ...Object.values(prefs.limits).map(v => v.backup)]);
    return JSON.parse(JSON.stringify({
      ...prefs, versions: Array.from(ids).filter(Boolean).map(k => [id(k), Number(profile(k)?.savedAt) || 0])
    }));
  }

  function summary(list, remaining, elapsedMs) {
    const rows = (list || []).filter(Boolean);
    const total = field => rows.reduce((v, row) => v + (Number(row[field]) || 0), 0);
    if (!total('calls') && !total('failures')) return '';
    const sections = [
      '调用 ' + total('calls') + ' 次',
      '输入 ' + total('inputTokens') + ' / 输出 ' + total('outputTokens') + ' Token' + (total('estimated') ? '（含估算）' : ''),
      '重试 ' + total('retries') + ' 次，备用 ' + total('fallbacks') + ' 次'
    ];
    const errors = {};
    for (const row of rows) {
      for (const [code, n] of Object.entries(row.errors || {})) {
        if (/^[A-Z_]{1,32}$/.test(code)) errors[code] = (errors[code] || 0) + Number(n);
      }
    }
    const labels = { RATE_LIMITED: '限流', TIMEOUT: '超时', AUTH_FAILED: '鉴权', SERVER_ERROR: '服务异常',
      NETWORK_ERROR: '网络', CONTENT_FILTERED: '内容拦截', QUOTA_EXCEEDED: '额度', ABORTED: '取消', TPM_EXCEEDED: '单次超限' };
    if (Object.keys(errors).length) sections.push(Object.entries(errors).map(([k, n]) => (labels[k] || k) + ' ' + n).join('、'));
    const unpriced = total('unpriced');
    const models = new Map();
    for (const row of rows) {
      for (const [k, item] of Object.entries(row.byModel || {})) {
        const stats = models.get(k) || { calls: 0, tokens: 0 };
        stats.calls += Number(item.calls) || 0;
        stats.tokens += (Number(item.inputTokens) || 0) + (Number(item.outputTokens) || 0);
        models.set(k, stats);
      }
    }
    if (models.size > 1) sections.push([...models.values()].map((m, i) =>
      '模型 ' + (i + 1) + ' 共 ' + m.calls + ' 次 / ' + m.tokens + ' Token').join('、'));
    if (unpriced < total('calls')) sections.push('预估 ¥' + total('cost').toFixed(4));
    if (unpriced) sections.push(unpriced + ' 次未计价');
    if (remaining > 0 && elapsedMs > 0) sections.push('预计剩余 ' + Math.ceil(elapsedMs * remaining / rows.length / 1000) + ' 秒');
    return sections.join(' · ');
  }
  window.WYPolicy = { route, fingerprint, summary };

  document.addEventListener('DOMContentLoaded', () => {
    // 2.8.x 布局重排：分工调度挂进「高级设置」卡；旧结构（grpModel）兜底
    const anchor = document.getElementById('grpAdv') || document.getElementById('grpModel');
    if (!anchor) return;
    const box = document.createElement('details');
    box.className = 'wy-policy-fold';
    box.id = 'grpPolicy';
    box.dataset.demoOnly = '';
    box.hidden = state.channel.channel === 'demo';
    const inputs = [
      ['concurrency', '接口并发上限', '1', '8'], ['rpm', '每分钟请求数 RPM', '1', '10000000'],
      ['tpm', '每分钟 Token 数 TPM', '1', '10000000000'], ['retryDelayMs', '重试间隔（毫秒）', '1', '60000'],
      ['inputPrice', '输入价（元/百万 Token）', 'any', '100000000'], ['outputPrice', '输出价（元/百万 Token）', 'any', '100000000']
    ];
    const select = (name, title) => '<label class="field"><span>' + title + '</span><select name="' + name + '"></select></label>';
    box.innerHTML = `
      <summary>模型分工与调度<span class="set-sum"></span></summary>
      <div class="set-body">
        <div class="row-2">
          <label class="field"><span>判分策略</span><select name="reviewMode">
            <option value="fast">快速 · 单评</option><option value="balanced">均衡 · 按需复评</option>
            <option value="strict">严格 · 双评</option></select></label>
          <label class="field"><span>仲裁分差（分）</span><input type="number" name="reviewGap" min="0" max="1000" step="0.5"></label>
        </div>
        <div class="row-2">${Object.entries(roles).map(([k, label]) => select(k, label)).join('')}</div>
        <small class="field-hint">识别专用接入和按题指定判分仍在各自区域设置。选用其他存档会把对应内容发往该接口，请确认它具备所需能力。</small>
        ${select('scope', '编辑以下接入的调用参数')}
        <div class="row-3">${inputs.map(([name, label, step, max]) =>
          '<label class="field"><span>' + label + '</span><input type="number" min="0" max="' + max + '" step="' + step + '" name="' + name + '" placeholder="未设置"></label>').join('')}</div>
        <small class="field-hint">并发与重试间隔填 0 沿用原设置。RPM、TPM 填 0 不限。TPM 先按文本、每图约 1024 Token 和最大输出量预留，再按接口用量修正。单价留空不计价。</small>
        <div class="row-2">
          ${select('backup', '重试耗尽后切换到')}
          <label class="field"><span>推理强度</span><select name="reasoning"><option value="">沿用接口设置</option>
          <option value="low">低</option><option value="medium">中</option><option value="high">高</option></select></label>
        </div>
        <label class="field field-check"><input name="jsonMode" type="checkbox"><span>要求 JSON 对象输出（仅支持此参数的模型，纯文本抄录请关闭）</span></label>
        <small class="field-hint" role="status"></small>
      </div>`;
    anchor.querySelector('.set-body').appendChild(box);
    const get = name => box.querySelector('[name="' + name + '"]');
    const status = box.querySelector('[role="status"]');
    const show = () => {
      const values = clean(prefs.limits[get('scope').value]);
      for (const [k, v] of Object.entries(values)) {
        if (k === 'jsonMode') get(k).checked = v;
        else get(k).value = v ?? '';
      }
    };
    function describe() {
      box.querySelector('.set-sum').textContent = get('reviewMode').selectedOptions[0].textContent;
      const keys = [...Object.keys(roles).map(k => prefs[k]), ...Object.values(prefs.limits).map(v => v.backup)];
      status.textContent = keys.some(k => k && !profile(k)) ? '部分存档已删除，对应分工沿用主模型，已删除的备用接入停用。'
        : keys.some(k => k && profile(k).channel.authType !== 'none' && !profile(k).channel.apiKey)
          ? '所选存档缺少 API Key，请检查接入凭据。' : '按存档分别设置，改动自动保存在本机。';
    }
    function refresh() {
      const scope = get('scope').value || state.channelProfileId;
      for (const key of [...Object.keys(roles), 'scope', 'backup']) {
        const el = get(key);
        el.replaceChildren();
        if (key === 'scope') el.append(new Option('主模型默认', 'main'), new Option('识别专用接入', 'recognition'));
        else el.append(new Option(key === 'backup' ? '不切换' : '沿用主模型', ''));
        profiles().forEach(p => el.append(new Option(p.name + ' · ' + p.channel.model, p.id)));
        el.value = key === 'scope' ? (profile(scope) || scope === 'recognition' ? scope : 'main') : prefs[key] || '';
        if (el.selectedIndex < 0) el.selectedIndex = 0;
      }
      get('reviewMode').value = prefs.reviewMode;
      get('reviewGap').value = prefs.reviewGap;
      show();
      describe();
    }
    box.addEventListener('change', e => {
      const key = e.target.name;
      if (key === 'scope') return show();
      if (typeof questionChannelLocked === 'function' && questionChannelLocked()) {
        refresh();
        status.textContent = '正在阅卷，请在结束后调整。';
        return;
      }
      if (key === 'reviewMode') prefs.reviewMode = e.target.value;
      else if (key === 'reviewGap') prefs.reviewGap = bounded(e.target.value, 0, 1000, 2);
      else if (Object.hasOwn(roles, key)) prefs[key] = id(e.target.value);
      else {
        const scope = get('scope').value;
        const values = clean(prefs.limits[scope]);
        values[key] = key === 'jsonMode' ? e.target.checked : e.target.value;
        if (values.backup === scope) values.backup = '';
        prefs.limits[scope] = clean(values);
        show();
      }
      describe();
      try { localStorage.setItem(KEY, JSON.stringify(prefs)); }
      catch { status.textContent = '本机存储不可用，改动只在当前页面生效。'; }
    });
    refresh();
    const chooser = document.getElementById('channelProfileSelect');
    if (chooser) new MutationObserver(refresh).observe(chooser, { childList: true });
  });
})();
