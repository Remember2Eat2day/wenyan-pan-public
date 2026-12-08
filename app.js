/* ============================================================
 * 文砚判 · 前端工作台
 * ============================================================ */

const LS_KEY = 'answer-sheet-grader.settings.v1';
const THEME_KEY = 'answer-sheet-grader.theme';
const TPL_KEY = 'answer-sheet-grader.templates.v1';
const ANNO_KEY = 'answer-sheet-grader.annotations.v1';
const ASSISTANT_HISTORY_LIMIT = 20;
const ASSISTANT_DRAFT_LIMIT = 20;
// 身份信息区：老师手动圈定，只给模型读年级/班级/姓名，不参与任何题目判分
const IDENTITY_QID = '__IDENTITY__';

const state = {
  module: 'grading',        // 当前主模块：grading | reference | assistant | settings
  theme: 'auto',            // light | dark | auto
  channel: {
    channel: 'demo',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    endpoint: '',
    authType: 'bearer',
    extraHeaders: '',
    extraBody: '',
    temperature: 0,
    maxTokens: 2048,
    timeoutMs: 60000,
    maxRetries: 2,
    concurrency: 2,
    passMode: 'two-pass',
    rememberKey: false
  },
  grading: { questions: [], materials: {}, confidenceThreshold: 0.75, rounding: 0.5, notes: '' },
  image: { maxDim: 1600, quality: 0.85, columnMaxDim: 2600, columnSensitivity: 0.5, regionMaxDim: 1600 },
  columnMode: 'auto',        // auto | segment | page | region
  reference: {
    sourceText: '',   // 参考答案原文
    items: [],        // 生成的评分细则
    raw: '',
    demo: false,
    running: false
  },
  // ---- 文砚阅卷助手 ----
  assistant: {
    memory: { habits: '', rules: '' },  // 全局一份长期记忆
    history: [],        // [{role:'user'|'assistant', content}]
    drafts: [],         // 待确认应用的材料 / 答案 / 细则草稿
    pendingMemory: null // 助手提出的记忆更新建议，采纳后才生效
  },
  // ---- 机读卡选择题 ----
  omr: {
    questionCount: 15,
    optionCount: 4,
    scores: [],       // 每题分值，长度与 questionCount 一致
    answerKey: '',    // 标准答案原文
    grid: null,       // 归一化填涂区 {x,y,w,h}
    groupId: null,    // 当前作为定位底稿的答题卡
    preview: [],      // 最近一次识别预览
    locatedBoxes: null, // 视觉模型自动定位的采样框（0~1，相对填涂区图）；为 null 时用手动网格
    layoutPreset: 'columns3x5',
    layout: { columns: 3, rowsPerColumn: 5, labelRatio: 0.17, topSkip: 0, bottomSkip: 0 }
  },
  // ---- 答题区标注 ----
  annotate: {
    groupId: null,     // 当前作为底稿的答题卡（一份，可能多页）
    page: 1,          // 当前页
    byGroup: {},      // 稳定键（文件名#页数）-> { [page]: [region] }
    activeQid: '',    // 当前选中的题号
    selectedId: null, // 当前选中的区域
    templateId: ''    // 当前套用的模板
  },
  templates: [],       // 已保存的答题区模板
  files: [],
  activeFileId: null,
  zoom: 1,
  rotation: 0,
  showRaw: false,
  editingQid: null,
  rubricOpen: {},       // 题号 -> 评分细则面板是否展开
  rubricSamples: null,  // 服务端下发的细则示例模板
  corrections: {},   // fileId -> { qid: {answer, score, status, note} }
  running: false,
  // 运行时状态（不持久化）：本地服务与模型连接的检测结果
  runtime: { localServiceConnected: null, modelTest: null }
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/* ------------------------- 通用工具 ------------------------- */

function toast(msg, kind) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (kind ? ' ' + kind : '');
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 3200);
}

function fmtSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

function download(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 200);
}

/* ------------------------- 配置持久化 ------------------------- */

/** 限制文本长度，避免助手会话把 localStorage 撑爆。 */
function clipText(value, max) {
  const s = value === undefined || value === null ? '' : String(value);
  return s.length > max ? s.slice(0, max) : s;
}

/** 清洗助手持久化数据：只允许白名单字段，按条数与字数封顶。 */
function normalizeAssistantState(src) {
  const out = { memory: { habits: '', rules: '' }, history: [], drafts: [], pendingMemory: null };
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
  const mem = src.memory && typeof src.memory === 'object' ? src.memory : {};
  out.memory.habits = clipText(mem.habits, 4000);
  out.memory.rules = clipText(mem.rules, 4000);
  if (Array.isArray(src.history)) {
    out.history = src.history
      .filter((h) => h && (h.role === 'user' || h.role === 'assistant'))
      .slice(-ASSISTANT_HISTORY_LIMIT)
      .map((h) => ({ role: h.role, content: clipText(h.content, 4000) }))
      .filter((h) => h.content.trim());
  }
  if (Array.isArray(src.drafts)) {
    out.drafts = src.drafts
      .filter((d) => d && typeof d === 'object')
      .slice(0, ASSISTANT_DRAFT_LIMIT)
      .map((d) => ({
        id: String(d.id || ('draft-' + Date.now() + '-' + Math.random().toString(36).slice(2))),
        qid: clipText(d.qid, 40),
        material: clipText(d.material, 8000),
        answer: clipText(d.answer, 8000),
        rubric: clipText(d.rubric, 6000),
        requirements: clipText(d.requirements, 4000),
        applied: !!d.applied,
        createdAt: Number(d.createdAt) || Date.now()
      }))
      .filter((d) => d.qid.trim());
  }
  const pm = src.pendingMemory && typeof src.pendingMemory === 'object' ? src.pendingMemory : null;
  if (pm) {
    out.pendingMemory = {
      habits: pm.habits === undefined || pm.habits === null ? null : clipText(pm.habits, 4000),
      rules: pm.rules === undefined || pm.rules === null ? null : clipText(pm.rules, 4000)
    };
  }
  return out;
}

function loadSettings() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { saved = null; }
  if (saved) {
    Object.assign(state.channel, saved.channel || {});
    Object.assign(state.grading, saved.grading || {});
    Object.assign(state.image, saved.image || {});
    if (saved.reference) Object.assign(state.reference, saved.reference || {});
    if (saved.assistant) state.assistant = normalizeAssistantState(saved.assistant);
    if (saved.theme) state.theme = saved.theme;
    if (saved.columnMode) state.columnMode = saved.columnMode;
  }
  if (!state.grading.questions || !state.grading.questions.length) {
    state.grading.questions = [];
  }
  if (!state.grading.materials || typeof state.grading.materials !== 'object' || Array.isArray(state.grading.materials)) {
    state.grading.materials = {};
  }
  if (!Array.isArray(state.reference.items)) state.reference.items = [];
  state.reference.running = false;   // 刷新后不允许停留在"生成中"状态
  state.assistant = normalizeAssistantState(state.assistant);
  if (!state.omr || typeof state.omr !== 'object' || Array.isArray(state.omr)) {
    state.omr = { questionCount: 15, optionCount: 4, scores: [], answerKey: '', grid: null, groupId: null, preview: [], locatedBoxes: null };
  }
  if (!('locatedBoxes' in state.omr)) state.omr.locatedBoxes = null;
  state.omr.questionCount = Math.max(1, Math.min(100, Number(state.omr.questionCount) || 15));
  state.omr.optionCount = Math.max(2, Math.min(7, Number(state.omr.optionCount) || 4));
  if (!Array.isArray(state.omr.scores) || state.omr.scores.length !== state.omr.questionCount) {
    state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
  }
  if (!Array.isArray(state.omr.preview)) state.omr.preview = [];
  const core0 = window.OmrCore;
  const preset0 = state.omr.layoutPreset || 'columns3x5';
  const defaults0 = core0 && core0.LAYOUT_PRESETS ? core0.LAYOUT_PRESETS[preset0] : null;
  if (!state.omr.layout || typeof state.omr.layout !== 'object') {
    state.omr.layout = Object.assign({}, defaults0 || { columns: 3, rowsPerColumn: 5, labelRatio: 0.17, topSkip: 0, bottomSkip: 0 });
  }
  if (core0 && core0.normalizeLayout) state.omr.layout = core0.normalizeLayout(state.omr.layout, state.omr.questionCount);
  loadTemplates();
  loadAnnotations();
}

/**
 * 标注归属的稳定键：用「文件名 + 页数」而不是随机的 groupId。
 * 重新上传同一批卡时随机 id 会变，但文件名不变，标注就不会丢。
 */
function annoKeyOf(group) {
  if (!group) return '';
  const name = String(group.name || '').trim().replace(/\.[^.]+$/, '').toLowerCase();
  const pages = group.files ? group.files.length : 1;
  return name + '#' + Math.max(1, pages);
}

/** 载入逐卡标注（localStorage）。 */
function loadAnnotations() {
  try {
    const raw = JSON.parse(localStorage.getItem(ANNO_KEY) || '{}');
    state.annotate.byGroup = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  } catch (e) { state.annotate.byGroup = {}; }
}

/** 保存逐卡标注到 localStorage。 */
function saveAnnotations() {
  try { localStorage.setItem(ANNO_KEY, JSON.stringify(state.annotate.byGroup)); }
  catch (e) { /* 忽略隐私模式等异常 */ }
}

/** 载入已保存的答题区模板（localStorage）。 */
function loadTemplates() {
  try {
    const raw = JSON.parse(localStorage.getItem(TPL_KEY) || '[]');
    state.templates = Array.isArray(raw) ? raw.filter((t) => t && Array.isArray(t.regions)) : [];
  } catch (e) { state.templates = []; }
  if (!state.templates.some((t) => t.id === state.annotate.templateId)) {
    state.annotate.templateId = state.templates.length ? state.templates[0].id : '';
  }
}

/** 保存答题区模板到 localStorage。 */
function saveTemplates() {
  try {
    localStorage.setItem(TPL_KEY, JSON.stringify(state.templates));
  } catch (e) { /* 忽略隐私模式等异常 */ }
}

function saveSettings() {
  try {
    const payload = {
      channel: { ...state.channel },
      grading: { ...state.grading },
      image: { ...state.image },
      reference: { ...state.reference },
      assistant: normalizeAssistantState(state.assistant),
      omr: { ...state.omr },
      theme: state.theme,
      columnMode: state.columnMode
    };
    if (!state.channel.rememberKey) payload.channel.apiKey = '';
    localStorage.setItem(LS_KEY, JSON.stringify(payload));
  } catch (e) { /* 忽略隐私模式等异常 */ }
}

/* ------------------------- 主题（白天 / 夜间） ------------------------- */

function systemPrefersDark() {
  try { return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches; }
  catch (e) { return false; }
}

/** 依据 state.theme 落地到 body.dark，并刷新界面文案。 */
function applyTheme() {
  const mode = state.theme || 'auto';
  const dark = mode === 'dark' || (mode === 'auto' && systemPrefersDark());
  document.body.classList.toggle('dark', dark);
  try { localStorage.setItem(THEME_KEY, mode); } catch (e) { /* noop */ }
  const label = mode === 'light' ? '白天模式' : mode === 'dark' ? '夜间模式'
    : ('跟随系统（当前为' + (dark ? '夜间' : '白天') + '）');
  const hint = $('#themeHint');
  if (hint) hint.textContent = '当前：' + label + '。';
  $$('#themeSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === mode));
  $$('#btnToggleTheme').forEach((b) => {
    b.textContent = dark ? '☀' : '☾';
    b.title = dark ? '切换到白天模式' : '切换到夜间模式';
  });
}

function setTheme(mode) {
  state.theme = mode;
  applyTheme();
  saveSettings();
}

/* ------------------------- 题号归一化（前端同款规则） ------------------------- */

const CIRCLED_CHARS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫';

function toHalfWidth(str) {
  return String(str)
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ');
}

/**
 * 解析题号：拆出主号 base、小问 sub、规范键 key。
 * 与后端 src/qid.js 保持完全一致，保证「参考答案生成」与「试卷批改」对齐口径相同。
 */
function parseQid(raw) {
  const original = String(raw === undefined || raw === null ? '' : raw);
  let s = toHalfWidth(original).trim();
  s = s.replace(/^第\s*/, '').replace(/\s*题\s*$/, '');
  s = s.replace(/^[Qq]\s*/, '').replace(/^第\s*/, '');
  s = s.trim();

  const digits = s.match(/\d+/);
  let base = digits ? digits[0] : '';
  if (!base) base = s.replace(/[^\w一-龥]/g, '');

  let sub = '';
  const bracket = s.match(/[（(\[]\s*(\d+)\s*[)）\]]/);
  if (bracket) sub = String(Number(bracket[1]));
  else {
    const idx = s.search(/[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]/);
    if (idx >= 0) sub = String(CIRCLED_CHARS.indexOf(s.charAt(idx)) + 1);
  }
  return { base, sub, key: base + (sub ? '(' + sub + ')' : ''), raw: original.trim() };
}

function normalizeQid(raw) {
  return parseQid(raw).key;
}

/** 题号族匹配：精确 → 同族 → 歧义。返回 { qid, mode } 或 null。 */
function matchQid(modelQid, questions) {
  const p = parseQid(modelQid);
  if (!p.base) return null;
  const list = questions || [];

  for (const q of list) {
    if (parseQid(q.id).key === p.key) return { qid: q.id, mode: 'exact' };
  }
  const fam = list.filter((q) => parseQid(q.id).base === p.base);
  if (!fam.length) return null;

  if (p.sub) {
    const hit = fam.find((q) => parseQid(q.id).sub === p.sub);
    if (hit) return { qid: hit.id, mode: 'exact' };
    const parent = fam.find((q) => !parseQid(q.id).sub);
    if (parent) return { qid: parent.id, mode: 'family' };
    return { qid: fam[0].id, mode: 'family-sub' };
  }
  const parent = fam.find((q) => !parseQid(q.id).sub);
  if (parent) return { qid: parent.id, mode: 'exact' };
  if (fam.length === 1) return { qid: fam[0].id, mode: 'family' };
  return { qid: fam[0].id, mode: 'family-ambiguous' };
}

const QID_MODE_TEXT = {
  exact: '',
  family: '题号写法不同，已按同一族归并',
  'family-sub': '小问未单独配置，已并入同族题目',
  'family-ambiguous': '同一族配置了多个小问，已并入其中一题，请核对'
};

/* ------------------------- 题干 / 材料（按大题共享） ------------------------- */

function materialBaseOf(raw) {
  const p = parseQid(raw);
  return p.base || String(raw === undefined || raw === null ? '' : raw).trim();
}

function materialValueOf(base) {
  const m = state.grading.materials || {};
  const v = m[base];
  return v === undefined || v === null ? '' : String(v);
}

function setMaterialValueOf(base, value) {
  if (!state.grading.materials || typeof state.grading.materials !== 'object' || Array.isArray(state.grading.materials)) {
    state.grading.materials = {};
  }
  state.grading.materials[base] = String(value === undefined || value === null ? '' : value);
}

function materialGroupLabel(base, members) {
  const title = /^\d+$/.test(String(base)) ? `第 ${base} 题题干 / 材料` : `题号 ${base} 的题干 / 材料`;
  const ids = (members || []).map((x) => String((x && (x.id || x.qid)) || '').trim()).filter(Boolean);
  const suffix = ids.length > 1 ? `（${ids.join('、')} 共用）` : '';
  return title + suffix;
}

/** 大题材料输入框：同一主号的小问只渲染一次，改一处全族生效。 */
function renderMaterialBlock(base, members, extraClass) {
  const wrap = el('div', 'rule-material' + (extraClass ? ' ' + extraClass : ''));
  wrap.dataset.materialBase = base;
  const head = el('div', 'rule-material-head');
  head.appendChild(el('span', 'rule-material-title', materialGroupLabel(base, members)));
  head.appendChild(el('span', 'muted', materialValueOf(base).trim() ? '已填写' : '文科材料题建议填写'));

  const ta = document.createElement('textarea');
  ta.className = 'rule-material-text';
  ta.rows = 4;
  ta.spellcheck = false;
  ta.placeholder = '粘贴本题完整题干材料（如材料一、材料二……）。同一大题的小问只需在这里填写一次。';
  ta.value = materialValueOf(base);
  ta.addEventListener('input', () => {
    setMaterialValueOf(base, ta.value);
    const badge = head.querySelector('.muted');
    if (badge) badge.textContent = ta.value.trim() ? '已填写' : '文科材料题建议填写';
    saveSettings();
  });

  wrap.append(head, ta);
  return wrap;
}

/* ------------------------- 通道配置 ------------------------- */

function readChannelForm() {
  const c = state.channel;
  c.baseUrl = $('#cfgBaseUrl').value.trim();
  c.apiKey = $('#cfgApiKey').value.trim();
  c.model = $('#cfgModel').value.trim();
  c.endpoint = $('#cfgEndpoint').value.trim();
  c.authType = $('#cfgAuthType').value;
  c.extraHeaders = $('#cfgExtraHeaders').value.trim();
  c.extraBody = $('#cfgExtraBody').value.trim();
  c.temperature = Number($('#cfgTemperature').value);
  c.maxTokens = Number($('#cfgMaxTokens').value);
  c.timeoutMs = Number($('#cfgTimeout').value);
  c.maxRetries = Number($('#cfgRetries').value);
  c.concurrency = Number($('#cfgConcurrency').value);
  c.passMode = $('#cfgPassMode').value;
  c.rememberKey = $('#cfgRememberKey').checked;
}

function fillChannelForm() {
  const c = state.channel;
  $('#cfgBaseUrl').value = c.baseUrl || '';
  $('#cfgApiKey').value = c.apiKey || '';
  $('#cfgModel').value = c.model || '';
  $('#cfgEndpoint').value = c.endpoint || '';
  $('#cfgAuthType').value = c.authType || 'bearer';
  $('#cfgExtraHeaders').value = c.extraHeaders || '';
  $('#cfgExtraBody').value = c.extraBody || '';
  $('#cfgTemperature').value = c.temperature;
  $('#cfgMaxTokens').value = c.maxTokens;
  $('#cfgTimeout').value = c.timeoutMs;
  $('#cfgRetries').value = c.maxRetries;
  $('#cfgConcurrency').value = c.concurrency;
  $('#cfgPassMode').value = c.passMode || 'two-pass';
  $('#cfgRememberKey').checked = !!c.rememberKey;
  applyChannelVisibility();
}

function applyChannelVisibility() {
  const isCustom = state.channel.channel === 'custom';
  $('#customFields').classList.toggle('hidden', !isCustom);
  $('#channelHint').textContent = isCustom
    ? '将把你的答题卡图像发送至上述接口地址；请确认接口已开通视觉（多模态）能力。'
    : '演示通道不发起任何外部请求，可直接跑通全流程用于验证配置与流程。';
  $$('#channelSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.channel === state.channel.channel));
  updateChannelSummary();
  renderAssistantModelStatus();
}

/** 模块一顶部的通道概览。 */
function updateChannelSummary() {
  const badge = $('#channelBadge');
  const model = $('#channelModel');
  if (!badge || !model) return;
  const c = state.channel;
  const isCustom = c.channel === 'custom';
  badge.textContent = isCustom ? '自定义接口' : '演示通道';
  badge.className = 'badge' + (isCustom ? ' review' : '');
  model.textContent = isCustom ? (c.model || '未填写模型名称') : '离线演示，不发起外部请求';
}

/* ------------------------- 主模块切换 ------------------------- */

const MODULE_TITLE = {
  grading: '试卷批改',
  reference: '参考答案生成',
  assistant: '文砚阅卷助手',
  settings: '全局设置'
};

function switchModule(name) {
  if (!MODULE_TITLE[name]) name = 'grading';
  state.module = name;
  $$('#moduleTabs .module-tab').forEach((b) => b.classList.toggle('active', b.dataset.module === name));
  $$('.module').forEach((m) => m.classList.toggle('active', m.dataset.module === name));
  if (name === 'reference') renderReference();
  if (name === 'assistant') renderAssistant();
  if (name === 'grading') { renderSheetList(); renderPreview(); renderOcr(); renderScores(); }
  try { localStorage.setItem('answer-sheet-grader.module', name); } catch (e) { /* noop */ }
}

/* ------------------------- 评分细则 ------------------------- */

/**
 * 把旧版本的结构化细则（维度 / 得分点 / 扣分条件 / 说明）展平成一段文字，
 * 保证用户之前配置的细则不会丢失。
 */
function flattenLegacyRubric(src) {
  const lines = [];
  const dims = Array.isArray(src.dimensions) ? src.dimensions : [];
  const pts = Array.isArray(src.points) ? src.points : [];
  const deds = Array.isArray(src.deductions) ? src.deductions : [];
  const notes = src.notes ? String(src.notes) : '';
  if (dims.length) {
    lines.push('评分维度：');
    dims.forEach((d) => {
      if (!d || (!d.name && !d.note)) return;
      lines.push(`  - ${d.name || ''}（${Number(d.score) || 0} 分）${d.note ? '：' + d.note : ''}`);
    });
  }
  if (pts.length) {
    lines.push('得分点：');
    pts.forEach((p) => {
      if (!p || !p.text) return;
      lines.push(`  - ${p.text}（${Number(p.score) || 0} 分）`);
    });
  }
  if (deds.length) {
    lines.push('扣分条件：');
    deds.forEach((d) => {
      if (!d || !d.condition) return;
      lines.push(`  - ${d.condition}：扣 ${Math.abs(Number(d.score) || 0)} 分`);
    });
  }
  if (notes) lines.push('说明：' + notes);
  return lines.join('\n');
}

/** 归一化细则：统一得到 { text }（与后端 src/rubric.js 保持一致）。 */
function normalizeRubric(rubric, question) {
  let src = rubric;
  if (typeof src === 'string') src = { text: src };
  if (!src || typeof src !== 'object') src = {};
  let text = typeof src.text === 'string' ? src.text : '';
  if (!text.trim()) text = flattenLegacyRubric(src);
  const legacyPoints = []
    .concat(Array.isArray(src.keyPoints) ? src.keyPoints : [])
    .concat(question && Array.isArray(question.keyPoints) ? question.keyPoints : [])
    .filter(Boolean)
    .map((t) => String(t));
  if (legacyPoints.length && !/得分点/.test(text)) {
    const block = '得分点：\n' + legacyPoints.map((p) => '  - ' + p).join('\n');
    text = text.trim() ? text.trim() + '\n' + block : block;
  }
  return { text: text.trim() };
}

/** 确保题目带有规范化后的细则对象（就地返回）。 */
function ensureRubric(q) {
  if (!q) return { text: '' };
  q.rubric = normalizeRubric(q.rubric, q);
  return q.rubric;
}

/** 细则概要，用于折叠状态下的一行提示。 */
function rubricSummary(rubric) {
  const text = rubric && typeof rubric.text === 'string' ? rubric.text.trim() : '';
  if (!text) return '尚未填写';
  const lines = text.split('\n').filter((l) => l.trim()).length;
  return `已填写（${text.length} 字${lines > 1 ? ' / ' + lines + ' 行' : ''}）`;
}

/** 取某题细则的纯文本。 */
function rubricTextOf(q) {
  if (!q) return '';
  const r = q.rubric && typeof q.rubric === 'object' ? q.rubric : {};
  if (typeof r.text === 'string') return r.text;
  return normalizeRubric(r, q).text;
}

const RUBRIC_PLACEHOLDER = [
  '评分维度：',
  '  - 知识准确（4 分）：需写出"光能转化为化学能"',
  '  - 要点齐全（3 分）：需说明制造有机物并释放氧气',
  '得分点：',
  '  - 写出光能转化为化学能（3 分）',
  '扣分条件：',
  '  - 出现科学性错误，每处扣 2 分',
  '说明：表述不同但含义一致，同样给满分。'
].join('\n');

/**
 * 渲染某道题的「详细评分标准」编辑器：单个完整输入框。
 * onChange：内容变化时调用，用于刷新摘要与保存。
 */
function renderRubricEditor(q, onChange) {
  const r = ensureRubric(q);
  const box = el('div', 'rb-box');

  const intro = el('div', 'rb-intro');
  intro.appendChild(el('p', 'rb-intro-t', '把这一题的评分细则一次性写在这里，AI 会照着这段话判分。'));
  intro.appendChild(el('p', 'rb-intro-h', '可以只写一句话（如"答出要点给 3 分，写错扣 1 分"），也可以按下面的格式写得更清楚；格式不是强制的，写清楚最重要。'));
  box.appendChild(intro);

  const ta = document.createElement('textarea');
  ta.className = 'rb-text';
  ta.rows = 8;
  ta.spellcheck = false;
  ta.placeholder = RUBRIC_PLACEHOLDER;
  ta.value = r.text || '';
  ta.addEventListener('input', () => { r.text = ta.value; onChange(); });
  box.appendChild(ta);

  const tips = el('div', 'rb-tips');
  tips.appendChild(el('span', null, '可写的内容：'));
  ['评分维度（从哪几个方面看）', '分值分配（每项几分）', '得分点（答对哪一点给分）', '扣分条件（什么情况扣分）', '评分说明（统一口径）'].forEach((t) => {
    tips.appendChild(el('span', 'rb-tip', t));
  });
  box.appendChild(tips);

  return box;
}

/* ------------------------- 评分规则 ------------------------- */

const TYPE_LABEL = {
  exact: '标准答案比对',
  numeric: '数值比对',
  multi: '多空题',
  keyword: '关键词给分',
  regex: '写法匹配',
  ai: 'AI 智能判分',
  manual: '人工判分',
  choice: '机读选择题'
};

/** 供用户理解和选择的题型别名（批量粘贴时使用）。 */
const TYPE_ALIAS = {
  exact: 'exact', '标准答案比对': 'exact', '标准答案': 'exact',
  numeric: 'numeric', '数值比对': 'numeric', '数值': 'numeric',
  multi: 'multi', '多空题': 'multi', '多空': 'multi',
  keyword: 'keyword', '关键词给分': 'keyword', '关键词': 'keyword',
  regex: 'regex', '写法匹配': 'regex', '正则': 'regex',
  ai: 'ai', 'AI智能判分': 'ai', 'ai智能判分': 'ai', '智能判分': 'ai', '语义判分': 'ai',
  manual: 'manual', '人工判分': 'manual', '人工': 'manual'
};

/** 每种评分方式的白话说明，告诉用户"什么时候用这一种"。 */
const TYPE_HELP = {
  exact: '学生答案和标准答案一致就给满分，不一致给 0 分。适合填空、选择、判断。',
  numeric: '把两边都当成数字比较，可设定允许的误差。适合计算题。',
  multi: '一道题分成几个小问，答对几个给几分。适合"第(1)问…第(2)问"。',
  keyword: '学生答案里写到了指定的关键词就得分。适合按要点给分的简答题。',
  regex: '按固定写法匹配（必须以"A、"开头之类）。较少用，不确定可留空。',
  ai: '由 AI 读懂学生的回答，按您写的评分细则打分并说明理由。适合主观题。',
  manual: '完全由您人工打分，系统只会把它放进"待复核"清单，不会自动给分。'
};

/** 每种题型可用的规则键提示（给需要更多控制的用户）。 */
const RULE_TIP = {
  exact: '进阶设置：cs=1 区分大小写、ac=1 允许包含标准答案',
  numeric: '进阶设置：tol=0.1 容差、tolType=rel 按百分比算容差、unit=cm 单位',
  multi: '进阶设置：sep=; 分隔符、ig=1 不看先后顺序、pc=0 不给部分分',
  keyword: '进阶设置：kw=甲|乙 关键词、kp=2 每个关键词分值、ao=1 全部命中才得分',
  regex: '进阶设置：re=^A[、.] 正则写法',
  ai: '进阶设置：mr=0.3 至少给三成分（有内容但表述不完整时）',
  manual: '人工判分题：始终进入待复核清单，由您在评分结果页判定'
};

function formatRules(q) {
  const parts = [];
  if (q.tolerance !== undefined && q.tolerance !== null && q.tolerance !== '') parts.push('tol=' + q.tolerance);
  if (q.toleranceType === 'rel') parts.push('tolType=rel');
  if (q.unit) parts.push('unit=' + q.unit);
  if (q.separator && q.separator !== '|') parts.push('sep=' + q.separator);
  if (q.keywords) parts.push('kw=' + (Array.isArray(q.keywords) ? q.keywords.join('|') : q.keywords));
  // kp：关键词题表示"每个关键词几分"；主观题的得分点已在细则编辑器里维护
  if (q.type === 'keyword' && q.keywordPoints !== undefined && q.keywordPoints !== null && q.keywordPoints !== '') {
    parts.push('kp=' + q.keywordPoints);
  }
  if (q.regex) parts.push('re=' + q.regex);
  if (q.caseSensitive) parts.push('cs=1');
  if (q.ignoreOrder) parts.push('ig=1');
  if (q.partialCredit === false) parts.push('pc=0');
  if (q.allOrNothing) parts.push('ao=1');
  if (q.minScoreRatio !== undefined && q.minScoreRatio !== null && q.minScoreRatio !== '') parts.push('mr=' + q.minScoreRatio);
  if (q.allowContains) parts.push('ac=1');
  return parts.join('; ');
}

function parseRules(text, q) {
  const out = { ...q };
  delete out.tolerance; delete out.toleranceType; delete out.unit; delete out.separator;
  delete out.keywords; delete out.keywordPoints; delete out.regex; delete out.caseSensitive;
  delete out.ignoreOrder; delete out.partialCredit; delete out.allOrNothing; delete out.minScoreRatio;
  delete out.allowContains;
  String(text || '').split(/[;；]/).forEach((seg) => {
    const s = seg.trim();
    if (!s) return;
    const i = s.indexOf('=');
    if (i < 0) return;
    const k = s.slice(0, i).trim();
    const v = s.slice(i + 1).trim();
    switch (k) {
      case 'tol': out.tolerance = Number(v); break;
      case 'tolType': out.toleranceType = v; break;
      case 'unit': out.unit = v; break;
      case 'sep': out.separator = v; break;
      case 'kw': out.keywords = v.split('|').map((x) => x.trim()).filter(Boolean); break;
      case 'kp':
        if (out.type === 'ai') {
          // 主观题的 kp 视为「得分点」，并入评分细则原文
          const rubric = ensureRubric(out);
          const texts = v.split('|').map((x) => x.trim()).filter(Boolean);
          if (texts.length) {
            const block = '得分点：\n' + texts.map((t) => '  - ' + t).join('\n');
            rubric.text = rubric.text ? rubric.text + '\n' + block : block;
            out.rubric = rubric;
          }
        } else {
          out.keywordPoints = Number(v);
        }
        break;
      case 're': out.regex = v; break;
      case 'cs': out.caseSensitive = v === '1' || v === 'true'; break;
      case 'ig': out.ignoreOrder = v === '1' || v === 'true'; break;
      case 'pc': out.partialCredit = v !== '0' && v !== 'false'; break;
      case 'ao': out.allOrNothing = v === '1' || v === 'true'; break;
      case 'mr': out.minScoreRatio = Number(v); break;
      case 'ac': out.allowContains = v === '1' || v === 'true'; break;
      default: break;
    }
  });
  return out;
}

function renderRules() {
  const box = $('#rulesBody');
  const scrollTop = box.scrollTop;
  box.innerHTML = '';
  if (!state.grading.questions.length) {
    box.appendChild(el('div', 'rules-empty', '还没有题目，点「载入示例」快速体验，或「新增题目」自己配置'));
    return;
  }
  const seenMaterialBases = new Set();
  state.grading.questions.forEach((q, idx) => {
    ensureRubric(q);
    const base = materialBaseOf(q.id);
    if (base && !seenMaterialBases.has(base)) {
      seenMaterialBases.add(base);
      const members = state.grading.questions.filter((x) => materialBaseOf(x.id) === base);
      box.appendChild(renderMaterialBlock(base, members));
    }
    const card = el('div', 'rule-card');

    // 顶部：题号 / 评分方式 / 满分 / 删除
    const top = el('div', 'rule-top');
    const inpId = document.createElement('input');
    inpId.value = q.id || '';
    inpId.title = '题号';
    inpId.addEventListener('change', () => { q.id = inpId.value.trim() || ('Q' + (idx + 1)); saveSettings(); });

    const selType = document.createElement('select');
    selType.title = '评分方式';
    Object.keys(TYPE_LABEL).forEach((t) => {
      const o = document.createElement('option');
      o.value = t; o.textContent = TYPE_LABEL[t];
      if ((q.type || 'exact') === t) o.selected = true;
      selType.appendChild(o);
    });
    selType.addEventListener('change', () => { q.type = selType.value; saveSettings(); renderRules(); });

    const inpPts = document.createElement('input');
    inpPts.type = 'number'; inpPts.step = '0.5'; inpPts.min = '0'; inpPts.title = '本题满分';
    inpPts.value = q.points ?? 0;
    inpPts.addEventListener('change', () => {
      q.points = Number(inpPts.value) || 0;
      ensureRubric(q);
      saveSettings();
      renderRules();
    });

    const del = el('button', 'del-btn', '×');
    del.title = '删除该题';
    del.addEventListener('click', () => {
      state.grading.questions.splice(idx, 1);
      renderRules(); saveSettings();
    });

    top.append(inpId, selType, inpPts, del);
    card.appendChild(top);

    // 用白话说明这一种评分方式该怎么用
    card.appendChild(el('p', 'rule-hint', TYPE_HELP[q.type || 'exact'] || ''));

    // 标准答案
    const rowStd = el('div', 'rule-row');
    rowStd.appendChild(el('label', null, '标准答案'));
    const std = document.createElement('input');
    std.value = q.standard === undefined || q.standard === null ? '' : String(q.standard);
    std.placeholder = '正确答案；多空用 | 分隔';
    std.addEventListener('input', () => { q.standard = std.value; saveSettings(); });
    rowStd.appendChild(std);
    card.appendChild(rowStd);

    // 进阶规则（一般不用填）
    const rowRule = el('div', 'rule-row');
    rowRule.appendChild(el('label', null, '进阶设置'));
    const rule = document.createElement('input');
    rule.value = formatRules(q);
    rule.placeholder = '一般不用填';
    rule.addEventListener('change', () => {
      state.grading.questions[idx] = parseRules(rule.value, q);
      saveSettings();
      renderRules();
    });
    rowRule.appendChild(rule);
    card.appendChild(rowRule);
    card.appendChild(el('p', 'rule-hint', RULE_TIP[q.type || 'exact'] || ''));

    // 详细评分标准（可展开）
    const open = !!state.rubricOpen[q.id];
    const toggle = el('button', 'rb-toggle' + (open ? ' open' : ''));
    const tWrap = el('span', 'rb-toggle-t');
    tWrap.appendChild(el('span', null, '详细评分标准（选填）'));
    tWrap.appendChild(el('span', 'rb-toggle-s', rubricSummary(q.rubric)));
    toggle.appendChild(tWrap);
    toggle.appendChild(el('span', 'rb-toggle-c', open ? '▴' : '▾'));
    toggle.addEventListener('click', () => {
      state.rubricOpen[q.id] = !state.rubricOpen[q.id];
      renderRules();
    });
    card.appendChild(toggle);

    if (open) {
      const host = el('div', 'rb-host');
      const editorBox = el('div', 'rb-editor');
      const refresh = () => {
        const s = tWrap.querySelector('.rb-toggle-s');
        if (s) s.textContent = rubricSummary(q.rubric);
        saveSettings();
      };
      const repaint = () => {
        // 只重画输入区，保留下方的「填入示例 / 清空」按钮
        editorBox.innerHTML = '';
        editorBox.appendChild(renderRubricEditor(q, refresh));
        refresh();
      };
      repaint();

      const actions = el('div', 'rb-actions');
      const bSample = el('button', 'rb-mini', '填入示例');
      bSample.title = '用一组示例细则演示填写方式，可直接改成您自己的内容';
      bSample.addEventListener('click', () => {
        const sample = state.rubricSamples
          ? (q.type === 'ai' ? state.rubricSamples.subjective : state.rubricSamples.objective)
          : null;
        if (!sample) { toast('示例暂不可用', 'err'); return; }
        q.rubric = { text: String(sample) };
        ensureRubric(q);
        repaint();
      });
      const bClear = el('button', 'rb-mini', '清空');
      bClear.addEventListener('click', () => {
        q.rubric = { text: '' };
        repaint();
      });
      actions.append(bSample, bClear);
      host.append(editorBox, actions);
      card.appendChild(host);
    }

    box.appendChild(card);
  });
  box.scrollTop = scrollTop;
}

/* ------------------------- 模块二：参考答案生成 ------------------------- */

const REF_SAMPLE = [
  '16.（1）光合作用把光能转化为化学能',
  '　　评分维度：写出"光能""化学能""转化"三个要点。',
  '　　得分点：三个要点齐全给满分；答出两个给一半分；只答出一个给四分之一分。',
  '　　扣分条件：把化学能写成光能，扣 2 分；出现科学性错误不给分。',
  '16.（2）呼吸作用在氧的参与下分解有机物，释放能量。',
  '　　评分维度：答出"分解有机物""释放能量"两点。',
  '　　得分点：两点齐全给满分，只答一点给一半分。',
  '　　扣分条件：写成"制造有机物"，不得分。',
  '17. 反射弧由感受器、传入神经、神经中枢、传出神经和效应器五部分组成。',
  '　　评分维度：五个部分是否齐全、顺序是否正确。',
  '　　得分点：五部分齐全且顺序正确给满分，漏写一个扣相应比例分。',
  '　　扣分条件：把感受器写成"神经中枢"，扣 1 分。'
].join('\n');

const REF_ITEM_MODE_BADGE = {
  exact: { cls: 'ok', text: '题号已匹配' },
  family: { cls: 'warn', text: '同族归并' },
  'family-sub': { cls: 'warn', text: '小问并入同族' },
  'family-ambiguous': { cls: 'warn', text: '族内多小问，请核对' },
  missing: { cls: 'muted', text: '参考答案中未找到' },
  unmatched: { cls: 'err', text: '题号未在题清单中' }
};

function refSetNotice(msg, kind) {
  const n = $('#refNotice');
  if (!n) return;
  n.hidden = !msg;
  n.className = 'notice' + (kind ? ' ' + kind : '');
  n.textContent = msg || '';
}

/** 参考答案原文变化时保存。 */
function onRefSourceInput() {
  state.reference.sourceText = $('#refSource').value;
  saveSettings();
}

/** 渲染右侧的评分细则列表。 */
function renderReference() {
  const list = $('#refList');
  if (!list) return;
  const items = state.reference.items || [];
  const meta = $('#refMeta');
  list.innerHTML = '';

  if (!items.length) {
    list.appendChild(el('div', 'empty', '粘贴参考答案后点「生成评分细则」'));
    if (meta) meta.textContent = '尚未生成';
    return;
  }

  const filled = items.filter((it) => String(it.rubric || '').trim()).length;
  if (meta) {
    meta.textContent = `共 ${items.length} 题 · ${filled} 题已生成细则${state.reference.demo ? ' · 演示通道' : ''}`;
  }

  const seenMaterialBases = new Set();
  items.forEach((it, idx) => {
    const base = materialBaseOf(it.qid);
    if (base && !seenMaterialBases.has(base)) {
      seenMaterialBases.add(base);
      const members = items.filter((x) => materialBaseOf(x.qid) === base);
      list.appendChild(renderMaterialBlock(base, members, 'ref-material'));
    }
    const card = el('div', 'ref-item');
    const head = el('div', 'ref-item-head');
    const qid = el('span', 'ref-qid', it.qid);
    head.appendChild(qid);
    if (it.rawQid && it.rawQid !== it.qid) {
      head.appendChild(el('span', 'muted ref-raw', '模型写作：' + it.rawQid));
    }
    if (Array.isArray(it.sourceQids) && it.sourceQids.length > 1) {
      head.appendChild(el('span', 'badge ok', '含小问：' + it.sourceQids.join('、')));
    }
    const mode = REF_ITEM_MODE_BADGE[it.qidMode] || { cls: 'muted', text: it.qidMode || '' };
    if (mode.text) head.appendChild(el('span', 'badge ' + mode.cls, mode.text));
    head.appendChild(el('span', 'ref-spacer'));

    const btnAgain = el('button', 'btn btn-ghost btn-sm', '重新生成本题');
    btnAgain.addEventListener('click', () => regenerateReferenceItem(it.qid));
    head.appendChild(btnAgain);
    card.appendChild(head);

    // 标准答案（由模型从参考答案原文抽取，可直接修改）
    const stdWrap = el('div', 'ref-standard-wrap');
    stdWrap.appendChild(el('label', 'ref-field-label', '标准答案'));
    const stdTa = document.createElement('textarea');
    stdTa.className = 'ref-standard';
    stdTa.rows = 2;
    stdTa.spellcheck = false;
    stdTa.value = String(it.standard || '');
    stdTa.placeholder = '该题标准答案（留空表示原文未给出）';
    stdTa.addEventListener('input', () => {
      state.reference.items[idx].standard = stdTa.value;
      saveSettings();
    });
    stdWrap.appendChild(stdTa);
    card.appendChild(stdWrap);

    const rubLabel = el('label', 'ref-field-label', '评分细则');
    card.appendChild(rubLabel);
    const ta = document.createElement('textarea');
    ta.className = 'ref-text';
    ta.rows = 6;
    ta.spellcheck = false;
    ta.value = String(it.rubric || '');
    ta.placeholder = '这里写该题的评分细则（可自由修改）';
    ta.addEventListener('input', () => {
      state.reference.items[idx].rubric = ta.value;
      saveSettings();
    });
    card.appendChild(ta);

    if (it.note) card.appendChild(el('div', 'ref-note', it.note));
    list.appendChild(card);
  });
}

/** 调用后端，把参考答案原文转成评分细则。 */
async function generateReference(only) {
  if (state.reference.running) { toast('正在生成，请稍候', 'err'); return; }
  const text = String(state.reference.sourceText || '').trim();
  if (!text && !only) { refSetNotice('请先粘贴参考答案原文', 'err'); toast('请先粘贴参考答案原文', 'err'); return; }
  if (!state.grading.questions.length) {
    refSetNotice('还没有配置题目，请先到「试卷批改」里添加题目（题号必须先存在才能自动匹配）', 'err');
    toast('请先在「试卷批改」里配置题目', 'err');
    switchModule('grading');
    return;
  }

  state.reference.running = true;
  const btn = $('#btnGenerateRef');
  if (btn) btn.disabled = true;
  refSetNotice(only ? '正在重新生成该题的评分细则…' : '正在调用大模型整理评分细则，请稍候…', '');

  try {
    const res = await fetch('/api/reference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: state.channel,
        questions: state.grading.questions,
        materials: state.grading.materials || {},
        referenceText: text,
        only: only || null
      })
    });
    const data = await res.json();
    if (!data.ok) {
      refSetNotice('生成失败 [' + (data.code || 'ERROR') + ']：' + (data.message || '未知错误'), 'err');
      toast('生成失败', 'err');
      return;
    }
    const incoming = Array.isArray(data.items) ? data.items : [];
    if (only) {
      // 单题重新生成：只替换目标题这一条，绝不碰其它题。
      const hit = matchQid(only, state.grading.questions);
      const target = hit ? hit.qid : String(only).trim();
      const one = incoming.find((n) => {
        const h = matchQid(n.qid, state.grading.questions);
        return (h ? h.qid : n.qid) === target;
      });
      if (one) {
        one.qid = target; // 统一题号，避免写回错位
        const idx = state.reference.items.findIndex((x) => x.qid === target);
        if (idx >= 0) state.reference.items[idx] = Object.assign({}, state.reference.items[idx], one);
        else state.reference.items.push(one);
      }
    } else {
      state.reference.items = incoming;
    }
    state.reference.raw = data.raw || '';
    state.reference.demo = !!data.demo;
    saveSettings();
    renderReference();
    const considered = only ? incoming.filter((x) => {
      const h = matchQid(x.qid, state.grading.questions);
      const targetHit = matchQid(only, state.grading.questions);
      const target = targetHit ? targetHit.qid : String(only).trim();
      return (h ? h.qid : x.qid) === target;
    }) : incoming;
    const bad = considered.filter((x) => x.qidMode === 'unmatched').length;
    const empty = considered.filter((x) => !String(x.rubric || '').trim()).length;
    let msg;
    if (only) {
      const label = matchQid(only, state.grading.questions);
      msg = '已重新生成第 ' + (label ? label.qid : only) + ' 题的细则与标准答案（其它题未改动）。';
    } else {
      msg = '已生成 ' + incoming.length + ' 条评分细则，可直接修改后「应用到试卷批改」。';
    }
    if (empty) msg += ' 该题未找到内容，请手动补写。';
    if (bad) msg += ' 该题号不在题清单中，请检查。';
    refSetNotice(msg, bad || empty ? 'warn' : 'ok');
    toast(only ? '已重新生成本题' : '评分细则已生成', 'ok');
  } catch (e) {
    refSetNotice('生成失败：无法访问本地服务，请确认 node server.js 仍在运行', 'err');
  } finally {
    state.reference.running = false;
    if (btn) btn.disabled = false;
  }
}

