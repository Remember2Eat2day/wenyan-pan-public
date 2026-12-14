'use strict';
/**
 * 端到端验证两项新功能：node test/new-features-check.js
 *  1) 「识别题号」弹窗 → 识别/补录题号 → 生成题目条目到题目清单
 *  2) 「文砚阅卷助手」对话 → 草稿 → 复用 /api/reference 生成细则 → 确认后写回题目 → 重启后仍保留
 * 使用演示通道，不访问外部模型；需本机 Edge，CDP 驱动。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = Number(process.env.NEW_FEATURE_PORT || 5189);
const CDP_PORT = Number(process.env.NEW_FEATURE_CDP || 9246);
const APP_URL = 'http://127.0.0.1:' + PORT + '/';
const browserProfile = require('./browser-profile.js');
const PROFILE = browserProfile.cleanupOnExit(browserProfile.make('new-features'));
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); }
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new Cdp(ws);
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && c.waiting.has(msg.id)) {
        const { resolve, reject } = c.waiting.get(msg.id);
        c.waiting.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error('timeout ' + method)); } }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true
    });
    if (r.exceptionDetails) {
      throw new Error(JSON.stringify(r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text));
    }
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (_) {} }
}

async function openBrowser() {
  const args = ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + PROFILE, 'about:blank'];
  const proc = spawn(EDGE, args, { stdio: 'ignore' });
  for (let i = 0; i < 40; i++) {
    try { await getJSON('http://127.0.0.1:' + CDP_PORT + '/json'); return proc; }
    catch (_) { await sleep(250); }
  }
  throw new Error('CDP 未就绪');
}
async function closeBrowser(proc) {
  if (proc && !proc.killed) { try { proc.kill(); } catch (_) {} }
  await sleep(500);
}
async function connectPage() {
  const targets = await getJSON('http://127.0.0.1:' + CDP_PORT + '/json');
  const page = targets.find((t) => t.type === 'page');
  const cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return cdp;
}

(async () => {
  const server = require('../server.js');
  const h = await server.start({ port: PORT, host: '127.0.0.1', quiet: true });
  console.log('服务端口:', h.port);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
  const browser = await openBrowser();
  const cdp = await connectPage();
  await cdp.eval('location.href = ' + JSON.stringify(APP_URL));
  await sleep(2200);
  await cdp.eval('localStorage.clear()');
  await cdp.eval('location.reload()');
  await sleep(2200);
  // 演示通道阅卷前有确认弹窗：脚本里一律按「仍要演示」处理，避免原生弹窗卡住 CDP
  await cdp.eval('window.confirm = function(){ return true; }');

  let ok = true;
  const check = (name, cond, detail) => {
    console.log((cond ? '  ✓ ' : '  ✗ ') + name + (detail === undefined ? '' : ' → ' + JSON.stringify(detail)));
    if (!cond) ok = false;
  };

  // ---------- 优化点 1：识别题号 ----------
  console.log('\n[识别题号 → 生成题目条目]');
  const detectUi = await cdp.eval(`(function(){
    state.channel.channel = 'demo';
    state.grading.questions = [];
    state.files = [{ id:'f1', name:'样例.png', dataUrl:'${PNG}', width:600, height:900, status:'pending' }];
    state.activeFileId = 'f1';
    renderRules(); renderSheetList(); renderPreview();
    return {
      btn: !!document.getElementById('btnQidDetect'),
      modal: !!document.getElementById('qidDetectModal')
    };
  })()`);
  check('识别题号入口与弹窗存在', detectUi.btn && detectUi.modal, detectUi);

  const detected = await cdp.eval(`(async function(){
    const origFetch = window.fetch;
    let call = 0;
    window.fetch = async function(url, opts){
      const u = String(url);
      if (u.indexOf('/api/qid-detect') >= 0) {
        call += 1;
        const qids = call === 1
          ? [{qid:'16（1）',score:6}]
          : call === 2
            ? [{qid:'（2）',score:6},{qid:'（3）',score:null}]
            : [{qid:'17',score:null},{qid:'（1）',score:4}];
        return new Response(JSON.stringify({ok:true,qids}), {status:200,headers:{'Content-Type':'application/json'}});
      }
      return origFetch.apply(this, arguments);
    };
    cropQidDataUrl = async function(){ return '${PNG}'; };
    try {
      openQidDetectModal();
      qidDetectState.regions = [
        {id:'r1',rect:{x:0,y:0,w:0.34,h:0.4},baseHint:'',status:'pending',count:0},
        {id:'r2',rect:{x:0.34,y:0,w:0.33,h:0.4},baseHint:'',status:'pending',count:0},
        {id:'r3',rect:{x:0.67,y:0,w:0.33,h:0.4},baseHint:'',status:'pending',count:0}
      ];
      renderQidRegionList();
      await runQidDetect();
      const rows = Array.from(document.querySelectorAll('#qidDetectResults .qid-detect-row')).map(function(row){
        return {
          id: row.querySelector('.qid-detect-input').value,
          points: Number(row.querySelector('.qid-score-input').value),
          checked: row.querySelector('input[type=checkbox]').checked,
          disabled: row.querySelector('input[type=checkbox]').disabled,
          status: row.querySelector('.qid-detect-tag:last-of-type').textContent
        };
      });
      const second = rows.find(x=>x.id==='16（2）');
      if (second) {
        const row = Array.from(document.querySelectorAll('#qidDetectResults .qid-detect-row'))
          .find(r=>r.querySelector('.qid-detect-input').value==='16（2）');
        row.querySelector('.qid-score-input').value = '7';
      }
      applyDetectedQids();
      return {
        rows,
        call,
        regionStatus: qidDetectState.regions.map(r=>r.status),
        regionCounts: qidDetectState.regions.map(r=>r.count),
        questions: state.grading.questions.map(q=>({id:q.id,points:q.points})),
        modalHidden: document.getElementById('qidDetectModal').hidden
      };
    } finally {
      window.fetch = origFetch;
    }
  })()`);
  const q16_1 = detected.questions.find((x) => x.id === '16（1）');
  const q16_2 = detected.questions.find((x) => x.id === '16（2）');
  const q16_3 = detected.questions.find((x) => x.id === '16（3）');
  const q17_1 = detected.questions.find((x) => x.id === '17（1）');
  const parentRow = detected.rows.find((x) => x.id === '17');
  check('多区域按序识别、跨区域裸小问归入正确大题、遇 17 后切换上下文且母题不生成',
    detected.call === 3 && detected.regionStatus.every((s) => s === 'done')
      && !!q16_1 && q16_1.points === 6
      && !!q16_2 && q16_2.points === 7
      && !!q16_3 && q16_3.points === 2
      && !!q17_1 && q17_1.points === 4
      && parentRow && parentRow.disabled && !parentRow.checked
      && detected.questions.length === 4
      && detected.modalHidden,
    detected);

  const dup = await cdp.eval(`(function(){
    openQidDetectModal();
    addQidDetectRow('16(2)', '新题号');
    addQidDetectRow('18', '新题号');
    applyDetectedQids();
    return state.grading.questions.map(q=>q.id);
  })()`);
  check('已存在题号被跳过，新题号仍写入',
    dup.filter((x) => x === '16(2)').length === 0 && dup.indexOf('18') >= 0, dup);

  console.log('\n[开始 / 停止阅卷状态机]');
  const runCtrl = await cdp.eval(`(async function(){
    const prevQuestions = JSON.parse(JSON.stringify(state.grading.questions));
    const prevFiles = JSON.parse(JSON.stringify(state.files));
    const prevMode = state.columnMode;
    state.channel.channel = 'demo';
    state.columnMode = 'region';
    state.files = [{ id:'f1', name:'状态机.png', dataUrl:'${PNG}', width:600, height:900, status:'pending' }];
    state.grading.questions = [{ id:'16', label:'', type:'ai', points:10, standard:'', rubric:{text:''} }];
    state.activeFileId = 'f1';
    const cv=document.createElement('canvas');cv.width=600;cv.height=900;
    state.files[0]._srcInfo={canvas:cv,width:600,height:900};
    state.annotate.byGroup[annoKeyOf(buildAllGroups()[0])]={1:[{page:1,x:.1,y:.1,w:.7,h:.6,qid:'16',part:1}]};
    renderRules(); renderSheetList(); renderRunButton();
    const origFetch = window.fetch;
    let streamStarted = false;
    window.fetch = async function(url, opts){
      if (String(url).indexOf('/api/analyze') >= 0) {
        return new Response(new ReadableStream({
          start(c){
            streamStarted = true;
            if (opts && opts.signal) opts.signal.addEventListener('abort', function(){
              try { c.error(new DOMException('Aborted','AbortError')); } catch(e){}
            });
          }
        }), {status:200, headers:{'Content-Type':'text/event-stream'}});
      }
      return origFetch.apply(this, arguments);
    };
    try {
      document.getElementById('btnRun').click();
      await new Promise(r=>setTimeout(r,180));
      const running = {
        text: document.getElementById('btnRun').textContent,
        cls: document.getElementById('btnRun').className,
        disabled: document.getElementById('btnRun').disabled,
        stage: state.runStage,
        streamStarted
      };
      document.getElementById('btnRun').click();
      await new Promise(r=>setTimeout(r,250));
      const stopped = {
        text: document.getElementById('btnRun').textContent,
        cls: document.getElementById('btnRun').className,
        disabled: document.getElementById('btnRun').disabled,
        stage: state.runStage,
        notice: document.getElementById('runNotice').textContent,
        fileStatus: state.files[0].status,
        abortLeft: !!state.runAbort
      };
      return {running, stopped};
    } finally {
      window.fetch = origFetch;
      state.runStage = 'idle'; state.runAbort = null; renderRunButton();
      state.grading.questions = prevQuestions;
      state.files = prevFiles;
      state.columnMode = prevMode;
      renderRules(); renderSheetList();
    }
  })()`);
  check('运行中按钮变红色中断入口，停止后复位并保留已完成结果',
    /暂停|停止/.test(runCtrl.running.text) && runCtrl.running.cls.indexOf('btn-danger') >= 0
      && !runCtrl.running.disabled && runCtrl.running.stage === 'running' && runCtrl.running.streamStarted
      && /继续|开始/.test(runCtrl.stopped.text) && runCtrl.stopped.cls.indexOf('btn-primary') >= 0
      && !runCtrl.stopped.disabled && runCtrl.stopped.stage === 'idle'
      && /暂停|停止/.test(runCtrl.stopped.notice)
      && runCtrl.stopped.fileStatus === 'stopped' && !runCtrl.stopped.abortLeft,
    runCtrl);

  // ---------- 优化点 2：文砚阅卷助手 ----------
  console.log('\n[文砚阅卷助手]');
  const assistantUi = await cdp.eval(`(function(){
    switchModule('assistant');
    return {
      active: document.querySelector('.module.active').dataset.module,
      memory: !!document.getElementById('assistantMemoryInput') && !!document.getElementById('btnAssistantMemoryManage'),
      drafts: !!document.getElementById('assistantDrafts')
    };
  })()`);
  check('第四个主模块可切换且控件齐全',
    assistantUi.active === 'assistant' && assistantUi.memory && assistantUi.drafts, assistantUi);

  const modelUi = await cdp.eval(`(async function(){
    const bar = !!document.getElementById('assistantModelBar');
    const demoName = document.getElementById('assistantModelName').textContent;
    const demoStatus = document.getElementById('assistantModelStatus').textContent;
    const demoClass = document.getElementById('assistantModelStatus').className;
    state.channel.channel = 'custom';
    state.channel.baseUrl = '';
    state.channel.model = '';
    applyChannelVisibility();
    const missingStatus = document.getElementById('assistantModelStatus').textContent;
    const missingClass = document.getElementById('assistantModelStatus').className;
    state.channel.channel = 'demo';
    applyChannelVisibility();
    await checkAssistantModel();
    return {
      bar,
      demoName,
      demoStatus,
      demoClass,
      missingStatus,
      missingClass,
      recheckStatus: document.getElementById('assistantModelStatus').textContent,
      recheckClass: document.getElementById('assistantModelStatus').className,
      layout: getComputedStyle(document.querySelector('.assistant-side')).display,
      memGrow: getComputedStyle(document.querySelector('.assistant-memory-panel')).flexGrow,
      draftsGrow: getComputedStyle(document.querySelector('.assistant-drafts-panel')).flexGrow,
      memH: Math.round(document.querySelector('.assistant-memory-panel').getBoundingClientRect().height),
      draftsH: Math.round(document.querySelector('.assistant-drafts-panel').getBoundingClientRect().height),
      actionsInHead: !!document.querySelector('.assistant-drafts-head #btnAssistantApplyAll')
    };
  })()`);
  check('底部模型状态区显示模型/连接情况并给出异常提示',
    modelUi.bar && modelUi.demoName.indexOf('演示通道') >= 0
      && modelUi.demoStatus.indexOf('无需外部模型') >= 0 && modelUi.demoClass.indexOf('is-ok') >= 0
      && modelUi.missingStatus.indexOf('缺少') >= 0 && modelUi.missingClass.indexOf('is-warn') >= 0
      && modelUi.recheckClass.indexOf('is-ok') >= 0,
    modelUi);
  // 现为「记忆整块完整展示 + 剩余高度全部给草稿」，不再按 30/70 固定比例（styles.css 后段覆盖 3/7）
  check('助手左侧上下分栏：记忆面板不压缩、草稿面板吃掉剩余高度，且草稿按钮位于标题栏',
    modelUi.layout === 'flex' && modelUi.memGrow === '0' && Number(modelUi.draftsGrow) >= 1
      && modelUi.memH > 100 && modelUi.draftsH > modelUi.memH
      && modelUi.actionsInHead,
    { layout: modelUi.layout, memGrow: modelUi.memGrow, draftsGrow: modelUi.draftsGrow,
      memH: modelUi.memH, draftsH: modelUi.draftsH, actionsInHead: modelUi.actionsInHead });

  const chatUi = await cdp.eval(`(function(){
    const outer = document.getElementById('assistantMessages');
    const scroll = document.getElementById('assistantMessagesScroll');
    if (!outer || !scroll) return { hasScroll: false };
    const cs = getComputedStyle(scroll);
    const sample = document.createElement('div');
    sample.className = 'assistant-msg-text';
    scroll.appendChild(sample);
    const font = getComputedStyle(sample).fontFamily;
    sample.remove();
    return {
      hasScroll: true,
      outerOverflow: getComputedStyle(outer).overflow,
      overflow: cs.overflow,
      mask: cs.maskImage || cs.webkitMaskImage || '',
      gutter: cs.scrollbarGutter,
      font: font
    };
  })()`);
  check('会话滚动层与聊天正文字体',
    chatUi.hasScroll && chatUi.outerOverflow === 'hidden' && chatUi.overflow === 'auto'
      && chatUi.mask.indexOf('gradient') >= 0 && chatUi.gutter === 'stable'
      && chatUi.font.indexOf('Noto Sans CJK SC') >= 0 && chatUi.font.indexOf('宋体') < 0,
    chatUi);

  const quickMemory = await cdp.eval(`(function(){
    state.assistant.memory = MemoryStore.normalizeMemory({});
    document.getElementById('assistantMemoryCategory').value = 'material';
    document.getElementById('assistantMemoryInput').value = '材料题先判断是否照抄原文';
    addAssistantMemoryFromForm(false);
    const leftText = document.querySelector('.assistant-memory-panel .panel-body').textContent;
    const hiddenInLeft = leftText.indexOf('材料题先判断是否照抄原文') < 0;
    openAssistantMemoryModal();
    const modalText = document.getElementById('assistantMemoryList').textContent;
    const cats = Array.from(document.querySelectorAll('#assistantMemoryCats .assistant-memory-cat')).map(b=>b.textContent);
    const manageCount = document.getElementById('btnAssistantMemoryManage').textContent;
    closeAssistantMemoryModal();
    return {
      hiddenInLeft,
      inModal: modalText.indexOf('材料题先判断是否照抄原文') >= 0,
      cats,
      manageCount,
      items: state.assistant.memory.items.map(x=>({category:x.category,text:x.text}))
    };
  })()`);
  check('长期记忆快捷添加后左侧隐藏全文，管理弹窗按类别呈现',
    quickMemory.hiddenInLeft && quickMemory.inModal && quickMemory.cats.length >= 6
      && quickMemory.manageCount.indexOf('（1）') >= 0
      && quickMemory.items.length === 1 && quickMemory.items[0].category === 'material',
    quickMemory);

  const manageActions = await cdp.eval(`(function(){
    function fresh(){ return document.querySelector('#assistantMemoryList .assistant-memory-item'); }
    function clickText(t){
      const b = Array.from(fresh().querySelectorAll('button')).find(x=>x.textContent===t);
      if (!b) throw new Error('按钮未找到: ' + t);
      b.click();
    }
    openAssistantMemoryModal();
    clickText('编辑');
    fresh().querySelector('textarea').value = '材料题禁止整段照抄原文';
    clickText('保存');
    const edited = fresh().textContent.indexOf('材料题禁止整段照抄原文') >= 0;
    fresh().querySelector('select').value = 'rule';
    clickText('改类');
    const recategorized = state.assistant.memory.items[0].category;
    clickText('停用');
    const disabled = state.assistant.memory.items[0].enabled === false;
    clickText('启用');
    window.confirm = function(){ return true; };
    clickText('删除');
    const afterDelete = state.assistant.memory.items.length;
    closeAssistantMemoryModal();
    return { edited, recategorized, disabled, afterDelete };
  })()`);
  check('管理弹窗可编辑、改类、停用与删除单条记忆',
    manageActions.edited && manageActions.recategorized === 'rule'
      && manageActions.disabled && manageActions.afterDelete === 0,
    manageActions);

  const dynamicCats = await cdp.eval(`(function(){
    function rows(){ return Array.from(document.querySelectorAll('#assistantMemoryCats .assistant-memory-cat-row')); }
    function rowOf(label){
      return rows().find(r => Array.from(r.querySelectorAll('button')).some(b => b.textContent.indexOf(label) === 0));
    }
    function rowClick(label, text){
      const row = rowOf(label);
      if (!row) throw new Error('分类行未找到: ' + label);
      const btn = Array.from(row.querySelectorAll('button')).find(b => b.textContent === text);
      if (!btn) throw new Error('分类按钮未找到: ' + text);
      btn.click();
    }
    function editSave(value){
      const input = document.querySelector('.assistant-memory-cat-edit input');
      input.value = value;
      const save = Array.from(document.querySelectorAll('.assistant-memory-cat-edit button')).find(b => b.textContent === '保存');
      save.click();
    }
    window.confirm = function(){ return true; };

    state.assistant.memory = MemoryStore.normalizeMemory({});
    saveSettings();
    openAssistantMemoryModal();
    document.querySelector('.assistant-memory-cat-add').click();
    editSave('错题归因');

    const custom = MemoryStore.getCategories(state.assistant.memory).find(c => !c.builtin);
    const inSelects = Array.from(document.querySelectorAll('#assistantMemoryModalCategory option')).some(o => o.value === custom.key)
      && Array.from(document.querySelectorAll('#assistantMemoryCategory option')).some(o => o.value === custom.key);

    document.getElementById('assistantMemoryModalCategory').value = custom.key;
    document.getElementById('assistantMemoryModalInput').value = '错因归入审题不清';
    document.getElementById('btnAssistantMemoryModalAdd').click();
    const storedKey = state.assistant.memory.items[0] && state.assistant.memory.items[0].category;

    rowClick('错题归因', '改名');
    editSave('审题错因');
    const renamedLabel = MemoryStore.categoryLabel(state.assistant.memory, custom.key);
    const keptKey = state.assistant.memory.items[0] && state.assistant.memory.items[0].category;
    const itemText = state.assistant.memory.items[0] && state.assistant.memory.items[0].text;

    rowClick('审题错因', '删除');
    const blockedNotice = document.getElementById('assistantNotice').textContent;
    const stillExists = !!MemoryStore.getCategories(state.assistant.memory).find(c => c.key === custom.key);

    state.assistant.memory.items = [];
    saveSettings();
    renderAssistant();
    openAssistantMemoryModal();
    rowClick('审题错因', '删除');
    const removed = !MemoryStore.getCategories(state.assistant.memory).find(c => c.key === custom.key);
    closeAssistantMemoryModal();
    return { customKey: custom.key, inSelects, storedKey, renamedLabel, keptKey, itemText, blockedNotice, stillExists, removed };
  })()`);
  check('长期记忆分类可新增、改名，非空分类拒绝删除、空分类可删除',
    dynamicCats.inSelects && dynamicCats.storedKey === dynamicCats.customKey
      && dynamicCats.renamedLabel === '审题错因' && dynamicCats.keptKey === dynamicCats.customKey
      && dynamicCats.itemText === '错因归入审题不清'
      && dynamicCats.blockedNotice.indexOf('请先改类') >= 0 && dynamicCats.stillExists && dynamicCats.removed,
    dynamicCats);

  const chatted = await cdp.eval(`(async function(){
    document.getElementById('assistantInput').value =
      '16（1）材料：材料一讲唐代赋税。标准答案：两税法改变征税标准。以后历史材料题都先判断是否照抄原文，记住。';
    await assistantSend();
    return {
      history: state.assistant.history.map(h=>h.role),
      drafts: state.assistant.drafts.map(d=>({qid:d.qid, answer:d.answer, hasRequirements:Object.prototype.hasOwnProperty.call(d,'requirements')})),
      pending: !!(state.assistant.pendingMemory && state.assistant.pendingMemory.suggestions && state.assistant.pendingMemory.suggestions.length),
      suggestionInMemory: !!document.querySelector('#assistantMemorySuggestions .pending-memory-row'),
      suggestionInDrafts: !!document.querySelector('#assistantDrafts .pending-memory-row')
    };
  })()`);
  check('助手能识别材料/答案并生成草稿与记忆建议，且不生成总体要求',
    chatted.history.length === 2 && chatted.drafts.length >= 1
      && chatted.drafts[0].answer.indexOf('两税法') >= 0 && !!chatted.pending
      && chatted.drafts.every(d=>!d.hasRequirements),
    chatted);
  check('记忆建议出现在上半区长期记忆面板而非待应用结果',
    chatted.suggestionInMemory && !chatted.suggestionInDrafts,
    { inMemory: chatted.suggestionInMemory, inDrafts: chatted.suggestionInDrafts });

  const generated = await cdp.eval(`(async function(){
    await generateAssistantDrafts();
    return state.assistant.drafts.map(d=>({qid:d.qid, rubricLen:String(d.rubric||'').length}));
  })()`);
  check('草稿可复用参考答案接口生成细则',
    generated.length >= 1 && generated[0].rubricLen > 0, generated);

  const applied = await cdp.eval(`(function(){
    window.confirm = function(){ return true; };
    const d = state.assistant.drafts[0];
    const beforeNotes = state.grading.notes || '';
    const done = applyAssistantDraft(d.id);
    const q = state.grading.questions.find(x=>x.id===d.qid) || state.grading.questions.find(x=>x.id==='16（1）');
    openMemorySuggestionModal();
    const btn = Array.from(document.querySelectorAll('#memorySuggestionBody button')).find(b=>b.textContent==='采纳');
    if (btn) btn.click();
    return {
      done,
      applied: d.applied,
      standard: q ? q.standard : '',
      rubricLen: q && q.rubric ? String(q.rubric.text||'').length : 0,
      material: (state.grading.materials['16']||'').slice(0,20),
      notesChanged: state.grading.notes !== beforeNotes,
      memory: (state.assistant.memory.items || []).map(x=>x.text).join(' ').slice(0,40)
    };
  })()`);
  check('确认后写回标准答案/细则/材料，不改老师总体说明，并采纳记忆',
    applied.done && applied.applied && applied.standard.indexOf('两税法') >= 0
      && applied.rubricLen > 0 && applied.material.length > 0 && !applied.notesChanged
      && applied.memory.length > 0, applied);

  // 助手应用后：参考答案条目即时同步；手改条目保留并标记（模块 UI 已下线，只验数据层）
  const synced = await cdp.eval(`(function(){
    const d = state.assistant.drafts.find(x=>normalizeQid(x.qid)===normalizeQid('16（1）')) || state.assistant.drafts[0];
    state.reference.items = [
      { qid:'16（1）', standard:'旧答案A', rubric:'旧细则A', qidMode:'exact', edited:false },
      { qid:'16（1）', standard:'旧答案B', rubric:'旧细则B', qidMode:'exact', edited:true }
    ];
    d.applied = false;
    d.answer = '批改答案X';
    d.rubric = '批改细则X';
    applyAssistantDraft(d.id);
    const beforeAdopt = JSON.parse(JSON.stringify(state.reference.items[1]));
    return {
      auto: state.reference.items[0],
      manual: beforeAdopt
    };
  })()`);
  check('助手应用后参考答案即时同步，手改条目保留并标记待更新',
    synced.auto.standard === '批改答案X' && synced.auto.rubric === '批改细则X'
      && synced.auto.syncedFromAssistant === true
      && synced.manual.standard === '旧答案B' && synced.manual.assistantUpdated === true
      && synced.manual.assistantStandard === '批改答案X', synced);

  // 草稿二级弹窗编辑与行状态刷新
  const draftModal = await cdp.eval(`(function(){
    const opener = document.querySelector('#assistantDrafts .assistant-draft-open');
    if (!opener) return { ok:false, reason:'no-opener' };
    opener.click();
    const ta = document.querySelector('#draftEditorModal .ref-text');
    if (!ta) return { ok:false, reason:'no-textarea' };
    ta.value = '弹窗中修改的材料';
    ta.dispatchEvent(new Event('input',{bubbles:true}));
    const rowStatus = document.querySelector('#assistantDrafts .assistant-draft-status').textContent;
    document.querySelector('#btnDraftEditorDone').click();
    return { ok:true, material: state.assistant.drafts[0].material, rowStatus, closed: document.querySelector('#draftEditorModal').hidden };
  })()`);
  check('待应用结果改为按行清单 + 弹窗编辑', draftModal.ok && draftModal.material === '弹窗中修改的材料'
    && draftModal.rowStatus.indexOf('材料✓') >= 0 && draftModal.closed, draftModal);

  await cdp.eval('saveSettings()');
  await cdp.eval('location.reload()');
  await sleep(2200);
  // 演示通道阅卷前有确认弹窗：脚本里一律按「仍要演示」处理，避免原生弹窗卡住 CDP
  await cdp.eval('window.confirm = function(){ return true; }');
  const persisted = await cdp.eval(`(function(){
    return {
      module: state.module,
      history: state.assistant.history.length,
      drafts: state.assistant.drafts.length,
      applied: state.assistant.drafts.filter(d=>d.applied).length,
      memoryLen: (state.assistant.memory.items || []).length,
      questions: state.grading.questions.map(q=>q.id)
    };
  })()`);
  // 刷新只恢复数据，不恢复当前模块（程序固定从「答卷导入」打开），所以不断言 module
  check('刷新后助手会话、草稿、长期记忆与题目清单仍保留',
    persisted.history === 2 && persisted.drafts >= 1
      && persisted.applied >= 1 && persisted.memoryLen > 0
      && persisted.questions.indexOf('18') >= 0, persisted);

  // ---------- 本轮：数据完整性与交互改进 ----------
  console.log('\n[数据完整性与交互改进]');
  const statusWords = await cdp.eval(`(function(){
    return { subjCorrect: statusText('correct', false), subjWrong: statusText('wrong', false),
             objCorrect: statusText('correct', true), objWrong: statusText('wrong', true),
             review: statusText('review', false) };
  })()`);
  check('主观题状态中性、客观题保留正确错误',
    statusWords.subjCorrect === '得分' && statusWords.subjWrong === '未得分'
      && statusWords.objCorrect === '正确' && statusWords.objWrong === '错误'
      && statusWords.review === '待复核（历史数据）', statusWords);

  // 人工校正写入稳定键：构造一份答题卡，保存校正后刷新验证读回
  await cdp.eval(`(function(){
    state.channel.channel = 'demo';
    state.files = [{ id:'rand-id-1', name:'程同学.png', dataUrl:'${PNG}', width:600, height:900,
      status:'done', result:{ sheetId:'rand-id-1', name:'程同学.png', status:'done',
        results:[{ qid:'16（1）', score:3, points:6, status:'wrong', studentAnswer:'', standard:'', confidence:0.9 }],
        counts:{} } }];
    state.columnMode = 'region';
    const g = buildGroups()[0];
    const corr = correctionsFor(g);
    corr['16（1）'] = { answer:'人工订正答案', score:5, status:'manual', note:'按要点给分' };
    saveSettings();
  })()`);
  const corrKeyBefore = await cdp.eval(`(function(){
    return { keys: Object.keys(state.corrections), stable: corrKeyOf(buildGroups()[0]) };
  })()`);
  check('人工校正写入「稳定答卷 ID 和页数」稳定键',
    corrKeyBefore.stable === 'sheet:rand-id-1:1' && corrKeyBefore.keys.indexOf('sheet:rand-id-1:1') >= 0, corrKeyBefore);

  await cdp.eval('location.reload()');
  await sleep(2200);
  // 演示通道阅卷前有确认弹窗：脚本里一律按「仍要演示」处理，避免原生弹窗卡住 CDP
  await cdp.eval('window.confirm = function(){ return true; }');
  const corrAfter = await cdp.eval(`(function(){
    state.files = [{ id:'rand-id-2', sheetId:'rand-id-1', name:'程同学.png', dataUrl:'${PNG}', width:600, height:900,
      status:'done', result:{ sheetId:'rand-id-2', name:'程同学.png', status:'done',
        results:[{ qid:'16（1）', score:0, points:6, status:'wrong', studentAnswer:'', standard:'', confidence:0.9 }],
        counts:{} } }];
    const g = buildGroups()[0];
    const merged = combinedResults(g)[0];
    return { keys: Object.keys(state.corrections), stable: corrKeyOf(g),
             score: merged.score, answer: merged.studentAnswer, edited: merged.edited, status: merged.status };
  })()`);
  check('恢复原答卷后按稳定键找回人工校正（跨刷新、group.id 变化）',
    corrAfter.score === 5 && corrAfter.answer === '人工订正答案' && corrAfter.edited === true
      && corrAfter.status === 'manual', corrAfter);

  if (process.env.CHAT_SHOT) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.eval(`(function(){
      switchModule('assistant');
      const long = '都重庆、图三商行知等迎毛泽东赴重庆谈判（1945）、图四抗战胜利纪念碑（1950年改为解放碑）、图五三线建设国营长江机器厂（江津）、图六千厮门大桥与洪崖洞（现在）。18题的图片信息、评分细则和参考范文均已齐备，无需改动。第二卷三题配置完整，可以开始阅卷；如需调整请告诉我具体条目。';
      state.assistant.history = [
        { role:'user', content: long },
        { role:'assistant', content: long },
        { role:'user', content: '以后记住，按照答案或者试题材料生成题目或细则时，如16题后续有（1）（2）（3），则是存在16（1）、16（2）、16（3）三个题。不应该被识别出单独的“16”题。只有在题号后不存在（1）（2）（3）等小问题号时，才说明这一题只有一个问，才单独表示为如“18”题。能理解我的意思吗？' },
        { role:'assistant', content: long }
      ];
      renderAssistantMessages();
    })()`);
    await sleep(300);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(process.env.CHAT_SHOT, Buffer.from(shot.data, 'base64'));
  }

  console.log(ok ? '\n✅ 通过：两项新功能及本轮改进端到端流程正常' : '\n❌ 失败：存在不符合预期的项');
  cdp.close();
  await closeBrowser(browser);
  await server.stop();
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error('验证异常:', e); process.exit(2); });
