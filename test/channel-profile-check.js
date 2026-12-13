'use strict';

/**
 * 接入存档端到端验证（1.3.0）：浏览器里真实点击，验证
 * 另存为 / 切换整套替换 / Key 策略 / 10 条上限 / 更新与删除的确认卡 /
 * 自动测试连接 / 刷新后恢复 / 指纹与任务快照只记不敏感三项。
 *
 *   node server.js --port 5207
 *   msedge --headless=new --remote-debugging-port=9344 --user-data-dir=D:\wenyan-pan\tmp\browser-profiles\asg-130 http://127.0.0.1:5207/
 *   CDP_PORT=9344 APP_URL=http://127.0.0.1:5207/ node test/channel-profile-check.js
 */
const http = require('http');
const CDP_PORT = Number(process.env.CDP_PORT || 9344);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5207/';
const LS_SETTINGS = 'answer-sheet-grader.settings.v1';
const LS_PROFILES = 'answer-sheet-grader.channel-profiles.v1';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => { let t = ''; res.on('data', (c) => t += c); res.on('end', () => resolve(JSON.parse(t))); }).on('error', reject);
  });
}
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && c.pending.has(msg.id)) { c.pending.get(msg.id)(msg); c.pending.delete(msg.id); } };
    return c;
  }
  send(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, (msg) => msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result));
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true });
    if (r.exceptionDetails) throw new Error(String((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const targets = await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page = targets.find((t) => t.type === 'page' && t.url.indexOf(APP_URL) >= 0) || targets.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到页面目标');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.eval(`location.href = ${JSON.stringify(APP_URL)}`);
  await sleep(1800);
  await cdp.eval('(function(){try{localStorage.clear()}catch(e){}return 1})()');
  await cdp.eval('location.reload()');
  await sleep(2200);

  let failures = 0;
  const check = (name, ok, detail) => {
    console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail === undefined ? '' : '  ' + JSON.stringify(detail)));
    if (!ok) failures++;
  };

  // 进设置区并切到自定义接口；把 testModel 换成计数桩，验证「切换自动测连接」
  await cdp.eval(`(function(){
    document.querySelector('.module-tab[data-module="settings"]').click();
    document.querySelector('#channelSeg .seg-btn[data-channel="custom"]').click();
    window.__testCalls = 0;
    window.testModel = function(){ window.__testCalls++; return Promise.resolve(); };
    return true;
  })()`);

  const setForm = (obj) => cdp.eval(`(function(){
    ${Object.keys(obj).map((k) => `if($('#${k}')) $('#${k}').value = ${JSON.stringify(obj[k])};`).join('\n')}
    return true;
  })()`);
  const readProfiles = () => cdp.eval(`JSON.parse(localStorage.getItem(${JSON.stringify(LS_PROFILES)}) || '[]')`);

  console.log('\n另存为：整套字段进独立存储键');
  await setForm({ cfgBaseUrl: 'http://127.0.0.1:11434/v1', cfgApiKey: 'LOCAL-K', cfgModel: 'qwen4-35b-a3b', cfgExtraBody: '{"reasoning_effort":"low"}', cfgRememberKey: 'true' });
  await cdp.eval(`(function(){ $('#cfgRememberKey').checked = true; $('#channelProfileName').value = '本地模型'; $('#btnProfileSaveAs').click(); return true; })()`);
  await sleep(600);
  let ps = await readProfiles();
  check('存档写入独立键，共 1 条', ps.length === 1, ps.map((p) => p.name));
  check('装下地址/模型/附加参数/记住Key', ps[0] && ps[0].channel.baseUrl.indexOf('11434') > 0
    && ps[0].channel.model === 'qwen4-35b-a3b' && ps[0].channel.extraBody.indexOf('low') > 0
    && ps[0].channel.rememberKey === true);
  check('勾了记住Key 时存档带 Key', ps[0] && ps[0].channel.apiKey === 'LOCAL-K');
  check('settings.v1 里没有存档数组', await cdp.eval(`(function(){
    var s = JSON.parse(localStorage.getItem(${JSON.stringify(LS_SETTINGS)}) || '{}');
    return !('channelProfiles' in s) && s.channelProfileId === ${JSON.stringify(String(ps[0].id))};
  })()`));

  console.log('\n第二条不记 Key：切换后要留空并点名提示');
  await setForm({ cfgBaseUrl: 'https://api.example.com/v1', cfgApiKey: 'CLOUD-K', cfgModel: 'cloud-flash', cfgExtraBody: '', cfgPassMode: 'two-pass' });
  await cdp.eval(`(function(){ $('#cfgRememberKey').checked = false; $('#channelProfileName').value = '云端模型'; $('#btnProfileSaveAs').click(); return true; })()`);
  await sleep(500);
  ps = await readProfiles();
  check('共 2 条且第二条不含 Key', ps.length === 2 && ps[1].channel.apiKey === '' && ps[1].channel.rememberKey === false);

  console.log('\n切回本地存档：整套替换 + 表单回填 + 自动测连接');
  await cdp.eval(`(function(){
    var sel = $('#channelProfileSelect');
    sel.value = ${JSON.stringify(String(ps[0].id))};
    sel.dispatchEvent(new Event('change'));
    return true;
  })()`);
  await sleep(700);
  let snap = await cdp.eval(`(function(){
    return { model: state.channel.model, baseUrl: state.channel.baseUrl, extraBody: state.channel.extraBody,
      apiKey: state.channel.apiKey, remember: state.channel.rememberKey, profileId: state.channelProfileId,
      formModel: $('#cfgModel').value, formExtra: $('#cfgExtraBody').value, formRemember: $('#cfgRememberKey').checked,
      calls: window.__testCalls, toast: $('#toast').textContent, passMode: state.channel.passMode };
  })()`);
  check('配置被整套替换', snap.model === 'qwen4-35b-a3b' && snap.baseUrl.indexOf('11434') > 0
    && snap.extraBody.indexOf('low') > 0 && snap.passMode === 'two-pass', snap.model + '/' + snap.passMode);
  check('表单同步回填', snap.formModel === 'qwen4-35b-a3b' && snap.formExtra.indexOf('low') > 0 && snap.formRemember === true);
  check('带 Key 的存档切回来不用重填', snap.apiKey === 'LOCAL-K');
  check('切换自动跑了一次测试连接', snap.calls >= 1, snap.calls);
  check('提示点名当前存档', snap.toast.indexOf('本地模型') >= 0, snap.toast);

  console.log('\n切到云端存档：Key 留空并点名');
  await cdp.eval(`(function(){ var s=$('#channelProfileSelect'); s.value=${JSON.stringify(String(ps[1].id))}; s.dispatchEvent(new Event('change')); return true; })()`);
  await sleep(700);
  snap = await cdp.eval(`({ model: state.channel.model, apiKey: state.channel.apiKey, formKey: $('#cfgApiKey').value, toast: $('#toast').textContent, extraBody: state.channel.extraBody })`);
  check('Key 为空且输入框也空', snap.apiKey === '' && snap.formKey === '', snap.apiKey);
  check('提示要求重填 Key', snap.toast.indexOf('请重新填入') >= 0, snap.toast);
  check('附加参数不残留本地那套', snap.extraBody === '', snap.extraBody);

  console.log('\n上限 10 条：第 11 条被拒且不动旧存档');
  await cdp.eval(`(function(){
    var list = [];
    for (var i = 0; i < 10; i++) list.push({ id: 'cp' + i, name: '填满' + i, savedAt: Date.now(), channel: JSON.parse(JSON.stringify(state.channel)) });
    state.channelProfiles = list; renderChannelProfiles(); return true;
  })()`);
  await cdp.eval(`(function(){ $('#channelProfileName').value='第11条'; $('#btnProfileSaveAs').click(); return true; })()`);
  await sleep(400);
  let after = await cdp.eval(`({ n: state.channelProfiles.length, toast: $('#toast').textContent })`);
  check('仍是 10 条', after.n === 10, after.n);
  check('提示已满并给出办法', after.toast.indexOf('已满') >= 0 && after.toast.indexOf('删除') >= 0, after.toast);

  console.log('\n更新与删除都要过确认卡');
  await cdp.eval(`(function(){
    var list=[]; for (var i=0;i<2;i++) list.push({id:'cpA'+i, name:'测试'+i, savedAt:1, channel:{channel:'custom',baseUrl:'http://a/v1',apiKey:'K',model:'M1',endpoint:'',authType:'bearer',extraHeaders:'',extraBody:'',temperature:0,maxTokens:2048,timeoutMs:60000,maxRetries:2,concurrency:2,passMode:'two-pass',recognitionEngine:'cloud',recogCompat:false,rememberKey:true,recognition:{baseUrl:'',apiKey:'',model:''}}});
    state.channelProfiles=list; state.channelProfileId='cpA0'; renderChannelProfiles();
    $('#cfgModel').value='M2'; return true;
  })()`);
  await cdp.eval('(function(){ $("#btnProfileUpdate").click(); return true; })()');
  await sleep(400);
  let card = await cdp.eval(`(function(){
    return { open: !$('#confirmCardMask').hidden, title: $('#confirmCardTitle').textContent,
      lines: Array.from($('#confirmCardBody').children).map(function(x){return x.textContent}) };
  })()`);
  check('更新前弹确认卡并写明旧→新', card.open && card.title.indexOf('覆盖存档') >= 0
    && card.lines.some((l) => l.indexOf('M1') >= 0 && l.indexOf('M2') >= 0), card.lines[1]);
  check('改名（含输入框残留）必须写在卡片上，不静默发生',
    card.lines[0].indexOf('存档名') === 0 && (card.lines[0].indexOf('→') > 0 || card.lines[0].indexOf('保持') > 0), card.lines[0]);
  await cdp.eval('(function(){ $("#confirmCardCancel").click(); return true; })()');
  await sleep(300);
  let notOver = await cdp.eval('(function(){ var p=state.channelProfiles[0]; return p.channel.model; })()');
  check('取消后不覆盖', notOver === 'M1', notOver);
  await cdp.eval('(function(){ $("#btnProfileUpdate").click(); return true; })()');
  await sleep(350);
  await cdp.eval('(function(){ $("#confirmCardOk").click(); return true; })()');
  await sleep(350);
  let over = await cdp.eval('(function(){ var p=state.channelProfiles[0]; return { m: p.channel.model, at: p.savedAt }; })()');
  check('确认后按当前配置覆盖', over.m === 'M2' && over.at > 1, over);
  await cdp.eval('(function(){ $("#btnProfileDelete").click(); return true; })()');
  await sleep(350);
  let delCard = await cdp.eval('(function(){ return { open: !$("#confirmCardMask").hidden, t: $("#confirmCardTitle").textContent }; })()');
  check('删除前弹确认卡', delCard.open && delCard.t.indexOf('删除存档') >= 0, delCard.t);
  await cdp.eval('(function(){ $("#confirmCardOk").click(); return true; })()');
  await sleep(350);
  let del = await cdp.eval(`(function(){ return { n: state.channelProfiles.length, id: state.channelProfileId, model: state.channel.model, stored: JSON.parse(localStorage.getItem(${JSON.stringify(LS_PROFILES)})||'[]').length }; })()`);
  check('删除后少一条且解除关联', del.n === 1 && del.id === '' && del.stored === 1, del);
  check('删除存档不影响当前生效配置', del.model === 'M2', del.model);

  console.log('\n接入溯源：进指纹、进任务快照、都不带 Key');
  const trace = await cdp.eval(`(function(){
    var f1 = gradingConfigFingerprint();
    state.channel.model = '换一个模型';
    var f2 = gradingConfigFingerprint();
    var m = window.TaskArchive.buildManifest(state, { id: 'T1', examName: '测试考试' });
    var s = JSON.stringify(m.access);
    return { same: f1 === f2, access: m.access, leak: s.indexOf('K') >= 0 || s.indexOf('apiKey') >= 0, hasProfile: 'profile' in m.access };
  })()`);
  check('换模型会让指纹变化', trace.same === false);
  check('快照 access 只有三项且不含 Key', trace.hasProfile && !trace.leak, trace.access);

  console.log('\n刷新后恢复');
  await cdp.eval(`(function(){
    var list=[{id:'cpX', name:'刷新验证', savedAt:1, channel:{channel:'custom',baseUrl:'http://x/v1',apiKey:'',model:'MX',endpoint:'',authType:'bearer',extraHeaders:'',extraBody:'{"a":1}',temperature:0,maxTokens:100,timeoutMs:1000,maxRetries:0,concurrency:1,passMode:'single',recognitionEngine:'local',recogCompat:true,rememberKey:false,recognition:{baseUrl:'',apiKey:'',model:''}}}];
    localStorage.setItem(${JSON.stringify(LS_PROFILES)}, JSON.stringify(list));
    return true;
  })()`);
  await cdp.eval('location.reload()');
  await sleep(2400);
  const re = await cdp.eval(`(function(){
    document.querySelector('.module-tab[data-module="settings"]').click();
    var sel = $('#channelProfileSelect');
    return { n: state.channelProfiles.length, opts: sel.options.length, val: sel.value,
      extra: state.channelProfiles[0].channel.extraBody, pass: state.channelProfiles[0].channel.passMode };
  })()`);
  check('刷新后存档读回并进下拉', re.n === 1 && re.opts === 2, re);
  check('清洗保留附加参数与判分模式', re.extra === '{"a":1}' && re.pass === 'single', re);
  // 旧存档误写的 'single-pass' 别名（1.3.0）须归一成真值，否则套用会把单次调用改回两段
  const alias = await cdp.eval(`(function(){
    return normalizeChannelProfileChannel({channel:'custom',baseUrl:'http://x/v1',model:'MX',passMode:'single-pass'}).passMode;
  })()`);
  check('旧存档的 single-pass 别名归一为 single', alias === 'single', alias);

  /* ---------------- 按题号指定判分接入（1.3.1） ---------------- */
  console.log('\n按题号指定判分接入（1.3.1）');
  const LS_QCH = 'answer-sheet-grader.question-channels.v1';
  // 重播种：5 条可指定存档（cpB 未记 Key）+ 三道题，主通道用 cpA
  await cdp.eval(`(function(){
    var mk = function(id, name, model, rememberKey) {
      return { id: id, name: name, savedAt: 1, channel: {
        channel: 'custom', baseUrl: 'http://' + id + '/v1', apiKey: rememberKey ? 'k-' + id : '',
        model: model, endpoint: '', authType: 'bearer', extraHeaders: '', extraBody: '',
        temperature: 0, maxTokens: 100, timeoutMs: 1000, maxRetries: 0, concurrency: 1,
        passMode: 'two-pass', recognitionEngine: 'cloud', recogCompat: false, rememberKey: rememberKey,
        recognition: { baseUrl: '', apiKey: '', model: '' } } };
    };
    localStorage.setItem(${JSON.stringify(LS_PROFILES)}, JSON.stringify([
      mk('cpA', '云端主力', 'MA', true), mk('cpB', '本地无Key', 'MB', false),
      mk('cpC', '备用C', 'MC', true), mk('cpD', '备用D', 'MD', true), mk('cpE', '备用E', 'ME', true)
    ]));
    localStorage.setItem(${JSON.stringify(LS_SETTINGS)}, JSON.stringify({
      channel: { channel: 'custom', baseUrl: 'http://cpA/v1', apiKey: 'k-cpA', model: 'MA', passMode: 'two-pass', rememberKey: true },
      channelProfileId: 'cpA',
      grading: { questions: [
        { id: '16', type: 'ai', points: 4, standard: '略', rubric: { text: '答出要点得 4 分。' } },
        { id: '17', type: 'ai', points: 4, standard: '略', rubric: { text: '答出要点得 4 分。' } },
        { id: '18', type: 'exact', points: 2, standard: 'A', rubric: { text: '正确得 2 分；抄写扣 1 分。' } }
      ], materials: {}, confidenceThreshold: 0.75, rounding: 0.5, notes: '', subject: '', stage: '' }
    }));
    return 1;
  })()`);
  await cdp.eval('location.reload()');
  await sleep(2200);
  await cdp.eval(`(function(){
    document.querySelector('.module-tab[data-module="settings"]').click();
    return true;
  })()`);
  await sleep(200);

  const fresh = await cdp.eval(`(function(){
    var fold = document.querySelector('#qchFold');
    return { hasFold: !!fold, open: fold.open, enabled: document.querySelector('#qchEnabled').checked,
      disabled: document.querySelector('#qchEnabled').disabled,
      rows: document.querySelectorAll('#qchRules .qch-row').length,
      stored: localStorage.getItem(${JSON.stringify(LS_QCH)}) };
  })()`);
  check('进阶区默认收起、总开关默认关闭', fresh.hasFold && !fresh.open && !fresh.enabled && fresh.rows === 0, fresh);
  check('未开启时不写独立存储键', !fresh.stored || fresh.stored.indexOf('"enabled":true') < 0, fresh.stored);

  // 开启 + 加一条空规则：题号/存档没填 → 不落盘
  const afterAdd = await cdp.eval(`(function(){
    var chk = document.querySelector('#qchEnabled');
    chk.checked = true; chk.dispatchEvent(new Event('change'));
    document.querySelector('#btnQchAdd').click();
    return { rows: document.querySelectorAll('#qchRules .qch-row').length,
      stored: JSON.parse(localStorage.getItem(${JSON.stringify(LS_QCH)}) || '{}') };
  })()`);
  check('加一条空行留在表里继续编辑，不被清洗掉', afterAdd.rows === 1
    && JSON.stringify(afterAdd.stored.rules) === '[{"qid":"","profileId":""}]', afterAdd);

  // 填「16 → 云端主力」并加「18 → 备用C」
  const filled = await cdp.eval(`(function(){
    var rows = document.querySelectorAll('#qchRules .qch-row');
    var a = rows[0];
    a.querySelector('.qch-qid').value = '16';
    a.querySelector('.qch-qid').dispatchEvent(new Event('input'));
    a.querySelector('.qch-profile').value = 'cpA';
    a.querySelector('.qch-profile').dispatchEvent(new Event('change'));
    document.querySelector('#btnQchAdd').click();
    var b = document.querySelectorAll('#qchRules .qch-row')[1];
    b.querySelector('.qch-qid').value = '18';
    b.querySelector('.qch-qid').dispatchEvent(new Event('input'));
    b.querySelector('.qch-profile').value = 'cpC';
    b.querySelector('.qch-profile').dispatchEvent(new Event('change'));
    renderRules();
    return { stored: JSON.parse(localStorage.getItem(${JSON.stringify(LS_QCH)})),
      dots: Array.from(document.querySelectorAll('.rule-row-item')).map(function(row){
        var m = row.querySelector('.rule-row-model');
        return { qid: row.querySelector('.rule-row-qid').textContent, on: m.classList.contains('is-on'),
          text: m.textContent, w: Math.round(m.getBoundingClientRect().width) };
      }),
      unknown: document.querySelectorAll('#qchRules .qch-row.is-unknown').length };
  })()`);
  check('规则只存题号、存档 id 与存档名（不含地址与 Key）', JSON.stringify(filled.stored.rules)
    === '[{"qid":"16","profileId":"cpA","name":"云端主力"},{"qid":"18","profileId":"cpC","name":"备用C"}]', filled.stored);
  check('命中的题点亮红点、其余不点', JSON.stringify(filled.dots.map((d) => d.on)) === '[true,false,true]', filled.dots);
  check('红点不带文字且只有 8px 宽', filled.dots.every((d) => d.text === '' && d.w <= 12), filled.dots);
  // 行是五列网格：红点节点每行都在，否则第五个子元素会溢出网格、把 × 挤到第二行
  const rowGeo = await cdp.eval(`(function(){
    document.querySelector('.module-tab[data-module="grading"]').click();
    renderRules();
    var rows = Array.from(document.querySelectorAll('.rule-row-item'));
    return rows.map(function(row){
      var tag = row.querySelector('.rule-row-model');
      var del = row.querySelector('.del-btn').getBoundingClientRect();
      var open = row.querySelector('.rule-row-open').getBoundingClientRect();
      return { n: row.children.length, tagW: Math.round(tag.getBoundingClientRect().width),
        openW: Math.round(open.width), text: tag.textContent,
        sameLine: Math.abs(del.top - row.getBoundingClientRect().top) < 20 };
    });
  })()`);
  await sleep(300);
  check('每行都占五列且 × 不换行', rowGeo.every((r) => r.n === 5 && r.sameLine), rowGeo);
  check('红点不占文字宽度，题号那格仍是最宽', rowGeo.every((r) => r.tagW <= 12 && r.openW > 100), rowGeo);
  // 所用接入写进题目弹窗
  const editorReadout = await cdp.eval(`(function(){
    var rows = Array.from(document.querySelectorAll('.rule-row-item'));
    var idx = rows.findIndex(function(r){ return r.querySelector('.rule-row-qid').textContent === '18' });
    var on = rows[idx].querySelector('.rule-row-model').classList.contains('is-on');
    openQuestionEditor(idx);
    var read = document.querySelector('#questionEditorBody .q-editor-readonly');
    var text = read ? read.textContent : '';
    closeQuestionEditor();
    document.querySelector('.module-tab[data-module="settings"]').click();
    return { idx: idx, on: on, text: text };
  })()`);
  check('题目弹窗只读一行写明所用接入', editorReadout.on && editorReadout.text.indexOf('指定接入：备用C') === 0
    && editorReadout.text.indexOf('全局设置') >= 0, editorReadout);
  check('全部题号都能在本卷找到', filled.unknown === 0, filled);
  const noLeak = await cdp.eval(`(function(){
    var s = JSON.parse(localStorage.getItem(${JSON.stringify(LS_SETTINGS)}) || '{}');
    return { keys: Object.keys(s), raw: localStorage.getItem(${JSON.stringify(LS_SETTINGS)}) };
  })()`);
  check('按题规则不写进 settings.v1', noLeak.keys.indexOf('questionChannel') < 0
    && noLeak.raw.indexOf('questionChannel') < 0, noLeak.keys);

  // 上限：已有 4 组时，「添加一条」与「把草稿行指向第 5 个接入」都被拒
  const capped = await cdp.eval(`(function(){
    state.questionChannel = { enabled: true, rules: [
      { qid: '16', profileId: 'cpA', name: '云端主力' }, { qid: '18', profileId: 'cpC', name: '备用C' },
      { qid: '17', profileId: 'cpD', name: '备用D' }, { qid: '19', profileId: 'cpE', name: '备用E' },
      { qid: '20', profileId: '', name: '' }
    ] };
    saveQuestionChannels();
    renderQuestionChannels();
    var base = document.querySelectorAll('#qchRules .qch-row').length;
    document.querySelector('#btnQchAdd').click();
    var addRow = { rows: document.querySelectorAll('#qchRules .qch-row').length,
      notice: document.querySelector('#qchNotice').textContent };
    var rows = document.querySelectorAll('#qchRules .qch-row');
    var draft = rows[rows.length - 1];
    draft.querySelector('.qch-profile').value = 'cpB';
    draft.querySelector('.qch-profile').dispatchEvent(new Event('change'));
    var swap = { value: draft.querySelector('.qch-profile').value, count: questionChannelAccessCount(),
      notice: document.querySelector('#qchNotice').textContent };
    // 题号重复：保留原值并点名是哪一条，不静默合并两行
    var second = document.querySelectorAll('#qchRules .qch-row')[1];
    second.querySelector('.qch-qid').value = '17';
    second.querySelector('.qch-qid').dispatchEvent(new Event('input'));
    var dup = { value: second.querySelector('.qch-qid').value, notice: document.querySelector('#qchNotice').textContent,
      stored: JSON.parse(localStorage.getItem(${JSON.stringify(LS_QCH)})).rules };
    return { base: base, addRow: addRow, swap: swap, dup: dup };
  })()`);
  check('铺到 4 组接入 + 1 条草稿共 5 行', capped.base === 5, capped);
  check('第 5 个接入点「添加一条」被拒并给出办法', capped.addRow.rows === 5
    && capped.addRow.notice.indexOf('最多拆给 4 个不同接入') >= 0, capped.addRow);
  check('草稿行指向第 5 个接入也被拒且下拉回弹', capped.swap.value === '' && capped.swap.count === 4
    && capped.swap.notice.indexOf('最多拆给 4 个不同接入') >= 0, capped.swap);
  check('题号重复时保留原值并点名已配的行', capped.dup.value === '18' && capped.dup.notice.indexOf('已在第 3 条里配过') >= 0
    && JSON.stringify(capped.dup.stored.map((r) => r.qid)) === '["16","18","17","19","20"]', capped.dup);

  // 解析：缺 Key 与存档被删都只提示不拦分，没填完的草稿行当没配过
  const resolved = await cdp.eval(`(function(){
    state.questionChannel = { enabled: true, rules: [
      { qid: '16', profileId: 'cpA' }, { qid: '18', profileId: 'cpC' },
      { qid: '17', profileId: 'cpB' }, { qid: '19', profileId: 'cpGone' }, { qid: '', profileId: 'cpD' }
    ] };
    saveQuestionChannels();
    var r = resolveQuestionChannels();
    return { kept: r.rules.map(function(x){ return { qid: x.qid, model: x.channel.model, hasKey: !!x.channel.apiKey } }),
      skipped: r.skipped,
      pass: r.rules.map(function(x){ return x.channel.passMode }) };
  })()`);
  check('解析出的规则带完整通道且判分模式跟主通道', resolved.kept.length === 2 && resolved.pass.every((p) => p === 'two-pass')
    && resolved.kept.every((x) => x.hasKey), resolved);
  check('缺 Key 与存档被删都只提示不拦分', resolved.skipped.length === 2
    && resolved.skipped[0].reason.indexOf('API Key') >= 0 && resolved.skipped[1].reason.indexOf('已删除') >= 0, resolved.skipped);
  const qchTrace = await cdp.eval('JSON.stringify(questionChannelTrace())');
  check('留痕与指纹都不含 Key 也不含存档 id', qchTrace.indexOf('k-cp') < 0 && qchTrace.indexOf('cpA') < 0, qchTrace);

  // 单次调用模式：进阶区说明不生效
  const singleMode = await cdp.eval(`(function(){
    state.channel.passMode = 'single';
    renderQuestionChannels();
    var hint = document.querySelector('.qch-disabled-hint');
    state.channel.passMode = 'two-pass';
    renderQuestionChannels();
    return { text: hint ? hint.textContent : '' };
  })()`);
  check('单次调用模式给出「不会生效」说明', singleMode.text.indexOf('单次调用') >= 0 && singleMode.text.indexOf('不会生效') >= 0, singleMode);

  // 软限制：进行中锁定，结束后解锁
  const lock = await cdp.eval(`(function(){
    state.runStage = 'running'; renderRunButton();
    var on = { enabled: document.querySelector('#qchEnabled').disabled, add: document.querySelector('#btnQchAdd').disabled,
      qid: document.querySelector('.qch-qid').disabled, hint: (document.querySelector('.qch-disabled-hint') || {}).textContent || '' };
    state.runStage = 'idle'; renderRunButton();
    var off = { enabled: document.querySelector('#qchEnabled').disabled, add: document.querySelector('#btnQchAdd').disabled,
      qid: document.querySelector('.qch-qid').disabled };
    return { on: on, off: off };
  })()`);
  check('阅卷进行中规则表锁定并说明解锁办法', lock.on.enabled && lock.on.add && lock.on.qid && lock.on.hint.indexOf('锁定') >= 0, lock.on);
  check('结束或暂停后恢复可编辑', !lock.off.enabled && !lock.off.qid, lock.off);

  // 删除存档后：行标出「存档已删除」，规则仍保留原 id 不错配
  const gone = await cdp.eval(`(function(){
    state.channelProfiles = state.channelProfiles.filter(function(p){ return p.id !== 'cpA' });
    renderChannelProfiles(); renderRules();
    var sel = document.querySelectorAll('#qchRules .qch-profile')[0];
    var rows = Array.from(document.querySelectorAll('.rule-row-item'));
    var hit = rows.findIndex(function(r){ return r.querySelector('.rule-row-model').classList.contains('is-on') });
    openQuestionEditor(hit);
    var text = (document.querySelector('#questionEditorBody .q-editor-readonly') || {}).textContent || '';
    closeQuestionEditor();
    return { opt: sel.options[sel.selectedIndex].textContent, hit: hit, readout: text };
  })()`);
  check('存档被删时下拉标明、红点仍在、弹窗说明已回主模型', gone.opt.indexOf('已删除') >= 0 && gone.hit >= 0
    && gone.readout.indexOf('已删除') >= 0 && gone.readout.indexOf('回到主模型') >= 0, gone);

  cdp.ws.close();
  console.log('\n失败 ' + failures + ' 项');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('检查脚本异常:', e.message); process.exit(1); });