/** 重新生成某一道题的细则。 */
async function regenerateReferenceItem(qid) {
  await generateReference(qid);
}

/** 把生成的细则按归一化题号写回「试卷批改」的题目。 */
function applyReferenceToQuestions() {
  const items = state.reference.items || [];
  if (!items.length) { toast('还没有生成评分细则', 'err'); return; }

  // 同一道题的多条（如 16（1）/16（2））先归到一起，再合并写入，绝不互相覆盖
  const grouped = new Map();
  items.forEach((it) => {
    const text = String(it.rubric || '').trim();
    if (!text) return;
    const hit = matchQid(it.qid, state.grading.questions);
    if (!hit) return;
    const key = String(hit.qid).trim();
    if (!grouped.has(key)) grouped.set(key, { qid: hit.qid, texts: [], src: [] });
    grouped.get(key).texts.push(text);
    if (it.rawQid && grouped.get(key).src.indexOf(it.rawQid) < 0) grouped.get(key).src.push(it.rawQid);
  });

  const applied = [];
  const unmatched = [];
  const empty = [];
  items.forEach((it) => {
    if (!String(it.rubric || '').trim()) { empty.push(it.qid); return; }
    if (!matchQid(it.qid, state.grading.questions)) unmatched.push(it.qid);
  });

  grouped.forEach((g) => {
    const q = state.grading.questions.find((x) => String(x.id).trim() === String(g.qid).trim());
    if (!q) return;
    ensureRubric(q);
    q.rubric = { text: g.texts.join('\n') };
    applied.push(q.id);
  });

  renderRules();
  saveSettings();

  let msg = '已写入 ' + applied.length + ' 道题的评分细则。';
  if (empty.length) msg += ' ' + empty.length + ' 题内容为空，已跳过。';
  if (unmatched.length) msg += ' ' + unmatched.length + ' 题（' + unmatched.join('、') + '）在题清单里找不到，未写入。';
  toast(msg, unmatched.length || empty.length ? 'err' : 'ok');
  if (applied.length) switchModule('grading');
}

/** 把生成的标准答案按归一化题号写回「试卷批改」的题目（与细则应用互相独立）。 */
function applyStandardToQuestions() {
  const items = state.reference.items || [];
  if (!items.length) { toast('还没有生成标准答案', 'err'); return; }

  const grouped = new Map();
  items.forEach((it) => {
    const text = String(it.standard || '').trim();
    if (!text) return;
    const hit = matchQid(it.qid, state.grading.questions);
    if (!hit) return;
    const key = String(hit.qid).trim();
    if (!grouped.has(key)) grouped.set(key, { qid: hit.qid, texts: [] });
    if (grouped.get(key).texts.indexOf(text) < 0) grouped.get(key).texts.push(text);
  });

  const applied = [];
  grouped.forEach((g) => {
    const q = state.grading.questions.find((x) => String(x.id).trim() === String(g.qid).trim());
    if (!q) return;
    q.standard = g.texts.join('\n');
    applied.push(q.id);
  });

  const empty = items.filter((it) => !String(it.standard || '').trim()).length;
  if (!applied.length) {
    toast('没有可写入的标准答案（请先生成或在右侧填写）', 'err');
    return;
  }
  renderRules();
  saveSettings();
  let msg = '已写入 ' + applied.length + ' 道题的标准答案。';
  if (empty) msg += ' 另有 ' + empty + ' 题标准答案为空，已跳过。';
  toast(msg, 'ok');
}

/** 把所有细则导出为纯文本。 */
function referenceAsText() {
  const items = state.reference.items || [];
  const materials = state.grading.materials || {};
  const materialText = Object.keys(materials)
    .filter((base) => String(materials[base] || '').trim())
    .map((base) => materialGroupLabel(base, items.filter((x) => materialBaseOf(x.qid) === base))
      + '\n' + String(materials[base]).trim())
    .join('\n\n');
  const rubricText = items.map((it) => {
    const head = '【' + it.qid + '】';
    const body = String(it.rubric || '').trim() || '（未填写）';
    return head + '\n' + body;
  }).join('\n\n');
  return [materialText, rubricText].filter(Boolean).join('\n\n');
}

async function copyReferenceText() {
  const text = referenceAsText();
  if (!text) { toast('还没有生成评分细则', 'err'); return; }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      toast('已复制全部评分细则', 'ok');
      return;
    }
  } catch (e) { /* 回退到下载 */ }
  download('评分细则.txt', text);
  toast('已导出为文本文件', 'ok');
}

/* ------------------------- 文砚阅卷助手 ------------------------- */

let assistantBusy = false;

function assistantSetNotice(msg, kind) {
  const box = $('#assistantNotice');
  if (!box) return;
  box.hidden = !msg;
  box.className = 'notice' + (kind ? ' ' + kind : '');
  box.textContent = msg || '';
}

function assistantSetBusy(busy) {
  assistantBusy = busy;
  ['#btnAssistantSend', '#btnAssistantGenerate', '#btnAssistantApplyAll'].forEach((sel) => {
    const b = $(sel);
    if (b) b.disabled = busy;
  });
}

/** 在交流界面底部展示当前通道 / 模型与连接状态；状态来自健康检查和测试连接结果。 */
function renderAssistantModelStatus() {
  const name = $('#assistantModelName');
  const status = $('#assistantModelStatus');
  if (!name || !status) return;
  const c = state.channel || {};
  const isCustom = c.channel === 'custom';
  let label = '';
  let text = '';
  let kind = '';

  if (!isCustom) {
    label = '演示通道 · 本地模拟';
    text = '无需外部模型连接，可直接跑通助手流程。';
    kind = 'is-ok';
  } else {
    label = String(c.model || '').trim() || '未填写模型名称';
    const missing = [];
    if (!String(c.baseUrl || '').trim() && !String(c.endpoint || '').trim()) missing.push('接口地址');
    if (!String(c.model || '').trim()) missing.push('模型名称');
    if ((c.authType || 'bearer') !== 'none' && !String(c.apiKey || '').trim()) missing.push('API Key');

    if (state.runtime.localServiceConnected === false) {
      text = '本地服务未连接，请先启动本地服务或桌面程序。';
      kind = 'is-err';
    } else if (missing.length) {
      text = '缺少' + missing.join('、') + '，请到「全局设置」补全后再使用助手。';
      kind = 'is-warn';
    } else if (state.runtime.modelTest && state.runtime.modelTest.ok === false) {
      text = '连接异常：' + String(state.runtime.modelTest.message || '未知错误') + '。请检查配置或点「检测连接」。';
      kind = 'is-err';
    } else if (state.runtime.modelTest && state.runtime.modelTest.ok === true) {
      text = String(state.runtime.modelTest.message || '模型连接正常');
      kind = 'is-ok';
    } else {
      text = '尚未检测连接；发送消息时会自动调用，也可点「检测连接」提前确认。';
      kind = 'is-warn';
    }
  }

  name.textContent = label;
  name.title = label;
  name.className = 'assistant-model-pill ' + kind;
  status.textContent = text;
  status.className = 'assistant-model-status ' + kind;
}

/** 从助手底部主动检测当前模型连接；与全局设置的「测试连接」共用同一后端接口。 */
async function checkAssistantModel() {
  const btn = $('#btnAssistantCheckModel');
  if (!btn || btn.disabled) return;
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '检测中…';
  const status = $('#assistantModelStatus');
  if (status) { status.textContent = '正在检测当前模型连接…'; status.className = 'assistant-model-status'; }
  try {
    const res = await fetch('/api/test-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: state.channel })
    });
    const data = await res.json();
    if (data.ok) {
      state.runtime.modelTest = {
        ok: true,
        message: data.channel === 'demo' ? '演示通道正常，无需外部模型' : ('连接正常：' + String(data.sample || '模型已响应')),
        time: Date.now()
      };
    } else {
      state.runtime.modelTest = {
        ok: false,
        message: String(data.message || '连接失败'),
        time: Date.now()
      };
    }
  } catch (e) {
    state.runtime.localServiceConnected = false;
    state.runtime.modelTest = { ok: false, message: '无法访问本地服务', time: Date.now() };
  } finally {
    btn.disabled = false;
    btn.textContent = old;
    renderAssistantModelStatus();
  }
}

function renderAssistantMessages() {
  const box = $('#assistantMessages');
  if (!box) return;
  box.innerHTML = '';
  const history = state.assistant.history || [];
  if (!history.length) {
    const w = el('div', 'assistant-welcome');
    w.appendChild(el('b', null, '你好，我是文砚阅卷助手。'));
    w.appendChild(el('p', null, '你可以直接发题干材料、标准答案和评分要求，我会区分题号并整理成草稿；说「以后都这样」时，我会提出长期记忆更新建议。'));
    box.appendChild(w);
    return;
  }
  history.forEach((h) => {
    const bubble = el('div', 'assistant-msg ' + (h.role === 'assistant' ? 'bot' : 'me'));
    bubble.appendChild(el('div', 'assistant-msg-role', h.role === 'assistant' ? '文砚阅卷助手' : '我'));
    bubble.appendChild(el('div', 'assistant-msg-text', String(h.content || '')));
    box.appendChild(bubble);
  });
  box.scrollTop = box.scrollHeight;
}

/** 按题号取映射值：精确 → 归一化 → 同族合并。 */
function lookupAssistantValue(map, qid) {
  if (!map || typeof map !== 'object') return '';
  const keys = Object.keys(map);
  if (Object.prototype.hasOwnProperty.call(map, qid)) return String(map[qid] || '');
  const key = normalizeQid(qid);
  const hit = keys.find((k) => normalizeQid(k) === key);
  if (hit) return String(map[hit] || '');
  const base = parseQid(qid).base;
  const fam = keys.filter((k) => parseQid(k).base === base && String(map[k] || '').trim());
  return fam.map((k) => String(map[k])).filter(Boolean).join('\n');
}

function makeAssistantDraftId() {
  return 'draft-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
}

/** 从助手的解析结果生成草稿；没有实质内容时不生成，避免聊天噪声变成待办。 */
function createAssistantDrafts(parsed) {
  if (!parsed || !Array.isArray(parsed.qids) || !parsed.qids.length) return 0;
  const requirements = String(parsed.requirements || '').trim();
  const seen = new Set();
  let created = 0;
  parsed.qids.forEach((raw0) => {
    const raw = String(raw0 || '').trim();
    const key = normalizeQid(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const material = lookupAssistantValue(parsed.materials, raw).trim();
    const answer = lookupAssistantValue(parsed.answers, raw).trim();
    if (!material && !answer && !requirements) return;
    const existing = state.assistant.drafts.find((d) => !d.applied && normalizeQid(d.qid) === key);
    if (existing) {
      if (material) existing.material = material;
      if (answer) existing.answer = answer;
      if (requirements) existing.requirements = requirements;
      created++;
      return;
    }
    state.assistant.drafts.push({
      id: makeAssistantDraftId(),
      qid: raw,
      material,
      answer,
      rubric: '',
      requirements,
      applied: false,
      createdAt: Date.now()
    });
    created++;
  });
  while (state.assistant.drafts.length > ASSISTANT_DRAFT_LIMIT) state.assistant.drafts.shift();
  return created;
}

function renderAssistantPendingMemory() {
  const box = $('#assistantDrafts');
  const pm = state.assistant.pendingMemory;
  if (!pm) return null;
  const card = el('div', 'assistant-draft pending-memory');
  const head = el('div', 'assistant-draft-head');
  head.appendChild(el('b', null, '长期记忆更新建议'));
  head.appendChild(el('span', 'qid-detect-tag', '需确认'));
  card.appendChild(head);
  card.appendChild(el('p', 'hint', '助手根据「以后都这样 / 记住」生成了完整文本。只会替换你点「采纳」的字段。'));
  const fields = [
    ['habits', '阅卷习惯', pm.habits],
    ['rules', '长期评分口径', pm.rules]
  ];
  fields.forEach(([key, label, value]) => {
    if (value === null || value === undefined) return;
    const labelEl = el('label', 'field');
    labelEl.appendChild(el('span', null, label));
    const ta = document.createElement('textarea');
    ta.rows = 3;
    ta.spellcheck = false;
    ta.dataset.memoryKey = key;
    ta.value = String(value);
    labelEl.appendChild(ta);
    card.appendChild(labelEl);
  });
  const row = el('div', 'btn-row wrap');
  const accept = el('button', 'btn btn-secondary btn-sm', '采纳更新');
  accept.addEventListener('click', () => {
    $$('textarea[data-memory-key]', card).forEach((ta) => {
      state.assistant.memory[ta.dataset.memoryKey] = ta.value;
    });
    state.assistant.pendingMemory = null;
    saveSettings();
    renderAssistant();
    assistantSetNotice('已采纳长期记忆更新', 'ok');
  });
  const ignore = el('button', 'btn btn-ghost btn-sm', '忽略');
  ignore.addEventListener('click', () => {
    state.assistant.pendingMemory = null;
    saveSettings();
    renderAssistant();
    assistantSetNotice('已忽略本次记忆更新建议', '');
  });
  row.append(accept, ignore);
  card.appendChild(row);
  box.appendChild(card);
  return card;
}

function renderAssistantDrafts() {
  const box = $('#assistantDrafts');
  if (!box) return;
  box.innerHTML = '';
  const hasPending = !!renderAssistantPendingMemory();
  const drafts = state.assistant.drafts || [];
  if (!drafts.length) {
    if (!hasPending) box.appendChild(el('div', 'empty', '与助手对话后，识别到的材料 / 答案 / 细则草稿会出现在这里'));
    return;
  }
  drafts.forEach((d) => {
    const card = el('div', 'assistant-draft' + (d.applied ? ' applied' : ''));
    card.dataset.draftId = d.id;

    const head = el('div', 'assistant-draft-head');
    head.appendChild(el('b', null, d.qid));
    head.appendChild(el('span', 'qid-detect-tag', d.applied ? '已应用' : '待应用'));
    card.appendChild(head);

    const fields = [
      ['material', '题干 / 材料', 3],
      ['answer', '标准答案', 3],
      ['rubric', '评分细则草稿', 4]
    ];
    fields.forEach(([key, label, rows]) => {
      const labelEl = el('label', 'field');
      labelEl.appendChild(el('span', null, label));
      const ta = document.createElement('textarea');
      ta.rows = rows;
      ta.spellcheck = false;
      ta.value = d[key] || '';
      ta.placeholder = key === 'rubric' ? '可点「生成细则」自动填写，也可直接手写' : '助手没有识别到时留空';
      ta.addEventListener('input', () => {
        d[key] = ta.value;
        saveSettings();
      });
      labelEl.appendChild(ta);
      card.appendChild(labelEl);
    });

    if (d.requirements) {
      const req = el('p', 'assistant-draft-req');
      req.appendChild(el('b', null, '总体要求：'));
      req.appendChild(document.createTextNode(d.requirements));
      card.appendChild(req);
    }

    const row = el('div', 'btn-row wrap');
    const gen = el('button', 'btn btn-ghost btn-sm', d.rubric ? '重新生成细则' : '生成细则');
    gen.addEventListener('click', () => generateAssistantDrafts(d.id));
    const apply = el('button', 'btn btn-primary btn-sm', d.applied ? '再次应用' : '应用到试卷批改');
    apply.addEventListener('click', () => applyAssistantDraft(d.id));
    const del = el('button', 'btn btn-ghost btn-sm', '删除');
    del.addEventListener('click', () => {
      state.assistant.drafts = state.assistant.drafts.filter((x) => x.id !== d.id);
      saveSettings();
      renderAssistant();
    });
    row.append(gen, apply, del);
    card.appendChild(row);
    box.appendChild(card);
  });
}

function renderAssistant() {
  const habits = $('#assistantMemoryHabits');
  const rules = $('#assistantMemoryRules');
  if (habits && document.activeElement !== habits) habits.value = state.assistant.memory.habits || '';
  if (rules && document.activeElement !== rules) rules.value = state.assistant.memory.rules || '';
  const meta = $('#assistantMemoryMeta');
  if (meta) {
    const n = String(state.assistant.memory.habits || '').length + String(state.assistant.memory.rules || '').length;
    meta.textContent = n ? '已保存（' + n + ' 字）' : '尚未保存';
  }
  renderAssistantMessages();
  renderAssistantDrafts();
  renderAssistantModelStatus();
}

async function assistantSend() {
  if (assistantBusy) return null;
  const input = $('#assistantInput');
  const message = input ? input.value.trim() : '';
  if (!message) { assistantSetNotice('请先输入要发送给助手的内容', 'warn'); return null; }
  if (input) input.value = '';

  const historyBefore = (state.assistant.history || []).slice();
  state.assistant.history.push({ role: 'user', content: message });
  while (state.assistant.history.length > ASSISTANT_HISTORY_LIMIT) state.assistant.history.shift();
  renderAssistant();
  saveSettings();

  assistantSetBusy(true);
  try {
    const res = await fetch('/api/assistant-chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: state.channel,
        memory: state.assistant.memory,
        history: historyBefore,
        message
      })
    });
    const data = await res.json();
    if (!data.ok) throw new Error((data.code ? '[' + data.code + '] ' : '') + (data.message || '助手请求失败'));
    const reply = String(data.reply || '（助手未给出回复）');
    state.assistant.history.push({ role: 'assistant', content: reply });
    while (state.assistant.history.length > ASSISTANT_HISTORY_LIMIT) state.assistant.history.shift();
    const created = createAssistantDrafts(data.parsed);
    if (data.memoryUpdate) {
      state.assistant.pendingMemory = {
        habits: data.memoryUpdate.habits,
        rules: data.memoryUpdate.rules
      };
    }
    if (state.channel.channel === 'custom') {
      state.runtime.modelTest = { ok: true, message: '最近一次助手对话成功', time: Date.now() };
    }
    saveSettings();
    renderAssistant();
    const notes = [];
    if (created) notes.push('已生成 ' + created + ' 条草稿');
    if (data.memoryUpdate) notes.push('有 1 条长期记忆更新建议待确认');
    assistantSetNotice(notes.length ? notes.join('；') + '。' : '', notes.length ? 'ok' : '');
    return data;
  } catch (e) {
    state.assistant.history.push({ role: 'assistant', content: '（发送失败）' + (e && e.message ? e.message : '未知错误') });
    while (state.assistant.history.length > ASSISTANT_HISTORY_LIMIT) state.assistant.history.shift();
    if (state.channel.channel === 'custom') {
      state.runtime.modelTest = {
        ok: false,
        message: String(e && e.message ? e.message : '助手请求失败'),
        time: Date.now()
      };
    }
    saveSettings();
    renderAssistant();
    assistantSetNotice('助手请求失败：' + (e && e.message ? e.message : '未知错误'), 'err');
    return null;
  } finally {
    assistantSetBusy(false);
  }
}

/** 把草稿整理成 /api/reference 需要的参考答案原文；只取尚未应用的草稿。 */
function assistantReferenceSource(drafts) {
  const seen = new Set();
  const usable = (drafts || []).filter((d) => {
    if (!d || d.applied) return false;
    const key = normalizeQid(d.qid);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return !!(String(d.material || '').trim() || String(d.answer || '').trim() || String(d.requirements || '').trim());
  });
  if (!usable.length) return null;
  const questions = usable.map((d) => ({
    id: d.qid,
    type: 'ai',
    points: 2,
    standard: String(d.answer || '').trim(),
    rubric: { text: String(d.rubric || '').trim() }
  }));
  const materials = {};
  usable.forEach((d) => {
    const m = String(d.material || '').trim();
    if (m) materials[materialBaseOf(d.qid)] = m;
  });
  const referenceText = usable.map((d) => {
    const lines = ['【' + d.qid + '】'];
    if (String(d.material || '').trim()) lines.push('题干 / 材料：' + d.material.trim());
    if (String(d.answer || '').trim()) lines.push('标准答案：' + d.answer.trim());
    if (String(d.requirements || '').trim()) lines.push('评分要求：' + d.requirements.trim());
    return lines.join('\n');
  }).join('\n\n');
  return { usable, questions, materials, referenceText };
}

/** 复用 /api/reference 生成细则草稿，不写入 state.reference，也不改题目字段。 */
async function generateAssistantDrafts(onlyId = null) {
  if (assistantBusy) return;
  const input = $('#assistantInput');
  if (!onlyId && input && input.value.trim()) {
    const sent = await assistantSend();
    if (!sent) return;
  }
  const all = state.assistant.drafts || [];
  const target = onlyId ? all.filter((d) => d.id === onlyId) : all;
  const source = assistantReferenceSource(target);
  if (!source) { assistantSetNotice('还没有可生成细则的草稿：请先发送材料 / 答案，或在草稿里填写内容', 'warn'); return; }

  assistantSetBusy(true);
  assistantSetNotice('正在复用参考答案生成接口整理细则，请稍候…', '');
  try {
    const res = await fetch('/api/reference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: state.channel,
        questions: source.questions,
        materials: source.materials,
        referenceText: source.referenceText,
        only: onlyId ? source.usable[0].qid : null
      })
    });
    const data = await res.json();
    if (!data.ok) throw new Error((data.code ? '[' + data.code + '] ' : '') + (data.message || '细则生成失败'));
    let updated = 0;
    (Array.isArray(data.items) ? data.items : []).forEach((it) => {
      const rubric = String(it.rubric || '').trim();
      const standard = String(it.standard || '').trim();
      if (!rubric && !standard) return;
      const key = normalizeQid(it.qid);
      let draft = target.find((d) => normalizeQid(d.qid) === key);
      if (!draft) draft = target.find((d) => parseQid(d.qid).base === parseQid(it.qid).base);
      if (!draft) return;
      if (rubric) draft.rubric = rubric;
      if (standard && !draft.answer) draft.answer = standard;
      updated++;
    });
    saveSettings();
    renderAssistant();
    assistantSetNotice(updated
      ? '已生成 / 更新 ' + updated + ' 条细则草稿，确认后点「应用到试卷批改」。'
      : '接口已返回，但没有可写入的细则，请检查草稿内容。', updated ? 'ok' : 'warn');
  } catch (e) {
    assistantSetNotice('细则生成失败：' + (e && e.message ? e.message : '未知错误'), 'err');
  } finally {
    assistantSetBusy(false);
  }
}

function assistantTargetQuestion(qid) {
  // 只按归一化题号精确落位；同族其它小问不视为目标，避免误写到 16（2）
  const key = normalizeQid(qid);
  return state.grading.questions.find((q) => normalizeQid(q.id) === key) || null;
}

function applyAssistantDraft(id) {
  const d = (state.assistant.drafts || []).find((x) => x.id === id);
  if (!d) return false;
  let q = assistantTargetQuestion(d.qid);
  const conflicts = [];
  if (q) {
    const base = materialBaseOf(q.id);
    const oldMat = materialValueOf(base);
    if (String(d.answer || '').trim() && String(q.standard || '').trim() && String(q.standard).trim() !== String(d.answer).trim()) conflicts.push('标准答案');
    if (String(d.rubric || '').trim() && rubricTextOf(q).trim() && rubricTextOf(q).trim() !== String(d.rubric).trim()) conflicts.push('评分细则');
    if (String(d.material || '').trim() && oldMat.trim() && oldMat.trim() !== String(d.material).trim()) conflicts.push('题干 / 材料');
    if (String(d.requirements || '').trim() && String(state.grading.notes || '').trim()
      && String(state.grading.notes).indexOf(String(d.requirements).trim()) < 0) conflicts.push('总体阅卷说明');
  }
  if (conflicts.length) {
    if (!window.confirm('题目 ' + d.qid + ' 的「' + conflicts.join('、') + '」已有内容，确认用草稿覆盖吗？')) return false;
  }
  if (!q) {
    if (!window.confirm('题目清单中没有「' + d.qid + '」，是否新增这道题并写入草稿内容？')) return false;
    q = { id: d.qid, label: '', type: 'ai', points: 2, standard: '', rubric: { text: '' } };
    state.grading.questions.push(q);
  }
  if (String(d.answer || '').trim()) q.standard = String(d.answer).trim();
  if (String(d.rubric || '').trim()) q.rubric = { text: String(d.rubric).trim() };
  if (String(d.material || '').trim()) {
    setMaterialValueOf(materialBaseOf(q.id), String(d.material).trim());
  }
  if (String(d.requirements || '').trim()) {
    const req = String(d.requirements).trim();
    const notes = String(state.grading.notes || '').trim();
    if (notes.indexOf(req) < 0) state.grading.notes = notes ? notes + '\n' + req : req;
    const noteInput = $('#cfgGlobalNotes');
    if (noteInput) noteInput.value = state.grading.notes;
    const noteInput2 = $('#cfgGlobalNotes2');
    if (noteInput2) noteInput2.value = state.grading.notes;
  }
  d.applied = true;
  renderRules();
  renderAssistant();
  saveSettings();
  toast('已把「' + d.qid + '」的草稿应用到试卷批改', 'ok');
  return true;
}

async function applyAllAssistantDrafts() {
  const ids = (state.assistant.drafts || []).filter((d) => !d.applied).map((d) => d.id);
  if (!ids.length) { assistantSetNotice('没有待应用的草稿', 'warn'); return; }
  let n = 0;
  for (const id of ids) {
    if (applyAssistantDraft(id)) n++;
  }
  assistantSetNotice('已应用 ' + n + ' / ' + ids.length + ' 条草稿', n ? 'ok' : 'warn');
}

function saveAssistantMemoryFromForm() {
  const habits = $('#assistantMemoryHabits');
  const rules = $('#assistantMemoryRules');
  if (habits) state.assistant.memory.habits = habits.value;
  if (rules) state.assistant.memory.rules = rules.value;
  saveSettings();
  renderAssistant();
  assistantSetNotice('长期记忆已保存到本机', 'ok');
}

/* ------------------------- 图片处理 ------------------------- */

function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片无法解码')); };
    img.src = url;
  });
}

/** 把图片按指定最长边画进一块画布。 */
function drawScaled(img, maxDim) {
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  return canvas;
}

/**
 * 检测答题卡的栏数（纯几何计算，结果稳定）。
 * @returns {Object} { count, cuts, confidence, reason }
 */
function detectColumnsOf(img, sensitivity) {
  const fallback = { count: 1, cuts: [0], confidence: 0, reason: '未检测到栏间空白' };
  if (!window.ColumnDetect) return fallback;
  try {
    // 用小画布检测，省时间；切分点会按比例换算回原图
    const probe = drawScaled(img, 900);
    const det = window.ColumnDetect.detectColumnCuts(probe);
    const ratio = img.naturalWidth / probe.width;
    det.cuts = det.cuts.map((x) => Math.round(x * ratio));
    det.sensitivity = sensitivity;
    // 灵敏度：门槛越高越保守（更少触发分栏）
    det.auto = det.count >= 2 && det.confidence >= (Number(sensitivity) || 0.5);
    if (det.count >= 2) {
      det.reason = '检测到 ' + det.count + ' 栏（最窄栏间空白 ' +
        Math.round((det.minGutterRatio || 0) * 1000) / 10 + '% 页宽）';
    }
    return det;
  } catch (e) {
    return { ...fallback, reason: '栏检测失败：' + (e && e.message ? e.message : e) };
  }
}

/**
 * 处理一张图片：生成整页预览 + 按栏裁剪的高分辨率分栏图。
 */
async function processImage(file) {
  const img = await loadImageElement(file);
  const maxDim = Math.max(600, Number(state.image.maxDim) || 1600);
  const columnMaxDim = Math.max(1200, Number(state.image.columnMaxDim) || 2600);
  const quality = Math.min(1, Math.max(0.4, Number(state.image.quality) || 0.85));
  const sensitivity = Number(state.image.columnSensitivity) || 0.5;

  // 1) 先检测栏（用小图，代价小）
  const det = detectColumnsOf(img, sensitivity);

  // 2) 整页图（用于预览、整页识别模式、兜底）
  const full = drawScaled(img, maxDim);
  const dataUrl = full.toDataURL('image/jpeg', quality);

  // 3) 缩略图
  const tScale = 120 / Math.max(full.width, full.height);
  const tc = document.createElement('canvas');
  tc.width = Math.max(1, Math.round(full.width * tScale));
  tc.height = Math.max(1, Math.round(full.height * tScale));
  tc.getContext('2d').drawImage(img, 0, 0, tc.width, tc.height);

  // 4) 分栏裁剪：从**更高分辨率**的原图裁，保证每栏的字足够大
  let columnImages = [];
  let cuts = det.cuts || [0];
  if (det.count >= 2) {
    try {
      const hi = drawScaled(img, columnMaxDim);
      const ratio = hi.width / img.naturalWidth;
      const hiCuts = cuts.map((x) => Math.round(x * ratio));
      hiCuts[hiCuts.length - 1] = hi.width;
      columnImages = window.ColumnDetect.cropColumnImages(hi, hiCuts, Math.max(quality, 0.9));
    } catch (e) {
      columnImages = [];
    }
  }

  return {
    dataUrl,
    thumb: tc.toDataURL('image/jpeg', 0.7),
    width: full.width,
    height: full.height,
    columnCount: det.count,
    columnConfidence: det.confidence,
    columnReason: det.reason,
    columnCuts: cuts,
    columnImages
  };
}

async function addFiles(fileList) {
  const arr = Array.from(fileList).filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name));
  if (!arr.length) { toast('未检测到可用的图片文件', 'err'); return; }
  for (const file of arr) {
    const id = 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const item = {
      id, name: file.name, size: file.size, status: 'pending', dataUrl: '', thumb: '',
      result: null, logs: [], continuation: false,
      columnCount: 1, columnConfidence: 0, columnReason: '', columnImages: [],
      sourceFile: file   // 保留原始文件，便于改设置后重新处理
    };
    state.files.push(item);
    try {
      const p = await processImage(file);
      item.dataUrl = p.dataUrl;
      item.thumb = p.thumb;
      item.width = p.width; item.height = p.height;
      item.columnCount = p.columnCount;
      item.columnConfidence = p.columnConfidence;
      item.columnReason = p.columnReason;
      item.columnImages = p.columnImages;
    } catch (e) {
      item.status = 'error';
      item.error = { code: 'IMAGE_DECODE', message: '图片解码失败：' + e.message };
    }
    renderSheetList();
  }
  if (!state.activeFileId && state.files.length) state.activeFileId = state.files[0].id;
  renderSheetList();
  renderPreview();
  renderOcr();
  renderAnnotate();
  renderOmr();
}

/* ============================================================
 * 机读卡选择题批改（本地 canvas 识别，不调用大模型）
 * ============================================================ */

function omrCore() {
  return window.OmrCore || null;
}

function normalizeOmrScores(src, n) {
  const count = Math.max(1, Math.min(100, Number(n) || 15));
  const list = Array.isArray(src) ? src : [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const v = Number(list[i]);
    out.push(Number.isFinite(v) && v >= 0 ? v : 2);
  }
  return out;
}

function omrGroup() {
  const groups = buildGroups();
  return groups.find((g) => g.id === state.omr.groupId) || groups[0] || null;
}

function omrSetNotice(msg, kind) {
  const n = $('#omrNotice');
  if (!n) return;
  n.hidden = !msg;
  n.className = 'notice' + (kind ? ' ' + kind : '');
  n.textContent = msg || '';
}

function renderOmr() {
  const sel = $('#omrSheetSel');
  if (!sel) return;
  const groups = buildGroups();
  const cur = sel.value;
  sel.innerHTML = '';
  if (!groups.length) {
    sel.appendChild(el('option', '', '（尚未导入答题卡）'));
    sel.disabled = true;
    state.omr.groupId = null;
  } else {
    sel.disabled = false;
    groups.forEach((g, i) => {
      const o = document.createElement('option');
      o.value = g.id;
      o.textContent = `第 ${i + 1} 份 · ${displayNameOfGroup(g)}${g.files.length > 1 ? `（${g.files.length} 页）` : ''}`;
      sel.appendChild(o);
    });
    if (!state.omr.groupId || !groups.some((g) => g.id === state.omr.groupId)) state.omr.groupId = groups[0].id;
    sel.value = cur && groups.some((g) => g.id === cur) ? cur : state.omr.groupId;
    state.omr.groupId = sel.value;
  }

  const qc = $('#omrQCount');
  if (qc) qc.value = state.omr.questionCount;
  const oc = $('#omrOptCount');
  if (oc) oc.value = String(state.omr.optionCount);
  const ak = $('#omrAnswerKey');
  if (ak && document.activeElement !== ak) ak.value = state.omr.answerKey || '';

  const preset = $('#omrLayoutPreset');
  if (preset) preset.value = state.omr.layoutPreset || 'columns3x5';
  const cols = $('#omrColumns');
  if (cols) cols.value = state.omr.layout.columns;
  const rpc = $('#omrRowsPerCol');
  if (rpc) rpc.value = state.omr.layout.rowsPerColumn;
  const lr = $('#omrLabelRatio');
  if (lr) lr.value = Math.round(state.omr.layout.labelRatio * 100);
  const ts = $('#omrTopSkip');
  if (ts) ts.value = Math.round(state.omr.layout.topSkip * 100);
  const bs = $('#omrBottomSkip');
  if (bs) bs.value = Math.round(state.omr.layout.bottomSkip * 100);
  const setTxt = (id, v) => { const n = $(id); if (n) n.textContent = v + '%'; };
  setTxt('#omrLabelVal', Math.round(state.omr.layout.labelRatio * 100));
  setTxt('#omrTopVal', Math.round(state.omr.layout.topSkip * 100));
  setTxt('#omrBottomVal', Math.round(state.omr.layout.bottomSkip * 100));

  renderOmrScores();
  renderOmrStage();
  renderOmrPreview();
}

function renderOmrScores() {
  const box = $('#omrScores');
  if (!box) return;
  box.innerHTML = '';
  state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
  state.omr.scores.forEach((score, i) => {
    const row = el('label', 'omr-score-row');
    row.appendChild(el('span', null, String(i + 1) + '.'));
    const inp = document.createElement('input');
    inp.type = 'number'; inp.min = '0'; inp.step = '0.5';
    inp.value = score;
    inp.addEventListener('change', () => {
      state.omr.scores[i] = Math.max(0, Number(inp.value) || 0);
      saveSettings();
    });
    row.appendChild(inp);
    row.appendChild(el('span', 'muted', '分'));
    box.appendChild(row);
  });
}

function renderOmrPreview() {
  const box = $('#omrPreview');
  const stat = $('#omrPreviewStat');
  if (!box) return;
  const rows = Array.isArray(state.omr.preview) ? state.omr.preview : [];
  if (stat) stat.textContent = rows.length ? `${rows.length} 题` : '';
  if (!rows.length) {
    box.innerHTML = '<div class="empty">尚未识别</div>';
    return;
  }
  box.innerHTML = '';
  box.appendChild(el('div', 'omr-preview-head', '题号    识别    标准    得分    说明'));
  rows.forEach((r) => {
    const row = el('div', 'omr-preview-row' + (r.status === 'review' ? ' review' : ''));
    row.appendChild(el('span', null, r.qid));
    row.appendChild(el('span', null, r.answer || '—'));
    row.appendChild(el('span', null, r.standard || '—'));
    row.appendChild(el('span', null, String(r.score || 0)));
    row.appendChild(el('span', 'muted', r.reason || ''));
    box.appendChild(row);
  });
}

function renderOmrStage() {
  const stage = $('#omrStage');
  const wrap = $('#omrImgWrap');
  const img = $('#omrImg');
  const overlay = $('#omrOverlay');
  const empty = $('#omrStageEmpty');
  if (!stage || !wrap || !img || !overlay) return;
  const g = omrGroup();
  const f = g && g.files && g.files[0];
  if (!f || !f.dataUrl) {
    wrap.hidden = true;
    overlay.innerHTML = '';
    if (empty) { empty.hidden = false; empty.textContent = '请先在「答题卡与识别」页上传答题卡图片'; }
    return;
  }
  if (empty) empty.hidden = true;
  wrap.hidden = false;
  img.src = f.dataUrl;

  // 与标注器同样：wrapper 尺寸 = 图片显示尺寸，overlay 与图片严格重合
  const availW = Math.max(240, (stage.clientWidth || 720) - 24);
  const availH = Math.max(240, (stage.clientHeight || 520) - 24);
  const nw = f.width || 1000;
  const nh = f.height || 1400;
  const fit = Math.min(1, availW / nw, availH / nh);
  const dispW = Math.max(1, Math.round(nw * fit));
  const dispH = Math.max(1, Math.round(nh * fit));
  wrap.style.width = dispW + 'px';
  wrap.style.height = dispH + 'px';
  img.style.width = '100%';
  img.style.height = '100%';
  renderOmrOverlay();
}

function renderOmrOverlay() {
  const overlay = $('#omrOverlay');
  const stat = $('#omrGridStat');
  if (!overlay) return;
  overlay.innerHTML = '';
  const g = state.omr.grid;
  if (stat) stat.textContent = g ? `x ${(g.x * 100).toFixed(1)}% · y ${(g.y * 100).toFixed(1)}% · ${(g.w * 100).toFixed(1)}%×${(g.h * 100).toFixed(1)}%` : '未框选';
  if (!g) return;
  const box = el('div', 'omr-grid-box');
  box.style.left = (g.x * 100) + '%';
  box.style.top = (g.y * 100) + '%';
  box.style.width = (g.w * 100) + '%';
  box.style.height = (g.h * 100) + '%';
  box.appendChild(el('span', 'anno-tag', '填涂区'));
  overlay.appendChild(box);
  renderOmrSampleBoxes();
}

/** 在图片上画出每个采样小框（蓝色），让老师能直观确认框是否套住选项。 */
function renderOmrSampleBoxes() {
  const layer = $('#omrSampleOverlay');
  if (!layer) return;
  layer.innerHTML = '';
  const core = omrCore();
  const g = state.omr.grid;
  if (!core || !g) return;
  const grp = omrGroup();
  const f = grp && grp.files && grp.files[0];
  if (!f) return;
  const cw = f.width || 1000, ch = f.height || 1400;
  const rects = core.resolveRects(state.omr.questionCount, state.omr.optionCount, g, cw, ch, state.omr.layout, state.omr.locatedBoxes);
  const answers = (state.omr.preview || []);
  rects.forEach((cells, qi) => {
    cells.forEach((rc, ci) => {
      if (!rc) return;
      const d = el('div', 'omr-sample-box');
      d.style.left = (rc.x / cw * 100) + '%';
      d.style.top = (rc.y / ch * 100) + '%';
      d.style.width = (rc.w / cw * 100) + '%';
      d.style.height = (rc.h / ch * 100) + '%';
      const picked = answers[qi] && answers[qi].answer === core.optionLetters(state.omr.optionCount)[ci];
      if (picked) d.classList.add('picked');
      layer.appendChild(d);
      if (ci === 0) {
        const lab = el('span', 'omr-sample-label', String(qi + 1));
        lab.style.left = (rc.x / cw * 100) + '%';
        lab.style.top = (rc.y / ch * 100) + '%';
        layer.appendChild(lab);
      }
    });
  });
}

function omrStagePoint(ev) {
  const overlay = $('#omrOverlay');
  const r = overlay.getBoundingClientRect();
  const x = (ev.clientX - r.left) / Math.max(1, r.width);
  const y = (ev.clientY - r.top) / Math.max(1, r.height);
  return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
}

let omrDrag = null;

function onOmrMouseDown(ev) {
  if (!omrGroup()) return;
  ev.preventDefault();
  const p = omrStagePoint(ev);
  omrDrag = { start: p, temp: { x: p.x, y: p.y, w: 0, h: 0 } };
  const tmp = el('div', 'anno-box temp');
  $('#omrOverlay').appendChild(tmp);
  omrDrag.tempEl = tmp;
}

function onOmrMouseMove(ev) {
  if (!omrDrag) return;
  const p = omrStagePoint(ev);
  const s = omrDrag.start;
  const x = Math.min(s.x, p.x), y = Math.min(s.y, p.y);
  const w = Math.abs(p.x - s.x), h = Math.abs(p.y - s.y);
  omrDrag.temp = { x, y, w, h };
  if (omrDrag.tempEl) {
    omrDrag.tempEl.style.left = (x * 100) + '%';
    omrDrag.tempEl.style.top = (y * 100) + '%';
    omrDrag.tempEl.style.width = (w * 100) + '%';
    omrDrag.tempEl.style.height = (h * 100) + '%';
  }
}

function onOmrMouseUp() {
  if (!omrDrag) return;
  const d = omrDrag;
  omrDrag = null;
  if (d.tempEl) d.tempEl.remove();
  if (d.temp.w < 0.01 || d.temp.h < 0.01) { renderOmrOverlay(); return; }
  state.omr.grid = { x: d.temp.x, y: d.temp.y, w: d.temp.w, h: d.temp.h };
  saveSettings();
  renderOmrOverlay();
  toast('填涂区已框选，可开始识别', 'ok');
}

/** 从当前表单读取机读配置。 */
function readOmrForm() {
  const qc = $('#omrQCount'), oc = $('#omrOptCount'), ak = $('#omrAnswerKey');
  if (qc) state.omr.questionCount = Math.max(1, Math.min(100, Number(qc.value) || 15));
  if (oc) state.omr.optionCount = Math.max(2, Math.min(7, Number(oc.value) || 4));
  if (ak) state.omr.answerKey = ak.value;

  const preset = $('#omrLayoutPreset');
  if (preset) state.omr.layoutPreset = preset.value;
  const cols = $('#omrColumns'), rpc = $('#omrRowsPerCol');
  const lr = $('#omrLabelRatio'), ts = $('#omrTopSkip'), bs = $('#omrBottomSkip');
  if (cols) state.omr.layout.columns = Math.max(1, Math.min(20, Number(cols.value) || 1));
  if (rpc) state.omr.layout.rowsPerColumn = Math.max(1, Math.min(100, Number(rpc.value) || 1));
  if (lr) state.omr.layout.labelRatio = clamp01(Number(lr.value) / 100);
  if (ts) state.omr.layout.topSkip = clamp01(Number(ts.value) / 100);
  if (bs) state.omr.layout.bottomSkip = clamp01(Number(bs.value) / 100);
  const core = omrCore();
  if (core && core.normalizeLayout) state.omr.layout = core.normalizeLayout(state.omr.layout, state.omr.questionCount);

  state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
  saveSettings();
}

function clamp01(v) { return Math.max(0, Math.min(1, Number(v) || 0)); }

/** 把原图按填涂区 grid 裁剪成 dataURL，交给视觉模型定位。 */
async function cropOmrGridDataUrl() {
  const grp = omrGroup();
  const g = state.omr.grid;
  if (!grp || !g) return null;
  const f = grp.files && grp.files[0];
  if (!f) return null;
  const srcInfo = await cropSourceCanvas(f);
  if (!srcInfo || !srcInfo.canvas || srcInfo.degraded) return null;
  const cv = srcInfo.canvas;
  const gx = clamp01(g.x) * cv.width;
  const gy = clamp01(g.y) * cv.height;
  const gw = Math.max(1, clamp01(g.w) * cv.width);
  const gh = Math.max(1, clamp01(g.h) * cv.height);
  // 限制裁剪图尺寸，控制 API 体积
  const MAX = 1400;
  const scale = Math.min(1, MAX / Math.max(gw, gh));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(gw * scale));
  out.height = Math.max(1, Math.round(gh * scale));
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cv, gx, gy, gw, gh, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.85);
}

/** 调用视觉模型自动定位每个选项框，替代手动对齐网格。 */
async function autoLocateOmr() {
  const core = omrCore();
  if (!core) { toast('机读模块未加载，请刷新页面', 'err'); return; }
  readOmrForm();
  if (!state.omr.grid) { toast('请先在图片上框选整块填涂区', 'err'); return; }
  if (!omrGroup()) { toast('请先选择一份答题卡作为底稿', 'err'); return; }

  const btn = $('#btnOmrLocate');
  if (btn) btn.disabled = true;
  omrSetNotice('正在调用视觉模型定位选项框…', '');
  try {
    const dataUrl = await cropOmrGridDataUrl();
    if (!dataUrl) throw new Error('无法获取填涂区图片，请确认已上传原图（刷新后原图丢失需重新上传）');
    const res = await fetch('/api/omr-locate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: state.channel,
        imageDataUrl: dataUrl,
        questionCount: state.omr.questionCount,
        optionCount: state.omr.optionCount
      })
    });
    const data = await res.json();
    if (!data.ok) {
      omrSetNotice('自动定位失败 [' + (data.code || 'ERROR') + ']：' + (data.message || '未知错误'), 'err');
      toast('自动定位失败', 'err');
      return;
    }
    state.omr.locatedBoxes = Array.isArray(data.boxes) ? data.boxes : null;
    saveSettings();
    renderOmrOverlay();
    const cov = data.coverage || {};
    const ratio = cov.total ? Math.round((cov.valid / cov.total) * 100) : 0;
    omrSetNotice('已自动定位 ' + (cov.valid || 0) + '/' + (cov.total || 0) + ' 个选项框（' + ratio + '%）。蓝色框即为实际采样位置，可核对；未定位到的框会转待复核。', ratio >= 90 ? 'ok' : 'warn');
    toast(ratio >= 90 ? '自动定位完成' : '已部分定位，请核对蓝色采样框', ratio >= 90 ? 'ok' : 'warn');
  } catch (e) {
    omrSetNotice('自动定位失败：' + (e && e.message ? e.message : String(e)), 'err');
    toast('自动定位失败', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/** 清除模型定位结果，回到手动网格模式。 */
function clearOmrLocate() {
  state.omr.locatedBoxes = null;
  saveSettings();
  renderOmrOverlay();
  omrSetNotice('已切换回手动网格对齐', '');
  toast('已清除自动定位', 'ok');
}

/** 开始机读批改：逐卡采样填涂点 → 生成与现有阅卷链路兼容的结果。 */
async function runOmr() {
  const core = omrCore();
  if (!core) { toast('机读模块未加载，请刷新页面', 'err'); return; }
  readOmrForm();
  const groups = buildGroups();
  if (!groups.length) { toast('请先导入答题卡图片', 'err'); return; }
  if (!state.omr.grid) { toast('请先在右侧图片上框选整块填涂区', 'err'); return; }

  const btn = $('#btnOmrRun');
  if (btn) btn.disabled = true;
  omrSetNotice('正在逐卡采样填涂区…', '');

  const n = state.omr.questionCount;
  const parsed = core.parseAnswerKey(state.omr.answerKey, n);
  const keyAnswers = parsed.answers;
  const points = state.omr.scores;
  const optCount = state.omr.optionCount;
  let firstResult = null;

  try {
    for (const g of groups) {
      const f = g.files[0];
      let detections = [];
      let failReason = '';
      try {
        const srcInfo = await cropSourceCanvas(f);
        if (!srcInfo || !srcInfo.canvas || srcInfo.degraded) {
          throw new Error((srcInfo && srcInfo.reason) || '原图不可用');
        }
        const detected = core.detectFromCanvas(srcInfo.canvas, n, optCount, state.omr.grid, {
          layout: state.omr.layout,
          locatedBoxes: state.omr.locatedBoxes || null
        });
        detections = detected.detections || [];
      } catch (e) {
        failReason = '原图不可用：' + (e && e.message ? e.message : String(e));
        detections = Array.from({ length: n }, () => ({ answer: '', confidence: 0, reason: failReason, scores: [] }));
      }

      const prev = groupResult(g) || {};
      const identity = {
        studentId: prev.studentId || '',
        studentName: prev.studentName || '',
        grade: prev.grade || '',
        className: prev.className || ''
      };
      const result = core.buildOmrResult({
        sheetId: g.id,
        name: g.name,
        pageCount: g.files.length,
        keyAnswers,
        detections,
        points,
        optionCount: optCount,
        identity,
        failReason,
        layout: state.omr.layout
      });
      if (!firstResult) firstResult = result;
      // 客观题结果独立存放，绝不覆盖已有的主观题（AI 阅卷）结果。
      g.files.forEach((x) => {
        x.omrResult = result;
        x.status = 'done';
        x.logs = (x.logs || []).concat(result.logs.slice());
      });
    }

    if (!state.activeFileId && groups.length) state.activeFileId = groups[0].id;
    state.omr.preview = (firstResult && firstResult.results || []).map((r) => ({
      qid: r.qid, answer: r.studentAnswer, standard: r.standard,
      score: r.score, status: r.status, reason: r.reason
    }));
    saveSettings();
    renderSheetList();
    renderPreview();
    renderOcr();
    renderScores();
    renderStats();
    renderOmr();

    const review = firstResult ? firstResult.counts.review : 0;
    let msg = `机读批改完成：${groups.length} 份答题卡，每份 ${n} 题，待复核 ${review} 题，结果已写入评分结果。`;
    if (parsed.missing.length) msg += ` 第 ${parsed.missing.join('、')} 题未填答案键，已转待复核。`;
    omrSetNotice(msg, parsed.missing.length || review ? 'warn' : 'ok');
    toast('机读批改完成', 'ok');
  } catch (e) {
    omrSetNotice('机读批改失败：' + (e && e.message ? e.message : String(e)), 'err');
    toast('机读批改失败', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/* ============================================================
 * 答题区标注（人工圈定）
 *
 * 目标：把"这段作答属于哪道题"这件最易出错的事，从**概率推理**变成**人工确证**。
 * 模型只剩一件事可做 —— 抄写区域里的字。
 * ============================================================ */

function annoCore() {
  return window.AnnotatorCore || null;
}

/** 标注界面显示的标签：身份区不暴露内部 qid。 */
function annoQidLabel(qid) {
  return String(qid) === IDENTITY_QID ? '身份信息区' : (qid ? String(qid) : '未选择');
}

/** 当前底稿（一份答题卡）。 */
function annoGroup() {
  const groups = buildGroups();
  const id = state.annotate.groupId;
  return groups.find((g) => g.id === id) || groups[0] || null;
}

/** 当前底稿的第 page 页对应的图片文件。 */
function annoPageFile(group, page) {
  if (!group) return null;
  const p = Math.max(1, Math.round(Number(page) || 1));
  return group.files[p - 1] || group.files[0] || null;
}

/** 取某份答题卡某一页的标注区域。参数可以是 group 对象或稳定键。 */
function annoRegionsOf(groupOrKey, page) {
  const key = typeof groupOrKey === 'object' ? annoKeyOf(groupOrKey) : groupOrKey;
  const g = state.annotate.byGroup[key];
  if (!g) return [];
  const p = Math.max(1, Math.round(Number(page) || 1));
  return g[p] || [];
}

/** 取当前底稿当前页的区域。 */
function annoCurrentRegions() {
  const g = annoGroup();
  if (!g) return [];
  return annoRegionsOf(g, state.annotate.page);
}

/** 写入当前底稿当前页的区域。 */
function setAnnoRegions(list) {
  const g = annoGroup();
  if (!g) return;
  const key = annoKeyOf(g);
  if (!state.annotate.byGroup[key]) state.annotate.byGroup[key] = {};
  const p = Math.max(1, Math.round(Number(state.annotate.page) || 1));
  state.annotate.byGroup[key][p] = list;
  saveAnnotations();
}

/** 清空某份答题卡所有页的身份区（重新框选时只保留最新一块）。 */
function clearIdentityRegionsOf(group) {
  const key = annoKeyOf(group || annoGroup());
  const byPage = state.annotate.byGroup[key];
  if (!byPage) return;
  Object.keys(byPage).forEach((p) => {
    byPage[p] = (byPage[p] || []).filter((r) => String(r.qid) !== IDENTITY_QID);
  });
}

/** 所有答题卡的标注（跨页合并），并按题号统一编 part 顺序。 */
function annoAllRegionsOf(groupOrKey) {
  const core = annoCore();
  const key = typeof groupOrKey === 'object' ? annoKeyOf(groupOrKey) : groupOrKey;
  const g = state.annotate.byGroup[key];
  if (!g) return [];
  const out = [];
  Object.keys(g).sort((a, b) => Number(a) - Number(b)).forEach((p) => {
    (g[p] || []).forEach((r) => out.push(Object.assign({}, r, { page: Number(p) || 1 })));
  });
  if (core) core.assignParts(out);
  return out;
}

/** 底图缩略图（存模板用）。 */
function annoThumb(group) {
  const f = annoPageFile(group, 1);
  return f && f.thumb ? f.thumb : '';
}

/* ------------------------- 渲染 ------------------------- */

function renderAnnotate() {
  const core = annoCore();
  if (!core) return;
  const groups = buildGroups();

  // 底图下拉
  const sel = $('#annoSheetSel');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '';
    if (!groups.length) {
      sel.appendChild(el('option', '', '（尚未导入答题卡）'));
      sel.disabled = true;
    } else {
      sel.disabled = false;
      groups.forEach((g, i) => {
        const o = document.createElement('option');
        o.value = g.id;
        o.textContent = `第 ${i + 1} 份 · ${displayNameOfGroup(g)}${g.files.length > 1 ? `（${g.files.length} 页）` : ''}`;
        sel.appendChild(o);
      });
      if (!state.annotate.groupId || !groups.some((g) => g.id === state.annotate.groupId)) {
        state.annotate.groupId = groups[0].id;
        state.annotate.page = 1;
      }
      sel.value = state.annotate.groupId;
    }
  }

  // 页签
  const pageBox = $('#annoPages');
  if (pageBox) {
    pageBox.innerHTML = '';
    const g = annoGroup();
    if (g && g.files.length > 1) {
      g.files.forEach((f, i) => {
        const b = el('button', 'anno-page' + (state.annotate.page === i + 1 ? ' active' : ''), '第 ' + (i + 1) + ' 页');
        b.onclick = () => { state.annotate.page = i + 1; state.annotate.selectedId = null; renderAnnotate(); };
        pageBox.appendChild(b);
      });
    }
  }

  renderAnnoStage();
  renderAnnoIdentityStatus();
  renderAnnoQList();
  renderAnnoRegionList();
  renderAnnoTemplates();
  renderSourceWarnings();
}

function renderAnnoIdentityStatus() {
  const stat = $('#annoIdentityStat');
  if (!stat) return;
  const g = annoGroup();
  if (!g) { stat.textContent = '未导入答题卡'; return; }
  const all = annoAllRegionsOf(g).filter((r) => String(r.qid) === IDENTITY_QID);
  if (!all.length) {
    stat.textContent = state.annotate.activeQid === IDENTITY_QID ? '请拖拽画框' : '未标注';
    return;
  }
  const pages = Array.from(new Set(all.map((r) => r.page))).sort((a, b) => a - b);
  stat.textContent = `已标注 ${all.length} 块（第 ${pages.join('、')} 页）`
    + (state.annotate.activeQid === IDENTITY_QID ? ' · 画框中' : '');
}

function renderAnnoStage() {
  const core = annoCore();
  const stage = $('#annoStage');
  const wrap = $('#annoImgWrap');
  const img = $('#annoImg');
  const overlay = $('#annoOverlay');
  const empty = $('#annoStageEmpty');
  if (!stage || !wrap || !img || !overlay) return;

  const g = annoGroup();
  const f = annoPageFile(g, state.annotate.page);
  const activeEl = $('#annoActiveQid');
  if (activeEl) activeEl.textContent = annoQidLabel(state.annotate.activeQid);
  if (!f || !f.dataUrl) {
    wrap.hidden = true;
    overlay.innerHTML = '';
    overlay.classList.remove('on');
    if (empty) { empty.hidden = false; empty.textContent = '请先在上方选择一份答题卡作为底稿'; }
    return;
  }
  if (empty) empty.hidden = true;
  wrap.hidden = false;
  img.src = f.dataUrl;

  // 让图片完整落在舞台里（等比缩放）；wrapper 尺寸 = 图片显示尺寸，
  // overlay 铺满 wrapper，因此标注坐标、鼠标坐标、裁剪坐标三者统一为「相对图片」。
  const availW = Math.max(240, (stage.clientWidth || 720) - 24);
  const availH = Math.max(240, (stage.clientHeight || 520) - 24);
  const nw = f.width || 1000;
  const nh = f.height || 1400;
  const fit = Math.min(1, availW / nw, availH / nh);
  const dispW = Math.max(1, Math.round(nw * fit));
  const dispH = Math.max(1, Math.round(nh * fit));
  wrap.style.width = dispW + 'px';
  wrap.style.height = dispH + 'px';
  img.style.width = '100%';
  img.style.height = '100%';

  renderAnnoOverlay();
}

function renderAnnoOverlay() {
  const core = annoCore();
  const overlay = $('#annoOverlay');
  if (!overlay) return;
  overlay.innerHTML = '';
  overlay.classList.add('on');
  const regions = annoCurrentRegions();
  const selId = state.annotate.selectedId;

  regions.forEach((r) => {
    const isIdentity = String(r.qid) === IDENTITY_QID;
    const box = el('div', 'anno-box' + (isIdentity ? ' identity' : '')
      + (r.id === selId ? ' selected' : '')
      + (r.qid === state.annotate.activeQid ? ' active-q' : ''));
    box.dataset.id = r.id;
    box.style.left = (r.x * 100) + '%';
    box.style.top = (r.y * 100) + '%';
    box.style.width = (r.w * 100) + '%';
    box.style.height = (r.h * 100) + '%';
    box.appendChild(el('span', 'anno-tag', isIdentity ? '身份信息区' : (r.qid || '未绑定')));
    if (r.id === selId) {
      ['nw', 'ne', 'sw', 'se'].forEach((h) => {
        const hd = el('i', 'anno-handle h-' + h);
        hd.dataset.handle = h;
        box.appendChild(hd);
      });
    }
    overlay.appendChild(box);
  });

  const stat = $('#annoRegionStat');
  if (stat) stat.textContent = `已圈定 ${regions.length} 块`;
}

function renderAnnoQList() {
  const core = annoCore();
  const box = $('#annoQList');
  if (!box) return;
  box.innerHTML = '';
  const qs = state.grading.questions || [];
  const regions = annoCurrentRegions();
  // 身份区不参与「未标注题目」检查
  const allRegions = annoAllRegionsOf(annoGroup()).filter((r) => String(r.qid) !== IDENTITY_QID);
  const missing = core ? core.missingQids(qs, allRegions) : [];

  const stat = $('#annoQStat');
  if (stat) {
    stat.textContent = `共 ${qs.length} 题` + (missing.length ? ` · ${missing.length} 题未标注` : (qs.length ? ' · 已全部标注' : ''));
  }
  const hint = $('#annoMissingHint');
  if (hint) {
    hint.textContent = missing.length ? ('未标注：' + missing.join('、')) : '所有题目均已圈定';
  }

  if (!qs.length) {
    box.appendChild(el('div', 'empty', '请先在左侧配置题目'));
    return;
  }

  qs.forEach((q) => {
    const qid = String(q.id).trim();
    const n = regions.filter((r) => String(r.qid) === qid).length;
    const total = allRegions.filter((r) => String(r.qid) === qid).length;
    const row = el('div', 'anno-q' + (state.annotate.activeQid === qid ? ' active' : ''));
    row.appendChild(el('span', 'anno-qid', qid));
    const badge = el('span', 'anno-badge ' + (n ? 'ok' : (total ? 'warn' : 'off')),
      n ? `本页 ${n} 块` : (total ? `其他页 ${total} 块` : '未标注'));
    row.appendChild(badge);
    row.onclick = () => {
      state.annotate.activeQid = qid;
      // 选中该题已有的区域，方便直接调整
      const hit = regions.find((r) => String(r.qid) === qid);
      state.annotate.selectedId = hit ? hit.id : null;
      renderAnnotate();
    };
    box.appendChild(row);
  });
}

function renderAnnoRegionList() {
  const core = annoCore();
  const box = $('#annoRegionList');
  if (!box) return;
  box.innerHTML = '';
  const regions = annoCurrentRegions();
  if (!regions.length) {
    box.appendChild(el('div', 'empty', '还没有圈定任何区域'));
    return;
  }
  const groups = core ? core.groupByQid(regions) : [];
  // 身份区排在最前，避免和题号列表混在一起
  groups.sort((a, b) => {
    if (String(a.qid) === IDENTITY_QID) return -1;
    if (String(b.qid) === IDENTITY_QID) return 1;
    return 0;
  });
  groups.forEach((g) => {
    const isIdentity = String(g.qid) === IDENTITY_QID;
    const head = el('div', 'anno-rgroup-head');
    head.appendChild(el('span', 'anno-qid', isIdentity ? '身份信息区' : g.qid));
    head.appendChild(el('span', 'muted', g.regions.length + ' 块'));
    if (isIdentity) head.appendChild(el('span', 'muted', '仅识别年级/班级/姓名，不参与判分'));
    box.appendChild(head);
    g.regions.forEach((r) => {
      const row = el('div', 'anno-rrow' + (r.id === state.annotate.selectedId ? ' selected' : ''));
      if (isIdentity) {
        row.appendChild(el('span', 'muted anno-rsel', '身份信息'));
      } else {
        const sel = document.createElement('select');
        sel.className = 'anno-rsel mini-select';
        (state.grading.questions || []).forEach((q) => {
          const o = document.createElement('option');
          o.value = String(q.id).trim();
          o.textContent = String(q.id).trim();
          if (String(q.id).trim() === r.qid) o.selected = true;
          sel.appendChild(o);
        });
        sel.onclick = (e) => e.stopPropagation();
        sel.onchange = () => {
          const list = annoCurrentRegions().map((x) => x.id === r.id ? Object.assign({}, x, { qid: sel.value }) : x);
          setAnnoRegions(list);
          state.annotate.selectedId = r.id;
          renderAnnotate();
        };
        row.appendChild(sel);
      }
      row.appendChild(el('span', 'muted anno-rsize',
        `第 ${r.page} 页 · ${Math.round(r.w * 1000) / 10}%×${Math.round(r.h * 1000) / 10}%`));
      const del = el('button', 'anno-rdel', '删除');
      del.onclick = (e) => {
        e.stopPropagation();
        setAnnoRegions(annoCurrentRegions().filter((x) => x.id !== r.id));
        if (state.annotate.selectedId === r.id) state.annotate.selectedId = null;
        renderAnnotate();
      };
      row.appendChild(del);
      row.onclick = () => { state.annotate.selectedId = r.id; renderAnnotate(); };
      box.appendChild(row);
    });
  });
}

function renderAnnoTemplates() {
  const box = $('#annoTplList');
  if (!box) return;
  box.innerHTML = '';
  if (!state.templates.length) {
    box.appendChild(el('div', 'empty', '还没有模板'));
  } else {
    state.templates.forEach((t) => {
      const row = el('div', 'anno-tpl' + (state.annotate.templateId === t.id ? ' active' : ''));
      row.appendChild(el('span', 'anno-tpl-name', t.name));
      row.appendChild(el('span', 'muted', t.regions.length + ' 块'));
      const del = el('button', 'anno-rdel', '删');
      del.onclick = (e) => {
        e.stopPropagation();
        state.templates = state.templates.filter((x) => x.id !== t.id);
        if (state.annotate.templateId === t.id) state.annotate.templateId = state.templates.length ? state.templates[0].id : '';
        saveTemplates();
        renderAnnotate();
      };
      row.appendChild(del);
      row.onclick = () => { state.annotate.templateId = t.id; renderAnnotate(); };
      box.appendChild(row);
    });
  }

  const sel = $('#annoTemplateSel');
  if (sel) {
    const cur = sel.value;
    sel.innerHTML = '';
    if (!state.templates.length) {
      sel.appendChild(el('option', '', '（暂无模板）'));
      sel.disabled = true;
    } else {
      sel.disabled = false;
      state.templates.forEach((t) => {
        const o = document.createElement('option');
        o.value = t.id;
        o.textContent = t.name;
        sel.appendChild(o);
      });
      if (state.templates.some((t) => t.id === cur)) sel.value = cur;
      else sel.value = state.annotate.templateId || state.templates[0].id;
      state.annotate.templateId = sel.value;
    }
  }
}

/* ------------------------- 画框交互 ------------------------- */

let annoDrag = null;   // {mode:'draw'|'move'|'resize', ...}

function annoStagePoint(ev) {
  const overlay = $('#annoOverlay');
  const r = overlay.getBoundingClientRect();
  const core = annoCore();
  return {
    x: core ? core.clamp01((ev.clientX - r.left) / Math.max(1, r.width)) : 0,
    y: core ? core.clamp01((ev.clientY - r.top) / Math.max(1, r.height)) : 0
  };
}

function onAnnoMouseDown(ev) {
  const core = annoCore();
  if (!core) return;
  const overlay = $('#annoOverlay');
  const target = ev.target;

  // 点了已有框上的把手 → 缩放；点了框 → 移动；点在空白 → 画新框
  const handle = target.classList && target.classList.contains('anno-handle') ? target.dataset.handle : '';
  const boxEl = target.closest ? target.closest('.anno-box') : null;

  if (boxEl) {
    ev.preventDefault();
    const id = boxEl.dataset.id;
    const r = annoCurrentRegions().find((x) => x.id === id);
    if (!r) return;
    state.annotate.selectedId = id;
    const p = annoStagePoint(ev);
    if (handle) {
      annoDrag = { mode: 'resize', id: id, handle: handle, start: p, orig: { x: r.x, y: r.y, w: r.w, h: r.h } };
    } else {
      annoDrag = { mode: 'move', id: id, start: p, orig: { x: r.x, y: r.y, w: r.w, h: r.h } };
    }
    renderAnnoOverlay();
    return;
  }

  ev.preventDefault();
  const p = annoStagePoint(ev);
  annoDrag = { mode: 'draw', start: p, temp: { x: p.x, y: p.y, w: 0, h: 0 } };
  // 临时框
  const overlay2 = $('#annoOverlay');
  const tmp = el('div', 'anno-box temp');
  overlay2.appendChild(tmp);
  annoDrag.tempEl = tmp;
}

function onAnnoMouseMove(ev) {
  if (!annoDrag) return;
  const core = annoCore();
  const p = annoStagePoint(ev);

  if (annoDrag.mode === 'draw') {
    const s = annoDrag.start;
    let x = Math.min(s.x, p.x), y = Math.min(s.y, p.y);
    let w = Math.abs(p.x - s.x), h = Math.abs(p.y - s.y);
    annoDrag.temp = { x: x, y: y, w: w, h: h };
    if (annoDrag.tempEl) {
      annoDrag.tempEl.style.left = (x * 100) + '%';
      annoDrag.tempEl.style.top = (y * 100) + '%';
      annoDrag.tempEl.style.width = (w * 100) + '%';
      annoDrag.tempEl.style.height = (h * 100) + '%';
    }
    return;
  }

  const list = annoCurrentRegions();
  const idx = list.findIndex((x) => x.id === annoDrag.id);
  if (idx < 0) { annoDrag = null; return; }
  const o = annoDrag.orig;

  if (annoDrag.mode === 'move') {
    const dx = p.x - annoDrag.start.x;
    const dy = p.y - annoDrag.start.y;
    list[idx] = core.updateRegion(list[idx], {
      x: core.clamp01(o.x + dx),
      y: core.clamp01(o.y + dy)
    });
  } else if (annoDrag.mode === 'resize') {
    let x = o.x, y = o.y, w = o.w, h = o.h;
    const hnd = annoDrag.handle;
    if (hnd === 'se') { w = p.x - o.x; h = p.y - o.y; }
    else if (hnd === 'ne') { w = p.x - o.x; h = (o.y + o.h) - p.y; y = p.y; }
    else if (hnd === 'sw') { w = (o.x + o.w) - p.x; x = p.x; h = p.y - o.y; }
    else if (hnd === 'nw') { w = (o.x + o.w) - p.x; x = p.x; h = (o.y + o.h) - p.y; y = p.y; }
    list[idx] = core.updateRegion(list[idx], {
      x: core.clamp01(x), y: core.clamp01(y),
      w: core.clamp01(Math.abs(w)), h: core.clamp01(Math.abs(h))
    });
  }
  renderAnnoOverlay();
}

function onAnnoMouseUp() {
  if (!annoDrag) return;
  const core = annoCore();
  const d = annoDrag;
  annoDrag = null;

  if (d.mode === 'draw') {
    if (d.tempEl) d.tempEl.remove();
    const t = d.temp || { w: 0, h: 0 };
    if (t.w < core.MIN_SIZE || t.h < core.MIN_SIZE) { renderAnnoOverlay(); return; }
    if (!state.annotate.activeQid) {
      toast('请先在左侧点选题号，再画框', 'err');
      renderAnnoOverlay();
      return;
    }
    const qid = state.annotate.activeQid;
    if (qid === IDENTITY_QID) {
      // 一份卡只保留一个身份区：重新框选即替换，避免老师误以为有多块答案
      clearIdentityRegionsOf();
    }
    const list = annoCurrentRegions().slice();
    const region = core.createRegion({
      qid: qid,
      page: state.annotate.page,
      norm: { x: t.x, y: t.y, w: t.w, h: t.h }
    });
    list.push(region);
    core.assignParts(list);
    setAnnoRegions(list);
    state.annotate.selectedId = region.id;
    renderAnnotate();
    if (qid === IDENTITY_QID) toast('身份信息区已更新（不参与判分）', 'ok');
    return;
  }

  // 移动/缩放结束：过滤掉过小的框
  const list = annoCurrentRegions().filter((x) => x.w >= core.MIN_SIZE && x.h >= core.MIN_SIZE);
  core.assignParts(list);
  setAnnoRegions(list);
  renderAnnotate();
}

/** 删除选中的区域。 */
function annoDeleteSelected() {
  if (!state.annotate.selectedId) { toast('请先点选一个区域', 'err'); return; }
  setAnnoRegions(annoCurrentRegions().filter((x) => x.id !== state.annotate.selectedId));
  state.annotate.selectedId = null;
  renderAnnotate();
}

/** 整体平移当前页所有区域。 */
function annoShift(dir) {
  const core = annoCore();
  const step = 0.002;
  const d = { left: [-step, 0], right: [step, 0], up: [0, -step], down: [0, step] }[dir];
  if (!d) return;
  const list = core.transformRegions(annoCurrentRegions(), { dx: d[0], dy: d[1] });
  setAnnoRegions(list);
  renderAnnotate();
}

/** 整体缩放当前页所有区域（以页面中心为基准）。 */
function annoScale(dir) {
  const core = annoCore();
  const scale = dir > 0 ? 1.02 : (1 / 1.02);
  const list = core.transformRegions(annoCurrentRegions(), { scale: scale, anchorX: 0.5, anchorY: 0.5 });
  setAnnoRegions(list);
  renderAnnotate();
}

/* ------------------------- 模板操作 ------------------------- */

function annoSaveTemplate() {
  const core = annoCore();
  const g = annoGroup();
  if (!g) { toast('请先导入答题卡', 'err'); return; }
  const regions = annoAllRegionsOf(g);
  if (!regions.length) { toast('还没有圈定任何区域', 'err'); return; }
  const name = ($('#annoTplName') && $('#annoTplName').value.trim()) || ('模板 ' + (state.templates.length + 1));
  const tpl = core.makeTemplate({
    name: name,
    thumb: annoThumb(g),
    regions: regions.map((r) => ({ qid: r.qid, page: r.page, x: r.x, y: r.y, w: r.w, h: r.h }))
  });
  state.templates.push(tpl);
  state.annotate.templateId = tpl.id;
  saveTemplates();
  renderAnnotate();
  toast('已保存模板「' + tpl.name + '」（' + tpl.regions.length + ' 块）', 'ok');
}

/** 把模板套用到指定答题卡（可多份）。 */
function annoApplyTemplate(targetGroups) {
  const core = annoCore();
  const tpl = state.templates.find((t) => t.id === state.annotate.templateId);
  if (!tpl) { toast('请先选择一个模板', 'err'); return; }
  if (!targetGroups || !targetGroups.length) { toast('没有可套用的答题卡', 'err'); return; }
  targetGroups.forEach((g) => {
    if (!g) return;
    const byPage = {};
    core.regionsFromTemplate(tpl).forEach((r) => {
      const p = r.page || 1;
      if (!byPage[p]) byPage[p] = [];
      byPage[p].push(r);
    });
    state.annotate.byGroup[annoKeyOf(g)] = byPage;
  });
  saveAnnotations();
  renderAnnotate();
  toast('已把模板套用到 ' + targetGroups.length + ' 份答题卡', 'ok');
}

function annoExportTemplate() {
  const tpl = state.templates.find((t) => t.id === state.annotate.templateId);
  if (!tpl) { toast('请先选择一个模板', 'err'); return; }
  download(tpl.name + '.json', JSON.stringify(tpl, null, 2), 'application/json');
}

function annoImportTemplate(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const obj = JSON.parse(String(reader.result));
      const core = annoCore();
      const tpl = core.makeTemplate({
        id: obj.id,
        name: obj.name,
        createdAt: obj.createdAt,
        thumb: obj.thumb,
        regions: obj.regions || []
      });
      state.templates = state.templates.filter((t) => t.id !== tpl.id);
      state.templates.push(tpl);
      state.annotate.templateId = tpl.id;
      saveTemplates();
      renderAnnotate();
      toast('已导入模板「' + tpl.name + '」', 'ok');
    } catch (e) {
      toast('模板文件解析失败：' + e.message, 'err');
    }
  };
  reader.readAsText(file);
}

/* ------------------------- 区域裁剪与识别提交 ------------------------- */

/** 载入图片（支持 File 对象或 dataURL 字符串）。 */
function loadImageSource(src) {
  return new Promise((resolve, reject) => {
    if (!src) { reject(new Error('没有图片源')); return; }
    const isStr = typeof src === 'string';
    const url = isStr ? src : URL.createObjectURL(src);
    const img = new Image();
    img.onload = () => { if (!isStr) URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { if (!isStr) URL.revokeObjectURL(url); reject(new Error('图片无法解码')); };
    img.src = url;
  });
}

/* ------------------------- 原图缺失：常驻提示 ------------------------- */

/**
 * 找出所有「只有压缩预览图、没有原始文件」的答题卡。
 * 刷新页面后 File 对象无法恢复，就会出现这种情况；此时按区域识别无法高分辨率裁图。
 */
function missingSourceFiles() {
  return state.files.filter((f) => f && f.dataUrl && !f.sourceFile && !f._srcInfo);
}

/**
 * 在顶部栏、开始阅卷面板、答题卡列表、标注页四处同步提示原图缺失。
 * 任何一处都能第一时间看到，不用等到点「开始阅卷」才发现。
 */
function renderSourceWarnings() {
  const missing = missingSourceFiles();
  const n = missing.length;
  const names = missing.slice(0, 3).map((f) => f.name).join('、') + (n > 3 ? ' 等' : '');
  const msg = n
    ? `⚠ ${n} 张答题卡的原始图片已丢失（页面刷新导致），按区域识别无法高分辨率裁图：${names}。请清空列表并重新上传原图。`
    : '';

  [
    ['#sourceChip', null],
    ['#sourceNotice', msg],
    ['#sourceNoticeCards', msg],
    ['#sourceNoticeAnno', msg]
  ].forEach(([sel, text]) => {
    const elm = $(sel);
    if (!elm) return;
    if (sel === '#sourceChip') {
      elm.hidden = n === 0;
      const t = $('#sourceChipText');
      if (t) t.textContent = n ? n + ' 张原图缺失' : '';
      return;
    }
    elm.hidden = !text;
    if (text) elm.textContent = text;
  });

  // 操作行：只保留在标注页，便于一键重新上传；标注会在重传同名文件后自动找回
  const actionRow = $('#sourceActionRow');
  if (actionRow) actionRow.hidden = n === 0;
  const actionHint = $('#sourceActionHint');
  if (actionHint) actionHint.textContent = n ? '（标注已保存，重传同名文件会自动找回）' : '';

  // 顶部 chip 可点击：切到答题卡列表并高亮
  const chip = $('#sourceChip');
  if (chip && !chip._bound) {
    chip._bound = true;
    chip.style.cursor = 'pointer';
    chip.addEventListener('click', () => {
      const tab = document.querySelector('#tabs .tab[data-tab="cards"]');
      if (tab) tab.click();
      toast(missingSourceFiles().length + ' 张图片缺少原图，请清空列表重新上传', 'err');
    });
  }
}

/**
 * 取一张图片的「高分辨率裁剪画布」。
 * 必须用原始文件（sourceFile）—— 刷新页面后原始 File 丢失，只剩压缩整页图，
 * 此时区域小图的分辨率会断崖式下降（三栏卷每块可能只有 200px），字会读不出来。
 *
 * @returns {{canvas, degraded, width, height}|null} degraded=true 表示退化到压缩图
 */
async function cropSourceCanvas(file) {
  if (!file) return null;
  if (file._srcInfo) return file._srcInfo;
  if (!file.sourceFile) {
    // 原始文件已丢失（通常是刷新页面后）：明确提示，不用低清图冒充
    return { canvas: null, degraded: true, width: file.width || 0, height: file.height || 0, reason: '原始图片文件已丢失' };
  }
  let img;
  try { img = await loadImageSource(file.sourceFile); }
  catch (e) {
    return { canvas: null, degraded: true, width: file.width || 0, height: file.height || 0, reason: '原始图片无法解码：' + e.message };
  }
  const w0 = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) return null;
  // 限制画布尺寸，避免超大图吃满内存
  const MAX_SIDE = 4096;
  const MAX_PIXELS = 16 * 1000 * 1000;
  let scale = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  if (w0 * h0 * scale * scale > MAX_PIXELS) {
    scale = Math.sqrt(MAX_PIXELS / (w0 * h0));
  }
  const cw = Math.max(1, Math.round(w0 * scale));
  const ch = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, cw, ch);
  file._srcInfo = { canvas, degraded: false, width: cw, height: ch, reason: '' };
  return file._srcInfo;
}

/** 取一份答题卡应使用的区域标注：本卡自己的标注优先，否则套用当前模板。 */
function regionsForGroup(group) {
  const core = annoCore();
  if (!core) return [];
  const own = annoAllRegionsOf(group);
  if (own.length) return own;
  const tpl = state.templates.find((t) => t.id === state.annotate.templateId);
  if (!tpl) return [];
  return core.regionsFromTemplate(tpl).map((r) => ({
    id: r.id, qid: r.qid, page: r.page, x: r.x, y: r.y, w: r.w, h: r.h, note: '', part: r.part
  }));
}

/** 把一份答题卡的标注区域裁成图片（身份区单独裁，不做答案区域）。 */
async function cropGroupRegions(group) {
  const core = annoCore();
  const all = regionsForGroup(group);
  if (!all.length) return { crops: [], identity: '', count: 0, degraded: [] };

  const identityRegion = core && core.pickIdentityRegion
    ? core.pickIdentityRegion(all)
    : all.find((r) => String(r.qid) === IDENTITY_QID) || null;
  const regions = core && core.questionRegions
    ? core.questionRegions(all)
    : all.filter((r) => String(r.qid) !== IDENTITY_QID);
  if (!regions.length && !identityRegion) return { crops: [], identity: '', count: 0, degraded: [] };

  const maxDim = Math.max(400, Number(state.image.regionMaxDim) || 1600);
  const quality = Math.min(1, Math.max(0.5, Number(state.image.quality) || 0.85));
  const identityPage = identityRegion ? Math.max(1, Math.round(Number(identityRegion.page) || 1)) : 0;

  const byPage = new Map();
  regions.forEach((r) => {
    const p = Math.max(1, Math.round(Number(r.page) || 1));
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p).push(r);
  });

  const crops = [];
  const degraded = [];
  let identity = '';
  const pageSet = new Set(Array.from(byPage.keys()));
  if (identityPage) pageSet.add(identityPage);
  const pages = Array.from(pageSet).sort((a, b) => a - b);
  for (const page of pages) {
    const file = group.files[page - 1] || group.files[0];
    if (!file) continue;
    const srcInfo = await cropSourceCanvas(file);
    if (!srcInfo || !srcInfo.canvas) {
      degraded.push({ name: file.name, reason: (srcInfo && srcInfo.reason) || '无法读取原始图片' });
      continue;
    }
    // 老师手动圈定的身份区：只用来读年级/班级/姓名，不参与任何题目的答案归位
    if (identityRegion && page === identityPage && !identity) {
      const head = core.cropFromCanvas(srcInfo.canvas, identityRegion,
        { maxDim: 1600, quality: Math.max(quality, 0.9), pad: 4 });
      if (head && head.dataUrl) identity = head.dataUrl;
    }
    (byPage.get(page) || []).forEach((r) => {
      const out = core.cropFromCanvas(srcInfo.canvas, r, { maxDim: maxDim, quality: Math.max(quality, 0.9), pad: 8 });
      if (out && out.dataUrl) crops.push({ region: r, dataUrl: out.dataUrl });
    });
  }
  return { crops, identity: identity, count: regions.length, degraded: degraded };
}

/* ------------------------- 答题卡分组（跨页） ------------------------- */

/**
 * 把导入的图片按「续页」标记合并成一份份答题卡。
 * 规则：一张图片默认独立成卷；若某张被标记为「续页」，它会并入上一张，
 * 同一份答题卡的多个页面会一起送去做识别，跨页的同一道题按一道题处理。
 */
function buildGroups() {
  const groups = [];
  let cur = null;
  state.files.forEach((f) => {
    if (!f.dataUrl) return; // 解码失败的图片不参与阅卷
    if (!cur || !f.continuation) {
      cur = { id: f.id, name: f.name, files: [], pages: [], segments: [] };
      groups.push(cur);
    }
    cur.files.push(f);
    cur.pages.push(f.dataUrl);
    // 分栏片段：页序 → 栏序，形成一条"阅读顺序链"
    const cols = Array.isArray(f.columnImages) ? f.columnImages : [];
    cols.forEach((url, i) => {
      cur.segments.push({
        page: cur.pages.length,
        index: i + 1,
        count: cols.length,
        dataUrl: url
      });
    });
  });
  return groups;
}

/**
 * 决定这份答题卡用哪种识别模式。
 * · auto   ：本地检测到 ≥2 栏且置信度够 → 分栏识别；否则整页识别
 * · segment：强制分栏（检测不到则退回整页）
 * · page   ：整页识别
 * · region ：按人工圈定的答题区域识别（最稳）
 */
function effectiveColumnMode(group) {
  const mode = state.columnMode || 'auto';
  const segCount = group.segments.length;
  if (mode === 'page') return 'page';
  if (mode === 'region') return 'region';
  if (mode === 'segment') return segCount >= 2 ? 'segment' : 'page';
  // auto
  const multi = group.files.some((f) => (f.columnCount || 1) >= 2 && (f.columnConfidence || 0) >= 0.4);
  return (multi && segCount >= 2) ? 'segment' : 'page';
}

/** 已完成阅卷的答题卡（按份计，不按图片计）。 */
function doneGroups() {
  return buildGroups().filter((g) => g.files.some((f) =>
    (f.status === 'done' && f.result) || f.omrResult));
}

/** 取某一份答题卡中带有识别/评分结果的那个文件。 */
function groupResultFile(group) {
  if (!group) return null;
  return group.files.find((x) => x.result) || null;
}

/** 取某一份答题卡的识别/评分结果。 */
function groupResult(group) {
  const f = groupResultFile(group);
  return f ? f.result : null;
}

/** 取某一份答题卡的机读卡（客观题）结果。 */
function groupOmrResult(group) {
  if (!group) return null;
  const f = group.files.find((x) => x.omrResult);
  return f ? f.omrResult : null;
}

/**
 * 合并某份答题卡的主观题与客观题结果，供评分表统一展示。
 * 两份结果独立存储、各自计分；这里只做视图层拼接，不修改原始数据。
 * 每题带 _category（objective / subjective），用于分科汇总与筛选。
 */
function combinedResults(group) {
  if (!group) return [];
  const subj = mergedResults(groupResult(group), group.id).map((r) =>
    Object.assign({}, r, { _category: r.category === 'objective' ? 'objective' : 'subjective' }));
  const obj = mergedResults(groupOmrResult(group), group.id).map((r) =>
    Object.assign({}, r, { _category: 'objective' }));
  return obj.concat(subj);
}

/** 分科计分汇总：客观题、主观题、整卷三套分数。 */
function scoreSummary(results) {
  const sum = (list, key) => list.reduce((s, r) => s + (Number(r[key]) || 0), 0);
  const obj = results.filter((r) => r._category === 'objective');
  const subj = results.filter((r) => r._category === 'subjective');
  return {
    objective: { score: sum(obj, 'score'), full: sum(obj, 'points'), count: obj.length },
    subjective: { score: sum(subj, 'score'), full: sum(subj, 'points'), count: subj.length },
    total: { score: sum(results, 'score'), full: sum(results, 'points'), count: results.length }
  };
}

/** 某张图片在其所属答题卡中的页码（第几页 / 共几页）。 */
function pageInfoOf(file) {
  const groups = buildGroups();
  for (const g of groups) {
    const idx = g.files.indexOf(file);
    if (idx >= 0) return { index: idx + 1, total: g.files.length, group: g };
  }
  return { index: 1, total: 1, group: null };
}

/* ------------------------- 列表与预览 ------------------------- */

/**
 * 切换当前选中的答题卡（唯一依据 state.activeFileId），并同步所有视图。
 * 列表高亮、预览图、识别结果、评分结果始终指向同一份答题卡。
 */
function setActiveFile(id) {
  if (!id) return;
  const changed = state.activeFileId !== id;
  state.activeFileId = id;
  if (changed) { state.zoom = 1; state.rotation = 0; state.editingQid = null; }
  renderSheetList();
  renderPreview();
  renderOcr();
  renderScores();
}

function renderSheetList() {
  const box = $('#sheetList');
  box.innerHTML = '';
  $('#fileCounter').textContent = state.files.length + ' 张';
  const groups = buildGroups();
  const sheetCount = groups.length;
  const segCount = groups.filter((g) => effectiveColumnMode(g) === 'segment').length;
  const regCount = groups.filter((g) => effectiveColumnMode(g) === 'region').length;
  $('#cardsHint').textContent = state.files.length
    ? `共 ${state.files.length} 张图片 · ${sheetCount} 份答题卡` +
      (segCount ? ` · ${segCount} 份按栏识别` : '') +
      (regCount ? ` · ${regCount} 份按区域识别` : '')
    : '尚未导入图片';
  if (!state.files.length) {
    box.appendChild(el('div', 'empty', '上传答题卡后将在这里显示列表'));
    return;
  }
  state.files.forEach((f, idx) => {
    const info = pageInfoOf(f);
    const item = el('div', 'sheet-item' + (f.id === state.activeFileId ? ' active' : ''));
    if (f.thumb) {
      const im = el('img', 'sheet-thumb');
      im.src = f.thumb; im.alt = f.name;
      item.appendChild(im);
    }
    const meta = el('div', 'sheet-meta');
    const shownName = displayNameOfFile(f);
    meta.appendChild(el('div', 'sheet-name', shownName));
    const sub = el('div', 'sheet-sub');
    if (shownName && shownName !== f.name) {
      sub.appendChild(el('span', 'muted', '原文件：' + f.name));
    }
    const badge = el('span', 'badge ' + (f.status === 'done' ? 'done' : f.status === 'error' ? 'error' : 'pending'),
      f.status === 'done' ? '已阅' : f.status === 'error' ? '失败' : '待阅');
    sub.appendChild(badge);
    if (info.total > 1) {
      sub.appendChild(el('span', 'badge page', `第 ${info.index} 页 / 共 ${info.total} 页`));
    }
    if (f.continuation) {
      sub.appendChild(el('span', 'badge cont', '续页'));
    }
    if (f.dataUrl && !f.sourceFile && !f._srcInfo) {
      sub.appendChild(el('span', 'badge missing-src', '原图缺失'));
    }
    // 栏数徽标：让老师一眼看出本地检测到了几栏、用哪种模式识别
    const cols = f.columnCount || 1;
    if (cols >= 2) {
      sub.appendChild(el('span', 'badge page', cols + ' 栏'));
    }
    if (f.status === 'done' && f.result) {
      sub.appendChild(el('span', null, `${f.result.total}/${f.result.fullScore} 分`));
      if (f.result.counts && f.result.counts.review) {
        sub.appendChild(el('span', 'badge review', f.result.counts.review + ' 待复核'));
      }
    } else {
      sub.appendChild(el('span', null, fmtSize(f.size)));
    }
    meta.appendChild(sub);

    // 跨页设置：把本页并入上一张（同一份答题卡的续页）
    if (idx > 0) {
      const tools = el('div', 'sheet-tools');
      const btn = el('button', 'link-btn sheet-link', f.continuation ? '独立成卷' : '并入上一张');
      btn.title = f.continuation
        ? '把这张图片作为一份新的答题卡单独阅卷'
        : '把这张图片当作上一张答题卡的下一页（跨页的同一道题会按一道题处理）';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        f.continuation = !f.continuation;
        f.result = null;
        f.status = 'pending';
        f.logs = [];
        renderSheetList();
        toast(f.continuation ? '已设为上一张的续页' : '已改为独立成卷');
      });
      tools.appendChild(btn);
      meta.appendChild(tools);
    }

    item.appendChild(meta);
    item.addEventListener('click', () => setActiveFile(f.id));
    box.appendChild(item);
  });
  renderSourceWarnings();
}

function activeFile() {
  return state.files.find((f) => f.id === state.activeFileId) || null;
}

/* ------------------------- 识别题号 → 生成题目条目 ------------------------- */

const QID_REGION_LIMIT = 12;

const qidDetectState = {
  file: null,
  regions: [],      // [{id, rect, baseHint, status, thumbStyle}]
  rect: null,       // 当前正在拖出的临时框（兼容旧逻辑）
  start: null,
  dragging: false,
  busy: false
};

function qidSetNotice(msg, kind) {
  const box = $('#qidDetectNotice');
  if (!box) return;
  box.hidden = !msg;
  box.className = 'notice' + (kind ? ' ' + kind : '');
  box.textContent = msg || '';
}

function makeQidRegionId() {
  return 'qr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
}

/** 用预览图做区域缩略图；正式识别仍用高清原图裁剪。 */
function qidThumbStyle(rect) {
  const f = qidDetectState.file;
  if (!f || !f.dataUrl || !rect) return '';
  const bw = 100 / Math.max(0.0001, rect.w);
  const bh = 100 / Math.max(0.0001, rect.h);
  const px = (rect.x / Math.max(0.0001, 1 - rect.w)) * 100;
  const py = (rect.y / Math.max(0.0001, 1 - rect.h)) * 100;
  return 'background-image:url("' + String(f.dataUrl).replace(/"/g, '') + '");'
    + 'background-size:' + bw + '% ' + bh + '%;'
    + 'background-position:' + px + '% ' + py + '%;';
}

function renderQidRegionMarkers() {
  const host = $('#qidRegionMarkers');
  const ov = $('#qidCropOverlay');
  if (!host || !ov) return;
  host.innerHTML = '';
  const regions = qidDetectState.regions || [];
  if (!regions.length && !qidDetectState.rect) { ov.hidden = true; return; }
  ov.hidden = false;
  regions.forEach((r, i) => {
    const m = el('div', 'qid-region-marker');
    m.style.left = (r.rect.x * 100) + '%';
    m.style.top = (r.rect.y * 100) + '%';
    m.style.width = (r.rect.w * 100) + '%';
    m.style.height = (r.rect.h * 100) + '%';
    m.appendChild(el('span', null, String(i + 1)));
    host.appendChild(m);
  });
}

function renderQidRegionList() {
  const box = $('#qidRegionList');
  const count = $('#qidRegionCount');
  if (!box) return;
  box.innerHTML = '';
  const regions = qidDetectState.regions || [];
  if (count) count.textContent = regions.length
    ? '已框选 ' + regions.length + ' 个区域（按序号识别）'
    : '尚未框选区域';
  regions.forEach((r, i) => {
    const row = el('div', 'qid-region-row');
    row.dataset.regionId = r.id;

    const thumb = el('div', 'qid-region-thumb');
    thumb.style.cssText = qidThumbStyle(r.rect);
    thumb.title = '区域 ' + (i + 1) + ' 缩略图';
    row.appendChild(thumb);

    const base = document.createElement('input');
    base.type = 'text';
    base.value = r.baseHint || '';
    base.placeholder = '大题号（可选）';
    base.title = '框里只有（1）（2）时填这里，如 16';
    base.addEventListener('change', () => { r.baseHint = base.value.trim(); });

    const statText = r.status === 'done' ? '已识别 ' + r.count + ' 个'
      : r.status === 'running' ? '识别中'
        : r.status === 'error' ? '失败' : '待识别';
    const stat = el('span', 'qid-region-status', statText);

    const up = el('button', null, '↑');
    up.title = '上移';
    up.disabled = i === 0 || qidDetectState.busy;
    up.addEventListener('click', () => {
      [regions[i - 1], regions[i]] = [regions[i], regions[i - 1]];
      renderQidRegionList(); renderQidRegionMarkers();
    });

    const down = el('button', null, '↓');
    down.title = '下移';
    down.disabled = i === regions.length - 1 || qidDetectState.busy;
    down.addEventListener('click', () => {
      [regions[i + 1], regions[i]] = [regions[i], regions[i + 1]];
      renderQidRegionList(); renderQidRegionMarkers();
    });

    const del = el('button', null, '×');
    del.title = '删除该区域';
    del.disabled = qidDetectState.busy;
    del.addEventListener('click', () => {
      qidDetectState.regions.splice(i, 1);
      renderQidRegionList(); renderQidRegionMarkers();
    });

    row.append(base, stat, up, down, del);
    box.appendChild(row);
  });
  renderQidRegionMarkers();
}

function openQidDetectModal() {
  const f = activeFile();
  if (!f) { toast('请先导入并选择一张答题卡', 'err'); return; }
  if (!f.dataUrl) { toast('这张答题卡未能解码，无法框选题号', 'err'); return; }
  qidDetectState.file = f;
  qidDetectState.regions = [];
  qidDetectState.rect = null;
  qidDetectState.start = null;
  qidDetectState.dragging = false;
  qidDetectState.busy = false;
  $('#qidCropImg').src = f.dataUrl;
  $('#qidCropOverlay').hidden = true;
  $('#qidDetectResults').innerHTML = '<div class="empty">先框选题号区域并点「识别全部区域」</div>';
  renderQidRegionList();
  qidSetNotice('当前底图：' + f.name + '。可连续拖出多个题号区域，系统会按框选顺序识别。', '');
  $('#qidDetectModal').hidden = false;
}

function closeQidDetectModal() {
  $('#qidDetectModal').hidden = true;
  qidDetectState.dragging = false;
  qidDetectState.start = null;
}

function qidPointerPos(e) {
  const img = $('#qidCropImg');
  const r = img.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const clamp = (v) => Math.max(0, Math.min(1, v));
  return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
}

function renderQidCropRect() {
  const ov = $('#qidCropOverlay');
  const box = $('#qidCropRect');
  const rect = qidDetectState.rect;
  if (!ov || !box) return;
  ov.hidden = !(rect || (qidDetectState.regions && qidDetectState.regions.length));
  box.hidden = !rect;
  if (rect) {
    box.style.left = (rect.x * 100) + '%';
    box.style.top = (rect.y * 100) + '%';
    box.style.width = (rect.w * 100) + '%';
    box.style.height = (rect.h * 100) + '%';
  }
  renderQidRegionMarkers();
}

function qidStartCrop(e) {
  if (qidDetectState.busy || !$('#qidCropImg').src) return;
  if (e.button !== undefined && e.button !== 0) return;
  const p = qidPointerPos(e);
  if (!p) return;
  e.preventDefault();
  qidDetectState.dragging = true;
  qidDetectState.start = p;
  qidDetectState.rect = { x: p.x, y: p.y, w: 0, h: 0 };
  renderQidCropRect();
}

function qidMoveCrop(e) {
  if (!qidDetectState.dragging || !qidDetectState.start) return;
  const p = qidPointerPos(e);
  if (!p) return;
  const s = qidDetectState.start;
  qidDetectState.rect = {
    x: Math.min(s.x, p.x),
    y: Math.min(s.y, p.y),
    w: Math.abs(p.x - s.x),
    h: Math.abs(p.y - s.y)
  };
  renderQidCropRect();
}

function qidEndCrop() {
  if (!qidDetectState.dragging) return;
  qidDetectState.dragging = false;
  qidDetectState.start = null;
  const rect = qidDetectState.rect;
  qidDetectState.rect = null;
  if (!rect || rect.w < 0.01 || rect.h < 0.01) {
    renderQidCropRect();
    qidSetNotice('框选区域太小，请重新拖出一个稍大的矩形。', 'warn');
    return;
  }
  if (qidDetectState.regions.length >= QID_REGION_LIMIT) {
    renderQidCropRect();
    qidSetNotice('最多框选 ' + QID_REGION_LIMIT + ' 个区域；请先删除不需要的区域再继续。', 'warn');
    return;
  }
  qidDetectState.regions.push({
    id: makeQidRegionId(),
    rect,
    baseHint: '',
    status: 'pending',
    count: 0
  });
  renderQidRegionList();
  renderQidCropRect();
  qidSetNotice('已添加第 ' + qidDetectState.regions.length + ' 个区域（宽 ' + Math.round(rect.w * 100) + '%、高 ' + Math.round(rect.h * 100) + '%）。可继续框选，或点「识别全部区域」。', 'ok');
}

/** 用原始图片高分辨率裁剪框选区域；原图丢失时明确拒绝，不用低清预览图冒充。 */
async function cropQidDataUrl(file, rect) {
  if (!file || !rect) throw new Error('请先框选题号区域');
  const src = await cropSourceCanvas(file);
  if (!src || src.degraded || !src.canvas) {
    throw new Error((src && src.reason ? src.reason : '原图不可用') + '，请清空列表并重新上传原图后再识别题号');
  }
  const sx = Math.max(0, Math.floor(rect.x * src.width));
  const sy = Math.max(0, Math.floor(rect.y * src.height));
  const sw = Math.min(src.width - sx, Math.ceil(rect.w * src.width));
  const sh = Math.min(src.height - sy, Math.ceil(rect.h * src.height));
  if (sw < 16 || sh < 16) throw new Error('框选区域在高清原图上太小，请重新框选');
  const scale = Math.min(1, 2400 / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src.canvas, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.92);
}

/** 把 base/sub 格式化为界面题号；小问统一用全角括号展示。 */
function formatQidDisplay(base, sub) {
  const b = String(base || '').trim();
  if (!b) return '';
  return sub ? b + '（' + String(sub) + '）' : b;
}

/** 判断是否为「（1）」「②」这类缺少大题号的裸小问。 */
function isBareSubQid(raw) {
  const s = String(raw || '').trim();
  return /^[（(]\s*\d+\s*[)）]$/.test(s) || /^[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]$/.test(s);
}

function addQidDetectRow(raw, status, opts = {}) {
  const box = $('#qidDetectResults');
  if (!box) return null;
  if (box.querySelector('.empty')) box.innerHTML = '';
  const row = el('div', 'qid-detect-row');

  const chk = document.createElement('input');
  chk.type = 'checkbox';
  chk.checked = opts.checked !== false;
  if (opts.disabled) chk.disabled = true;

  const source = el('span', 'qid-detect-tag', opts.source ? ('区' + opts.source) : '手动');
  source.title = opts.source ? ('来自第 ' + opts.source + ' 个识别区域') : '手动补录';

  const inp = document.createElement('input');
  inp.type = 'text';
  inp.className = 'qid-detect-input';
  inp.value = raw || '';
  inp.placeholder = '题号，如 16（2）';

  const group = el('span', 'qid-detect-tag', opts.group || '');
  const scoreTag = el('span', 'qid-detect-tag',
    opts.score !== null && opts.score !== undefined ? ('识别 ' + opts.score + ' 分') : '未识别分');
  scoreTag.title = '模型只在明确写出时才给出分值；最终以右侧输入框为准';

  const score = document.createElement('input');
  score.type = 'number';
  score.step = '0.5';
  score.min = '0';
  score.className = 'qid-score-input';
  score.value = opts.points === undefined || opts.points === null ? 2 : opts.points;
  score.title = '最终写入题目的满分';

  const tag = el('span', 'qid-detect-tag', status || '待填写');
  const del = el('button', 'qid-detect-del', '×');
  del.title = '移除这一行';

  const refresh = () => {
    const key = normalizeQid(inp.value);
    if (!key) tag.textContent = '待填写';
    else if (status && (status.indexOf('已存在') >= 0 || status.indexOf('母题') >= 0)) tag.textContent = status;
    else tag.textContent = '新题号';
    group.textContent = key && parseQid(inp.value).base ? '归 ' + parseQid(inp.value).base : '';
  };
  inp.addEventListener('input', refresh);
  del.addEventListener('click', () => row.remove());
  row.append(chk, source, inp, group, scoreTag, score, tag, del);
  box.appendChild(row);
  refresh();
  return row;
}

function renderQidDetectResults(list, note) {
  const box = $('#qidDetectResults');
  box.innerHTML = '';
  if (note) {
    const warn = note.indexOf('演示') >= 0 || note.indexOf('未识别') >= 0 || note.indexOf('失败') >= 0;
    qidSetNotice(note, warn ? 'warn' : 'ok');
  }
  const rows = Array.isArray(list) ? list : [];
  if (!rows.length) {
    addQidDetectRow('', '待手动补录');
    return;
  }
  rows.forEach((item) => {
    const raw = typeof item === 'string' ? item : String((item && (item.raw || item.qid || item.text)) || '').trim();
    const exists = state.grading.questions.some((q) => normalizeQid(q.id) === normalizeQid(raw));
    const isParent = !!(item && item.isParent);
    const status = exists ? '已存在，跳过' : isParent ? '母题分组，不生成' : '新题号';
    addQidDetectRow(raw, status, {
      source: item && item.source,
      group: item && item.base ? ('归 ' + item.base) : '',
      score: item ? item.score : null,
      points: item && item.score !== null && item.score !== undefined ? item.score : 2,
      checked: !exists && !isParent,
      disabled: exists || isParent
    });
  });
}

/** 按区域顺序串行识别；每个区域的结果做完代码侧归类后再汇总，最终分值留给用户在确认列决定。 */
async function runQidDetect() {
  if (qidDetectState.busy) return;
  const f = qidDetectState.file;
  if (!f) { qidSetNotice('底图已失效，请重新打开识别题号', 'err'); return; }

  // 兼容旧的单个 rect 状态；新流程全部走 regions
  const regions = (qidDetectState.regions && qidDetectState.regions.length)
    ? qidDetectState.regions
    : (qidDetectState.rect ? [{ id: 'legacy', rect: qidDetectState.rect, baseHint: '', status: 'pending', count: 0 }] : []);
  if (!regions.length) { qidSetNotice('请先在图片上框选至少一个题号区域', 'warn'); return; }

  const btn = $('#btnQidDetectRun');
  qidDetectState.busy = true;
  btn.disabled = true;
  const oldText = btn.textContent;
  btn.textContent = '识别中…';
  qidSetNotice('正在按顺序识别第 1 / ' + regions.length + ' 个区域…', '');
  const entries = [];
  const seen = new Set();
  const errors = [];

  try {
    for (let i = 0; i < regions.length; i++) {
      const region = regions[i];
      region.status = 'running';
      region.count = 0;
      renderQidRegionList();
      try {
        const imageDataUrl = await cropQidDataUrl(f, region.rect);
        const res = await fetch('/api/qid-detect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel: state.channel, imageDataUrl })
        });
        const data = await res.json();
        if (!data.ok) throw new Error((data.code ? '[' + data.code + '] ' : '') + (data.message || '题号识别失败'));
        (Array.isArray(data.qids) ? data.qids : []).forEach((item) => {
          const raw0 = typeof item === 'string' ? item : String((item && (item.raw || item.qid || item.text)) || '').trim();
          if (!raw0) return;
          const rawForParse = isBareSubQid(raw0) && String(region.baseHint || '').trim()
            ? String(region.baseHint).trim() + raw0
            : raw0;
          const p = parseQid(rawForParse);
          if (!/^\d+$/.test(String(p.base || ''))) return;
          const display = formatQidDisplay(p.base, p.sub);
          const key = normalizeQid(display);
          if (!key || seen.has(key)) return;
          seen.add(key);
          entries.push({
            raw: display,
            source: i + 1,
            base: p.base,
            sub: p.sub,
            score: item && typeof item === 'object' ? item.score : null
          });
          region.count++;
        });
        region.status = 'done';
      } catch (e) {
        region.status = 'error';
        errors.push('区域 ' + (i + 1) + '：' + (e && e.message ? e.message : '识别失败'));
      }
      renderQidRegionList();
      qidSetNotice('正在按顺序识别第 ' + Math.min(i + 2, regions.length) + ' / ' + regions.length + ' 个区域…', '');
    }

    // 同一大题里只要有小问，裸母题行只作为分组提示，不单独生成题目
    const basesWithSub = new Set(entries.filter((x) => x.sub).map((x) => x.base));
    entries.forEach((x) => { if (!x.sub && basesWithSub.has(x.base)) x.isParent = true; });

    const notes = ['已按顺序识别 ' + regions.length + ' 个区域，得到 ' + entries.length + ' 个题号。'];
    if (entries.length) notes.push('分值只是模型参考，请在确认列修改；最终以你填写的分值为准。');
    if (errors.length) notes.push('失败：' + errors.join('；'));
    if (state.channel.channel !== 'custom') notes.push('演示通道不发起外部请求，请手动补录。');
    renderQidDetectResults(entries, notes.join(' '));
  } finally {
    qidDetectState.busy = false;
    btn.disabled = false;
    btn.textContent = oldText;
    renderQidRegionList();
  }
}

function applyDetectedQids() {
  const rows = $$('#qidDetectResults .qid-detect-row');
  const seen = new Set();
  const added = [];
  const skipped = [];
  rows.forEach((row) => {
    const chk = row.querySelector('input[type="checkbox"]');
    const inp = row.querySelector('.qid-detect-input');
    if (!chk || !inp || !chk.checked || chk.disabled) return;
    const raw = inp.value.trim();
    if (!raw) return;
    const key = normalizeQid(raw);
    if (!key) { skipped.push(raw + '（无法识别为题号）'); return; }
    if (seen.has(key)) { skipped.push(raw + '（重复）'); return; }
    seen.add(key);
    if (state.grading.questions.some((q) => normalizeQid(q.id) === key)) {
      skipped.push(raw + '（已存在）');
      return;
    }
    const scoreEl = row.querySelector('.qid-score-input');
    const parsedPoints = scoreEl ? Number(scoreEl.value) : Number.NaN;
    const points = Number.isFinite(parsedPoints) && parsedPoints >= 0 ? parsedPoints : 2;
    state.grading.questions.push({
      id: raw,
      label: '',
      type: 'ai',
      points,
      standard: '',
      rubric: { text: '' }
    });
    added.push(raw + '（' + points + '分）');
  });
  if (!added.length) {
    toast('没有可新增的题号' + (skipped.length ? '：' + skipped.join('、') : ''), 'err');
    return;
  }
  renderRules();
  saveSettings();
  closeQidDetectModal();
  switchModule('grading');
  const panel = document.querySelector('[data-panel="rules"]');
  if (panel) {
    panel.classList.remove('collapsed');
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  toast('已新增 ' + added.length + ' 道题：' + added.join('、') + (skipped.length ? '；跳过 ' + skipped.length + ' 项' : ''), 'ok');
}

function renderPreview() {
  const wrap = $('#previewWrap');
  wrap.innerHTML = '';
  const f = activeFile();
  if (!f) {
    wrap.appendChild(el('div', 'empty', '选择左侧答题卡查看大图'));
    return;
  }
  if (!f.dataUrl) {
    wrap.appendChild(el('div', 'empty', '该图片未能解码'));
    return;
  }
  const img = document.createElement('img');
  img.src = f.dataUrl;
  img.alt = f.name;
  // 自适应容器：按可用空间等比缩放，再叠加用户缩放倍数
  const availW = Math.max(120, (wrap.clientWidth || 640) - 24);
  const availH = Math.max(160, (wrap.clientHeight || 420) - 24);
  const nw = f.width || img.naturalWidth || 1000;
  const nh = f.height || img.naturalHeight || 1400;
  const fit = Math.min(1, availW / nw, availH / nh);
  img.style.width = Math.max(1, Math.round(nw * fit * state.zoom)) + 'px';
  img.style.height = Math.max(1, Math.round(nh * fit * state.zoom)) + 'px';
  img.style.transform = `rotate(${state.rotation}deg)`;
  wrap.appendChild(img);
  $('#zoomLabel').textContent = Math.round(state.zoom * 100) + '%';
}

function renderOcr() {
  const box = $('#ocrBox');
  const list = $('#ocrList');
  const raw = $('#rawBox');
  const f = activeFile();
  if (!f || !f.result) { box.hidden = true; return; }
  box.hidden = false;
  list.innerHTML = '';

  // 识别模式与分栏统计：一眼看出这张卡是怎么识别的、哪几栏出了问题
  const res0 = f.result;

  // 整卷失败时，把模型返回的诊断线索直接显示出来（finish_reason / 拒绝原因 / 返回体摘要）
  if (res0 && res0.status === 'error' && res0.error) {
    const diag = el('div', 'ocr-error-diag');
    diag.appendChild(el('div', 'ocr-error-title', '✗ ' + (res0.error.message || '阅卷失败')));
    const d = res0.error.details || {};
    if (d.finishReason) {
      diag.appendChild(el('div', 'ocr-error-line', '中断原因（finish_reason）：' + d.finishReason));
    }
    if (d.refusal) {
      diag.appendChild(el('div', 'ocr-error-line', '模型拒绝：' + String(d.refusal).slice(0, 200)));
    }
    if (d.messageKeys) {
      diag.appendChild(el('div', 'ocr-error-line', '返回字段：' + d.messageKeys +
        '（若无 content 但有 reasoning_content，说明模型把答案放在思考字段，本工具已自动兼容）'));
    }
    if (d.openBraces !== undefined) {
      let braceHint = '';
      if (d.looksTruncated) braceHint = '（疑似输出被截断，请调大「最大 Token」）';
      else if (d.noJsonObject) {
        braceHint = '（未发现 JSON 对象，模型可能返回了纯文本/说明文字；请查看下方原始返回，并确认模型支持图片输入与 JSON 输出）';
        if (d.reasoningLike) braceHint += '；看起来模型把思考过程写进了返回内容，建议关闭“思考/推理”模式或换用能稳定输出 JSON 的模型';
      }
      diag.appendChild(el('div', 'ocr-error-line',
        `JSON 括号配对：${d.openBraces} 个 { / ${d.closeBraces} 个 }` + braceHint));
    }
    if (d.preview) {
      diag.appendChild(el('div', 'ocr-error-line', '模型原始返回（前 1200 字）：'));
      const pre = el('pre', 'ocr-error-body', String(d.preview));
      diag.appendChild(pre);
    } else if (d.body) {
      const pre = el('pre', 'ocr-error-body', String(d.body).slice(0, 600));
      diag.appendChild(pre);
    }
    list.appendChild(diag);
  }

  if (res0 && (res0.columnMode === 'segment' || res0.columnMode === 'region' || res0.columnResults)) {
    const meta = el('div', 'ocr-mode');
    const isSeg = res0.columnMode === 'segment';
    const isReg = res0.columnMode === 'region';
    meta.appendChild(el('span', 'badge ' + (isSeg || isReg ? 'ok' : 'muted'),
      isReg ? '按标注区域识别' : (isSeg ? '按栏识别' : '整页识别')));
    if (isReg) {
      meta.appendChild(el('span', 'muted', `共 ${res0.columnCount || 0} 块人工圈定的区域，逐块抄录后按标注归位`));
      const regs = Array.isArray(res0.regionResults) ? res0.regionResults : [];
      if (regs.length) {
        const regLine = el('div', 'ocr-segs');
        regs.forEach((r) => {
          const empty = r.answerLen === 0;
          const chip = el('span', 'ocr-seg' + (empty ? ' bad' : ''),
            `${r.qid}·${r.part}/${r.partCount}${empty ? ' 空' : ''}`);
          regLine.appendChild(chip);
        });
        meta.appendChild(regLine);
      }
      if (Array.isArray(res0.regionErrors) && res0.regionErrors.length) {
        meta.appendChild(el('div', 'ocr-note', '⚠ 有 ' + res0.regionErrors.length + ' 批区域识别失败，这些区域的内容未能读到'));
      }
      list.appendChild(meta);
    } else {
      if (isSeg) meta.appendChild(el('span', 'muted', '共 ' + (res0.columnCount || 0) + ' 栏，逐栏抄录后按顺序合并'));
      const segs = Array.isArray(res0.columnResults) ? res0.columnResults : [];
      if (segs.length) {
        const segLine = el('div', 'ocr-segs');
        segs.forEach((s) => {
          const bad = s.error || s.itemCount === 0;
          const chip = el('span', 'ocr-seg' + (bad ? ' bad' : ''),
            `${s.page}页${s.index}栏 ${s.error ? '失败' : s.itemCount + ' 题'}${s.hasHead ? '·含承接' : ''}`);
          segLine.appendChild(chip);
        });
        meta.appendChild(segLine);
      }
      if (Array.isArray(res0.segmentErrors) && res0.segmentErrors.length) {
        meta.appendChild(el('div', 'ocr-note', '⚠ 有 ' + res0.segmentErrors.length + ' 栏识别失败，这些栏的内容未能读到：' +
          res0.segmentErrors.map((e) => e.segment).join('、')));
      }
      list.appendChild(meta);
    }
  }

  const res = f.result.results || [];
  if (!res.length) {
    list.appendChild(el('div', 'muted', '该答题卡没有识别到题目结果'));
  }
  res.forEach((r) => {
    const item = el('div', 'ocr-item');
    const top = el('div', 'ocr-top');
    top.appendChild(el('span', 'ocr-qid', r.qid));
    const pages = Array.isArray(r.pages) ? r.pages : [];
    if (pages.length > 1) {
      top.appendChild(el('span', 'badge page', `第 ${pages.join('、')} 页`));
    }
    if (r.merged || (r.fragments && r.fragments > 1)) {
      const n = r.fragments && r.fragments > 1 ? r.fragments : 2;
      top.appendChild(el('span', 'badge cont', `跨页/跨栏合并 ${n} 段`));
    }
    if (r.qidMode && r.qidMode !== 'exact') {
      top.appendChild(el('span', 'badge review', QID_MODE_TEXT[r.qidMode] || r.qidMode));
    }
    if (r.sourceQids && r.sourceQids.length > 1) {
      top.appendChild(el('span', 'muted ocr-src', '模型原始题号：' + r.sourceQids.join('、')));
    }
    item.appendChild(top);
    const ans = el('div', 'ocr-ans' + (String(r.studentAnswer || '').trim() ? '' : ' empty-ans'));
    ans.textContent = String(r.studentAnswer || '').trim() || '（未识别到作答）';
    item.appendChild(ans);
    item.appendChild(el('div', 'ocr-conf', r.confidence === null || r.confidence === undefined ? '—' : Number(r.confidence).toFixed(2)));
    if (r.reviewReasons && r.reviewReasons.length) {
      item.appendChild(el('div', 'ocr-note', '⚠ ' + r.reviewReasons.join('；')));
    }
    list.appendChild(item);
  });

  // 未归属内容：模型读到了但没能对上任何题号的作答，绝不静默丢弃
  const un = Array.isArray(f.result.unassigned) ? f.result.unassigned : [];
  if (un.length) {
    const box2 = el('div', 'ocr-unassigned');
    box2.appendChild(el('div', 'ocr-unassigned-head', `⚠ 有 ${un.length} 段作答没能归到任何题目，请人工核对（内容已保留）`));
    un.forEach((u) => {
      const row = el('div', 'ocr-unassigned-item');
      row.appendChild(el('span', 'ocr-qid', u.qid || '?'));
      row.appendChild(el('span', 'muted', String(u.answer || '').slice(0, 200) || '（空）'));
      box2.appendChild(row);
    });
    list.appendChild(box2);
  }
  raw.hidden = !state.showRaw;
  raw.textContent = f.result.raw || '（无原始返回）';
  // 识别结果区显隐会影响预览区可用尺寸，重新自适应
  renderPreview();
}

/* ------------------------- 评分结果与人工校正 ------------------------- */

function correctionsFor(fileId) {
  if (!state.corrections[fileId]) state.corrections[fileId] = {};
  return state.corrections[fileId];
}

/**
 * 合并人工校正后的结果。
 * @param {Object} file 含识别/评分结果的文件（也兼容直接传入结果对象）
 * @param {String} groupId 所属答题卡（一份答题卡多页时共用一份人工校正）
 */
function mergedResults(fileOrResult, groupId) {
  const res = (fileOrResult && fileOrResult.result) ? fileOrResult.result : fileOrResult;
  if (!res || !Array.isArray(res.results)) return [];
  const key = groupId || (fileOrResult && fileOrResult.id) || '';
  const corr = state.corrections[key] || {};
  return res.results.map((r) => {
    // 主观题与客观题 qid 可能相同（如都有"1"），客观题校正单独命名空间，避免串改。
    const isObj = res.category === 'objective' || res.source === 'omr';
    const corrKey = isObj ? ('obj:' + r.qid) : r.qid;
    const c = corr[corrKey];
    if (!c) return Object.assign({}, r, { edited: false });
    const out = Object.assign({}, r, {
      edited: true,
      studentAnswer: c.answer !== undefined ? c.answer : r.studentAnswer,
      score: c.score !== undefined && c.score !== null ? Number(c.score) : r.score,
      status: c.status || r.status,
      reason: c.note || r.reason,
      reviewReasons: c.note ? [c.note] : r.reviewReasons
    });
    return out;
  });
}

/** 学生身份展示名：年级 + 班级 + 姓名，缺失时回退原文件名。 */
function cleanIdentityPart(v) {
  return String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();
}
function identityPartsOfResult(res) {
  if (!res) return [];
  const grade = cleanIdentityPart(res.grade);
  const cls = cleanIdentityPart(res.className || res.class);
  const name = cleanIdentityPart(res.studentName);
  const parts = [];
  if (grade) parts.push(grade);
  // 避免「高三5班」+「5班」重复
  if (cls && parts.indexOf(cls) < 0 && !(grade && grade.indexOf(cls) >= 0)) parts.push(cls);
  if (name) parts.push(name);
  return parts;
}
function displayNameOfResult(res, fallback) {
  const parts = identityPartsOfResult(res);
  return parts.length ? parts.join(' ') : (fallback || '');
}
function displayNameOfFile(f) {
  return displayNameOfResult(f && f.result, f && f.name);
}
function displayNameOfGroup(g) {
  const f = g && g.files && (g.files.find((x) => x.result) || g.files[0]);
  return displayNameOfResult(f && f.result, g && g.name);
}

function statusText(s) {
  return { correct: '正确', wrong: '错误', review: '待复核', manual: '已复核' }[s] || s;
}
function statusClass(s) {
  return { correct: 'st-correct', wrong: 'st-wrong', review: 'st-review', manual: 'st-manual' }[s] || '';
}

/** 当前评分结果页展示的答题卡（与列表高亮、预览、识别结果同源）。 */
function currentScoreGroup() {
  const ready = buildGroups().filter((g) => g.files.some((f) => f.status === 'done' && f.result));
  return ready.find((g) => g.id === state.activeFileId)
    || ready.find((g) => g.files.some((f) => f.id === state.activeFileId))
    || ready[0] || null;
}

function renderScores() {
  const sel = $('#scoreSheetSelect');
  const ready = buildGroups().filter((g) => g.files.some((f) =>
    (f.status === 'done' && f.result) || f.omrResult));

  // 重建下拉选项：每一份答题卡一项（多页的会标出页数）
  sel.innerHTML = '';
  ready.forEach((g) => {
    const o = document.createElement('option');
    o.value = g.id;
    o.textContent = displayNameOfGroup(g) + (g.files.length > 1 ? `（共 ${g.files.length} 页）` : '');
    sel.appendChild(o);
  });

  // 唯一依据：state.activeFileId。找不到对应结果时才回退到第一份已阅卷的答题卡。
  let group = ready.find((g) => g.id === state.activeFileId)
    || ready.find((g) => g.files.some((f) => f.id === state.activeFileId));
  if (!group && ready.length) {
    group = ready[0];
    state.activeFileId = group.id;
    state.editingQid = null;
  }
  if (group) sel.value = group.id;

  const cards = $('#scoreCards');
  const body = $('#scoreBody');
  const reviewPanel = $('#reviewPanel');
  cards.innerHTML = ''; body.innerHTML = ''; reviewPanel.hidden = true; reviewPanel.innerHTML = '';

  if (!group) {
    cards.appendChild(el('div', 'empty', '尚无阅卷结果，请先导入答题卡并点击「开始阅卷」'));
    return;
  }
  const results = combinedResults(group);
  const summary = scoreSummary(results);
  const total = summary.total.score;
  const fullScore = summary.total.full;
  const correct = results.filter((r) => r.status === 'correct').length;
  const wrong = results.filter((r) => r.status === 'wrong').length;
  const review = results.filter((r) => r.status === 'review').length;

  const mk = (k, v, cls, sub) => {
    const c = el('div', 'score-card' + (cls ? ' ' + cls : ''));
    c.appendChild(el('div', 'k', k));
    const val = el('div', 'v');
    val.textContent = v;
    if (sub) { const s = el('small', null, ' ' + sub); val.appendChild(s); }
    c.appendChild(val);
    return c;
  };
  const rateCls = (s) => s.full && s.score / s.full >= 0.6 ? 'good' : 'warn';
  const rateTxt = (s) => s.full ? Math.round((s.score / s.full) * 100) + '%' : '—';
  // 分科呈现：客观题 / 主观题 / 整卷总分，各自独立计分后相加。
  if (summary.objective.count) {
    cards.appendChild(mk('客观题', summary.objective.score, rateCls(summary.objective), '/ ' + summary.objective.full + ' · ' + rateTxt(summary.objective)));
  }
  if (summary.subjective.count) {
    cards.appendChild(mk('主观题', summary.subjective.score, rateCls(summary.subjective), '/ ' + summary.subjective.full + ' · ' + rateTxt(summary.subjective)));
  }
  cards.appendChild(mk('总分', summary.total.score, 'info', '/ ' + fullScore));
  cards.appendChild(mk('得分率', rateTxt(summary.total), rateCls(summary.total)));
  cards.appendChild(mk('正确题数', correct, 'good', '/ ' + results.length));
  cards.appendChild(mk('错题数', wrong, wrong ? 'bad' : ''));
  cards.appendChild(mk('待复核', review, review ? 'warn' : ''));
  if (group.files.length > 1) {
    cards.appendChild(mk('答题卡页数', group.files.length, 'info', '份答题卡'));
  }

  // 待复核汇总
  if (review) {
    reviewPanel.hidden = false;
    reviewPanel.appendChild(el('h4', null, `⚠ ${review} 道题需要人工复核（点击表格中的「改分」处理）`));
    results.filter((r) => r.status === 'review').forEach((r) => {
      const it = el('div', 'review-item');
      it.appendChild(el('span', 'rq', r.qid));
      it.appendChild(el('span', null, (r.reviewReasons || []).join('；') || '需要确认'));
      reviewPanel.appendChild(it);
    });
  }

  results.forEach((r) => {
    const tr = el('tr');
    const qidTd = el('td', 'qid-cell');
    qidTd.appendChild(el('span', null, r.qid));
    if (r._category === 'objective') qidTd.appendChild(el('span', 'badge obj', '客观'));
    else if (r._category === 'subjective' && summary.objective.count) qidTd.appendChild(el('span', 'badge subj', '主观'));
    const rpages = Array.isArray(r.pages) ? r.pages : [];
    if (rpages.length > 1) qidTd.appendChild(el('span', 'badge page', `第 ${rpages.join('、')} 页`));
    if (r.merged) qidTd.appendChild(el('span', 'badge cont', '跨页合并'));
    tr.appendChild(qidTd);
    tr.appendChild(el('td', null, TYPE_LABEL[r.type] || r.type));
    const ansTd = el('td', 'ans');
    ansTd.textContent = String(r.studentAnswer || '').trim() || '（未作答）';
    if (r.edited) { const t = el('span', 'badge demo', ' 已校正'); t.style.marginLeft = '6px'; ansTd.appendChild(t); }
    tr.appendChild(ansTd);
    tr.appendChild(el('td', 'std', String(r.standard || '').trim() || '—'));
    const scoreTd = el('td');
    scoreTd.textContent = `${r.score}/${r.points}`;
    tr.appendChild(scoreTd);

    // 评分明细：按维度得分 / 扣分说明
    const detailTd = el('td', 'detail-cell');
    if (r.breakdown && r.breakdown.length) {
      r.breakdown.forEach((b) => {
        const chip = el('div', 'bd-chip');
        chip.appendChild(el('span', 'n', b.name || '得分点'));
        chip.appendChild(el('span', 'v', `${b.score}/${b.max}`));
        detailTd.appendChild(chip);
      });
    }
    if (r.deduction) {
      const chip = el('div', 'bd-chip deduct');
      chip.appendChild(el('span', 'n', r.deduction.reason ? '扣分：' + r.deduction.reason : '扣分'));
      chip.appendChild(el('span', 'v', '-' + r.deduction.deduction));
      detailTd.appendChild(chip);
    }
    if (!detailTd.childNodes.length) detailTd.appendChild(el('span', 'muted', '—'));
    tr.appendChild(detailTd);

    // 状态列已移除：历史类主观题不存在简单的“正确/错误”二分
    tr.appendChild(el('td', null, r.confidence === null || r.confidence === undefined ? '—' : Number(r.confidence).toFixed(2)));
    const opTd = el('td');
    const btn = el('button', 'btn btn-ghost btn-sm nowrap', state.editingQid === r.qid ? '收起' : '改分');
    btn.addEventListener('click', () => {
      state.editingQid = state.editingQid === r.qid ? null : r.qid;
      renderScores();
    });
    opTd.appendChild(btn);
    tr.appendChild(opTd);
    body.appendChild(tr);

    if (state.editingQid === r.qid) {
      const editTr = el('tr', 'edit-row');
      const td = el('td');
      td.colSpan = 8;
      const panel = el('div', 'edit-panel');

      const fAns = el('div', 'field');
      fAns.appendChild(el('span', null, '修正后的学生作答'));
      const iAns = document.createElement('input');
      iAns.type = 'text'; iAns.value = String(r.studentAnswer || '');
      fAns.appendChild(iAns);
      panel.appendChild(fAns);

      const fScore = el('div', 'field');
      fScore.appendChild(el('span', null, '得分（0 ~ ' + r.points + '）'));
      const iScore = document.createElement('input');
      iScore.type = 'number'; iScore.step = '0.5'; iScore.min = '0'; iScore.max = String(r.points);
      iScore.value = String(r.score);
      fScore.appendChild(iScore);
      panel.appendChild(fScore);

      const fStatus = el('div', 'field');
      fStatus.appendChild(el('span', null, '判定状态'));
      const iStatus = document.createElement('select');
      ['correct', 'wrong', 'review', 'manual'].forEach((s) => {
        const o = document.createElement('option');
        o.value = s; o.textContent = statusText(s);
        if (r.status === s) o.selected = true;
        iStatus.appendChild(o);
      });
      fStatus.appendChild(iStatus);
      panel.appendChild(fStatus);

      const fNote = el('div', 'field full');
      fNote.appendChild(el('span', null, '人工复核备注（判分依据：' + (r.reason || '') + '）'));
      const iNote = document.createElement('input');
      iNote.type = 'text'; iNote.value = r.edited ? (r.reason || '') : '';
      iNote.placeholder = '例如：涂改处按最终笔迹判定';
      fNote.appendChild(iNote);
      panel.appendChild(fNote);

      // AI 判分明细（只读，供核对）
      if ((r.breakdown && r.breakdown.length) || r.deduction) {
        const bd = el('div', 'field full');
        bd.appendChild(el('span', null, 'AI 判分明细（可作为复核参考）'));
        const list = el('div', 'bd-list');
        (r.breakdown || []).forEach((b) => {
          const row = el('div', 'bd-row');
          row.appendChild(el('span', 'n', b.name || '得分点'));
          row.appendChild(el('span', 's', `${b.score}/${b.max}`));
          if (b.note) row.appendChild(el('span', 't', b.note));
          list.appendChild(row);
        });
        if (r.deduction) {
          const row = el('div', 'bd-row deduct');
          row.appendChild(el('span', 'n', '扣分'));
          row.appendChild(el('span', 's', '-' + r.deduction.deduction));
          if (r.deduction.reason) row.appendChild(el('span', 't', r.deduction.reason));
          list.appendChild(row);
        }
        bd.appendChild(list);
        panel.appendChild(bd);
      }

      const actions = el('div', 'field full');
      const row = el('div', 'btn-row');
      const bSave = el('button', 'btn btn-primary btn-sm', '保存校正');
      bSave.addEventListener('click', () => {
        const corr = correctionsFor(group.id);
        const score = Math.max(0, Math.min(Number(r.points) || 0, Number(iScore.value) || 0));
        const corrKey = r._category === 'objective' ? ('obj:' + r.qid) : r.qid;
        corr[corrKey] = {
          answer: iAns.value,
          score: score,
          status: iStatus.value,
          note: iNote.value
        };
        state.editingQid = null;
        renderScores();
        renderStats();
        toast(`${r.qid} 已人工校正`, 'ok');
      });
      const bReset = el('button', 'btn btn-ghost btn-sm', '撤销校正');
      bReset.addEventListener('click', () => {
        const ckey = r._category === 'objective' ? ('obj:' + r.qid) : r.qid;
        delete (state.corrections[group.id] || {})[ckey];
        state.editingQid = null;
        renderScores();
        renderStats();
      });
      row.append(bSave, bReset);
      actions.appendChild(row);
      panel.appendChild(actions);

      td.appendChild(panel);
      editTr.appendChild(td);
      body.appendChild(editTr);
    }
  });
}

/* ------------------------- 统计 ------------------------- */

function renderStats() {
  const box = $('#statsBody');
  const done = doneGroups();
  box.innerHTML = '';
  if (!done.length) { box.appendChild(el('div', 'empty', '完成阅卷后生成统计')); return; }

  const sums = done.map((g) => scoreSummary(combinedResults(g)));
  const totals = sums.map((s) => s.total.score);
  const fulls = sums.map((s) => s.total.full);
  const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
  const avgRate = fulls.reduce((a, b) => a + b, 0) ? totals.reduce((a, b) => a + b, 0) / fulls.reduce((a, b) => a + b, 0) : 0;
  const pass = totals.filter((t, i) => fulls[i] && t / fulls[i] >= 0.6).length;

  const grid = el('div', 'stat-grid');
  const card = (k, v, sub) => {
    const c = el('div', 'score-card');
    c.appendChild(el('div', 'k', k));
    const vv = el('div', 'v'); vv.textContent = v;
    if (sub) vv.appendChild(el('small', null, ' ' + sub));
    c.appendChild(vv);
    return c;
  };
  const objAvg = sums.reduce((a, s) => a + s.objective.score, 0) / done.length;
  const subjAvg = sums.reduce((a, s) => a + s.subjective.score, 0) / done.length;
  grid.appendChild(card('参考人数', String(done.length)));
  grid.appendChild(card('客观题平均', objAvg.toFixed(1)));
  grid.appendChild(card('主观题平均', subjAvg.toFixed(1)));
  grid.appendChild(card('平均分', avg.toFixed(1)));
  grid.appendChild(card('平均得分率', Math.round(avgRate * 100) + '%'));
  grid.appendChild(card('最高分', String(Math.max(...totals)), '/ ' + Math.max(...fulls)));
  grid.appendChild(card('最低分', String(Math.min(...totals)), '/ ' + Math.min(...fulls)));
  grid.appendChild(card('及格率(60%)', Math.round((pass / done.length) * 100) + '%'));
  box.appendChild(grid);

  // 分数分布直方图
  const buckets = 6;
  const maxF = Math.max(...fulls);
  const binSize = maxF / buckets;
  const counts = new Array(buckets).fill(0);
  totals.forEach((t, i) => {
    const rate = fulls[i] ? t / fulls[i] : 0;
    const b = Math.min(buckets - 1, Math.floor(rate * buckets));
    counts[b] += 1;
  });
  const maxC = Math.max(1, ...counts);
  const hist = el('div', 'hist');
  counts.forEach((c, i) => {
    const col = el('div', 'hist-col');
    col.appendChild(el('div', 'hist-n', String(c)));
    const bar = el('div', 'hist-bar' + (i === Math.floor(buckets * 0.6) ? ' avg' : ''));
    bar.style.height = Math.round((c / maxC) * 110) + 'px';
    col.appendChild(bar);
    col.appendChild(el('div', 'hist-x', Math.round(i * binSize) + '-' + Math.round((i + 1) * binSize)));
    hist.appendChild(col);
  });
  box.appendChild(hist);

  // 逐题正确率
  const qTitle = el('h3', null, '逐题得分率');
  qTitle.style.marginTop = '18px';
  box.appendChild(qTitle);
  const first = combinedResults(done[0]);
  first.forEach((q, qi) => {
    let got = 0, full = 0, pending = 0;
    done.forEach((g) => {
      const rr = combinedResults(g)[qi];
      if (!rr) return;
      got += Number(rr.score) || 0;
      full += Number(rr.points) || 0;
      if (rr.status === 'review') pending++;
    });
    const rate = full ? got / full : 0;
    const row = el('div', 'qstat-row');
    const qLabel = el('div', null, q.qid + (q._category === 'objective' ? '（客）' : ''));
    row.appendChild(qLabel);
    const barWrap = el('div', 'qstat-bar');
    const fill = el('div', 'qstat-fill');
    fill.style.width = Math.round(rate * 100) + '%';
    if (rate < 0.6) fill.style.background = 'var(--danger)';
    barWrap.appendChild(fill);
    row.appendChild(barWrap);
    row.appendChild(el('div', null, `${Math.round(rate * 100)}% · 待复核${pending}`));
    box.appendChild(row);
  });

  // 学生成绩表
  const t2 = el('h3', null, '成绩明细');
  t2.style.marginTop = '18px';
  box.appendChild(t2);
  const wrap = el('div', 'table-wrap');
  const tbl = el('table');
  tbl.innerHTML = '<thead><tr><th>文件</th><th>学号</th><th>姓名</th><th>客观题</th><th>主观题</th><th>总分</th><th>满分</th><th>得分率</th><th>错题</th><th>待复核</th></tr></thead>';
  const tb = el('tbody');
  done.forEach((g, i) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    const s = sums[i];
    const t = totals[i], fs = fulls[i];
    const tr = el('tr');
    tr.appendChild(el('td', null, displayNameOfGroup(g) + (g.files.length > 1 ? `（${g.files.length} 页）` : '')));
    tr.appendChild(el('td', null, (res && res.studentId) || '—'));
    tr.appendChild(el('td', null, (res && res.studentName) || '—'));
    tr.appendChild(el('td', null, s.objective.count ? `${s.objective.score}/${s.objective.full}` : '—'));
    tr.appendChild(el('td', null, s.subjective.count ? `${s.subjective.score}/${s.subjective.full}` : '—'));
    tr.appendChild(el('td', null, String(t)));
    tr.appendChild(el('td', null, String(fs)));
    tr.appendChild(el('td', null, fs ? Math.round((t / fs) * 100) + '%' : '—'));
    tr.appendChild(el('td', null, String(rs.filter((r) => r.status === 'wrong').length)));
    tr.appendChild(el('td', null, String(rs.filter((r) => r.status === 'review').length)));
    tb.appendChild(tr);
  });
  tbl.appendChild(tb);
  wrap.appendChild(tbl);
  box.appendChild(wrap);
}

/* ------------------------- 阅卷执行 ------------------------- */

/**
 * 写提示条。where='run' 写模块一的阅卷提示，where='channel' 写全局设置里的接口提示。
 */
function setNotice(msg, kind, where) {
  const n = where === 'channel' ? $('#channelNotice') : $('#runNotice');
  if (!n) return;
  n.hidden = !msg;
  n.className = 'notice' + (kind ? ' ' + kind : '');
  n.textContent = msg || '';
}

async function testModel() {
  readChannelForm();
  const btn = $('#btnTestModel');
  btn.disabled = true;
  setNotice('正在测试连接…', '', 'channel');
  try {
    const res = await fetch('/api/test-model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: state.channel })
    });
    const data = await res.json();
    if (data.ok) {
      state.runtime.modelTest = {
        ok: true,
        message: data.channel === 'demo' ? '演示通道正常' : ('连接成功：' + String(data.sample || '正常返回')),
        time: Date.now()
      };
      setNotice('连接成功：' + (data.sample || '正常返回') + (data.channel === 'demo' ? '（演示通道）' : ''), 'ok', 'channel');
    } else {
      state.runtime.modelTest = { ok: false, message: data.message || '连接失败', time: Date.now() };
      setNotice(`连接失败 [${data.code}]：${data.message}`, 'err', 'channel');
    }
  } catch (e) {
    state.runtime.localServiceConnected = false;
    state.runtime.modelTest = { ok: false, message: '无法访问本地服务', time: Date.now() };
    setNotice('连接失败：无法访问本地服务，请确认 node server.js 仍在运行', 'err', 'channel');
  } finally {
    btn.disabled = false;
    saveSettings();
    renderAssistantModelStatus();
  }
}

function parseSseFrame(frame) {
  let event = 'message';
  const dataLines = [];
  frame.split('\n').forEach((line) => {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  });
  let data = null;
  try { data = dataLines.length ? JSON.parse(dataLines.join('\n')) : null; } catch (e) { data = null; }
  return { event, data };
}

async function runGrading() {
  if (state.running) { toast('正在阅卷中，请稍候', 'err'); return; }
  readChannelForm();
  saveSettings();
  const groups = buildGroups();
  if (!groups.length) { toast('请先导入答题卡图片', 'err'); return; }
  if (!state.grading.questions.length) { toast('请先配置评分规则与标准答案', 'err'); return; }

  state.running = true;
  $('#btnRun').disabled = true;
  $('#btnTestModel').disabled = true;
  setNotice('阅卷进行中…', '', 'run');
  groups.forEach((g) => g.files.forEach((f) => { f.status = 'pending'; f.result = null; f.logs = []; }));
  renderSheetList();

  // 按标注区域识别：先把每份答题卡的区域裁成高分辨率小图
  const regionPayloads = new Map();
  const regionSkipped = [];
  const regionDegraded = [];
  const regionIdentityMissing = [];
  if (state.columnMode === 'region') {
    const core = annoCore();
    setNotice('正在按标注区域裁图…（每块区域单独一张高分辨率图片）', '', 'run');
    for (const g of groups) {
      try {
        const { crops, identity, degraded } = await cropGroupRegions(g);
        if (degraded && degraded.length) {
          regionDegraded.push({ name: g.name, reason: degraded[0].reason });
        }
        if (!crops.length) {
          regionSkipped.push(g.name);
          continue;
        }
        if (!identity) regionIdentityMissing.push(g.name);
        regionPayloads.set(g.id, { regions: core.buildRegionPayload(crops), identity: identity || '' });
      } catch (e) {
        regionSkipped.push(g.name);
      }
    }
    // 原始图丢失会导致区域小图只有压缩图那点分辨率，识别率断崖下降。
    // 这里明确拒绝，避免老师以为标注失效。
    if (regionDegraded.length) {
      const names = regionDegraded.map((x) => x.name).slice(0, 3).join('、');
      const msg = `${regionDegraded.length} 份答题卡的原始图片已丢失（刷新页面导致），无法按区域高分辨率裁图：${names}${regionDegraded.length > 3 ? ' 等' : ''}。请清空列表并重新上传原图。`;
      setNotice(msg, 'err', 'run');
      toast('请重新上传原图后再用按区域识别', 'err');
      state.running = false;
      $('#btnRun').disabled = false;
      $('#btnTestModel').disabled = false;
      return;
    }
    if (regionSkipped.length) {
      toast(`${regionSkipped.length} 份答题卡没有可用标注，将退回整页识别：${regionSkipped.slice(0, 3).join('、')}${regionSkipped.length > 3 ? ' 等' : ''}`, 'err');
    }
    if (regionIdentityMissing.length) {
      toast(`${regionIdentityMissing.length} 份答题卡未框选身份信息区，将以文件名展示：${regionIdentityMissing.slice(0, 3).join('、')}${regionIdentityMissing.length > 3 ? ' 等' : ''}`, 'err');
    }
  }

  const payload = {
    channel: state.channel,
    grading: {
      questions: state.grading.questions,
      materials: state.grading.materials || {},
      confidenceThreshold: state.grading.confidenceThreshold,
      rounding: state.grading.rounding
    },
    // 每份答题卡连同它的所有页面一起提交，跨页的同一道题会按一道题识别
    sheets: groups.map((g) => {
      const mode = effectiveColumnMode(g);
      const rp = regionPayloads.get(g.id) || { regions: [], identity: '' };
      const regions = rp.regions;
      const useRegion = mode === 'region' && regions.length > 0;
      return {
        id: g.id,
        name: g.name,
        pages: (mode === 'page' || useRegion) ? g.pages.slice() : [],
        pageCount: g.pages.length,
        columnMode: useRegion ? 'region' : (mode === 'region' ? 'page' : mode),
        columnCount: useRegion ? regions.length : g.files.reduce((s, f) => s + (f.columnCount || 1), 0),
        // 分栏片段（已按"页序 → 栏序"排好）
        segments: mode === 'segment'
          ? g.segments.map((s) => ({ page: s.page, index: s.index, count: s.count, dataUrl: s.dataUrl }))
          : [],
        // 人工圈定的答题区域（已绑定题号，模型只需抄写）
        regions: useRegion ? regions : [],
        // 老师手动圈定的身份信息区：只给模型读年级/班级/姓名，不参与答题识别
        identityDataUrl: useRegion ? (rp.identity || '') : ''
      };
    })
  };

  try {
    const res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok || !res.body) {
      let msg = 'HTTP ' + res.status;
      try { const j = await res.json(); msg = (j.error && j.error.message) || msg; } catch (e) { /* noop */ }
      throw new Error(msg);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (!frame.trim() || frame.startsWith(':')) continue;
        handleSse(parseSseFrame(frame));
      }
    }
  } catch (err) {
    setNotice('阅卷失败：' + err.message, 'err', 'run');
    toast('阅卷失败：' + err.message, 'err');
  } finally {
    state.running = false;
    $('#btnRun').disabled = false;
    $('#btnTestModel').disabled = false;
    renderSheetList();
    renderPreview();
    renderOcr();
    renderScores();
    renderStats();
  }
}

function handleSse({ event, data }) {
  if (!data) return;
  const groups = buildGroups();
  const groupOf = (sheetId) => groups.find((g) => g.id === sheetId)
    || groups.find((g) => g.files.some((f) => f.id === sheetId));
  if (event === 'start') {
    setNotice(`阅卷进行中：共 ${data.total} 份答题卡，并发 ${data.concurrency}${data.channel === 'demo' ? '（演示通道）' : '，模型 ' + data.model}`, '', 'run');
  } else if (event === 'log') {
    const g = groupOf(data.sheetId);
    if (g) g.files.forEach((f) => { f.logs = f.logs || []; f.logs.push(data.message); });
  } else if (event === 'sheet-result') {
    const g = groupOf(data.sheetId);
    if (g) {
      // 一份答题卡的多页共享同一次阅卷结果
      g.files.forEach((f) => {
        f.result = data.result;
        f.status = data.result.status === 'error' ? 'error' : 'done';
      });
      if (!state.activeFileId) state.activeFileId = g.id;
      renderSheetList();
    }
  } else if (event === 'done') {
    const errs = doneGroups().filter((g) => {
      const r = groupResult(g);
      return r && r.status === 'error';
    }).length;
    const reviews = doneGroups().reduce((s, g) => {
      const r = groupResult(g);
      return s + (r && r.counts ? r.counts.review : 0);
    }, 0);
    setNotice(
      errs ? `阅卷结束：${data.done}/${data.total} 份，${errs} 份失败，${reviews} 处待复核。` :
        `阅卷结束：${data.done}/${data.total} 份，${reviews} 处待复核需人工确认。`,
      errs ? 'warn' : 'ok',
      'run'
    );
    toast('阅卷完成', errs ? 'err' : 'ok');
  }
}

/* ------------------------- 导出 ------------------------- */

function csvEscape(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function rubricTextBrief(q) {
  return rubricTextOf(q).replace(/\r?\n/g, ' / ');
}

function exportCsv() {
  const done = doneGroups();
  if (!done.length) { toast('暂无可导出的结果', 'err'); return; }
  const qMap = {};
  state.grading.questions.forEach((q) => { qMap[String(q.id).trim()] = q; });

  const detail = ['文件,页数,学号,姓名,题目类别,题号,评分方式,学生作答,标准答案,得分,满分,状态,识别把握,判分依据,评分明细,扣分说明,人工备注'];
  done.forEach((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    rs.forEach((r) => {
      const bd = (r.breakdown || []).map((b) => `${b.name} ${b.score}/${b.max}`).join('；');
      detail.push([
        g.name, g.files.length, (res && res.studentId) || '', (res && res.studentName) || '',
        r._category === 'objective' ? '客观题' : '主观题',
        r.qid, TYPE_LABEL[r.type] || r.type,
        String(r.studentAnswer || '').replace(/\n/g, ' '), String(r.standard || '').replace(/\n/g, ' '),
        r.score, r.points, statusText(r.status), r.confidence === null ? '' : r.confidence,
        String(r.reason || '').replace(/\n/g, ' '), bd,
        r.deduction ? `${r.deduction.reason} 扣${r.deduction.deduction}分` : '',
        r.edited ? '人工校正' : ''
      ].map(csvEscape).join(','));
    });
  });

  const summary = ['', '文件,页数,学号,姓名,客观题得分,客观题满分,主观题得分,主观题满分,总分,满分,得分率,错题数,待复核数'];
  done.forEach((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    const sc = scoreSummary(rs);
    summary.push([g.name, g.files.length, (res && res.studentId) || '', (res && res.studentName) || '',
      sc.objective.score, sc.objective.full, sc.subjective.score, sc.subjective.full,
      sc.total.score, sc.total.full,
      sc.total.full ? Math.round((sc.total.score / sc.total.full) * 100) + '%' : '',
      rs.filter((r) => r.status === 'wrong').length,
      rs.filter((r) => r.status === 'review').length].map(csvEscape).join(','));
  });

  const rubricSection = ['', '评分细则配置,题号,评分细则'];
  state.grading.questions.forEach((q) => {
    rubricSection.push(['评分细则配置', q.id, rubricTextBrief(q)].map(csvEscape).join(','));
  });

  download('阅卷结果_' + new Date().toISOString().slice(0, 10) + '.csv',
    '\ufeff' + detail.join('\n') + '\n' + summary.join('\n') + '\n' + rubricSection.join('\n'), 'text/csv;charset=utf-8');
  toast('CSV 已导出', 'ok');
}

function exportJson() {
  const done = doneGroups();
  if (!done.length) { toast('暂无可导出的结果', 'err'); return; }
  const data = {
    exportedAt: new Date().toISOString(),
    tool: 'wenyan-pan',
    channel: { name: state.channel.channel, model: state.channel.model },
    grading: state.grading,
    sheets: done.map((g) => {
      const res = groupResult(g) || groupOmrResult(g);
      const rs = combinedResults(g);
      const sc = scoreSummary(rs);
      return {
        file: g.name,
        pageCount: g.files.length,
        studentId: res && res.studentId,
        studentName: res && res.studentName,
        objective: sc.objective,
        subjective: sc.subjective,
        total: sc.total.score,
        fullScore: sc.total.full,
        results: rs
      };
    })
  };
  download('阅卷结果_' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(data, null, 2), 'application/json');
  toast('JSON 已导出', 'ok');
}

/**
 * 导出 Excel：班级成绩登记表（横向宽表，格式对齐用户提供的样例）。
 *   列结构：班级 | 姓名 | 客观 | 主观 | 总分 | 1 2 … 15 | 16.1 16.2 …（主观小问）
 *   · 一行一名学生，按总分降序；
 *   · 客观题列：答对留空格「 」，答错/未答填「×」；
 *   · 主观题列：填该题实际得分（数字）；
 *   · 班级取身份区识别的 className 中的数字（如「高三5班」→5）；
 *   · 题号统一转成数值列号（16（2）→16.2）。
 * 全部单元格等线10号、居中、四周细边框，窄列宽，便于直接打印/上报。
 */
function exportExcel() {
  const done = doneGroups();
  if (!done.length) { toast('暂无可导出的结果', 'err'); return; }
  const X = window.Xlsx;
  if (!X || typeof X.build !== 'function') {
    toast('Excel 模块未加载，请刷新页面', 'err'); return;
  }

  // 汇总每名学生一行所需的数据
  const people = done.map((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    const sc = scoreSummary(rs);
    return {
      cls: X.classNumber((res && res.className) || (res && res.class)),
      name: cleanIdentityPart(res && res.studentName) || g.name,
      objective: sc.objective,
      subjective: sc.subjective,
      total: sc.total,
      results: rs
    };
  });

  // 收集所有题号列：客观题在前（整数），主观题在后；按数值升序去重
  const qMap = new Map();
  people.forEach((p) => {
    p.results.forEach((r) => {
      const num = X.qidToNumber(r.qid);
      if (num === null) return;
      const key = String(num);
      if (!qMap.has(key) || (r._category === 'objective' && qMap.get(key).category !== 'objective')) {
        qMap.set(key, { num, category: r._category || 'subjective' });
      }
    });
  });
  const qCols = Array.from(qMap.values()).sort((a, b) => {
    // 客观题整体排在主观题前面
    if (a.category !== b.category) return a.category === 'objective' ? -1 : 1;
    return a.num - b.num;
  });

  // 表头：班级 | 姓名 | 客观 | 主观 | 总分 | 各题号
  const header = ['班级', '姓名', '客观', '主观', '总分'].concat(qCols.map((q) => q.num));
  const rows = [header];

  // 数据行：按总分降序
  const sorted = people.slice().sort((a, b) => (b.total.score || 0) - (a.total.score || 0));
  sorted.forEach((p) => {
    const byNum = new Map();
    p.results.forEach((r) => {
      const num = X.qidToNumber(r.qid);
      if (num !== null) byNum.set(String(num), r);
    });
    const row = [p.cls, p.name, p.objective.score, p.subjective.score, p.total.score];
    qCols.forEach((q) => {
      const r = byNum.get(String(q.num));
      if (!r) { row.push(' '); return; }
      if (r._category === 'objective') {
        // 答对留空格，答错/未答/复核一律 ×
        row.push(r.status === 'correct' ? ' ' : '×');
      } else {
        row.push(Number(r.score) || 0);
      }
    });
    rows.push(row);
  });

  // 列宽：身份与汇总列稍宽，题号列窄（对齐样例的紧凑打印效果）
  const columns = [
    { width: 6 }, { width: 12 }, { width: 6 }, { width: 6 }, { width: 6 }
  ].concat(qCols.map(() => ({ width: 5 })));

  const bytes = X.build({
    sheets: [{ name: 'Table', columns, rows, headerRows: 1, grid: true }]
  });

  download('成绩登记表_' + new Date().toISOString().slice(0, 10) + '.xlsx', bytes,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  toast('成绩登记表已导出', 'ok');
}

/* ------------------------- 说明文档 ------------------------- */

const HELP_HTML = `
<h2>一、工具定位</h2>
<p>本工具在<b>本机浏览器</b>中运行，由一个零依赖的本地 Node 服务提供页面与模型代理。界面分为三大模块：</p>
<table>
  <tr><th style="width:150px">模块</th><th>作用</th></tr>
  <tr><td>① 试卷批改</td><td>导入答题卡 → 识别 → 按规则/细则自动评分 → 人工复核 → 统计分析导出。原有功能完整保留。</td></tr>
  <tr><td>② 参考答案生成</td><td>把写好的「参考答案」原文交给大模型，自动整理成每道题一份「评分细则」并抽取「标准答案」，都可直接在界面上改，并按归一化题号分别一键写回试卷批改；每张题卡片支持单独重新生成，不影响其它题。</td></tr>
  <tr><td>③ 全局设置</td><td>统一管理大模型接口接入、阅卷参数、图像处理参数，以及白天／夜间模式切换。</td></tr>
</table>
<p>处理链路为：</p>
<ol>
  <li><b>图像预处理</b>：浏览器端等比压缩（默认最长边 1600px、JPEG 质量 0.85），既降低上传体积也节省模型 token。</li>
  <li><b>文字识别</b>：调用可配置的 AI 大模型接口（OpenAI 兼容 <code>/chat/completions</code>）把答题卡逐题抄录为结构化 JSON。</li>
  <li><b>题号归一化</b>：模型写 <code>16</code>、<code>16（1）</code>、<code>16②</code> 都会被统一识别；同一主编号及后续小问归入同一"题号族"，因此同一题的多个小问不会被当成多道题，也<b>不会因为栏位断开而漏读</b>。</li>
  <li><b>规则比对</b>：由本地规则引擎把抄录结果与预设标准答案、评分规则做确定性比对（客观题不打分给模型，避免不稳定）。</li>
  <li><b>细则判分</b>：主观题由 AI 依据您写的「评分细则」（怎么给分、哪些点给分、什么情况扣分）给分并给出分项明细。</li>
  <li><b>跨页／跨栏合并</b>：同一道题被分页或分栏切开时会合并成一道题，题号、边界与得分保持连续一致；合并痕迹会在识别结果里标出"N 段合并"。</li>
  <li><b>不丢内容</b>：模型读到但没能对上任何题号的作答不会被静默丢弃，会单独列在"未归属内容"里等您核对。</li>
  <li><b>人工复核</b>：置信度低、无法识别、与标准答案不符、模型标记不确定的题目进入「待复核」，由教师在校正面板逐题修正。</li>
</ol>

<h2>一之补、三种跨栏识别方式（按可靠度从低到高）</h2>
<table>
  <tr><th style="width:150px">方式</th><th>怎么工作</th><th>什么时候用</th></tr>
  <tr><td>整页识别</td><td>把整张卷子交给模型，由模型自己判断版面归属。</td><td>单栏卷；或只是快速试跑。</td></tr>
  <tr><td>按栏识别</td><td>本地用<b>墨迹剖面</b>算出栏数并裁栏，每栏单独发给模型；模型只回答"本栏顶部有没有题号"，<b>跨栏归属由代码按顺序确定</b>。</td><td>多栏卷、且卷面规整。</td></tr>
  <tr><td><b>按标注区域识别</b></td><td>您<b>手动圈定</b>每道题的答题区域，模型只负责抄写，<b>归属零推理</b>。</td><td><b>推荐</b>。跨栏、跨页、答案框位置不固定时，唯一能保证不漏读、不错位的方式。</td></tr>
</table>
<p><b>为什么推荐"按标注区域识别"：</b>前两种方式里，"这段字属于哪道题"最终仍由模型推断，所以同一套代码在不同的卡上表现会时好时坏。而人工圈定把这道题<b>彻底移出了模型的职责范围</b>：每块区域在标注时就绑定了题号，模型只做"把这块字抄出来"，没有犯错的余地。</p>
<p><b>怎么用（3 步）：</b></p>
<ol>
  <li>导入答题卡 → 切到「<b>答题区标注</b>」页 → 选一份卡作为底稿 → 在题号清单里点题号 → 在图上拖拽画框。</li>
  <li>同一道题<b>可以画多块</b>（跨栏时左栏画一块、中栏再画一块，都绑到同一个题号），工具按画的先后顺序拼接。</li>
  <li>画完点「<b>存为模板</b>」→ 换到「跨栏识别方式」选「<b>按标注区域识别</b>」→ 开始阅卷。全班同版式时，先点「<b>套用到全部卡</b>」即可。</li>
</ol>
<p><b>坐标系：</b>标注用的是<b>归一化坐标</b>（0~1 相对整页），所以同一份模板可以套用到不同分辨率、不同尺寸的卡上。若个别卡拍摄有轻微偏移，可用工具栏的「← 右移 ↑ 上移 / 缩小 放大」做整体微调。</p>
<p><b>提示：</b>每块区域都是从<b>原始图片</b>按坐标裁出来的高分辨率小图，因此小字也清晰；这比把整页压缩后再切块效果更好。</p>


<h2>二、怎么填写评分细则</h2>
<p>每道题有两块内容：<b>标准答案</b>回答"正确答案是什么"，<b>评分细则</b>回答"怎么给分"。</p>
<p>评分细则就是<b>一个输入框</b>：想到什么就写什么。可以只写一句"答出要点给 3 分，写错扣 1 分"，也可以按下面的格式写得更清楚。这段文字会原样交给 AI，AI 会照着它逐条给分；格式不是强制的，写清楚最重要。</p>
<table>
  <tr><th style="width:110px">可写的内容</th><th>作用</th><th style="width:230px">示例</th></tr>
  <tr><td>评分维度</td><td>从哪几个方面看，每方面最多得几分。AI 会逐个维度打分，最终得分是各维度之和。</td><td>知识准确 4 分；要点齐全 3 分；表达规范 1 分</td></tr>
  <tr><td>分值分配</td><td>写清每部分占多少分，避免 AI 自行分配。</td><td>知识准确 4 分，要点齐全 3 分</td></tr>
  <tr><td>得分点</td><td>答对哪一点就给哪一点的分，适合"踩点给分"的简答题。</td><td>写出光能转化为化学能（3 分）</td></tr>
  <tr><td>扣分条件</td><td>出现什么情况要扣分。对主观题是扣分依据；对客观题会额外调用 AI 做扣分判断（只能扣、不会突破满分）。</td><td>出现一处错别字（扣 1 分）</td></tr>
  <tr><td>评分说明</td><td>给 AI 的统一口径，用来处理"意思对但说法不同"这类情况。</td><td>表述不同但含义一致，同样给满分</td></tr>
</table>
<p>另外，<b>本次阅卷总体说明</b>对所有题目生效，会写进每一次 AI 判分请求。</p>
<p>界面里每道题的「详细评分标准」都可以一键<b>填入示例</b>，先看看长什么样，再改成自己的内容；不填细则也能正常阅卷。</p>

<h2>二、接口配置要求</h2>
<table>
  <tr><th style="width:180px">配置项</th><th>说明</th></tr>
  <tr><td>通道</td><td><b>演示通道</b>：完全离线，使用确定性模拟数据跑通全流程，不发起任何外部请求，适合验证流程与培训。<b>自定义接口</b>：对接你自己的大模型服务。</td></tr>
  <tr><td>Base URL</td><td>OpenAI 兼容服务根地址，例如 <code>https://api.openai.com/v1</code>、<code>https://xxx.company.com/v1</code>。</td></tr>
  <tr><td>完整接口地址</td><td>可选。填写后直接使用该地址（POST），便于接入网关或非标准路径。</td></tr>
  <tr><td>API Key</td><td>随请求转发给模型服务；不会写入服务端磁盘，不写入日志，默认也不落浏览器存储。</td></tr>
  <tr><td>鉴权方式</td><td>Bearer Token（默认）/ <code>x-api-key</code> / 无鉴权（内网服务）。</td></tr>
  <tr><td>模型名称</td><td>必须为<b>支持视觉输入（多模态）</b>的模型，否则无法识别答题卡图像。</td></tr>
  <tr><td>附加请求头</td><td>JSON 格式，用于补充网关要求的自定义头。</td></tr>
  <tr><td>温度 / 最大 Token</td><td>建议温度 0，保证识别结果稳定；最大 Token 需能容纳整张卷面（长卷建议 ≥ 4096）。</td></tr>
  <tr><td>超时 / 重试 / 并发</td><td>超时默认 60s；429 与 5xx 自动指数退避重试；并发默认 2，过高易触发限流。</td></tr>
  <tr><td>调用模式</td><td><b>两段式</b>：先识别（不给标准答案，避免模型"抄标准答案"），再对主观题判分。<b>单次</b>：合并一次调用，更快但主观题判分准确度略低。</td></tr>
</table>

<h2>三、数据安全要求</h2>
<ul>
  <li><span class="tag-ok">✓</span> 服务默认只监听 <code>127.0.0.1</code>，仅本机可访问，不对外网暴露。</li>
  <li><span class="tag-ok">✓</span> 答题卡图像在浏览器内存中压缩后提交，服务端<b>不落盘</b>，处理完成即释放；结果仅保留在浏览器内存中。</li>
  <li><span class="tag-ok">✓</span> API Key 不写入服务端配置文件与日志，错误信息中的响应体已截断；如需长期保存需显式勾选「记住」，仅存于本机浏览器 localStorage。</li>
  <li><span class="tag-warn">!</span> 使用自定义接口时，<b>答题卡图像会发送至你所配置的服务地址</b>。校内使用请确保该地址符合本单位数据出域与个人信息保护要求；含身份信息的卷面建议仅接入校内合规模型或使用离线部署模型。</li>
  <li><span class="tag-ok">✓</span> 导出文件由浏览器本地生成，不上传任何服务器。</li>
  <li><span class="tag-warn">!</span> 演示通道产出为模拟数据，仅用于流程验证，不可作为真实成绩使用（界面会标注「演示」）。</li>
</ul>

<h2>四、异常处理要求</h2>
<table>
  <tr><th style="width:150px">场景</th><th>处理方式</th></tr>
  <tr><td>未填 API Key / 模型</td><td>直接拒绝请求并提示补全，不发起网络调用。</td></tr>
  <tr><td>鉴权失败 401/403</td><td>提示检查 Key 与鉴权方式，标记该张答题卡失败并计入失败统计。</td></tr>
  <tr><td>限流 429</td><td>按 3s 起步退避重试；仍失败则该张转失败，其它张继续。</td></tr>
  <tr><td>服务异常 5xx / 网络异常</td><td>指数退避重试（默认 2 次）；超时按配置中断。</td></tr>
  <tr><td>返回非 JSON / 内容为空</td><td>尝试从代码块或首尾花括号中提取；仍失败则该张整卷标记失败并<b>全部题目转入待复核</b>，不会静默记 0 分。</td></tr>
  <tr><td>题目漏识别 / 置信度低</td><td>自动进入待复核队列，教师在校正面板逐题确认。</td></tr>
  <tr><td>主观题判分失败</td><td>该题单独转人工复核，其余题目不受影响。</td></tr>
  <tr><td>客观题扣分判定失败</td><td>按规则算出的基础分照常计入并标注，不因扣分服务异常而丢分。</td></tr>
  <tr><td>未配置标准答案 / 关键词 / 正则</td><td>该题不判错，直接转人工复核。</td></tr>
  <tr><td>单张失败不影响批量</td><td>批处理按并发逐张执行，失败张单独报错，其余张照常完成。</td></tr>
  <tr><td>请求体过大</td><td>服务端限制 80MB，超限返回 413；前端已做图片压缩以规避。</td></tr>
</table>

<h2>五、评分规则说明</h2>
<p>界面中的「评分方式」对应下表（括号内是配置文件里的英文标识，一般不需要关心）：</p>
<table>
  <tr><th style="width:120px">评分方式</th><th>判定逻辑</th><th style="width:210px">可配规则</th></tr>
  <tr><td>标准答案比对<br><code>exact</code></td><td>归一化（全角转半角、去首尾空白、折叠空格、去标点、忽略大小写）后与标准答案全等；多行标准答案任一命中即满分。</td><td><code>cs=1</code> 区分大小写、<code>ac=1</code> 允许包含</td></tr>
  <tr><td>数值比对<br><code>numeric</code></td><td>提取数值比较，支持绝对/相对容差，超出容差判错。</td><td><code>tol=</code> 容差、<code>tolType=rel</code> 相对容差、<code>unit=</code> 单位</td></tr>
  <tr><td>多空题<br><code>multi</code></td><td>按分隔符拆分标准答案与作答逐空匹配，默认给部分分（比例给分）。</td><td><code>sep=</code> 分隔符、<code>ig=1</code> 忽略顺序、<code>pc=0</code> 不给部分分</td></tr>
  <tr><td>关键词给分<br><code>keyword</code></td><td>按命中关键词数量给分，可设为全命中才得分。</td><td><code>kw=A|B</code>、<code>kp=</code> 每词分值、<code>ao=1</code> 全对才得分</td></tr>
  <tr><td>写法匹配<br><code>regex</code></td><td>作答匹配正则即满分。</td><td><code>re=</code> 正则表达式</td></tr>
  <tr><td>AI 智能判分<br><code>ai</code></td><td>由 AI 依据标准答案与评分细则给分（0.5 分粒度），分数被强制限制在 0 ~ 满分之间；模型返回不确定时转人工复核；结果附<b>分项得分明细</b>。</td><td>在「详细评分标准」里写清怎么给分；<code>mr=</code> 最低得分比例</td></tr>
  <tr><td>人工判分<br><code>manual</code></td><td>不自动打分，一律进入待复核队列由教师判定。</td><td>—</td></tr>
</table>
<p>规则写法：在每题「进阶设置」输入框内以 <code>;</code> 分隔的 <code>键=值</code>，例如 <code>tol=0.1; unit=cm</code>、<code>kw=光合作用|氧气; kp=2</code>、<code>re=^A[、.]</code>。不确定可留空。</p>
<p>多空题作答支持 <code>甲|乙</code>、<code>甲；乙</code>、<code>1)甲 2)乙</code>、<code>（1）甲；（2）乙</code> 等常见写法，会自动剥离小题编号且不会误伤 <code>1.5</code> 这类数值。</p>

<h2>六、多页答题卡（跨页题目）</h2>
<p>一份答题卡印在两页上时，把两页图片都导入，然后在「答题卡列表」里把第 2 张点一下<b>「并入上一张」</b>，两张图就会作为同一份答题卡一起送去做识别。</p>
<table>
  <tr><th style="width:150px">场景</th><th>处理方式</th></tr>
  <tr><td>同一题被分页切开</td><td>模型会把两页上的作答合并成一道题的完整答案，题号、边界、得分与展示都保持一致；结果里会标注「跨页合并」和所在页码。</td></tr>
  <tr><td>跨页导致识别把握偏低</td><td>合并后把握取两页中较低的一个；仍低于阈值的题目照常进入「待复核」，不会因为跨页被误判。</td></tr>
  <tr><td>不同学生各一张</td><td>保持默认的「独立成卷」即可，每张图片单独阅卷。</td></tr>
</table>

<h2>七、题号归一化与多栏答题卡</h2>
<p>一份答题卡排成三栏时，同一道题很容易被栏位切开：一半在左栏底部，一半在中栏顶部，而中栏顶部紧挨着下一题的题号。工具用三层机制避免漏读：</p>
<table>
  <tr><th style="width:170px">机制</th><th>作用</th></tr>
  <tr><td>题号归一化</td><td>把 <code>16</code>、<code>16（1）</code>、<code>16(2)</code>、<code>16②</code>、<code>第16题</code>、<code>Q16</code> 统一识别成同一族；主号必须整段数字相等，"16" 不会被误当成 "1"。</td></tr>
  <tr><td>题号族匹配</td><td>同一主编号及后续小问归入同一题族。规则里只配了 <code>16</code>，模型写 <code>16（2）</code> 也会归到 16；规则里配了 <code>16（1）</code>、<code>16（2）</code>，模型写 <code>16</code> 也会归到该族并在界面上提示核对。</td></tr>
  <tr><td>小问归位合并</td><td>同一题的多个小问按 (1)(2) 归位排序后合并成一份完整答案；识别结果里会标出"N 段合并"和模型原始题号。</td></tr>
  <tr><td>未归属兜底</td><td>模型读到但没能对上任何题号的作答不会被丢弃，会单独列在识别结果的"未归属内容"区，请人工核对。</td></tr>
</table>
<p><b>上传方式默认为「三栏统一上传」</b>：一张图片就是一份完整答题卡，无论它是单栏、双栏还是三栏排版。若同一份答题卡印在两页上，再把第 2 张标记为「并入上一张」。</p>
<p><b>画质提醒：</b>一张图排三栏时，1600px 的长边会让每一栏只剩约 500px 宽，手写小字可能整体读不出来。遇到"某栏字迹完全读不到"时，请到「全局设置 → 图像处理」把最长边提高到 2600px，清空后重新上传。</p>

<h2>八、参考答案生成模块</h2>
<ol>
  <li>先在「试卷批改」里把题目（含题号）配好——题号是自动匹配的前提。</li>
  <li>切到「② 参考答案生成」，把写好的参考答案原文粘贴进去（带题号的纯文本即可），点「生成评分细则」。接口调用在服务端转发，API Key 不出本机。</li>
  <li>生成的每条细则都是一个可直接编辑的输入框，修改后自动保存；也可以「复制全部」或「导出为文本」。</li>
  <li>点「应用细则到试卷批改」按归一化题号写入评分细则；点「应用标准答案」单独写入标准答案。两者互不影响，同一题的多条（如 16（1）与 16（2））会合并，不会互相覆盖。</li>
  <li>只想重算某一题时，点该题卡片上的「重新生成本题」：只截取该题的原文片段交给模型，且只替换这一题，其它题保持不变。</li>
</ol>

<h2>九、识别题号并生成题目</h2>
<ol>
  <li>在「答题卡与识别」页选中一张已导入的答题卡，点工具条上的次要按钮「识别题号」。</li>
  <li>在弹出的图片上<b>按顺序拖出多个矩形</b>，每个框只覆盖一组题号；可用 ↑ / ↓ 调整识别顺序。若框里只有（1）（2）这类小问，请在对应区域填「大题号」（如 16），系统会自动生成 16（1）、16（2）。</li>
  <li>点「识别全部区域」，系统按区域顺序逐个识别。模型只在题号旁明确写有分值（如 6分）时才预填分值，且<b>最终分值以确认列中你填写的数字为准</b>。</li>
  <li>识别结果逐条列出，可修改题号、改分值、手动补充或删除；已存在题号默认跳过；同一大题有（1）（2）时，裸母题 16 只作为分组提示，不重复生成。</li>
  <li>点「确认生成题目」后，才会把新题号与最终分值写入「试卷批改 → 题目与评分标准」。标准答案与细则仍可再填写。</li>
</ol>

<h2>十、文砚阅卷助手</h2>
<ol>
  <li>这是与「参考答案生成」<b>并存</b>的独立主模块，不替代原有功能。可以在聊天里发题干材料、标准答案、评分要求，助手会区分题号并生成<b>待应用草稿</b>。</li>
  <li>助手只识别你明确给出的内容，不编造答案。草稿里的材料、答案、细则都可以手动修改；点「生成细则」会复用原有参考答案生成接口，只写入草稿，不改题目字段。</li>
  <li>左侧上方是全局一份的长期记忆（阅卷习惯 / 长期评分口径），下方是待应用结果；「全部应用」与「清空草稿」按钮固定在待应用结果面板顶部。</li>
  <li>聊天输入框底部会显示<b>当前模型名称与连接状态</b>：演示通道、未配置完整、尚未检测、连接正常或连接异常都会明确提示；点「检测连接」可随时复检。</li>
  <li>长期记忆只有你说「记住 / 以后都这样」时才给出更新建议，采纳后才生效。</li>
  <li>点「应用到试卷批改」时，若目标题已有标准答案、细则或材料，会先弹窗确认；题清单里没有的题会询问是否新增。确认后按归一化题号写回对应输入框。</li>
</ol>

<h2>十一、典型使用流程</h2>
<ol>
  <li>在「④ 全局设置」里选择大模型通道并测试连接（演示通道完全离线，可先跑通流程）；需要时再设置阅卷参数、图像处理参数与白天／夜间模式。</li>
  <li>在「① 试卷批改」里配置题目与标准答案，主观题展开「详细评分标准」写清怎么给分；也可以先去「② 参考答案生成」把参考答案原文一键转成细则再写回；上传答题卡后还可用「识别题号」快速建题，或用「③ 文砚阅卷助手」把对话内容整理成草稿再应用。</li>
  <li>在「2 答题卡图像」拖入图片（同一份答题卡的第二页记得点「并入上一张」），点「开始阅卷」。</li>
  <li>在「答题卡与识别」页查看逐题识别结果、合并提示与模型原始返回。</li>
  <li>在「评分结果」页用右上角的下拉框切换答题卡，处理待复核项（改判得分、修正作答、填写判分依据），总分实时重算；「评分明细」列可以看到 AI 按哪些方面给了多少分。</li>
  <li>在「统计分析」页查看得分率分布、逐题得分率与成绩明细；导出 CSV / JSON 或打印。</li>
</ol>
`;

/* ------------------------- 初始化 ------------------------- */

function bindEvents() {
  $$('#channelSeg .seg-btn').forEach((b) => {
    b.addEventListener('click', () => {
      state.channel.channel = b.dataset.channel;
      applyChannelVisibility();
      saveSettings();
    });
  });
  $$('#moduleTabs .module-tab').forEach((b) => {
    b.addEventListener('click', () => switchModule(b.dataset.module));
  });
  $('#btnGotoSettings').addEventListener('click', () => switchModule('settings'));
  $$('#themeSeg .seg-btn').forEach((b) => {
    b.addEventListener('click', () => setTheme(b.dataset.theme));
  });
  $$('.panel-head[data-toggle]').forEach((h) => {
    h.addEventListener('click', () => h.parentElement.classList.toggle('collapsed'));
  });
  $$('#tabs .tab').forEach((t) => {
    t.addEventListener('click', () => {
      $$('#tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
      $$('.tab-pane').forEach((p) => p.classList.toggle('active', p.dataset.pane === t.dataset.tab));
      if (t.dataset.tab === 'stats') renderStats();
      if (t.dataset.tab === 'scores') renderScores();
      if (t.dataset.tab === 'annotate') renderAnnotate();
      if (t.dataset.tab === 'omr') renderOmr();
    });
  });

  $('#btnTestModel').addEventListener('click', testModel);
  $('#btnRun').addEventListener('click', runGrading);  $('#btnToggleKey').addEventListener('click', () => {
    const i = $('#cfgApiKey');
    i.type = i.type === 'password' ? 'text' : 'password';
    $('#btnToggleKey').textContent = i.type === 'password' ? '显示' : '隐藏';
  });

  $('#cfgThreshold').addEventListener('change', (e) => {
    state.grading.confidenceThreshold = Number(e.target.value);
    $('#cfgThreshold2').value = state.grading.confidenceThreshold;
    saveSettings();
  });
  $('#cfgThreshold2').addEventListener('change', (e) => {
    state.grading.confidenceThreshold = Number(e.target.value);
    $('#cfgThreshold').value = state.grading.confidenceThreshold;
    saveSettings();
  });
  $('#cfgRounding').addEventListener('change', (e) => {
    state.grading.rounding = Number(e.target.value);
    $('#cfgRounding2').value = state.grading.rounding;
    saveSettings();
  });
  $('#cfgRounding2').addEventListener('change', (e) => {
    state.grading.rounding = Number(e.target.value);
    $('#cfgRounding').value = state.grading.rounding;
    saveSettings();
  });
  $('#cfgGlobalNotes').addEventListener('input', (e) => {
    state.grading.notes = e.target.value;
    $('#cfgGlobalNotes2').value = state.grading.notes;
    saveSettings();
  });
  $('#cfgGlobalNotes2').addEventListener('input', (e) => {
    state.grading.notes = e.target.value;
    $('#cfgGlobalNotes').value = state.grading.notes;
    saveSettings();
  });
  $('#cfgMaxDim').addEventListener('change', (e) => {
    state.image.maxDim = Number(e.target.value);
    $('#cfgMaxDim2').value = state.image.maxDim;
    saveSettings();
  });
  $('#cfgMaxDim2').addEventListener('change', (e) => {
    state.image.maxDim = Number(e.target.value);
    $('#cfgMaxDim').value = state.image.maxDim;
    saveSettings();
  });
  $('#cfgColumnMaxDim').addEventListener('change', (e) => {
    state.image.columnMaxDim = Number(e.target.value);
    $('#cfgColumnMaxDim2').value = state.image.columnMaxDim;
    saveSettings();
  });
  $('#cfgColumnMaxDim2').addEventListener('change', (e) => {
    state.image.columnMaxDim = Number(e.target.value);
    $('#cfgColumnMaxDim').value = state.image.columnMaxDim;
    saveSettings();
  });
  $('#cfgColumnSensitivity').addEventListener('change', (e) => {
    state.image.columnSensitivity = Number(e.target.value);
    $('#cfgColumnSensitivity2').value = state.image.columnSensitivity;
    saveSettings();
  });
  $('#cfgColumnSensitivity2').addEventListener('change', (e) => {
    state.image.columnSensitivity = Number(e.target.value);
    $('#cfgColumnSensitivity').value = state.image.columnSensitivity;
    saveSettings();
  });
  $('#cfgRegionMaxDim').addEventListener('change', (e) => {
    state.image.regionMaxDim = Number(e.target.value);
    saveSettings();
  });
  $('#cfgColumnMode').addEventListener('change', (e) => {
    state.columnMode = e.target.value;
    saveSettings();
    renderSheetList();
    toast('跨栏识别方式：' + e.target.selectedOptions[0].textContent, 'ok');
    if (state.columnMode === 'region') {
      const groups = buildGroups();
      const hasAnno = groups.some((g) => annoAllRegionsOf(g).length);
      if (!hasAnno) {
        toast('请先到「答题区标注」圈定答题区域（可画一次存成模板，套用到全班）', 'err');
        const tab = document.querySelector('#tabs .tab[data-tab="annotate"]');
        if (tab) tab.click();
      }
    }
  });
  $('#cfgQuality').addEventListener('change', (e) => {
    state.image.quality = Number(e.target.value);
    $('#cfgQuality2').value = state.image.quality;
    saveSettings();
  });
  $('#cfgQuality2').addEventListener('change', (e) => {
    state.image.quality = Number(e.target.value);
    $('#cfgQuality').value = state.image.quality;
    saveSettings();
  });
  ['#btnMaxDimHigh', '#btnMaxDimHigh2'].forEach((sel) => {
    $(sel).addEventListener('click', () => {
      state.image.maxDim = 2600;
      state.image.columnMaxDim = 2600;
      $('#cfgMaxDim').value = 2600;
      $('#cfgMaxDim2').value = 2600;
      $('#cfgColumnMaxDim').value = 2600;
      $('#cfgColumnMaxDim2').value = 2600;
      saveSettings();
      toast('已把分辨率设为 2600px，请清空并重新上传图片', 'ok');
    });
  });
  $('#btnRedetect').addEventListener('click', async () => {
    const btn = $('#btnRedetect');
    btn.disabled = true;
    const oldText = btn.textContent;
    btn.textContent = '重新检测中…';
    try {
      const results = [];
      for (const f of state.files) {
        if (!f.sourceFile) continue;
        // 用原始文件重新处理，这样裁剪分辨率也能跟着新设置走
        const p = await processImage(f.sourceFile);
        f.columnCount = p.columnCount;
        f.columnConfidence = p.columnConfidence;
        f.columnReason = p.columnReason;
        f.columnImages = p.columnImages;
        f.dataUrl = p.dataUrl;
        f.thumb = p.thumb;
        f.width = p.width; f.height = p.height;
        results.push({ name: f.name, count: p.columnCount });
      }
      renderSheetList();
      toast(results.length
        ? '重新检测完成：' + results.map((r) => r.name + ' ' + r.count + ' 栏').join('；')
        : '没有可检测的图片（原始文件已不可用，请清空后重新上传）', 'ok');
    } catch (e) {
      toast('重新检测失败：' + (e && e.message ? e.message : e), 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = oldText;
    }
  });
  /* ---------- 机读卡选择题 ---------- */
  $('#omrSheetSel').addEventListener('change', (e) => {
    state.omr.groupId = e.target.value;
    renderOmr();
  });
  $('#omrQCount').addEventListener('change', (e) => {
    state.omr.questionCount = Math.max(1, Math.min(100, Number(e.target.value) || 15));
    state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
    state.omr.locatedBoxes = null; // 题数变化，定位框维度失效
    // 单栏版式：每栏题数始终等于总题数
    if (state.omr.layoutPreset === 'columns1') state.omr.layout.rowsPerColumn = state.omr.questionCount;
    renderOmr(); saveSettings();
  });
  $('#omrOptCount').addEventListener('change', (e) => {
    state.omr.optionCount = Math.max(2, Math.min(7, Number(e.target.value) || 4));
    state.omr.locatedBoxes = null; // 选项数变化，定位框维度失效
    renderOmr(); saveSettings();
  });
  // 版式预设：联动栏数与每栏题数，并立即重画采样框
  $('#omrLayoutPreset').addEventListener('change', (e) => {
    const core = omrCore();
    state.omr.layoutPreset = e.target.value;
    if (core && core.LAYOUT_PRESETS && core.LAYOUT_PRESETS[e.target.value]) {
      state.omr.layout = Object.assign({}, core.LAYOUT_PRESETS[e.target.value]);
      if (e.target.value === 'columns1') state.omr.layout.rowsPerColumn = state.omr.questionCount;
    }
    renderOmr(); saveSettings();
  });
  const onLayoutInput = (id, apply) => {
    const node = $(id);
    if (!node) return;
    node.addEventListener('input', (e) => {
      apply(e.target.value);
      state.omr.layoutPreset = 'custom';
      const ps = $('#omrLayoutPreset'); if (ps) ps.value = 'custom';
      const core = omrCore();
      if (core && core.normalizeLayout) state.omr.layout = core.normalizeLayout(state.omr.layout, state.omr.questionCount);
      renderOmrOverlay(); saveSettings();
    });
  };
  onLayoutInput('#omrColumns', (v) => { state.omr.layout.columns = Math.max(1, Math.min(20, Number(v) || 1)); });
  onLayoutInput('#omrRowsPerCol', (v) => { state.omr.layout.rowsPerColumn = Math.max(1, Math.min(100, Number(v) || 1)); });
  onLayoutInput('#omrLabelRatio', (v) => {
    state.omr.layout.labelRatio = clamp01(Number(v) / 100);
    const n = $('#omrLabelVal'); if (n) n.textContent = Math.round(Number(v)) + '%';
  });
  onLayoutInput('#omrTopSkip', (v) => {
    state.omr.layout.topSkip = clamp01(Number(v) / 100);
    const n = $('#omrTopVal'); if (n) n.textContent = Math.round(Number(v)) + '%';
  });
  onLayoutInput('#omrBottomSkip', (v) => {
    state.omr.layout.bottomSkip = clamp01(Number(v) / 100);
    const n = $('#omrBottomVal'); if (n) n.textContent = Math.round(Number(v)) + '%';
  });
  $('#btnOmrApplyScores').addEventListener('click', () => {
    const v = Math.max(0, Number($('#omrDefaultScore').value) || 0);
    state.omr.scores = Array.from({ length: state.omr.questionCount }, () => v);
    renderOmrScores(); saveSettings();
    toast('已把每题分值设为 ' + v + ' 分', 'ok');
  });
  $('#omrAnswerKey').addEventListener('input', (e) => {
    state.omr.answerKey = e.target.value;
    saveSettings();
  });
  $('#btnOmrLoadKey').addEventListener('click', () => $('#omrKeyFile').click());
  $('#omrKeyFile').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const text = await f.text();
      state.omr.answerKey = text.replace(/\r/g, '');
      renderOmr(); saveSettings();
      toast('答案文件已载入', 'ok');
    } catch (err) {
      toast('答案文件读取失败：' + err.message, 'err');
    }
    e.target.value = '';
  });
  $('#btnOmrClearGrid').addEventListener('click', () => {
    state.omr.grid = null;
    renderOmrOverlay(); saveSettings();
    toast('已清除填涂区', 'ok');
  });
  $('#btnOmrRun').addEventListener('click', runOmr);
  $('#btnOmrLocate').addEventListener('click', autoLocateOmr);
  $('#btnOmrClearLocate').addEventListener('click', clearOmrLocate);
  $('#omrOverlay').addEventListener('mousedown', onOmrMouseDown);
  window.addEventListener('mousemove', onOmrMouseMove);
  window.addEventListener('mouseup', onOmrMouseUp);

  /* ---------- 答题区标注 ---------- */
  $('#annoSheetSel').addEventListener('change', (e) => {
    state.annotate.groupId = e.target.value;
    state.annotate.page = 1;
    state.annotate.selectedId = null;
    renderAnnotate();
  });
  $('#annoTemplateSel').addEventListener('change', (e) => {
    state.annotate.templateId = e.target.value;
    renderAnnotate();
  });
  $('#btnAnnoApplyTpl').addEventListener('click', () => {
    const g = annoGroup();
    if (!g) { toast('请先导入答题卡', 'err'); return; }
    annoApplyTemplate([g]);
  });
  $('#btnAnnoApplyAll').addEventListener('click', () => {
    const groups = buildGroups();
    if (!groups.length) { toast('请先导入答题卡', 'err'); return; }
    annoApplyTemplate(groups);
  });
  $('#btnAnnoSaveTpl').addEventListener('click', annoSaveTemplate);
  $('#btnAnnoExportTpl').addEventListener('click', annoExportTemplate);
  $('#btnAnnoImportTpl').addEventListener('click', () => $('#fileImportTpl').click());
  $('#fileImportTpl').addEventListener('change', (e) => {
    if (e.target.files && e.target.files[0]) annoImportTemplate(e.target.files[0]);
    e.target.value = '';
  });
  $('#btnAnnoDelete').addEventListener('click', annoDeleteSelected);
  $('#btnAnnoIdentity').addEventListener('click', () => {
    if (!annoGroup()) { toast('请先导入答题卡', 'err'); return; }
    state.annotate.activeQid = IDENTITY_QID;
    state.annotate.selectedId = null;
    renderAnnotate();
    toast('请在右侧图片上拖拽圈住年级 / 班级 / 姓名区域', 'ok');
  });
  $('#btnReloadOriginals').addEventListener('click', () => {
    if (!confirm('将清空当前图片列表并重新选择原图文件。已保存的标注和模板不会丢失，重传同名文件后会自动找回。确定继续吗？')) return;
    state.files = []; state.activeFileId = null; state.corrections = {}; state.editingQid = null;
    state.annotate.groupId = null; state.annotate.page = 1; state.annotate.selectedId = null;
    renderSheetList(); renderPreview(); renderOcr(); renderScores(); renderStats(); renderAnnotate(); renderOmr();
    $('#fileInput').click();
  });
  $('#btnAnnoClear').addEventListener('click', () => {
    const g = annoGroup();
    if (!g) return;
    if (!confirm('确定清空这份答题卡的全部标注吗？')) return;
    delete state.annotate.byGroup[annoKeyOf(g)];
    saveAnnotations();
    state.annotate.selectedId = null;
    renderAnnotate();
    toast('已清空本卡标注', 'ok');
  });
  $$('[data-anno-shift]').forEach((b) => {
    b.addEventListener('click', () => annoShift(b.dataset.annoShift));
  });
  $$('[data-anno-scale]').forEach((b) => {
    b.addEventListener('click', () => annoScale(Number(b.dataset.annoScale)));
  });

  const annoOverlay = $('#annoOverlay');
  annoOverlay.addEventListener('mousedown', onAnnoMouseDown);
  window.addEventListener('mousemove', onAnnoMouseMove);
  window.addEventListener('mouseup', onAnnoMouseUp);
  document.addEventListener('keydown', (e) => {
    if (!state.annotate.selectedId) return;
    const pane = document.querySelector('.tab-pane[data-pane="annotate"]');
    if (!pane || !pane.classList.contains('active')) return;
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      annoDeleteSelected();
    }
  });
  window.addEventListener('resize', () => {
    const pane = document.querySelector('.tab-pane[data-pane="annotate"]');
    if (pane && pane.classList.contains('active')) renderAnnoStage();
    const omrPane = document.querySelector('.tab-pane[data-pane="omr"]');
    if (omrPane && omrPane.classList.contains('active')) renderOmrStage();
  });

  ['#cfgBaseUrl', '#cfgApiKey', '#cfgModel', '#cfgEndpoint', '#cfgAuthType', '#cfgExtraHeaders', '#cfgExtraBody', '#cfgTemperature',
   '#cfgMaxTokens', '#cfgTimeout', '#cfgRetries', '#cfgConcurrency', '#cfgPassMode', '#cfgRememberKey']
    .forEach((sel) => $(sel).addEventListener('change', () => { readChannelForm(); saveSettings(); }));

  $('#dropzone').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => $('#dropzone').addEventListener(ev, (e) => { e.preventDefault(); $('#dropzone').classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => $('#dropzone').addEventListener(ev, (e) => { e.preventDefault(); $('#dropzone').classList.remove('drag'); }));
  $('#dropzone').addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
  $('#btnClearFiles').addEventListener('click', () => {
    state.files = []; state.activeFileId = null; state.corrections = {}; state.editingQid = null;
    state.annotate.groupId = null; state.annotate.page = 1; state.annotate.selectedId = null;
    state.annotate.byGroup = {};
    saveAnnotations();
    renderSheetList(); renderPreview(); renderOcr(); renderScores(); renderStats(); renderAnnotate(); renderOmr();
    toast('已清空');
  });

  $('#btnAddQuestion').addEventListener('click', () => {
    const n = state.grading.questions.length + 1;
    state.grading.questions.push({ id: 'Q' + n, label: '', type: 'exact', points: 2, standard: '' });
    renderRules(); saveSettings();
  });
  $('#btnLoadPreset').addEventListener('click', async () => {
    const res = await fetch('/api/presets');
    const data = await res.json();
    state.grading.questions = JSON.parse(JSON.stringify(data.grading.questions));
    renderRules(); saveSettings();
    toast('已载入示例题库', 'ok');
  });
  $('#btnImportRules').addEventListener('click', () => $('#fileImportRules').click());
  $('#fileImportRules').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const qs = Array.isArray(data) ? data : (data.questions || (data.grading && data.grading.questions));
      if (!Array.isArray(qs) || !qs.length) throw new Error('文件中未找到题目数组');
      state.grading.questions = qs.map((q) => { ensureRubric(q); return q; });
      const mats = data.materials || (data.grading && data.grading.materials);
      if (mats && typeof mats === 'object' && !Array.isArray(mats)) {
        state.grading.materials = JSON.parse(JSON.stringify(mats));
      }
      const notes = data.notes || (data.grading && data.grading.notes);
      if (notes) { state.grading.notes = String(notes); $('#cfgGlobalNotes').value = state.grading.notes; }
      if (data.confidenceThreshold !== undefined) { state.grading.confidenceThreshold = Number(data.confidenceThreshold); $('#cfgThreshold').value = state.grading.confidenceThreshold; }
      if (data.rounding !== undefined) { state.grading.rounding = Number(data.rounding); $('#cfgRounding').value = state.grading.rounding; }
      renderRules(); saveSettings();
      toast('规则导入成功（' + qs.length + ' 题）', 'ok');
    } catch (err) {
      toast('导入失败：' + err.message, 'err');
    }
    e.target.value = '';
  });
  $('#btnExportRules').addEventListener('click', () => {
    download('评分规则.json', JSON.stringify({
      notes: state.grading.notes || '',
      confidenceThreshold: state.grading.confidenceThreshold,
      rounding: state.grading.rounding,
      materials: state.grading.materials || {},
      questions: state.grading.questions
    }, null, 2), 'application/json');
  });
  $('#btnBulkPaste').addEventListener('click', () => { $('#bulkModal').hidden = false; });
  $('#btnBulkCancel').addEventListener('click', () => { $('#bulkModal').hidden = true; });
  $('#btnBulkApply').addEventListener('click', () => {
    const lines = $('#bulkText').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const qs = [];
    lines.forEach((line, i) => {
      // 用全角 ｜ 分隔"评分说明"，避免和标准答案里的半角 | 冲突
      const cut = line.indexOf('｜');
      const main = cut >= 0 ? line.slice(0, cut) : line;
      const note = cut >= 0 ? line.slice(cut + 1).trim() : '';
      const parts = main.split('|');
      const id = (parts[0] || '').trim() || ('Q' + (i + 1));
      const rawType = (parts[1] || '').trim();
      const type = TYPE_ALIAS[rawType] || 'exact';
      const points = Number(parts[2]) || 0;
      const standard = (parts.slice(3).join('|') || '').trim();
      const q = { id, label: '', type, points, standard };
      if (note) q.rubric = { text: note };
      qs.push(q);
    });
    if (qs.length) { state.grading.questions = qs; renderRules(); saveSettings(); }
    $('#bulkModal').hidden = true;
    toast('已应用 ' + qs.length + ' 道题', 'ok');
  });

  $('#btnZoomIn').addEventListener('click', () => { state.zoom = Math.min(4, state.zoom * 1.25); renderPreview(); });
  $('#btnZoomOut').addEventListener('click', () => { state.zoom = Math.max(0.25, state.zoom / 1.25); renderPreview(); });
  $('#btnResetZoom').addEventListener('click', () => { state.zoom = 1; state.rotation = 0; renderPreview(); });
  $('#btnRotate').addEventListener('click', () => { state.rotation = (state.rotation + 90) % 360; renderPreview(); });
  $('#chkShowRaw').addEventListener('change', (e) => { state.showRaw = e.target.checked; renderOcr(); });
  $('#scoreSheetSelect').addEventListener('change', (e) => {
    setActiveFile(e.target.value);
  });

  $('#btnMarkAllReviewed').addEventListener('click', () => {
    const g = currentScoreGroup();
    if (!g) { toast('请先选择已阅卷的答题卡', 'err'); return; }
    const res = groupResult(g);
    if (!res) { toast('请先选择已阅卷的答题卡', 'err'); return; }
    const corr = correctionsFor(g.id);
    mergedResults(res, g.id).forEach((r) => {
      if (r.status === 'review') {
        corr[r.qid] = { answer: r.studentAnswer, score: r.score, status: 'manual', note: r.reason };
      }
    });
    renderScores(); renderStats();
    toast('已全部标记为已复核', 'ok');
  });
  $('#btnExportExcel').addEventListener('click', exportExcel);
  $('#btnExportCsv').addEventListener('click', exportCsv);
  $('#btnExportJson').addEventListener('click', exportJson);
  $('#btnPrint').addEventListener('click', () => window.print());

  $('#btnToggleTheme').addEventListener('click', () => {
    setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
  });

  /* ---------- 模块二：参考答案生成 ---------- */
  $('#refSource').addEventListener('input', onRefSourceInput);
  $('#btnGenerateRef').addEventListener('click', () => generateReference(null));
  $('#btnClearRef').addEventListener('click', () => {
    $('#refSource').value = '';
    state.reference.sourceText = '';
    state.reference.items = [];
    state.reference.raw = '';
    saveSettings();
    renderReference();
    refSetNotice('已清空', 'ok');
  });
  $('#btnSampleRef').addEventListener('click', () => {
    $('#refSource').value = REF_SAMPLE;
    onRefSourceInput();
    toast('已填入示例参考答案', 'ok');
  });
  $('#btnApplyRef').addEventListener('click', applyReferenceToQuestions);
  $('#btnApplyStandard').addEventListener('click', applyStandardToQuestions);
  $('#btnCopyRef').addEventListener('click', copyReferenceText);
  $('#btnExportRef').addEventListener('click', () => {
    const text = referenceAsText();
    if (!text) { toast('还没有生成评分细则', 'err'); return; }
    download('评分细则.txt', text);
    toast('已导出为文本文件', 'ok');
  });

  /* ---------- 识别题号 → 生成题目条目 ---------- */
  $('#btnQidDetect').addEventListener('click', openQidDetectModal);
  $('#btnQidDetectCancel').addEventListener('click', closeQidDetectModal);
  const qidWrap = $('#qidCropWrap');
  qidWrap.addEventListener('pointerdown', qidStartCrop);
  qidWrap.addEventListener('pointermove', qidMoveCrop);
  window.addEventListener('pointerup', qidEndCrop);
  $('#btnQidCropReset').addEventListener('click', () => {
    qidDetectState.rect = null;
    qidDetectState.start = null;
    qidDetectState.dragging = false;
    renderQidCropRect();
    qidSetNotice('已清除当前框；已添加的其它区域仍保留。', '');
  });
  $('#btnQidClearRegions').addEventListener('click', () => {
    if (qidDetectState.busy) return;
    qidDetectState.regions = [];
    qidDetectState.rect = null;
    qidDetectState.start = null;
    qidDetectState.dragging = false;
    renderQidRegionList();
    renderQidCropRect();
    qidSetNotice('已清空全部框选区域，可重新按顺序框选。', '');
  });
  $('#btnQidDetectRun').addEventListener('click', runQidDetect);
  $('#btnQidAdd').addEventListener('click', () => addQidDetectRow('', '待填写'));
  $('#btnQidApply').addEventListener('click', applyDetectedQids);

  /* ---------- 模块三：文砚阅卷助手 ---------- */
  $('#btnAssistantSend').addEventListener('click', () => { assistantSend(); });
  $('#assistantInput').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      assistantSend();
    }
  });
  $('#btnAssistantGenerate').addEventListener('click', () => { generateAssistantDrafts(); });
  $('#btnAssistantSaveMemory').addEventListener('click', saveAssistantMemoryFromForm);
  $('#btnAssistantCheckModel').addEventListener('click', checkAssistantModel);
  $('#btnAssistantApplyAll').addEventListener('click', applyAllAssistantDrafts);
  $('#btnAssistantClearDrafts').addEventListener('click', () => {
    if (!state.assistant.drafts.length) { toast('没有草稿可清空'); return; }
    if (!window.confirm('确认清空全部待应用草稿吗？已写入题目的内容不会撤销。')) return;
    state.assistant.drafts = [];
    saveSettings();
    renderAssistant();
    assistantSetNotice('草稿已清空', '');
  });
  $('#btnAssistantClearChat').addEventListener('click', () => {
    if (!state.assistant.history.length) { toast('会话已经是空的'); return; }
    if (!window.confirm('确认清空当前助手会话吗？长期记忆和草稿会保留。')) return;
    state.assistant.history = [];
    saveSettings();
    renderAssistant();
    assistantSetNotice('会话已清空', '');
  });
  $$('[data-assistant-quick]').forEach((b) => {
    b.addEventListener('click', () => {
      const input = $('#assistantInput');
      input.value = b.dataset.assistantQuick || '';
      input.focus();
    });
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderPreview, 150);
  });
}

async function healthCheck() {
  const chip = $('#healthChip');
  try {
    const res = await fetch('/api/health');
    const d = await res.json();
    state.runtime.localServiceConnected = true;
    chip.className = 'chip ok';
    chip.innerHTML = '<i class="dot"></i>本地服务 v' + d.version + ' · ' + d.host + ':' + d.port;
  } catch (e) {
    state.runtime.localServiceConnected = false;
    chip.className = 'chip bad';
    chip.innerHTML = '<i class="dot"></i>本地服务未连接';
  }
  renderAssistantModelStatus();
}

async function init() {
  loadSettings();

  // 主题：优先用设置里保存的，没有则用旧的独立键
  let savedTheme = state.theme;
  try {
    const legacy = localStorage.getItem(THEME_KEY);
    if (legacy === 'dark' || legacy === 'light') savedTheme = legacy;
  } catch (e) { /* noop */ }
  state.theme = savedTheme || 'auto';
  applyTheme();

  // 上次停留的模块
  let savedModule = 'grading';
  try { savedModule = localStorage.getItem('answer-sheet-grader.module') || 'grading'; } catch (e) { /* noop */ }

  fillChannelForm();
  updateChannelSummary();
  $('#cfgThreshold').value = state.grading.confidenceThreshold;
  $('#cfgThreshold2').value = state.grading.confidenceThreshold;
  $('#cfgRounding').value = state.grading.rounding;
  $('#cfgRounding2').value = state.grading.rounding;
  $('#cfgGlobalNotes').value = state.grading.notes || '';
  $('#cfgGlobalNotes2').value = state.grading.notes || '';
  $('#cfgMaxDim').value = state.image.maxDim;
  $('#cfgMaxDim2').value = state.image.maxDim;
  $('#cfgColumnMaxDim').value = state.image.columnMaxDim;
  $('#cfgColumnMaxDim2').value = state.image.columnMaxDim;
  $('#cfgQuality').value = state.image.quality;
  $('#cfgQuality2').value = state.image.quality;
  $('#cfgColumnSensitivity').value = String(state.image.columnSensitivity);
  $('#cfgColumnSensitivity2').value = String(state.image.columnSensitivity);
  $('#cfgRegionMaxDim').value = state.image.regionMaxDim || 1600;
  $('#cfgColumnMode').value = state.columnMode || 'auto';
  $('#refSource').value = state.reference.sourceText || '';

  // 首次进入拉取默认规则
  try {
    const res = await fetch('/api/presets');
    const data = await res.json();
    state.rubricSamples = data.rubricSamples || null;
    if (!state.grading.questions.length) {
      state.grading.questions = JSON.parse(JSON.stringify(data.grading.questions));
      saveSettings();
    }
  } catch (e) { /* 服务未启动时仍可展示界面 */ }

  renderRules();
  renderSheetList();
  renderPreview();
  renderScores();
  renderStats();
  renderReference();
  renderAssistant();
  renderAnnotate();
  $('#helpBody').innerHTML = HELP_HTML;
  bindEvents();
  switchModule(MODULE_TITLE[savedModule] ? savedModule : 'grading');
  healthCheck();
}

document.addEventListener('DOMContentLoaded', init);
