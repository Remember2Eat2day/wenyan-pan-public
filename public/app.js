/* ============================================================
 * 文砚判 · 前端工作台
 * ============================================================ */

const LS_KEY = 'answer-sheet-grader.settings.v1';
const THEME_KEY = 'answer-sheet-grader.theme';
const TPL_KEY = 'answer-sheet-grader.templates.v1';
const ANNO_KEY = 'answer-sheet-grader.annotations.v1';
// 任务级模板绑定：key 为任务 id，值为套用到全部时锁定的模板快照。
// 与逐卡标注分开存，避免切换当前模板时把已绑定任务的判分口径改掉。
const ANNO_BINDING_KEY = 'answer-sheet-grader.anno-template-binding.v1';
// 接入存档（1.3.0）：用户命名的整套模型接入配置，独立于 settings.v1 存放，
// 这样任务包/设置导出不会顺带把存档和 Key 带出去。
const CHANNEL_PROFILES_KEY = 'answer-sheet-grader.channel-profiles.v1';
const CHANNEL_PROFILE_LIMIT = 10;
// 桌布壁纸（2.3.0）：图片单独存一个键，写满时只坏壁纸自己，不连坐 settings.v1 的其余配置。
const WALL_KEY = 'answer-sheet-grader.wallpaper.v1';
const WALL_MAX_CHARS = 1100000;   // dataURL 字符上限（≈800KB 原图）
// 名册库（2.3.0）：独立存储键、跨考试共用；settings.v1 只记自动采纳开关。
const ROSTER_LIB_KEY = 'answer-sheet-grader.roster-lib.v1';
const ROSTER_LIB_MAX_CHARS = 1200000;
// 配置指纹口径版本（1.3.0 起纳入接入信息，1.3.1 起纳入按题指定接入）：旧快照指纹与新版不可比，
// 版本不符时跳过确认、静默刷新快照，免得每个历史任务首次续跑都平白弹一次。
const FINGERPRINT_VERSION = 4;
const ASSISTANT_HISTORY_LIMIT = 20;
const ASSISTANT_DRAFT_LIMIT = 20;
// 身份信息区：老师手动圈定，只给模型读年级/班级/姓名，不参与任何题目判分
const IDENTITY_QID = '__IDENTITY__';

const state = {
  module: 'grading',        // 当前主模块：grading | reference | assistant | settings
  // 每个带页签的主模块独立记住自己停留的页签（互不覆盖），switchModule 时恢复并按需渲染
  ui: { panes: { intake: 'gallery', grading: 'cards' } },
  // 2.9.2：按考试阶段自动收放侧栏。
  //   intakeAfterImport：本次会话（导入完成后 → 批改完成前）为 true；每次启动强制展开，不持久化。
  //   assistantExpanded：助手拆出 ≥1 条待应用草稿后为 true，跨重启保持；整场批改完成后清零。
  sidebarFlow: { intakeAfterImport: false, assistantExpanded: false },
  theme: 'auto',           // light | dark | auto
  accent: 'jade',    // 主题色：预设 key 或 #RRGGBB 自定义色，另支持 'auto'（跟随壁纸）
  // 桌布壁纸：img=压缩后的 JPEG dataURL；dim=压暗百分比 0–60；prevAccent=进入「跟随壁纸」前
  // 的手动色（移壁纸时回退用）；auto=最近一次从壁纸取到的主题色。全部本地存储，不进任务归档。
  wallpaper: { img: '', dim: 28, blur: 0, prevAccent: '', auto: '' },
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
    timeoutMs: 120000,
    maxRetries: 2,
    concurrency: 2,
    passMode: 'two-pass',
    recognitionEngine: 'cloud', // cloud: 云端视觉模型 | local: 本地 OCR 抄录（仅答题区域模式，自动回退）
    recogCompat: false,         // 自建模型兼容模式：逐区域单图抄录纯文本（仅「答题区域 + 云端」生效，默认关闭）
    // 识别专用接入（可选）：只作用于文字识别/抄录，留空则沿用主通道；判分/扣分/助手仍用主模型。
    recognition: { baseUrl: '', apiKey: '', model: '' },
    rememberKey: false,
    // 2.8.x 思考强度：level 空=跟随模型默认（一个参数都不多发）；style auto=按模型名/地址自动识别
    thinking: { level: '', style: 'auto' }
  },
  // 接入存档（1.3.0）：[{ id, name, savedAt, channel }]，最多 10 条，允许重名。
  channelProfiles: [],
  // 当前生效的存档 id；手改任一字段不改变它，只在套用/另存/更新/删除时变动。
  channelProfileId: '',
  // 按题号指定判分接入（1.3.1，进阶项）：{ enabled, rules:[{ qid, profileId }] }
  // 只存题号与存档 id，不复制地址和 Key；单独一个 localStorage 键，不进设置导出。
  questionChannel: { enabled: false, rules: [] },
  grading: { questions: [], materials: {}, confidenceThreshold: 0.75, rounding: 0.5, notes: '', subject: '', stage: '', rereadThreshold: 0.5, rereadAuto: true },
  // 统计口径（学情稿 S3）：四个阈值 + 直方图桶数，独立于 channel，持久化在 settings.v1 的 stats 字段。
  stats: { passLine: 0.6, excellentLine: 0.85, weakThreshold: 0.6, minQuestions: 2, histBuckets: 6 },
  // AI 建议评价维度（按科目，老师可自定义）：独立持久化到 aidims.v1，不混进 channel/settings 主对象。
  aiDims: {},
  // ignoreRedInk：识别时提示模型忽略老师红笔批改痕迹，默认关闭（1.7.7），开关在「答卷导入」页
  image: { maxDim: 1600, quality: 0.85, regionMaxDim: 1600, ignoreRedInk: false },
  // 自动对齐（机读卡）：空白模板 + 四角黑方块 + OpenCV ECC
  // 只提示不拦分；失败降级原图。enabled 默认 false，需老师上传模板后开启。
  align: {
    enabled: false,
    minCorrelation: 0.85,
    maxSide: 1600,
    motion: 'affine',
    templateReady: false,
    available: false,
    reason: ''
  },
  columnMode: 'region',
  // 更新服务器地址：空 = 用当前网页自己的地址；桌面程序默认指向内网那台跑网页服务的电脑
  updateUrl: '',
  pdfPageMode: 'separate',   // separate：PDF 每页一份答题卡（默认）| chunk：每 N 页并入一份
  pdfPagesPerSheet: 2,       // chunk 模式下每份答题卡包含的页数（2–999）
  reference: {
    sourceText: '',   // 参考答案原文
    items: [],        // 生成的评分细则
    raw: '',
    demo: false,
    running: false
  },
  // ---- 文砚阅卷助手 ----
  assistant: {
    memory: { habits: '', rules: '', items: [] },  // 全局一份长期记忆（条目化）
    history: [],        // [{role:'user'|'assistant', content}]
    drafts: [],         // 待确认应用的材料 / 答案 / 细则草稿
    pendingMemory: null // 助手提出的记忆更新建议，采纳后才生效
  },
  // ---- 机读卡选择题 ----
  omr: {
    questionCount: 15,
    optionCount: 4,
    scores: [],       // 每题分值，长度与 questionCount 一致
    rules: [],        // 每题判分规则 { mode, maxSelect, correctPoint, wrongPoint }
    answerKey: '',    // 标准答案原文
    grid: null,       // 兼容旧版单块填涂区；新版以 regions 为准
    regions: [],      // 有序填涂区 [{id,page,part,x,y,w,h,locatedBoxes}]
    groupId: null,    // 当前作为定位底稿的答题卡
    page: 1,          // 舞台当前显示/框选的第几页（多页卡；2.2.2 前恒为首屏第 1 页）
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
    templateId: '',   // 当前选中的模板（界面选择，不直接改变已绑定任务）
    // 套用到全部时锁定的模板快照：{ templateId, name, regions, boundAt }
    // 优先于 templateId 参与未单独标注的卡；随任务快照归档，不再随界面切换漂移。
    templateBinding: null,
    templateBindings: {} // 任务 id -> 模板绑定快照（localStorage 兼容浏览器模式）
  },
  templates: [],       // 已保存的答题区模板
  // ---- 任务归档（桌面版）----
  archive: {
    available: !!(window.WenyanArchive && window.WenyanArchive.available),
    root: '',
    tasks: [],
    lastExamName: '',
    // 上一次导入选过的阅卷口径（1.2.27）：只作为新考试的默认预选，不代表本次已确认。
    lastScope: { stage: '', subject: '' }
  },
  currentTask: null,   // { id, examName, createdAt, updatedAt, imagesCleaned }
  // ---- 学生名册库（2.3.0）----
  // roster：当前生效名册的学生数组（消费者：核对窗 / reports / 任务快照），由 rosterLib 派生；
  // rosterLib：本机名册条目 [{id,name,fileName,count,createdAt,students[]}]，跨考试共用；
  // rosterActiveId：当前生效条目；rosterAutoAdopt：核对窗「自动采纳高置信疑似」开关（默认关）。
  roster: [],
  rosterLib: [],
  rosterActiveId: '',
  rosterAutoAdopt: false,
  // 阅卷口径锁定态（1.2.27，运行时）：导入确认后锁定，解锁修改期间临时可编辑。
  scopeLocked: false,
  scopeEditing: false,
  // 导入会话模式（运行时，不持久化）：reusable=烘焙成独立 JPG 并归档可继续；onetime=一次性阅卷不归档。
  importSessionMode: 'reusable',
  // 本次会话是否已导出成绩（运行时）：一次性模式关窗/清空前的拦截依据。
  sessionExported: false,
  files: [],
  // 当前内存是否持有完整任务文件列表。启动只恢复 currentTask 元数据，files 仍为空：
  // 在 loadArchivedTask / createTaskFromImport 成功之前绝不允许把空壳写回磁盘归档。
  taskSnapshotReady: false,
  activeFileId: null,
  // 识别题号按钮的流程态（不持久化）：导入后可执行=true，识别成功/应用题目后降级=false。
  qidDetectDone: false,
  // 快速阅卷全屏工作区（任务 B）：运行时状态。步号本身持久化在独立 key，不塞进 settings.v1。
  quick: { active: false, step: 1, omrSkipped: false },
  // 试判校准（可选）：纯运行时临时结构，绝不写 file.result / state.corrections / 归档。
  calibration: { running: false, step: 1, selected: [], human: {}, ai: {}, aiDone: false, controller: null },
  scoreStudentId: null, // 评分区独立选中态：只决定「评分结果」看哪位学生，不驱动预览/标注/机读
  scoreHintsOnly: false, // 评分结果列表只显示有提示、需要人工留意的答题卡
  intakeSelection: [],  // 答题卡浏览多选（id 数组）；单选时与 activeFileId 一致
  galleryLoading: false, // 恢复上次会话时原图解码进行中：浏览区显示大号转圈占位
  resumeProgress: null,  // { done, total } 恢复进度，显示在转圈占位下方
  previewDecodeDeferred: false, // 恢复/浏览区首次选中时抑制自动解码，图片只在显式看图/识别/阅卷时加载
  pdfRestoreErrors: [],   // 归档恢复时 PDF 文档预加载失败记录；打开对应页时会按 docKey 重试
  // 三处视图缩放互相独立：标注区 / 机读区 / 评阅区预览，默认均为 100%
  zooms: { anno: 1, omr: 1, preview: 1 },
  rotation: 0,
  showRaw: false,
  editingQid: null,
  rubricOpen: {},       // 题号 -> 评分细则面板是否展开
  rubricSamples: null,  // 服务端下发的细则示例模板
  corrections: {},   // 稳定键「文件名#页数」-> { qid: {answer, score, status, note} }（跨重启保留，重传同名卡找回）
  // 人工阅卷窗口：运行时状态。save 是当前份的保存闭包（回车/数字键共用），
  // panel 控制「回评 / 看答案」浮层，quick 是「点分数就提交」开关，buf 是数字键缓冲。
  qmark: { open: false, qid: '', idx: 0, zoom: 1, tx: 0, ty: 0, token: 0, save: null,
    panel: '', jump: 'pending', quick: false, buf: '', digit: null, back: null, fitQid: '' },
  // 断点续评落点：{ task, key }，key 是答题卡的稳定键；只记位置，不动成绩。
  qmarkResume: null,
  running: false,
  runStage: 'idle',   // idle / preparing / running / stopping
  runAbort: null,     // AbortController，用于停止正在进行的阅卷
  runStartedAt: 0,    // 本轮阅卷开始时间，用于显示已用时间与预计剩余
  runProgress: null,  // { done, total }
  runFatal: null,     // 接口配置类错误导致本轮中断的原因；完成提示里不再谎报“完成”
  runChannel: '',     // 本轮阅卷使用的通道快照（demo/custom），用于完成文案标注演示成绩
  // 阅卷续跑进度（1.1.0）：随任务归档，暂停/重启后据此续跑而非从头开始。
  runResume: null,    // { taskId, configFingerprint, plan:[groupId], done:[groupId], status:'idle'|'paused', updatedAt }
  // 本轮开跑时固化的按题指定接入留痕（1.3.1）：[{ qid, name }]，只写进归档内部，不显示、不进导出。
  questionChannelRun: null,
  // 运行时状态（不持久化）：本地服务与模型连接的检测结果
  runtime: { localServiceConnected: null, modelTest: null, recogModelTest: null }
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/* ------------------------- 全局忙碌指示（模型任务可视化） ------------------------- */
// 所有经过模型处理的任务都登记在这里：顶栏转圈 + 并发计数，保证「任务在跑」始终可见。
const busyTasks = new Map(); // token -> label
function beginBusy(label) {
  const token = Symbol('busy');
  busyTasks.set(token, String(label || '正在调用模型…'));
  renderBusyChip();
  return token;
}
function endBusy(token) {
  if (!token) return;
  busyTasks.delete(token);
  renderBusyChip();
}
function renderBusyChip() {
  const chip = $('#busyChip');
  if (!chip) return;
  const n = busyTasks.size;
  chip.hidden = n === 0;
  if (!n) return;
  const text = $('#busyChipText');
  if (!text) return;
  const labels = Array.from(busyTasks.values());
  text.textContent = n === 1 ? labels[0] : (labels[0] + '（共 ' + n + ' 项）');
  chip.setAttribute('aria-label', text.textContent);
}
/** 统一包装一次模型请求：自动登记/撤销忙碌，异常也一定会收尾。 */
async function withBusy(label, fn) {
  const token = beginBusy(label);
  try { return await fn(); }
  finally { endBusy(token); }
}

/** 批量任务步骤徽章：第 i / N 步，带转圈；hide 时移除。 */
function setStepBadge(sel, i, total, text) {
  const node = typeof sel === 'string' ? $(sel) : sel;
  if (!node) return;
  if (i === null || i === undefined) { node.hidden = true; node.innerHTML = ''; return; }
  node.hidden = false;
  node.innerHTML = '';
  const spin = el('i', 'busy-spinner');
  node.appendChild(spin);
  node.appendChild(el('span', null, String(text || '正在处理') + ' ' + i + ' / ' + total));
}

/** 阅卷环形进度：环形 r=18，周长约 113.1；done/total 实时推进，结束隐藏。 */
const RUN_RING_CIRCUMFERENCE = 2 * Math.PI * 18;
let runProgressTimer = null;
let runPrepTimer = null;

function formatRunDuration(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s < 60) return s + ' 秒';
  return Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒';
}

function stopRunProgressTimer() {
  if (runProgressTimer) clearInterval(runProgressTimer);
  runProgressTimer = null;
}

function refreshRunProgressDetail() {
  const wrap = $('#runProgress');
  const detail = $('#runProgressDetail');
  if (!wrap || !detail || wrap.hidden || wrap.dataset.timed !== '1' || !state.runStartedAt) return;
  const elapsed = (Date.now() - state.runStartedAt) / 1000;
  const done = Number(state.runProgress && state.runProgress.done) || 0;
  const total = Number(state.runProgress && state.runProgress.total) || 0;
  // 预计剩余只在「完成数推进」时重算并下调；等待期间（done 不变、elapsed 增长）沿用上次值，
  // 避免分批提交时秒数越等越大的错觉。新一轮阅卷（runStartedAt 变化）或 done 回退时重置。
  const st = refreshRunProgressDetail;
  if (st._run !== state.runStartedAt) { st._run = state.runStartedAt; st._lastDone = 0; st._lastEta = null; }
  let estimate = '正在处理，暂无法预计剩余';
  const titleNode = $('#runProgressTitle');
  if (titleNode && titleNode.textContent === '正在准备阅卷') {
    estimate = '准备完成后显示预计剩余';
  } else if (done > 0 && done < total) {
    if (done >= st._lastDone) {
      const raw = (elapsed / done) * (total - done);
      // 单调不增：新估计不得大于上一次（除非是本轮第一次或 done 增加后的真实下降）
      if (st._lastEta != null && raw > st._lastEta) estimate = '预计还需 ' + formatRunDuration(st._lastEta) + '（仅供参考）';
      else { st._lastEta = raw; estimate = '预计还需 ' + formatRunDuration(raw) + '（仅供参考）'; }
      st._lastDone = done;
    } else {
      estimate = st._lastEta != null ? ('预计还需 ' + formatRunDuration(st._lastEta) + '（仅供参考）') : '正在处理，暂无法预计剩余';
    }
  } else if (done > 0 && done >= total) {
    estimate = '正在整理最终结果';
  }
  detail.textContent = (wrap.dataset.baseDetail || '') + ' · 已用 ' + formatRunDuration(elapsed) + ' · ' + estimate;
}
refreshRunProgressDetail._run = 0;
refreshRunProgressDetail._lastDone = 0;
refreshRunProgressDetail._lastEta = null;

function armPrepNotice(message) {
  if (runPrepTimer) clearTimeout(runPrepTimer);
  setNotice(message, '', 'run');
  runPrepTimer = setTimeout(() => {
    runPrepTimer = null;
    if (state.runStage !== 'preparing') return;
    setNotice('正在读取答题卡并整理题目区域；份数多时可能需要几分钟，请稍候，不用重复点击。', '', 'run');
  }, 20000);
}

function clearPrepNotice() {
  if (runPrepTimer) clearTimeout(runPrepTimer);
  runPrepTimer = null;
}

function setRunProgress(done, total, opts) {
  const wrap = $('#runProgress');
  if (!wrap) return;
  const o = opts || {};
  if (o.hide) {
    wrap.hidden = true;
    stopRunProgressTimer();
    taskBar.hide(); // U1：任务结束，底部状态条一并收起
    return;
  }
  wrap.hidden = false;
  const actualTotal = Math.max(0, Number(total) || 0);
  const denominator = Math.max(1, actualTotal);
  const d = Math.max(0, Math.min(denominator, Number(done) || 0));
  // U1：把阅卷进度同步到常驻底部状态条（跨模块/面板不消失，带取消）。
  const running = (o.title || '正在阅卷').indexOf('完成') < 0;
  if (running) {
    taskBar.update({ kind: 'grading', name: o.title || '正在阅卷', done: d, total: actualTotal, cancelable: true, onCancel: () => stopGrading() });
  } else {
    taskBar.update({ kind: 'grading', name: o.title || '阅卷完成', done: d, total: actualTotal, cancelable: false });
    setTimeout(() => taskBar.hide(), 2500);
    // 快速模式第 5 步：批完后刷新顶栏，让「批完了，查看成绩」的 ✓ 与判据同步。
    if (state.quick && state.quick.active) renderQuickBar();
  }
  const pct = Math.round((d / denominator) * 100);
  const ring = $('#runProgressRing');
  if (ring) ring.setAttribute('stroke-dashoffset', String(RUN_RING_CIRCUMFERENCE * (1 - d / denominator)));
  const pctEl = $('#runProgressPct');
  if (pctEl) pctEl.textContent = pct + '%';
  const bar = $('#runProgressBar');
  if (bar) bar.style.width = pct + '%';
  const title = $('#runProgressTitle');
  if (title) title.textContent = o.title || '正在阅卷';
  const detail = $('#runProgressDetail');
  wrap.dataset.baseDetail = o.detail || ('已完成 ' + d + ' / ' + actualTotal + ' 份答题卡');
  wrap.dataset.timed = (o.title === '正在阅卷' || o.title === '正在重新阅卷' || o.title === '正在准备阅卷') ? '1' : '0';
  if (detail) detail.textContent = wrap.dataset.baseDetail;
  if (wrap.dataset.timed === '1') {
    refreshRunProgressDetail();
    if (!runProgressTimer) runProgressTimer = setInterval(refreshRunProgressDetail, 1000);
  } else {
    stopRunProgressTimer();
  }
}

/* ------------------------- 触发式说明卡片 ------------------------- */

let tipTarget = null;
let tipHideTimer = null;

function infoTipLayer() {
  let layer = $('#infoTipLayer');
  if (!layer) {
    layer = el('div', 'ui-tip');
    layer.id = 'infoTipLayer';
    layer.hidden = true;
    document.body.appendChild(layer);
  }
  return layer;
}

function setInfoTip(node, text) {
  if (!node) return;
  const value = String(text == null ? '' : text);
  node.dataset.tip = value;
  node.setAttribute('aria-label', value || '说明');
}

function infoTipNode(text) {
  const node = el('span', 'info-tip');
  node.tabIndex = 0;
  node.setAttribute('role', 'note');
  setInfoTip(node, text);
  return node;
}

function placeInfoTip(target) {
  const layer = infoTipLayer();
  const text = target && target.dataset ? String(target.dataset.tip || '') : '';
  if (!target || !text) { hideInfoTip(); return; }
  layer.textContent = text;
  layer.hidden = false;
  const r = target.getBoundingClientRect();
  const box = layer.getBoundingClientRect();
  let left = r.left + r.width / 2 - box.width / 2;
  left = Math.max(10, Math.min(left, window.innerWidth - box.width - 10));
  let top = r.bottom + 8;
  if (top + box.height > window.innerHeight - 10) top = r.top - box.height - 8;
  top = Math.max(10, Math.min(top, window.innerHeight - box.height - 10));
  layer.style.left = Math.round(left) + 'px';
  layer.style.top = Math.round(top) + 'px';
}

function showInfoTip(target) {
  clearTimeout(tipHideTimer);
  if (tipTarget && tipTarget !== target) tipTarget.setAttribute('aria-expanded', 'false');
  tipTarget = target;
  target.setAttribute('aria-expanded', 'true');
  placeInfoTip(target);
}

function hideInfoTip(immediate) {
  clearTimeout(tipHideTimer);
  const doHide = () => {
    if (tipTarget) tipTarget.setAttribute('aria-expanded', 'false');
    tipTarget = null;
    const layer = $('#infoTipLayer');
    if (layer) layer.hidden = true;
  };
  if (immediate) doHide();
  else tipHideTimer = setTimeout(doHide, 90);
}

function initInfoTips() {
  infoTipLayer();
  document.addEventListener('pointerover', (e) => {
    const t = e.target.closest && e.target.closest('.info-tip');
    if (t) showInfoTip(t);
  });
  document.addEventListener('pointerout', (e) => {
    const t = e.target.closest && e.target.closest('.info-tip');
    if (t && (!e.relatedTarget || !t.contains(e.relatedTarget))) hideInfoTip();
  });
  document.addEventListener('focusin', (e) => {
    const t = e.target.closest && e.target.closest('.info-tip');
    if (t) showInfoTip(t);
  });
  document.addEventListener('focusout', (e) => {
    const t = e.target.closest && e.target.closest('.info-tip');
    if (t) hideInfoTip();
  });
  document.addEventListener('pointerdown', (e) => {
    const t = e.target.closest && e.target.closest('.info-tip');
    if (t) {
      e.preventDefault();
      e.stopPropagation();
      showInfoTip(t);
      return;
    }
    if (tipTarget) hideInfoTip(true);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tipTarget) hideInfoTip(true);
  });
  window.addEventListener('scroll', () => hideInfoTip(true), true);
  window.addEventListener('resize', () => hideInfoTip(true));
}

/* ------------------------- 通用工具 ------------------------- */

function logUiError(scope, error) {
  console.warn('[文砚判] ' + scope, error);
}

/* 未捕获异常的显式出口：桌面版没有 devtools，以前启动期一抛错就只剩「界面完整、
   按钮全失灵」，用户无从知道发生过什么。这里兜住同步异常与 Promise 拒绝，
   提示走 toast（单槽位，所以同文案 4s 内不重发、15s 内最多弹 5 条，超量只进 console）。 */
const UI_ERR_WINDOW_SAME_MS = 4000;
const UI_ERR_BURST_MS = 15000;
const UI_ERR_BURST_MAX = 5;
let uiErrLast = null;
let uiErrBurst = { start: 0, count: 0 };
function reportUiError(scope, error) {
  console.error('[文砚判] ' + scope, error);
  const msg = String((error && (error.message || error.reason || error.toString && error.toString())) || error || '未知错误').slice(0, 120);
  const now = Date.now();
  if (uiErrLast && uiErrLast.msg === msg && now - uiErrLast.at < UI_ERR_WINDOW_SAME_MS) return;
  uiErrLast = { msg, at: now };
  if (now - uiErrBurst.start > UI_ERR_BURST_MS) uiErrBurst = { start: now, count: 0 };
  uiErrBurst.count++;
  if (uiErrBurst.count > UI_ERR_BURST_MAX) return;
  try { toast(scope + '：' + msg, 'err', 6000); } catch (e) { /* toast 自身不可用时只留 console */ }
}
// 不带 capture：资源加载错误不冒泡，这里只会收到真正的未捕获 JS 异常。
window.addEventListener('error', (e) => reportUiError('界面异常', e.error || e.message));
window.addEventListener('unhandledrejection', (e) => reportUiError('界面异常', e.reason));

function toast(msg, kind, duration) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (kind ? ' ' + kind : '');
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, Number(duration) || 3200);
}

/**
 * 带一个动作按钮的 toast（U5 撤销 / U3 轻量确认回执共用）。
 * 按钮存活时间与 toast 一致，过期随 toast 消失即视为不可再操作。
 * 只支持单个动作，避免把 toast 变成对话框；复杂确认走 confirmCard。
 */
/** 撤销类 toast 的统一存活时长（毫秒）：够点「撤销」，又不至于长期霸占屏幕。 */
const UNDO_TOAST_MS = 5000;
function toastWithAction(msg, kind, duration, actionLabel, onAction) {
  const t = $('#toast');
  t.className = 'toast toast-with-action' + (kind ? ' ' + kind : '');
  t.textContent = '';
  const span = el('span', 'toast-msg', msg);
  t.appendChild(span);
  const btn = el('button', 'toast-action', actionLabel);
  btn.type = 'button';
  btn.tabIndex = 0;
  btn.addEventListener('click', () => {
    t.hidden = true;
    clearTimeout(toast._t);
    try { onAction && onAction(); } catch (e) { logUiError('操作按钮', e); }
  });
  t.appendChild(btn);
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, Number(duration) || UNDO_TOAST_MS);
}

/** 统一防抖（U2）：搜索框 / 分值输入 / 批量填写共用，避免各处手写 setTimeout。 */
function debounce(fn, wait) {
  const ms = Number(wait) || 200;
  let timer = null;
  const wrapped = function () {
    const args = arguments, ctx = this;
    clearTimeout(timer);
    timer = setTimeout(() => { fn.apply(ctx, args); }, ms);
  };
  wrapped.cancel = () => { clearTimeout(timer); };
  wrapped.flush = function () { clearTimeout(timer); fn.apply(this, arguments); };
  return wrapped;
}

/** 统计阈值归一：限制在 0–1 的比率，非法值回退默认。 */
function clampRatio(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : dflt;
}

/** 给动态生成的可点击行补 tabindex + Enter/空格双绑定（U4），照搬 .wf-node 的写法。 */
function makeRowKeyboardAccessible(node, onActivate, ariaLabel) {
  if (!node) return node;
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
  if (ariaLabel) node.setAttribute('aria-label', ariaLabel);
  if (node._kbdBound) return node;
  node._kbdBound = true;
  node.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault();
    onActivate(e);
  });
  return node;
}

/** U2：缩略图进入视口才解码（IntersectionObserver，rootMargin 200px 预取）。 */
let thumbIO = null;
function lazyObserve(img) {
  if (!('IntersectionObserver' in window)) { img.src = img.dataset.src; return; }
  if (!thumbIO) {
    thumbIO = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (!en.isIntersecting) return;
        const el2 = en.target;
        if (el2.dataset.src) { el2.src = el2.dataset.src; delete el2.dataset.src; }
        thumbIO.unobserve(el2);
      });
    }, { rootMargin: '200px' });
  }
  thumbIO.observe(img);
}

/**
 * 应用内确认卡片（U3 不可逆动作）。写明"会发生什么 + 能不能撤回 + 撤回入口"，
 * 而不是浏览器原生 confirm 的"确定/取消"。返回 Promise<boolean>。
 */
function confirmCard(opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    const mask = $('#confirmCardMask');
    if (!mask) { resolve(window.confirm(o.title || '确认操作')); return; }
    const title = $('#confirmCardTitle'), body = $('#confirmCardBody'),
      ok = $('#confirmCardOk'), cancel = $('#confirmCardCancel');
    if (title) title.textContent = o.title || '确认操作';
    if (body) body.innerHTML = '';
    if (body) {
      (Array.isArray(o.lines) ? o.lines : [o.body || '']).filter(Boolean).forEach((line) => {
        body.appendChild(el('p', 'cc-line', line));
      });
    }
    if (ok) { ok.textContent = o.okLabel || '确认'; ok.className = 'btn ' + (o.danger === false ? 'btn-step' : 'btn-danger'); }
    if (cancel) cancel.textContent = o.cancelLabel || '取消';
    mask.hidden = false;
    const done = (val) => { mask.hidden = true; ok.onclick = null; cancel.onclick = null; resolve(val); };
    if (ok) ok.onclick = () => done(true);
    if (cancel) cancel.onclick = () => done(false);
    mask.onclick = (e) => { if (e.target === mask) done(false); };
    if (ok) ok.focus();
  });
}

/* ------------------------- U1 常驻底部任务状态条 -------------------------
 * 固定在窗口底部的细条，切模块 / 切面板都不消失；承载批量阅卷、OCR/对齐冷启、助手批量生成。
 * 无任务时整条收起不占空间；竖向开销约 30px；带 role=status / aria-live=polite 供辅助技术读取。
 * 进度型提示统一走这里，一次性提示仍用 toast，避免同一信息两处重复。
 */
function fmtElapsed(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(s / 60), sec = s % 60;
  return (m > 0 ? m + ' 分 ' : '') + sec + ' 秒';
}
const taskBar = {
  state: null, timer: null,
  show(o) {
    this.state = Object.assign({ kind: '', name: '', done: 0, total: 0, startedAt: Date.now(), cancelable: false, onCancel: null, eta: null }, o || {});
    if (!this.state.startedAt) this.state.startedAt = Date.now();
    this.render();
    const bar = $('#taskStatusBar'); if (bar) bar.hidden = false;
    document.body.classList.add('has-task-bar');
    this.ensureTimer();
  },
  update(o) {
    if (!this.state) return this.show(o);
    Object.assign(this.state, o || {});
    this.render(); this.ensureTimer();
  },
  render() {
    const bar = $('#taskStatusBar'); if (!bar || !this.state) return;
    const s = this.state;
    const hasTotal = Number(s.total) > 0;
    const countTxt = hasTotal ? (s.done + ' / ' + s.total) : (s.done + ' 项');
    const etaTxt = s.eta ? (' · 预计剩余 ' + fmtElapsed(s.eta)) : '';
    bar.querySelector('#tsbName').textContent = s.name || '任务进行中';
    bar.querySelector('#tsbCount').textContent = countTxt;
    bar.querySelector('#tsbElapsed').textContent = '已耗时 ' + fmtElapsed(Date.now() - s.startedAt) + etaTxt;
    const cancel = bar.querySelector('#tsbCancel');
    cancel.hidden = !s.cancelable;
    const pct = hasTotal ? Math.min(100, Math.round((s.done / s.total) * 100)) : 0;
    bar.querySelector('#tsbBar').style.width = pct + '%';
  },
  ensureTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => { if (this.state) this.render(); else this.stopTimer(); }, 1000);
  },
  stopTimer() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
  hide() {
    this.state = null; this.stopTimer();
    const bar = $('#taskStatusBar'); if (bar) bar.hidden = true;
    document.body.classList.remove('has-task-bar');
  }
};
function taskBarCancel() {
  const s = taskBar.state; if (!s) return;
  const cb = s.onCancel; taskBar.hide();
  try { cb && cb(); } catch (e) { logUiError('任务取消', e); }
}

/**
 * 保存到本机失败时的统一提示。
 * 浏览器空间不足 / 禁止保存时，之前 quietly 忽略会让老师误以为内容已存好。
 * 这里首次给出醒目的通俗提示，顶部留一个常驻标记，点击可看处理办法。
 */
function storageWarn() {
  const first = !storageWarn.shown;
  storageWarn.shown = true;
  storageWarn.count = (storageWarn.count || 0) + 1;
  const chip = $('#storageChip');
  if (chip) {
    chip.hidden = false;
    const t = $('#storageChipText');
    if (t) t.textContent = '保存异常' + (storageWarn.count > 1 ? '（' + storageWarn.count + ' 次）' : '');
  }
  if (first) {
    toast('注意：刚才的修改没能保存到这台电脑。请点右上角「保存异常」看处理办法，避免关闭后丢失。', 'err', 8000);
  }
}

/** 点击顶部「保存异常」标记时给出的通俗说明。 */
function storageHelp() {
  toast('本机暂时存不下新内容了。建议：①点「评分结果 → 导出 JSON / 导出规则 JSON」把已有内容存成文件备份；②清理浏览器空间或换用桌面版；③关闭程序前请先导出。内容只在当前打开期间有效。', 'err', 10000);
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

/** 人工校正的持久化上限：防止逐题校正文本把 localStorage 撑爆。 */
const CORR_MAX_GROUPS = 1000; // 500 份答卷及其旧版键
const CORR_MAX_QIDS = 400;

/** 清洗人工校正数据：白名单字段 + 数量/字数封顶。旧数据（随机 group.id 键）原样保留键名，不丢内容。 */
function normalizeCorrections(src) {
  const out = {};
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
  Object.keys(src).slice(0, CORR_MAX_GROUPS).forEach((key) => {
    const group = src[key];
    if (!group || typeof group !== 'object' || Array.isArray(group)) return;
    const clean = {};
    Object.keys(group).slice(0, CORR_MAX_QIDS).forEach((qid) => {
      const c = group[qid];
      if (!c || typeof c !== 'object' || Array.isArray(c)) return;
      const score = Number(c.score);
      clean[String(qid).slice(0, 80)] = {
        answer: clipText(c.answer, 8000),
        score: Number.isFinite(score) ? score : 0,
        status: clipText(c.status, 24),
        note: clipText(c.note, 2000)
      };
    });
    if (Object.keys(clean).length) out[String(key).slice(0, 200)] = clean;
  });
  return out;
}

/* ---- 内置默认长期记忆（新装用户默认自带并启用） ----
 * 每条有稳定 id，幂等注入：已存在（含被用户编辑/停用）则不重复添加；
 * 用户删除后 id 进入 dismissed 名单（随设置持久化），重启不再复活。
 * 条目本身与手动记忆同权：可编辑、停用、改类、删除。 */
const BUILTIN_MEMORY_ITEMS = [
  {
    id: 'builtin-qid-split',
    category: 'qid',
    text: '题号识别规则：当一道大题（如16题）下存在（1）（2）（3）等小问编号时，必须拆分为独立的小题题号（如16（1）、16（2）、16（3）），不得再识别出单独的大题题号"16"；只有当题号后不存在小问编号、整题只有一个问时（如18题），才以单独题号表示。'
  },
  {
    id: 'builtin-qid-display-only',
    category: 'qid',
    text: '严格以试卷批改区实际显示的题号为准，不在批改区生成多余的题目材料和答案。'
  }
];
const BUILTIN_MEM_DISMISS_KEY = 'answer-sheet-grader.builtinMemoryDismissed';

/** 读入被用户删除过的内置记忆 id 名单（防复活）。 */
function loadBuiltinMemDismissed() {
  try {
    const list = JSON.parse(localStorage.getItem(BUILTIN_MEM_DISMISS_KEY) || '[]');
    return Array.isArray(list) ? list.map((x) => String(x)) : [];
  } catch (e) { return []; }
}

function saveBuiltinMemDismissed(list) {
  try { localStorage.setItem(BUILTIN_MEM_DISMISS_KEY, JSON.stringify(list)); } catch (e) { /* noop */ }
}

/** 幂等注入内置默认记忆；返回是否有新增（需要 saveSettings）。 */
function ensureBuiltinMemoryItems(memory) {
  if (!memory || !Array.isArray(memory.items)) return false;
  const dismissed = loadBuiltinMemDismissed();
  let added = false;
  BUILTIN_MEMORY_ITEMS.forEach((b) => {
    if (memory.items.some((x) => x && x.id === b.id)) return;      // 已存在（可能被编辑过，尊重用户版本）
    if (dismissed.indexOf(b.id) >= 0) return;                       // 用户删过，不复活
    const item = {
      id: b.id,
      category: window.MemoryStore ? window.MemoryStore.categoryOf(b.category, memory) : b.category,
      text: b.text,
      source: 'builtin',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      enabled: true
    };
    memory.items.push(item);
    added = true;
  });
  if (added && window.MemoryStore) window.MemoryStore.syncLegacy(memory);
  return added;
}

/** 清洗助手持久化数据：只允许白名单字段，按条数与字数封顶。 */
function normalizeAssistantState(src) {
  const out = { memory: { habits: '', rules: '', items: [] }, history: [], drafts: [], pendingMemory: null };
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
  const MS = window.MemoryStore;
  const mem = src.memory && typeof src.memory === 'object' ? src.memory : {};
  out.memory = MS ? MS.normalizeMemory(mem) : { habits: clipText(mem.habits, 4000), rules: clipText(mem.rules, 4000), items: [] };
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
        applied: !!d.applied,
        createdAt: Number(d.createdAt) || Date.now()
      }))
      .filter((d) => d.qid.trim());
  }
  const pm = src.pendingMemory && typeof src.pendingMemory === 'object' ? src.pendingMemory : null;
  if (pm) {
    const suggestions = MS ? MS.normalizeSuggestions(pm.suggestions || pm) : [];
    if (suggestions.length) out.pendingMemory = { suggestions };
  }
  return out;
}

function normalizePdfPagesPerSheet(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 2 && n <= 999 ? n : 2;
}

function loadSettings() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch (e) { saved = null; }
  if (saved) {
    if (saved.channel && window.WenyanRecovery) saved.channel = window.WenyanRecovery.unpack(saved.channel);
    Object.assign(state.channel, saved.channel || {});
    // 接入存档（1.3.0）：先恢复「当前用的是哪条存档」，再按白名单清洗存档列表。
    state.channelProfileId = clipText(String(saved.channelProfileId || ''), 40);
    loadChannelProfiles();
    loadQuestionChannels();
    Object.assign(state.grading, saved.grading || {});
    Object.assign(state.image, saved.image || {});
    if (saved.align && typeof saved.align === 'object') {
      state.align.enabled = !!saved.align.enabled;
      state.align.minCorrelation = Math.min(0.99, Math.max(0.5, Number(saved.align.minCorrelation) || 0.85));
      state.align.maxSide = Math.min(4000, Math.max(600, Number(saved.align.maxSide) || 1600));
      state.align.motion = saved.align.motion === 'homography' ? 'homography' : 'affine';
    }
    if (saved.reference) Object.assign(state.reference, saved.reference || {});
    if (saved.assistant) state.assistant = normalizeAssistantState(saved.assistant);
    if (saved.sidebarFlow && typeof saved.sidebarFlow === 'object') {
      state.sidebarFlow.assistantExpanded = saved.sidebarFlow.assistantExpanded === true;
    }
    // 人工校正：跨重启保留。旧随机 group.id 键一并读回（不丢旧值），新写入统一用稳定键。
    if (saved.corrections) state.corrections = normalizeCorrections(saved.corrections);
    if (saved.theme) state.theme = saved.theme;
    if (typeof saved.accent === 'string' && saved.accent.trim()) state.accent = saved.accent.trim();
    if (typeof saved.rosterAutoAdopt === 'boolean') state.rosterAutoAdopt = saved.rosterAutoAdopt;
    if (saved.stats && typeof saved.stats === 'object') {
      const s = saved.stats;
      state.stats.passLine = clampRatio(s.passLine, 0.6);
      state.stats.excellentLine = clampRatio(s.excellentLine, 0.85);
      state.stats.weakThreshold = clampRatio(s.weakThreshold, 0.6);
      state.stats.minQuestions = Math.max(1, Math.min(50, Number(s.minQuestions) || 2));
      state.stats.histBuckets = (Number(s.histBuckets) === 5 || Number(s.histBuckets) === 10) ? Number(s.histBuckets) : 6;
    }
    if (typeof saved.updateUrl === 'string' && saved.updateUrl.trim()) state.updateUrl = saved.updateUrl.trim();
    // PDF 多页处理方式：旧 merge 迁移为 chunk + 999（保持"全部并入"原行为）
    if (saved.pdfPagesPerSheet !== undefined) state.pdfPagesPerSheet = normalizePdfPagesPerSheet(saved.pdfPagesPerSheet);
    if (saved.pdfPageMode === 'merge') {
      state.pdfPageMode = 'chunk';
      state.pdfPagesPerSheet = 999;
    } else if (saved.pdfPageMode === 'separate' || saved.pdfPageMode === 'chunk') {
      state.pdfPageMode = saved.pdfPageMode;
      if (state.pdfPageMode === 'chunk' && saved.pdfPagesPerSheet === undefined) state.pdfPagesPerSheet = 2;
    }
    if (saved.archive && typeof saved.archive === 'object') {
      state.archive.lastExamName = String(saved.archive.lastExamName || '');
      state.archive.lastScope = {
        stage: STAGES.indexOf(String((saved.archive.lastScope || {}).stage || '').trim()) >= 0 ? String(saved.archive.lastScope.stage).trim() : '',
        subject: SUBJECTS.indexOf(String((saved.archive.lastScope || {}).subject || '').trim()) >= 0 ? String(saved.archive.lastScope.subject).trim() : ''
      };
    }
    if (saved.currentTask && saved.currentTask.id) {
      state.currentTask = {
        id: String(saved.currentTask.id),
        examName: String(saved.currentTask.examName || '未命名考试'),
        createdAt: Number(saved.currentTask.createdAt) || Date.now(),
        updatedAt: Number(saved.currentTask.updatedAt) || Date.now(),
        imagesCleaned: !!saved.currentTask.imagesCleaned,
        cleanedAt: Number(saved.currentTask.cleanedAt) || 0
      };
    }
    // 断点续评落点：结构不对就丢掉，宁可退回第一份也不跳到一个不存在的卡上。
    const qr = saved.qmarkResume;
    state.qmarkResume = (qr && typeof qr === 'object' && typeof qr.key === 'string' && qr.key.trim())
      ? { task: clipText(String(qr.task || ''), 80), key: clipText(qr.key, 200) }
      : null;
  }
  if (!state.grading.questions || !state.grading.questions.length) {
    state.grading.questions = [];
  }
  // 旧数据自愈：把遗留 / 非法题型值（如 essay）归一化为合法评分方式，
  // 否则行内判分方式按钮会渲染成空文字（隐形按钮），判分链路也会走错分支。
  state.grading.questions.forEach((q) => {
    if (!q || typeof q !== 'object') return;
    q.type = normalizeQuestionType(q.type);
  });
  if (!state.grading.materials || typeof state.grading.materials !== 'object' || Array.isArray(state.grading.materials)) {
    state.grading.materials = {};
  }
  // 学科 / 学段（1.2.26 起会写进模型提示词）：旧数据与非法值一律归为空，下拉默认「未选择」。
  state.grading.subject = SUBJECTS.indexOf(String(state.grading.subject || '').trim()) >= 0
    ? String(state.grading.subject).trim() : '';
  state.grading.stage = STAGES.indexOf(String(state.grading.stage || '').trim()) >= 0
    ? String(state.grading.stage).trim() : '';
  if (!Array.isArray(state.reference.items)) state.reference.items = [];
  state.reference.items = state.reference.items
    .filter((it) => it && typeof it === 'object' && !Array.isArray(it))
    .map((it) => ({
      ...it,
      qid: String(it.qid || '').slice(0, 80),
      standard: clipText(it.standard, 8000),
      rubric: clipText(it.rubric, 12000),
      edited: !!it.edited,
      syncedFromAssistant: !!it.syncedFromAssistant,
      assistantUpdated: !!it.assistantUpdated,
      assistantStandard: clipText(it.assistantStandard, 8000),
      assistantRubric: clipText(it.assistantRubric, 12000)
    }));
  state.reference.running = false;   // 刷新后不允许停留在"生成中"状态
  state.assistant = normalizeAssistantState(state.assistant);
  // 内置默认长期记忆：新装/升级用户幂等注入（用户删除过的不复活）
  if (ensureBuiltinMemoryItems(state.assistant.memory)) {
    try { saveSettings(); } catch (e) { /* noop */ }
  }
  if (!state.omr || typeof state.omr !== 'object' || Array.isArray(state.omr)) {
    state.omr = { questionCount: 15, optionCount: 4, scores: [], answerKey: '', grid: null, groupId: null, preview: [], locatedBoxes: null, mode: 'bubble' };
  }
  if (!('locatedBoxes' in state.omr)) state.omr.locatedBoxes = null;
  // 手写表格是后加模式，默认关在填涂框上，老档案行为不变。
  if (state.omr.mode !== 'hand' && state.omr.mode !== 'bubble') state.omr.mode = 'bubble';
  // 多页底稿的当前页（2.2.2）：非法值归 1，老档案没有该字段时行为与旧一致。
  state.omr.page = Math.max(1, Math.round(Number(state.omr.page) || 1));
  if (!Number.isFinite(Number(state.omr.selQid)) || Number(state.omr.selQid) < 0) state.omr.selQid = 0;
  if (state.omr.filter !== 'warn') state.omr.filter = 'all';
  state.omr.questionCount = Math.max(1, Math.min(100, Number(state.omr.questionCount) || 15));
  state.omr.optionCount = Math.max(2, Math.min(8, Number(state.omr.optionCount) || 4));
  if (!Array.isArray(state.omr.scores) || state.omr.scores.length !== state.omr.questionCount) {
    state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
  }
  state.omr.rules = normalizeOmrRules(state.omr.rules, state.omr.questionCount, state.omr.scores);
  state.omr.regions = normalizeOmrRegions(state.omr.regions, state.omr.grid, state.omr.locatedBoxes);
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
  // 壁纸独立于 settings.v1 存（见 WALL_KEY），且要在 accent 恢复之后校验跟随态是否还有壁纸可跟
  loadWallpaper();
  applyWallpaper();
  // 名册库独立键装载（2.3.0）：跨考试共用，不随任务清空
  loadRosterLib();
}

// 答卷以任务内持久页 ID 关联；只在能唯一对应时迁移旧文件名键。
function legacySheetKey(group) {
  return String(group.name || '').trim().replace(/\.[^.]+$/, '').toLowerCase() + '#' + Math.max(1,group.files?.length || 1);
}
function annoKeyOf(group) {
  if (!group) return '';
  const first = group.files?.[0];
  const old = legacySheetKey(group);
  if (!first?.id) return old;
  const key = 'sheet:' + (first.sheetId || first.id) + ':' + group.files.length;
  for (const map of [state.corrections, state.annotate.byGroup]) {
    if (!map || !map[old] || map[key]) continue;
    if (buildAllGroups().filter(g => legacySheetKey(g) === old).length === 1 && !first.sha256) {
      map[key] = map[old]; delete map[old];
    } else if (!first.legacyConflict) {
      first.legacyConflict = true;
      toast('有旧标注或校正无法唯一匹配，未自动套用，请核对《' + group.name + '》。','warn',8000);
    }
  }
  return key;
}

async function fileDigest(file) {
  if (!globalThis.crypto?.subtle || !file.slice) return '';
  const hash = async data => new Uint8Array(await crypto.subtle.digest('SHA-256',data));
  const chunks = [];
  for (let i=0;i<file.size;i+=4194304) chunks.push(...await hash(await file.slice(i,i+4194304).arrayBuffer()));
  return Array.from(await hash(new Uint8Array(chunks)), v=>v.toString(16).padStart(2,'0')).join('');
}

/** 载入逐卡标注（localStorage）。 */
function loadAnnotations() {
  try {
    const raw = JSON.parse(localStorage.getItem(ANNO_KEY) || '{}');
    state.annotate.byGroup = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  } catch (e) { state.annotate.byGroup = {}; }
  try {
    const raw = JSON.parse(localStorage.getItem(ANNO_BINDING_KEY) || '{}');
    state.annotate.templateBindings = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  } catch (e) { state.annotate.templateBindings = {}; }
}

/** 保存逐卡标注与任务级模板绑定到 localStorage，并同步触发任务归档写回。 */
function saveAnnotations() {
  try { localStorage.setItem(ANNO_KEY, JSON.stringify(state.annotate.byGroup)); }
  catch (e) { storageWarn(); }
  try { localStorage.setItem(ANNO_BINDING_KEY, JSON.stringify(state.annotate.templateBindings || {})); }
  catch (e) { storageWarn(); }
  // P0 修复：标注原先只进 localStorage，不进任务归档。桌面版重启后
  // loadArchivedTask 用归档快照的 byGroup 整体覆盖内存值 → 本次标注丢失，
  // 且判分用的区域口径回退到旧标注。所有标注写入都经此出口，统一触发归档写回。
  // scheduleArchiveSave 自带 taskSnapshotReady 门禁，启动空壳态不会误写。
  scheduleArchiveSave();
}

/** 当前任务的绑定存储 key；无任务时用固定 key，保证浏览器模式也能工作。 */
function annoBindingKey() {
  return String((state.currentTask && state.currentTask.id) || '__no_task__');
}

/** 取当前任务生效的模板绑定：归档快照优先，localStorage 兜底。 */
function currentTemplateBinding() {
  const inMem = state.annotate.templateBinding;
  if (inMem && Array.isArray(inMem.regions)) return inMem;
  if (!state.currentTask?.id) return null;
  const found = state.annotate.templateBindings && state.annotate.templateBindings[annoBindingKey()];
  return found && Array.isArray(found.regions) ? found : null;
}

/** 把某份模板快照绑定为当前任务的统一口径。 */
function bindTaskTemplate(tpl) {
  if (!tpl || !Array.isArray(tpl.regions)) return null;
  const binding = {
    templateId: String(tpl.id || ''),
    name: String(tpl.name || '未命名模板'),
    regions: tpl.regions.map((r) => ({
      qid: r.qid, page: r.page, x: r.x, y: r.y, w: r.w, h: r.h, part: r.part
    })),
    boundAt: Date.now()
  };
  state.annotate.templateBinding = binding;
  if (!state.annotate.templateBindings) state.annotate.templateBindings = {};
  state.annotate.templateBindings[annoBindingKey()] = binding;
  saveAnnotations();
  scheduleArchiveSave();
  return binding;
}

/** 删除任务时清理对应绑定，避免旧任务残留。 */
function clearTaskTemplateBinding(taskId) {
  const key = String(taskId || '');
  if (!key || !state.annotate.templateBindings) return;
  delete state.annotate.templateBindings[key];
  saveAnnotations();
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
  } catch (e) { storageWarn(); }
}

function saveSettings() {
  try {
    const payload = {
      channel: { ...state.channel },
      // 存档本体存在独立键里（见 CHANNEL_PROFILES_KEY），这里只记当前生效的是哪一条。
      channelProfileId: String(state.channelProfileId || ''),
      grading: { ...state.grading },
      image: { ...state.image },
      align: {
        enabled: !!state.align.enabled,
        minCorrelation: Number(state.align.minCorrelation) || 0.85,
        maxSide: Number(state.align.maxSide) || 1600,
        motion: state.align.motion === 'homography' ? 'homography' : 'affine'
      },
      reference: { ...state.reference },
      assistant: normalizeAssistantState(state.assistant),
      sidebarFlow: { assistantExpanded: !!state.sidebarFlow.assistantExpanded },
      corrections: normalizeCorrections(state.corrections),
      // 人工阅卷看到哪一份了：下次开窗直接接上，不影响任何成绩。
      qmarkResume: state.qmarkResume && state.qmarkResume.key
        ? { task: clipText(String(state.qmarkResume.task || ''), 80), key: clipText(String(state.qmarkResume.key), 200) }
        : null,
      omr: { ...state.omr },
      theme: state.theme,
      accent: state.accent,
      rosterAutoAdopt: !!state.rosterAutoAdopt,
      columnMode: state.columnMode,
      stats: { ...state.stats },
      updateUrl: String(state.updateUrl || '').trim(),
      pdfPageMode: state.pdfPageMode,
      pdfPagesPerSheet: normalizePdfPagesPerSheet(state.pdfPagesPerSheet),
      archive: { lastExamName: String(state.archive.lastExamName || ''), lastScope: { stage: String(state.archive.lastScope.stage || ''), subject: String(state.archive.lastScope.subject || '') } },
      currentTask: state.currentTask ? {
        id: state.currentTask.id,
        examName: state.currentTask.examName,
        createdAt: state.currentTask.createdAt,
        updatedAt: state.currentTask.updatedAt,
        imagesCleaned: !!state.currentTask.imagesCleaned,
        cleanedAt: state.currentTask.cleanedAt || 0
      } : null
    };
    if (!state.channel.rememberKey) payload.channel.apiKey = '';
    // 识别专用 Key 与主 Key 同策略：未勾选记住则不落盘。
    payload.channel.recognition = { ...(state.channel.recognition || {}) };
    if (!state.channel.rememberKey) payload.channel.recognition.apiKey = '';
    if (window.WenyanVault && !window.WenyanRecovery) throw new Error('密钥保护未就绪');
    if (window.WenyanRecovery) payload.channel = window.WenyanRecovery.pack(payload.channel);
    localStorage.setItem(LS_KEY, JSON.stringify(payload));
  } catch (e) {
    storageWarn();
  }
  // 归档落盘与 localStorage 是两条独立通道：即使 localStorage 写满/被禁用，
  // 任务数据也必须继续写入磁盘，不能被上面的异常跳过。
  scheduleArchiveSave();
}

/* ------------------------- 任务归档（桌面版） ------------------------- */

let archiveTimer = null;
let archiveFlushing = false;
let archiveDirty = false;
// 只有用户显式清空/删除到 0 份时才置起：允许用空快照覆盖已有档案。
// 启动阶段的空 state.files 不会置起，避免误清空归档。
let allowEmptyArchiveSave = false;

function archiveApi() {
  return (window.WenyanArchive && window.WenyanArchive.available) ? window.WenyanArchive : null;
}

function scheduleArchiveSave() {
  window.WYDesk?.checkpoint();
  const api = archiveApi();
  if (!api || !state.currentTask || !state.currentTask.id) return;
  // 启动空壳态：只有 currentTask 元数据、没有 state.files。此时写回会把
  // manifest.files / originalIndex 清空，导致重启后浏览区为空且无法继续。
  if (!state.taskSnapshotReady) return;
  archiveDirty = true;
  clearTimeout(archiveTimer);
  archiveTimer = setTimeout(() => { flushArchiveSave().catch(() => {}); }, 900);
}

/** 把当前任务写回磁盘：首次带原图，之后只更新 manifest。 */
async function flushArchiveSave() {
  const api = archiveApi();
  if (!api || !state.currentTask || !state.currentTask.id || !archiveDirty || archiveFlushing) return;
  // 双保险：即使脏标记来自旧调用路径，未持有完整文件快照时也绝不写盘。
  if (!state.taskSnapshotReady) { archiveDirty = false; return; }
  archiveFlushing = true;
  archiveDirty = false;
  let succeeded = false;
  try {
    const manifest = window.TaskArchive.buildManifest(state, state.currentTask);
    if (state.currentTask._pendingOriginals) {
      const descriptors = window.TaskArchive.collectOriginalDescriptors(state.files);
      await window.TaskArchive.saveTaskBatched(api, { examName: state.currentTask.examName, manifest, descriptors });
      delete state.currentTask._pendingOriginals;
    } else {
      const payload = { taskId: state.currentTask.id, manifest };
      // 显式清空才会带 intent；启动空壳态不会带，后端可据此拒绝误覆盖。
      if (allowEmptyArchiveSave && !state.files.length) payload.intent = 'replace-empty';
      const out = await api.updateTask(payload);
      if (!out || !out.ok) throw new Error((out && out.message) || '更新任务档案失败');
    }
    succeeded = true;
  } catch (e) {
    archiveDirty = true;
    logUiError('任务归档', e);
    toast('这次修改暂未保存到任务档案。请先导出 JSON 备份，再检查工作目录是否可写；当前阅卷结果仍在。', 'err', 8000);
  } finally {
    allowEmptyArchiveSave = false;
    archiveFlushing = false;
    // 竞态修复：写盘期间用户又编辑（archiveDirty 被重新置起），但 timer 已被消费，
    // 旧逻辑直接 return 且不重排，导致这批修改永远不落盘。只在成功后补排，
    // 失败时保留 dirty 由下次编辑或退出钩子重试，避免每 900ms 无限重试并反复报错。
    if (succeeded && archiveDirty) scheduleArchiveSave();
  }
}

async function createTaskFromImport(examName) {
  const api = archiveApi();
  if (!api) return;
  const now = Date.now();
  const cleanExamName = window.TaskArchive.sanitizeExamName(examName || `${new Date().toISOString().slice(0, 10)} 考试`);
  // lastExamName 不在这里更新：必须先确认落盘成功，避免失败导入留下幽灵默认值。
  state.currentTask = {
    id: window.TaskArchive.makeTaskId(),
    examName: cleanExamName,
    createdAt: now,
    updatedAt: now,
    imagesCleaned: false,
    cleanedAt: 0,
    _pendingOriginals: true
  };
  state.runResume = null; // 新任务不继承旧任务的阅卷进度（1.1.0）
  state.questionChannelRun = null; // 同理：按题指定接入的留痕属于本轮，不从上个任务继承
  const manifest = window.TaskArchive.buildManifest(state, state.currentTask);
  const descriptors = window.TaskArchive.collectOriginalDescriptors(state.files);
  // 分批写入：按批读取原图字节并等待落盘，避免全任务原图同时进入内存
  const saveToken = beginBusy('正在归档原图…');
  try {
    await window.TaskArchive.saveTaskBatched(api, {
      examName: state.currentTask.examName,
      manifest,
      descriptors,
      onProgress: (i, total) => { busyTasks.set(saveToken, '正在归档原图 ' + i + '/' + total + ' 批'); renderBusyChip(); }
    });
  } finally { endBusy(saveToken); renderBusyChip(); }
  delete state.currentTask._pendingOriginals;
  // 只有保存成功后，才把这次的考试设为下一次导入的默认值并同步上传面板输入框。
  state.archive.lastExamName = cleanExamName;
  const mainInput = $('#examNameInput');
  if (mainInput) mainInput.value = cleanExamName;
  archiveDirty = false;
  // 新任务原图已完整落盘，此刻才允许后续 saveSettings 调度归档写回。
  state.taskSnapshotReady = true;
  await refreshArchiveTasks();
  saveSettings();
}

async function refreshArchiveTasks() {
  const api = archiveApi();
  if (!api) return;
  try {
    const out = await api.listTasks();
    if (out && out.ok) {
      state.archive.tasks = Array.isArray(out.tasks) ? out.tasks : [];
      state.archive.root = String(out.root || '');
      state.archive.available = true;
    }
  } catch (e) {
    logUiError('读取任务列表', e);
    toast('暂时读不到已归档任务。请确认归档目录仍可访问，再重新打开任务列表；当前阅卷不受影响。', 'err', 7000);
  }
  renderArchiveStatus();
  renderTaskGroups();
}

async function initArchive() {
  const api = archiveApi();
  if (!api) { renderArchiveStatus(); renderTaskGroups(); return; }
  try {
    const cfg = await api.getConfig();
    state.archive.root = String((cfg && cfg.root) || '');
    state.archive.available = !!(cfg && cfg.ready);
  } catch (e) { state.archive.available = false; }
  await refreshArchiveTasks();
}

/* ------------------------- 主题（白天 / 夜间 / 主题色） ------------------------- */

// 七色基调，全部取低饱和色；jade 为原有默认色。
const ACCENT_PRESETS = [
  { key: 'red', label: '赭红', hex: '#a8645f' },
  { key: 'orange', label: '暖橙', hex: '#aa7a4d' },
  { key: 'yellow', label: '芥黄', hex: '#94864a' },
  { key: 'jade', label: '青绿', hex: '#3f8f78' },
  { key: 'cyan', label: '雾青', hex: '#4a8a91' },
  { key: 'blue', label: '靛蓝', hex: '#557f9e' },
  { key: 'purple', label: '藕紫', hex: '#7c6f9b' },
  { key: 'violet', label: '罗兰紫', hex: '#6d5bd0' }
];

function hexToRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.test(String(hex)) ? String(hex) : '#3f8f78';
  const n = parseInt(m.slice(1), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(r, g, b) {
  const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return '#' + h(r) + h(g) + h(b);
}

function mixHex(a, b, t) {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  return rgbToHex(x.r + (y.r - x.r) * t, x.g + (y.g - x.g) * t, x.b + (y.b - x.b) * t);
}

function accentBase(value) {
  // 「跟随壁纸」：有取到色就用它；没壁纸/没取到色时按调用方语义落回默认青绿。
  if (value === 'auto') {
    const h = String((state.wallpaper && state.wallpaper.auto) || '');
    return /^#[0-9a-f]{6}$/i.test(h) ? h : ACCENT_PRESETS[3].hex;
  }
  const preset = ACCENT_PRESETS.find((p) => p.key === value);
  if (preset) return preset.hex;
  if (/^#[0-9a-f]{6}$/i.test(String(value || ''))) return String(value);
  return ACCENT_PRESETS[3].hex;
}

/**
 * 主题色板：强调色 + 由它派生的低饱和背景层级。
 * 浅色以白为底、深色以近黑为底，只掺入少量主色，保持原有四级明度层次；
 * 文字与 success/danger/warn 语义色不在此派生，永远用 styles.css 的固定值。
 */
function accentPalette(value, dark) {
  const base = accentBase(value);
  const neutral = dark ? '#121814' : '#ffffff';
  const surface = dark ? '#202923' : '#f7faf8';
  const deep = dark ? '#101613' : '#eef3f0';
  const tint = (c, t) => mixHex(c, base, t);
  return {
    // 强调控件
    base: dark ? mixHex(base, '#ffffff', 0.08) : base,
    hover: dark ? mixHex(base, '#ffffff', 0.18) : mixHex(base, '#000000', 0.12),
    soft: dark ? mixHex(base, '#141a17', 0.68) : mixHex(base, '#ffffff', 0.86),
    softer: dark ? mixHex(base, '#141a17', 0.84) : mixHex(base, '#ffffff', 0.94),
    // 全站背景层级：页面 → 导航/次级 → 卡片/面板 → 边框
    bg: tint(deep, 0.16),
    surfaceRail: tint(deep, 0.20),
    surfaceSub: tint(deep, 0.14),
    surfaceCard: tint(surface, 0.05),
    panel: tint(surface, 0.05),
    panel2: tint(surface, 0.10),
    panel3: tint(deep, 0.14),
    border: tint(dark ? '#33403a' : '#dfe7e2', 0.22),
    borderStrong: tint(dark ? '#44534b' : '#c8d5cd', 0.28),
    scrollThumb: tint(dark ? '#3c4b43' : '#c5d3ca', 0.26),
    scrollThumbHover: tint(dark ? '#82c7b1' : '#a9c3b6', 0.34)
  };
}

function renderAccentSwatches() {
  const box = $('#accentSwatches');
  if (!box) return;
  box.innerHTML = '';
  ACCENT_PRESETS.forEach((p) => {
    const b = el('button', 'accent-swatch' + (state.accent === p.key ? ' active' : ''));
    b.type = 'button';
    b.title = p.label;
    b.dataset.accent = p.key;
    b.style.setProperty('--swatch', p.hex);
    b.appendChild(el('span', 'sr-only', p.label));
    b.addEventListener('click', () => setAccent(p.key));
    box.appendChild(b);
  });
  // 第三态「跟随壁纸」：无壁纸置灰（宁缺勿错），有壁纸则用当前取到的色做色丸预览。
  const hasWall = !!(state.wallpaper && state.wallpaper.img);
  const autoB = el('button', 'accent-swatch accent-auto' + (state.accent === 'auto' ? ' active' : ''));
  autoB.type = 'button';
  autoB.dataset.accent = 'auto';
  autoB.disabled = !hasWall;
  autoB.title = hasWall ? '从壁纸自动取主题色，可随时点回其他色' : '请先在上方「桌布壁纸」选一张图片';
  autoB.appendChild(el('span', 'accent-auto-label', '跟随壁纸'));
  if (hasWall && /^#[0-9a-f]{6}$/i.test(state.wallpaper.auto || '')) {
    autoB.style.setProperty('--swatch', state.wallpaper.auto);
  }
  autoB.addEventListener('click', () => { if (hasWall) setAccent('auto'); });
  box.appendChild(autoB);
  const preset = ACCENT_PRESETS.find((p) => p.key === state.accent);
  const name = $('#accentName');
  if (name) name.textContent = state.accent === 'auto' ? '跟随壁纸' : (preset ? preset.label : '自定义');
  const input = $('#cfgAccentColor');
  if (input && /^#[0-9a-f]{6}$/i.test(String(state.accent))) input.value = state.accent;
}

/** WCAG 相对亮度与对比度：只给发送按钮底色按需压深/提亮用。 */
function relLum(hex) {
  const c = hexToRgb(hex);
  const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}
function contrastRatio(a, b) {
  const l1 = relLum(a);
  const l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
/** 底色朝黑（浅色）或白（夜间）逐步混到 4.5:1 就停，已经达标的主题色一动不动。 */
function sendBackground(base, onAccent, dark) {
  for (let t = 0; t <= 60; t++) {
    const bg = mixHex(base, dark ? '#ffffff' : '#000000', t / 100);
    if (contrastRatio(onAccent, bg) >= 4.5) return bg;
  }
  return mixHex(base, dark ? '#ffffff' : '#000000', 0.6);
}

/** 抬起卡上的主色小字：底色是 --primary-softer，文字朝黑（浅色）/朝白（夜间）逐步混到与它达 4.6:1 就停。
    与 sendBackground 同构，只是目标底从「on-accent 压在按钮上」换成「字压在柔和主题底上」。
    目标取 4.6 而不是 4.5：卡片是渐变底，尾端混了半透明的 --panel，实测边缘值会卡在 4.45~4.49，
    多留 0.1 余量把这种擦线一次消掉。 */
function softerInk(base, softer, dark) {
  for (let t = 0; t <= 60; t++) {
    const ink = mixHex(base, dark ? '#ffffff' : '#000000', t / 100);
    if (contrastRatio(ink, softer) >= 4.6) return ink;
  }
  return mixHex(base, dark ? '#ffffff' : '#000000', 0.6);
}
/** 把主题色落到 body 内联变量：优先于 body.dark 的静态变量，深浅色各自生成柔和色。 */
function applyAccent() {
  const dark = document.body.classList.contains('dark');
  const pal = accentPalette(state.accent, dark);
  const vars = {
    '--primary': pal.base,
    '--primary-hover': pal.hover,
    '--primary-soft': pal.soft,
    '--primary-softer': pal.softer
  };
  Object.keys(vars).forEach((k) => document.body.style.setProperty(k, vars[k]));

  // 发送按钮：底色按需压深/提亮，保证 --on-accent 文字达到 4.5:1；只作用于 .assistant-send
  const onAccentRaw = getComputedStyle(document.body).getPropertyValue('--on-accent').trim();
  const onAccent = /^#[0-9a-f]{6}$/i.test(onAccentRaw) ? onAccentRaw : (dark ? '#0d1310' : '#ffffff');
  const sendBg = sendBackground(pal.base, onAccent, dark);
  document.body.style.setProperty('--send-bg', sendBg);
  document.body.style.setProperty('--send-bg-hover', mixHex(sendBg, dark ? '#ffffff' : '#000000', 0.08));
  /* 抬起卡上的主色小字（.link / .link-btn / 题号 / .pkg-option em）：按 --primary-softer 实算 */
  document.body.style.setProperty('--on-softer', softerInk(pal.base, pal.softer, dark));

  // 全站背景层级：默认青绿走 styles.css 的原生静态值（外观零变化），其他主题色才用派生色覆盖
  const derived = {
    '--bg': pal.bg,
    '--surface-rail': pal.surfaceRail,
    '--surface-sub': pal.surfaceSub,
    '--surface-card': pal.surfaceCard,
    '--panel': pal.panel,
    '--panel-2': pal.panel2,
    '--panel-3': pal.panel3,
    '--border': pal.border,
    '--border-strong': pal.borderStrong,
    '--scroll-thumb': pal.scrollThumb,
    '--scroll-thumb-hover': pal.scrollThumbHover
  };
  const isDefault = accentBase(state.accent).toLowerCase() === ACCENT_PRESETS[3].hex.toLowerCase();
  Object.keys(derived).forEach((k) => {
    if (isDefault) document.body.style.removeProperty(k);
    else document.body.style.setProperty(k, derived[k]);
  });
  renderAccentSwatches();
}

function setAccent(value) {
  const v = String(value || ACCENT_PRESETS[3].key);
  if (v === 'auto' && !(state.wallpaper && state.wallpaper.img)) return; // 无壁纸不进入跟随态（置灰兜底双保险）
  if (v === 'auto' && state.accent !== 'auto') state.wallpaper.prevAccent = state.accent;
  state.accent = v;
  if (v === 'auto' && !/^#[0-9a-f]{6}$/i.test(String(state.wallpaper.auto || ''))) refreshWallAccent();
  applyAccent();
  saveSettings();
  saveWallpaper();
}

/* ========================= 桌布壁纸与跟随取色（2.3.0） =========================
 * 纯函数负责「像素 → 主题色」，Image/canvas/DOM 的胶水单独分出来，
 * 便于在无头沙箱里直接断言（test/wallpaper.test.js）。
 * 取色原则（宁不动不乱改）：
 *   1) 无彩 / 近黑 / 近白像素不可信，先过滤；
 *   2) 有效像素占比 <8%（纯黑白图）→ 返回 null，保持原色并提示；
 *   3) 色相 12 桶 × 明度 3 桶聚类，得分 = 桶像素数 ×(1+平均饱和)，取最高桶；
 *      色相用向量均值（cos/sin）避免 360° 回绕把红端平均成绿端；
 *   4) 不拿壁纸原色当主色：饱和度钳进预设七色区间（0.16–0.34）、明度归一到
 *      0.46 档——整站像壁纸的「同族」，而不是把壁纸原色糊在按钮上。
 */
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = 0;
  if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (mx === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  if (!s) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    t = (t % 1 + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}

/** 纯函数：RGBA 像素数组 → 主题色 hex；可信像素不足返回 null。 */
function wallAccentFromPixels(data, w, h) {
  const total = Math.max(0, (w | 0) * (h | 0));
  if (!data || !total) return null;
  const acc = {};
  let valid = 0;
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const c = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (c[1] < 0.12 || c[2] < 0.15 || c[2] > 0.92) continue;
    valid++;
    const hb = Math.min(11, Math.floor(c[0] * 12));
    const lb = c[2] < 0.4 ? 0 : (c[2] < 0.7 ? 1 : 2);
    const k = hb * 3 + lb;
    let bk = acc[k];
    if (!bk) bk = acc[k] = { n: 0, x: 0, y: 0, s: 0 };
    bk.n++; bk.x += Math.cos(c[0] * Math.PI * 2); bk.y += Math.sin(c[0] * Math.PI * 2); bk.s += c[1];
  }
  if (valid / total < 0.08) return null;
  let best = null;
  let bestScore = 0;
  for (const k in acc) {
    const bk = acc[k];
    const score = bk.n * (1 + bk.s / bk.n);
    if (score > bestScore) { bestScore = score; best = bk; }
  }
  if (!best || !best.n) return null;
  let hue = Math.atan2(best.y / best.n, best.x / best.n) / (Math.PI * 2);
  if (hue < 0) hue += 1;
  const sat = Math.max(0.16, Math.min(0.34, (best.s / best.n) * 0.55));
  const rgbv = hslToRgb(hue, sat, 0.46);
  return rgbToHex(rgbv[0], rgbv[1], rgbv[2]);
}

function wallLoadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('image-load'));
    im.src = src;
  });
}

function wallReadFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(new Error('file-read'));
    r.readAsDataURL(file);
  });
}

/** 等比缩到 ≤1920/1600 长边，JPEG 质量逐档下压，压不进上限返回 null。 */
async function wallCompress(dataUrl) {
  const im = await wallLoadImage(dataUrl);
  const iw = im.naturalWidth || im.width || 1920;
  const ih = im.naturalHeight || im.height || 1080;
  for (const maxSide of [1920, 1600]) {
    const scale = Math.min(1, maxSide / Math.max(iw, ih));
    const cw = Math.max(16, Math.round(iw * scale));
    const ch = Math.max(16, Math.round(ih * scale));
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const cx = cv.getContext('2d');
    cx.drawImage(im, 0, 0, cw, ch);
    for (const q of [0.82, 0.7, 0.58]) {
      const out = cv.toDataURL('image/jpeg', q);
      if (typeof out === 'string' && out.length <= WALL_MAX_CHARS) return out;
    }
  }
  return null;
}

/** 从壁纸 dataURL 取主题色（64×36 采样 + 纯函数聚类）。失败返回 null。 */
function extractWallAccent(dataUrl) {
  if (!dataUrl) return Promise.resolve(null);
  return wallLoadImage(dataUrl).then((im) => new Promise((res) => {
    try {
      const cv = document.createElement('canvas');
      cv.width = 64; cv.height = 36;
      const cx = cv.getContext('2d');
      cx.drawImage(im, 0, 0, 64, 36);
      res(wallAccentFromPixels(cx.getImageData(0, 0, 64, 36).data, 64, 36));
    } catch (e) { res(null); }
  })).catch(() => null);
}

/** 重取壁纸主色并落盘；返回是否取到。 */
async function refreshWallAccent() {
  if (!state.wallpaper.img) { state.wallpaper.auto = ''; saveWallpaper(); return false; }
  state.wallpaper.auto = (await extractWallAccent(state.wallpaper.img)) || '';
  saveWallpaper();
  return !!state.wallpaper.auto;
}

function applyWallpaper() {
  const wp = state.wallpaper;
  const has = !!(wp && wp.img);
  document.body.classList.toggle('has-wall', has);
  const layer = $('#wallpaper');
  if (layer) {
    layer.hidden = !has;
    if (has) layer.style.backgroundImage = 'url("' + wp.img + '")';
  }
  const dim = $('#wallDim');
  if (dim) dim.hidden = !has;
  document.body.style.setProperty('--wall-dim', String(Math.max(0, Math.min(0.6, (Number(wp && wp.dim) || (wp && wp.dim === 0 ? 0 : 28)) / 100))));
  // 2.4.0：壁纸模糊滑条（0–40px，默认 0）；#wallpaper 已向四周扩边，模糊不会露出透边毛刺
  const blur = Math.max(0, Math.min(40, Math.round(Number(wp && wp.blur) || 0)));
  document.body.style.setProperty('--wall-blur', blur + 'px');
  const st = $('#wallState');
  if (st) st.textContent = has ? '已设置 · ' + wp.dim + '% 压暗 · ' + blur + 'px 模糊' : '未设置';
  const rm = $('#btnWallpaperRemove');
  if (rm) rm.hidden = !has;
  const rg = $('#cfgWallDim');
  if (rg && Number(rg.value) !== Number(wp.dim)) rg.value = String(wp.dim);
  const lbl = $('#wallDimVal');
  if (lbl) lbl.textContent = wp.dim + '%';
  const bg = $('#cfgWallBlur');
  if (bg && Number(bg.value) !== blur) bg.value = String(blur);
  const blbl = $('#wallBlurVal');
  if (blbl) blbl.textContent = blur + 'px';
}

function saveWallpaper() {
  try {
    localStorage.setItem(WALL_KEY, JSON.stringify({
      img: state.wallpaper.img, dim: state.wallpaper.dim, blur: state.wallpaper.blur,
      prevAccent: state.wallpaper.prevAccent, auto: state.wallpaper.auto
    }));
  } catch (e) { /* 写满只影响壁纸自身，下次进页面回到上一次保存的状态 */ }
}

function loadWallpaper() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(WALL_KEY) || 'null'); } catch (e) { raw = null; }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const img = String(raw.img || '');
    state.wallpaper.img = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(img) && img.length <= WALL_MAX_CHARS ? img : '';
    state.wallpaper.dim = Math.max(0, Math.min(60, Math.round(raw.dim === 0 ? 0 : (Number(raw.dim) || 28))));
    // 2.4.0 壁纸模糊：0–40px，默认 0（老用户观感零变化）
    state.wallpaper.blur = Math.max(0, Math.min(40, Math.round(Number(raw.blur) || 0)));
    state.wallpaper.prevAccent = String(raw.prevAccent || '').slice(0, 24);
    state.wallpaper.auto = /^#[0-9a-f]{6}$/i.test(String(raw.auto || '')) ? String(raw.auto) : '';
  }
  // 上次停在「跟随壁纸」但壁纸已不在：回退到进入前的人工色，不留无主的跟随态
  if (state.accent === 'auto' && !state.wallpaper.img) {
    state.accent = ACCENT_PRESETS.some((p) => p.key === state.wallpaper.prevAccent)
      ? state.wallpaper.prevAccent
      : (/^#[0-9a-f]{6}$/i.test(state.wallpaper.prevAccent) ? state.wallpaper.prevAccent : 'jade');
  }
}

async function setWallpaperFromFile(file) {
  if (!file) return;
  let url = '';
  try { url = await wallReadFile(file); } catch (e) { toast('这张图读不出来，请换一张试试', 'err'); return; }
  let small = null;
  try { small = await wallCompress(url); } catch (e) { small = null; }
  if (!small) { toast('这张图压不进可保存的大小，换一张小图或结构简单的图试试', 'err', 8000); return; }
  state.wallpaper.img = small;
  const got = await refreshWallAccent();
  applyWallpaper();
  if (state.accent === 'auto') {
    if (!got) {
      state.accent = /^#[0-9a-f]{6}$/i.test(String(state.wallpaper.prevAccent)) ? state.wallpaper.prevAccent
        : (ACCENT_PRESETS.some((p) => p.key === state.wallpaper.prevAccent) ? state.wallpaper.prevAccent : 'jade');
      toast('新壁纸上没找到合适的主题色，已保持原主题色', 'warn', 7000);
    } else {
      toast('壁纸与主题色已更新', 'ok');
    }
  } else {
    toast('壁纸已设置', 'ok');
  }
  applyAccent();
  saveSettings();
}

function removeWallpaper() {
  const had = !!(state.wallpaper && state.wallpaper.img);
  state.wallpaper.img = '';
  state.wallpaper.auto = '';
  let restored = '';
  if (state.accent === 'auto') {
    restored = state.wallpaper.prevAccent;
    if (!ACCENT_PRESETS.some((p) => p.key === restored) && !/^#[0-9a-f]{6}$/i.test(String(restored))) restored = 'jade';
    state.accent = restored;
    state.wallpaper.prevAccent = '';
  }
  applyWallpaper();
  applyAccent();
  saveWallpaper();
  saveSettings();
  if (!had) return;
  if (restored) {
    const p = ACCENT_PRESETS.find((x) => x.key === restored);
    toast('已移除壁纸，主题色回到' + (p ? p.label : '之前的自定义色'), 'ok');
  } else toast('已移除壁纸', 'ok');
}

function systemPrefersDark() {
  try { return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches; }
  catch (e) { return false; }
}

/** 依据 state.theme 落地到 body.dark，并刷新界面文案。 */
function applyTheme() {
  const mode = state.theme || 'auto';
  const dark = mode === 'dark' || (mode === 'auto' && systemPrefersDark());
  document.body.classList.toggle('dark', dark);
  applyAccent();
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
  const bracket = s.match(/^\D*\d+\s*(?:[.、]|题\s*第?)\s*(\d+)(?:问)?$/) || s.match(/[（(\[]\s*(\d+)\s*[)）\]]/);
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
function renderMaterialBlock(base, members, extraClass, onChange) {
  const wrap = el('div', 'rule-material' + (extraClass ? ' ' + extraClass : ''));
  wrap.dataset.materialBase = base;
  const head = el('div', 'rule-material-head');
  head.appendChild(el('span', 'rule-material-title', materialGroupLabel(base, members)));
  head.appendChild(el('span', 'muted', materialValueOf(base).trim() ? '已填写' : '待填写'));

  const ta = document.createElement('textarea');
  ta.className = 'rule-material-text';
  ta.rows = 4;
  ta.spellcheck = false;
  ta.placeholder = '粘贴本题完整题干材料（如材料一、材料二……）。同一大题的小问只需在这里填写一次。';
  ta.value = materialValueOf(base);
  ta.addEventListener('input', () => {
    setMaterialValueOf(base, ta.value);
    const badge = head.querySelector('.muted');
    if (badge) badge.textContent = ta.value.trim() ? '已填写' : '待填写';
    saveSettings();
    if (typeof onChange === 'function') onChange();
  });

  wrap.append(head, ta);
  return wrap;
}

/* ------------------------- 通道配置 ------------------------- */

function routeModel(role, c=state.channel, profileId) {
  return window.WYPolicy ? window.WYPolicy.route(c,role,profileId) : c;
}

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
  c.recognitionEngine = $('#cfgRecognitionEngine').value === 'local' ? 'local' : 'cloud';
  c.recogCompat = $('#cfgRecogCompat').checked;
  // 2.8.x 思考强度（元素缺失时保持原值不动，兼容旧 DOM 场景）
  const tl = $('#cfgThinkLevel'); const ts = $('#cfgThinkStyle');
  if (tl && ts) c.thinking = { level: tl.value, style: ts.value };
  if (!c.recognition || typeof c.recognition !== 'object') c.recognition = { baseUrl: '', apiKey: '', model: '' };
  c.recognition.baseUrl = $('#cfgRecogBaseUrl').value.trim();
  c.recognition.apiKey = $('#cfgRecogApiKey').value.trim();
  c.recognition.model = $('#cfgRecogModel').value.trim();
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
  $('#cfgRecognitionEngine').value = c.recognitionEngine === 'local' ? 'local' : 'cloud';
  // 2.8.x 思考强度回显 + 动态说明
  const th = (window.WYThinking ? window.WYThinking.clean(c.thinking) : { level: '', style: 'auto' });
  const tl = $('#cfgThinkLevel'); const ts = $('#cfgThinkStyle');
  if (tl) tl.value = th.level;
  if (ts) ts.value = th.style;
  renderThinkHint();
  const compatBox = $('#cfgRecogCompat');
  if (compatBox) compatBox.checked = !!c.recogCompat;
  const compatHint = $('#recogCompatHint');
  if (compatHint) {
    if (c.recognitionEngine === 'local') {
      compatHint.textContent = '本地 OCR 引擎本身就是逐块单图抄录，此项对当前引擎不生效。';
    } else if (c.recogCompat) {
      compatHint.textContent = '已开启：答题区域模式下每块区域单独请求一次（一次只发 1 张图、只抄纯文本，不要求 JSON），题号仍按你的圈定标注归位。请求次数变多、耗时更长，可用上方「并发数」加速。';
    } else {
      compatHint.textContent = '关闭：按常规方式识别（一批最多 8 张区域图，要求模型返回 JSON）。若你的自建模型出现「只识别出一个区域」「区域内容串到别的题」，开启此项再试。';
    }
  }
  const rc = c.recognition || {};
  $('#cfgRecogBaseUrl').value = rc.baseUrl || '';
  $('#cfgRecogApiKey').value = rc.apiKey || '';
  $('#cfgRecogModel').value = rc.model || '';
  const recHint = $('#recogChannelHint');
  if (recHint) {
    recHint.textContent = (rc.baseUrl || rc.model || rc.apiKey)
      ? ('识别专用：' + [rc.model ? ('模型 ' + rc.model) : '', rc.baseUrl ? ('地址 ' + rc.baseUrl) : ''].filter(Boolean).join(' · ') + '（判分仍用主模型）')
      : '未设置：识别沿用主通道模型。';
  }
  $('#cfgRememberKey').checked = !!c.rememberKey;
  applyChannelVisibility();
}

/* ------------------------- 接入存档（1.3.0） ------------------------- */

// 存档要装下整套接入口径：地址、Key、模型名、鉴权方式、附加头/体、采样与输出预算、
// 超时/重试/并发、判分模式、识别引擎与兼容模式、识别专用子通道、是否记住 Key。
// 只存地址和模型名的话，切到「云端」后本地那套 reasoning_effort / 大 Token 预算会跟着走，
// 正是 1.2.28 排查时撞到的那类串味问题。
const CHANNEL_PROFILE_DEFAULTS = {
  channel: 'custom', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: '', endpoint: '',
  authType: 'bearer', extraHeaders: '', extraBody: '', temperature: 0, maxTokens: 2048,
  timeoutMs: 120000, maxRetries: 2, concurrency: 2, passMode: 'two-pass',
  recognitionEngine: 'cloud', recogCompat: false, rememberKey: false
};
function makeChannelProfileId() {
  return 'cp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function numOr(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}
/** 清洗存档里的通道对象：逐字段限定类型与取值范围，脏数据退回默认，绝不原样放进 state.channel。 */
function normalizeChannelProfileChannel(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = CHANNEL_PROFILE_DEFAULTS;
  const out = {
    channel: raw.channel === 'demo' ? 'demo' : 'custom',
    baseUrl: clipText(String(raw.baseUrl || '').trim(), 500) || d.baseUrl,
    apiKey: clipText(String(raw.apiKey || ''), 500),
    model: clipText(String(raw.model || '').trim(), 200),
    endpoint: clipText(String(raw.endpoint || '').trim(), 500),
    authType: raw.authType === 'none' ? 'none' : (raw.authType === 'x-api-key' ? 'x-api-key' : 'bearer'),
    extraHeaders: clipText(String(raw.extraHeaders || '').trim(), 2000),
    extraBody: clipText(String(raw.extraBody || '').trim(), 2000),
    temperature: numOr(raw.temperature, d.temperature, 0, 2),
    maxTokens: numOr(raw.maxTokens, d.maxTokens, 1, 200000),
    timeoutMs: numOr(raw.timeoutMs, d.timeoutMs, 1000, 600000),
    maxRetries: numOr(raw.maxRetries, d.maxRetries, 0, 5),
    concurrency: numOr(raw.concurrency, d.concurrency, 1, 8),
    // 判分模式的合法值是 'single'（与表单、后端一致）。旧存档里误写成 'single-pass'，
    // 这里一并认下，否则套用存档会把「单次调用」静默变回两段，判分口径跟着变（1.3.1 修正）。
    passMode: (raw.passMode === 'single' || raw.passMode === 'single-pass') ? 'single' : 'two-pass',
    recognitionEngine: raw.recognitionEngine === 'local' ? 'local' : 'cloud',
    recogCompat: !!raw.recogCompat,
    rememberKey: !!raw.rememberKey,
    // 2.8.x 思考强度：脏数据回落到「跟随模型默认 / 自动识别」
    thinking: window.WYThinking ? window.WYThinking.clean(raw.thinking) : { level: '', style: 'auto' }
  };
  if (raw.sealedKeys && raw.rememberKey) out.sealedKeys = raw.sealedKeys;
  const rc = raw.recognition && typeof raw.recognition === 'object' ? raw.recognition : {};
  out.recognition = {
    baseUrl: clipText(String(rc.baseUrl || '').trim(), 500),
    apiKey: clipText(String(rc.apiKey || ''), 500),
    model: clipText(String(rc.model || '').trim(), 200)
  };
  // Key 策略沿用现有规则：没勾「记住 Key」，主 Key 与识别专用 Key 都不落盘。
  if (!out.rememberKey) { out.apiKey = ''; out.recognition.apiKey = ''; }
  return out;
}
/** 把当前配置压成存档副本（先清洗，保证 Key 策略与取值范围一致）。 */
function snapshotChannelForProfile(src) {
  return normalizeChannelProfileChannel(Object.assign({}, CHANNEL_PROFILE_DEFAULTS, src || state.channel));
}
function normalizeChannelProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const channel = normalizeChannelProfileChannel(raw.channel);
  if (!channel) return null;
  const name = clipText(String(raw.name === undefined || raw.name === null ? '' : raw.name).trim(), 24);
  return {
    id: clipText(String(raw.id || makeChannelProfileId()), 40),
    name: name || clipText(channel.model || '接入', 24),
    savedAt: Number(raw.savedAt) || Date.now(),
    channel
  };
}
function normalizeChannelProfiles(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    if (out.length >= CHANNEL_PROFILE_LIMIT) break;
    const p = normalizeChannelProfile(item);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}
function loadChannelProfiles() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(CHANNEL_PROFILES_KEY) || 'null'); } catch (e) { raw = null; }
  if (window.WenyanRecovery) raw = window.WenyanRecovery.profiles(raw, 'unpack');
  state.channelProfiles = normalizeChannelProfiles(raw);
  if (!state.channelProfiles.some((p) => p.id === state.channelProfileId)) state.channelProfileId = '';
}
function saveChannelProfiles() {
  if (window.WenyanVault && !window.WenyanRecovery) return storageWarn();
  try { localStorage.setItem(CHANNEL_PROFILES_KEY, JSON.stringify(window.WenyanRecovery ? window.WenyanRecovery.profiles(state.channelProfiles || [], 'pack') : state.channelProfiles || [])); }
  catch (e) { storageWarn(); }
}
function currentChannelProfile() {
  return (state.channelProfiles || []).find((p) => p.id === state.channelProfileId) || null;
}
function channelProfileLabel(p) {
  if (!p) return '';
  return p.name + ' · ' + ((p.channel && p.channel.model) || '未填模型名');
}
/** 接入溯源（1.3.0）：只取会影响判分口径的三项，绝不含 Key。 */
function accessTrace() {
  const p = currentChannelProfile();
  const c = state.channel || {};
  return { profile: p ? p.name : '', model: String(c.model || ''), baseUrl: String(c.baseUrl || '') };
}

/* ============================================================
 * 按题号指定判分接入（1.3.1，进阶项）
 *
 * 规则只存「题号 + 存档 id」，不复制地址和 Key——Key 策略仍归存档本身管，
 * 存档更新了规则自动跟着更新，删掉存档则这条规则失效并降级主通道。
 * 单独一个 localStorage 键，与 settings.v1 分开，设置导出不会带出存档引用。
 * ============================================================ */
const QUESTION_CHANNEL_KEY = 'answer-sheet-grader.question-channels.v1';
const QUESTION_RULE_LIMIT = 20;
const QUESTION_ACCESS_GROUP_LIMIT = 4;

function normalizeQuestionChannelRules(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    if (out.length >= QUESTION_RULE_LIMIT) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const qid = clipText(String(item.qid === undefined || item.qid === null ? '' : item.qid).trim(), 24);
    // 题号口径与后端 parseQid 一致：数字主号（16、16（2））或无数字的题号（材料一）都认
    if (/[<>]/.test(qid) || (qid && !qid.replace(/[^\w一-龥]/g, ''))) continue;
    const profileId = clipText(String(item.profileId || ''), 40);
    // 草稿行（刚点「添加一条」）题号或存档可能还没填，必须留在表里继续编辑，
    // 否则填完题号那一瞬就被清洗掉，选存档时行已重绘、选择丢失。
    if (!qid && !profileId) continue;
    if (qid && seen.has(qid)) continue;
    if (qid) seen.add(qid);
    // 顺手留一份存档名：存档被删后仍能在行上红点提示里说出原来是哪一个
    out.push({ qid, profileId, name: clipText(String(item.name || '').trim(), 24) });
  }
  return out;
}
function loadQuestionChannels() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(QUESTION_CHANNEL_KEY) || 'null'); } catch (e) { raw = null; }
  const obj = raw && typeof raw === 'object' ? raw : {};
  state.questionChannel = {
    enabled: !!obj.enabled,
    rules: normalizeQuestionChannelRules(obj.rules)
  };
}
function saveQuestionChannels() {
  try {
    localStorage.setItem(QUESTION_CHANNEL_KEY, JSON.stringify({
      enabled: !!(state.questionChannel && state.questionChannel.enabled),
      rules: (state.questionChannel && state.questionChannel.rules) || []
    }));
  } catch (e) { storageWarn(); }
}
function questionChannelRules() {
  return (state.questionChannel && state.questionChannel.rules) || [];
}
function questionChannelProfile(rule) {
  return (state.channelProfiles || []).find((p) => p.id === (rule && rule.profileId)) || null;
}
/** 规则里出现的不同接入数（同一存档被多题复用只算一个，未选存档的行不计）。 */
function questionChannelAccessCount(rules) {
  const ids = new Set();
  (rules || questionChannelRules()).forEach((r) => { if (r && r.profileId) ids.add(r.profileId) });
  return ids.size;
}
/** 题号输入清洗：含尖括号或整串没有字词的直接当空处理。 */
function qchSanitizeQid(v) {
  const s = clipText(String(v === undefined || v === null ? '' : v).trim(), 24);
  if (!s || /[<>]/.test(s) || !s.replace(/[^\w一-龥]/g, '')) return '';
  return s;
}
/**
 * 就地改某一行：不走整表清洗，避免把还没填完的草稿行连带删掉。
 * 题号重复时保留原值并返回冲突行号——不静默合并、也不让两条规则抢同一道题。
 */
function setQuestionChannelRule(idx, patch) {
  const rules = questionChannelRules().slice();
  if (!rules[idx]) return '';
  const cur = rules[idx];
  const next = {
    qid: patch.qid !== undefined ? qchSanitizeQid(patch.qid) : cur.qid,
    profileId: patch.profileId !== undefined ? clipText(String(patch.profileId || ''), 40) : cur.profileId,
    // 2.8.x 按题思考档：''=跟随接入存档；其余为有效档位，非法值回落跟随
    thinking: patch.thinking !== undefined
      ? (['off', 'low', 'medium', 'high'].indexOf(patch.thinking) >= 0 ? patch.thinking : '')
      : (['off', 'low', 'medium', 'high'].indexOf(cur.thinking) >= 0 ? cur.thinking : '')
  };
  const prof = questionChannelProfile(next);
  next.name = prof ? prof.name : (cur.name || '');
  if (next.qid) {
    const dup = rules.findIndex((x, i) => i !== idx && x && x.qid === next.qid);
    if (dup >= 0) return String(dup + 1);
  }
  rules[idx] = next;
  state.questionChannel = { enabled: !!(state.questionChannel && state.questionChannel.enabled), rules };
  saveQuestionChannels();
  return '';
}
/** 判分进行中不许改规则（软限制）：要改先停止或结束本轮。 */
function questionChannelLocked() {
  return (state.runStage || 'idle') !== 'idle' || !!(state.calibration && state.calibration.running);
}
/** 进阶区上次绘制时的锁定态：只有翻转时才重画，避免进度刷新打断输入。 */
let qchLockedPainted = false;
/** 进阶区是否真正生效：总开关开 + 有规则 + 主通道不是演示通道 + 判分模式是两段。 */
function questionChannelEffective() {
  return questionChannelActive() && state.channel.channel !== 'demo' && state.channel.passMode !== 'single';
}
function questionChannelActive() {
  return !!(state.questionChannel && state.questionChannel.enabled && questionChannelRules().length);
}

/**
 * 开跑时把规则解析成后端要的 { qid, name, channel }，同时报告没能生效的题与原因。
 * 不生效的情形：存档已删除 / 自定义存档没填 Key 且未勾「记住 Key」 / 存档本身是演示通道。
 * 这里只提示不拦分：命中不了的题照常由主通道判，成绩不受影响。
 */
function resolveQuestionChannels() {
  const kept = [];
  const skipped = [];
  if (!questionChannelActive()) return { rules: kept, skipped };
  for (const r of questionChannelRules()) {
    if (!r.qid || !r.profileId) continue; // 没填完的草稿行：当没配过，不提示
    const p = questionChannelProfile(r);
    if (!p) { skipped.push({ qid: r.qid, reason: '存档「' + ((r.name && r.name) || '（已删除的存档）') + '」已被删除' }); continue; }
    const c = snapshotChannelForProfile(p.channel);
    if (c.channel === 'demo') { skipped.push({ qid: r.qid, reason: '存档是演示通道，判分仍走主模型' }); continue; }
    const missing = channelMissingFields(c);
    if (missing.length) { skipped.push({ qid: r.qid, reason: '存档缺少' + missing.join('、') }); continue; }
    // 2.8.x 按题思考档覆盖：只改档位，参数风格仍跟存档
    if (r.thinking) c.thinking = { level: r.thinking, style: (c.thinking && c.thinking.style) || 'auto' };
    kept.push({ qid: r.qid, name: channelProfileLabel(p), channel: routeModel('question',c,p.id) });
  }
  return { rules: kept, skipped };
}

/** 指纹用（不含 Key）：题号 + 存档名，暂停期间改规则会触发续跑确认。 */
function questionChannelTrace() {
  if (!questionChannelActive()) return [];
  return questionChannelRules().filter((r) => r.qid && r.profileId).map((r) => {
    const p = questionChannelProfile(r);
    return { qid: r.qid, profile: p ? p.name : ((r.name || '') + '（存档已删除）'), think: r.thinking || '' };
  });
}

const qchKey = (s) => String(s || '').replace(/[（(\[]/g, '(').replace(/[）)\]]/g, ')').replace(/\s+/g, '');/** 规则题号与题目 id 是否同一命中口径（写整题覆盖同族小问，写小问只命中该小问）。 */
function qchQidMatches(ruleQid, questionId) {
  const rk = qchKey(ruleQid);
  const qk = qchKey(questionId);
  if (!rk || !qk) return false;
  if (rk === qk) return true;
  const rbase = (rk.match(/\d+/) || [])[0] || rk;
  const qbase = (qk.match(/\d+/) || [])[0] || qk;
  return rbase === qbase && rk.indexOf('(') < 0;
}

/**
 * 规则的题号在本卷题目里能否找到（口径同后端）。
 * 只用于进阶区的软提示，不作为保存条件——老师常先配规则、后导入答题卡。
 */
function questionChannelQidKnown(rule) {
  const qs = (state.grading && state.grading.questions) || [];
  if (!qs.length) return true;
  if (!qchKey(rule && rule.qid)) return true; // 刚点「添加一条」的空行不标黄
  return qs.some((q) => qchQidMatches(rule && rule.qid, q.id));
}

/** 题目清单里的只读小字：命中哪条存档就显示存档名，未命中不占位。 */
/** 命中规则的题目：行上红点的悬停说明（未命中返回空串，行上不点亮红点）。 */
function questionChannelRowLabel(qid) {
  const hit = questionChannelHit(qid);
  if (!hit) return '';
  return hit.p
    ? ('这道题由存档「' + channelProfileLabel(hit.p) + '」判分，其余题目用主模型。点开本题弹窗可看详情，要改请到「全局设置 → 按题号指定判分接入」。')
    : ('这道题原来指定由存档「' + ((hit.rule && hit.rule.name) || '（已删除的存档）') + '」判分，但那条存档已被删除，本题已回到主模型判分。');
}
/** 命中的规则与对应存档（存档可能已被删）。 */
function questionChannelHit(qid) {
  if (!questionChannelActive()) return null;
  const rule = questionChannelRules().find((r) => qchQidMatches(r.qid, qid));
  if (!rule) return null;
  return { rule, profileId: rule.profileId, p: questionChannelProfile(rule) };
}
/** 题目弹窗里的只读一行：写清这题由哪个接入判分、去哪儿改。 */
function questionChannelEditorLabel(qid) {
  const hit = questionChannelHit(qid);
  if (!hit) return '主模型（未给本题单独指定）';
  if (!hit.p) return '指定接入「' + ((hit.rule && hit.rule.name) || '（已删除的存档）') + '」的存档已删除，本题回到主模型判分';
  return '指定接入：' + channelProfileLabel(hit.p) + '（在「全局设置 → 按题号指定判分接入」里修改）';
}

function setQuestionChannelNotice(msg, kind) {
  const n = $('#qchNotice');
  if (!n) return;
  n.hidden = !msg;
  n.className = 'notice' + (kind ? ' ' + kind : '');
  n.textContent = msg || '';
}

/** 思考强度动态说明：显示自动识别结果与该风格的能力边界（仅开/关、档位映射等）。 */
function renderThinkHint() {
  const el2 = $('#thinkHint');
  if (!el2 || !window.WYThinking) return;
  const tl = $('#cfgThinkLevel'); const ts = $('#cfgThinkStyle');
  const level = tl ? tl.value : '';
  const styleSel = ts ? ts.value : 'auto';
  if (!level) { el2.textContent = '跟随模型默认：不额外发送任何思考参数。'; return; }
  const c = state.channel || {};
  const style = styleSel !== 'auto' ? styleSel
    : window.WYThinking.detectStyle(c.model, c.baseUrl || c.endpoint);
  const label = window.WYThinking.STYLE_LABELS[style] || '自定义';
  const note = window.WYThinking.thinkPatch(level, style).note;
  const prefix = styleSel === 'auto' ? ('自动识别为「' + label + '」：') : (label + '：');
  el2.textContent = prefix + (note || '按该风格标准发送思考参数。');
}

function renderQuestionChannels() {
  const fold = $('#qchFold');
  if (!fold) return;
  const box = $('#qchRules');
  const enabled = $('#qchEnabled');
  const list = questionChannelRules();
  const locked = questionChannelLocked();
  qchLockedPainted = locked;
  const isDemo = state.channel.channel === 'demo';
  const isSingle = state.channel.passMode === 'single';
  const profiles = (state.channelProfiles || []).filter((p) => p && p.channel && p.channel.channel !== 'demo');
  if (enabled) { enabled.checked = !!(state.questionChannel && state.questionChannel.enabled); enabled.disabled = locked }
  const add = $('#btnQchAdd');
  if (add) { add.disabled = locked || list.length >= QUESTION_RULE_LIMIT }
  fold.querySelectorAll('.qch-disabled-hint').forEach((n) => n.remove());
  if (box) {
    box.innerHTML = '';
    if (!profiles.length) {
      box.appendChild(el('div', 'qch-empty', '还没有可指定的接入存档：先在上方「接入存档」里把要用的接口「另存为」一条。'));
    }
    list.forEach((r, idx) => {
      const row = el('div', 'qch-row');
      row.dataset.qIndex = String(idx);
      const q = el('input', 'qch-qid');
      q.type = 'text';
      q.maxLength = 24;
      q.value = r.qid;
      q.placeholder = '题号，如 16';
      q.disabled = locked;
      q.setAttribute('aria-label', '第 ' + (idx + 1) + ' 条规则的题号');
      const sel = el('select', 'qch-profile');
      sel.disabled = locked;
      sel.setAttribute('aria-label', '第 ' + (idx + 1) + ' 条规则使用的接入');
      const none = el('option');
      none.value = '';
      none.textContent = '（选择接入存档）';
      sel.appendChild(none);
      profiles.forEach((p) => {
        const o = el('option');
        o.value = p.id;
        o.textContent = channelProfileLabel(p);
        sel.appendChild(o);
      });
      sel.value = r.profileId;
      if (sel.value !== r.profileId) {
        // 存档被删：保留原 id 以免改名后规则错配到别的接入，同时标出来
        const gone = el('option');
        gone.value = r.profileId;
        gone.textContent = '（存档已删除' + (r.name ? '：' + r.name : '') + '）';
        sel.appendChild(gone);
        sel.value = r.profileId;
      }
      const del = el('button', 'qch-del', '×');
      del.type = 'button';
      del.title = '删除这条规则';
      del.disabled = locked;
      del.addEventListener('click', () => {
        const next = questionChannelRules().slice();
        next.splice(idx, 1);
        state.questionChannel = { enabled: !!(state.questionChannel && state.questionChannel.enabled), rules: next };
        saveQuestionChannels();
        renderQuestionChannels();
        renderRules();
        setQuestionChannelNotice('', '');
      });
      q.addEventListener('input', () => {
        const before = (questionChannelRules()[idx] || {}).qid || '';
        const dup = setQuestionChannelRule(idx, { qid: q.value });
        if (dup) {
          const typed = q.value;
          q.value = before;
          setQuestionChannelNotice('题号 ' + typed + ' 已在第 ' + dup + ' 条里配过，请改第 ' + dup + ' 条那行。', 'warn');
          return;
        }
        const now = (questionChannelRules()[idx] || {}).qid || '';
        if (!now && q.value) { q.value = ''; setQuestionChannelNotice('题号只能是「16」或「16（2）」这样的题号。', 'warn'); }
        else setQuestionChannelNotice('', '');
        renderRules();
        row.classList.toggle('is-unknown', !questionChannelQidKnown(questionChannelRules()[idx]));
      });
      sel.addEventListener('change', () => {
        const cur = questionChannelRules()[idx] || { qid: '', profileId: '' };
        const trial = questionChannelRules().slice();
        trial[idx] = { qid: cur.qid, profileId: sel.value, thinking: cur.thinking };
        if (questionChannelAccessCount(trial) > QUESTION_ACCESS_GROUP_LIMIT) {
          sel.value = cur.profileId;
          setQuestionChannelNotice('一份卷子最多拆给 ' + QUESTION_ACCESS_GROUP_LIMIT
            + ' 个不同接入判分（不含主通道）。请改用已选过的接入存档，或删除多余的规则。', 'err');
          return;
        }
        setQuestionChannelRule(idx, { profileId: sel.value });
        setQuestionChannelNotice('', '');
        renderRules();
      });
      // 2.8.x 按题思考档（默认跟随存档；难题单独开、简单题单独关）
      const th = el('select', 'qch-think');
      th.disabled = locked;
      th.setAttribute('aria-label', '第 ' + (idx + 1) + ' 条规则的思考强度');
      th.title = '这道题交给指定接入后，模型思考开多大：跟随＝用存档自己的设置；单独选值只影响这几道题';
      [['', '思考·跟随存档'], ['off', '思考·关'], ['low', '思考·低'], ['medium', '思考·中'], ['high', '思考·高']]
        .forEach((o) => { const op = el('option'); op.value = o[0]; op.textContent = o[1]; th.appendChild(op); });
      th.value = ['off', 'low', 'medium', 'high'].indexOf(r.thinking) >= 0 ? r.thinking : '';
      th.addEventListener('change', () => {
        setQuestionChannelRule(idx, { thinking: th.value });
        setQuestionChannelNotice('', '');
        renderRules();
      });
      if (!questionChannelQidKnown({ qid: q.value.trim(), profileId: r.profileId })) {
        row.classList.add('is-unknown');
        q.title = '本卷题目清单里没有这个题号，规则会先存着，等出现同号题目时再生效。';
      } else {
        q.title = '题号写「16」覆盖第 16 题的所有小问；写「16（2）」只覆盖这一小问。';
      }
      row.append(el('span', 'qch-idx', String(idx + 1)), q, sel, th, del);
      box.appendChild(row);
    });
  }
  const missing = list.filter((r) => !questionChannelProfile(r)).length;
  if (locked && questionChannelActive()) {
    fold.appendChild(el('div', 'qch-disabled-hint field-hint', '阅卷进行中：规则表已锁定，需要修改请先停止或结束本轮。'));
  } else if (isDemo && questionChannelActive()) {
    fold.appendChild(el('div', 'qch-disabled-hint field-hint', '当前是演示通道，不发起外部请求，按题指定接入不会生效。'));
  } else if (isSingle && questionChannelActive()) {
    fold.appendChild(el('div', 'qch-disabled-hint field-hint', '「调用模式」是单次调用：主模型负责识别和判分，超过 8 块、图形题、本地或兼容识别及缺分时分步处理，按题指定接入不会生效。要改用「识别+判分（两段）」。'));
  } else if (missing) {
    fold.appendChild(el('div', 'qch-disabled-hint field-hint', '有 ' + missing + ' 条规则的接入存档已被删除，这些题将回到主通道判分。'));
  }
  if (!locked && !isDemo && !isSingle) setQuestionChannelNotice('', '');
  renderSettingsSummaries();
}

/* ============================================================
 * 全局设置总览（1.3.2）：一级页签 + 二级折叠组
 *
 * 页签切换、停留记忆、流程卡跳转都走现成的 applyPane / state.ui.panes 机制，
 * 这里只补两样派生显示：折叠组标题上的「当前值摘要」和接口页签的「连接状态点」。
 * 两者都只读现有 state 与表单值，不新增存储、不进导出、不参与配置指纹。
 * ============================================================ */
const SETTINGS_FOLDS_KEY = 'answer-sheet-grader.settings-folds.v1';

/** 取表单当前值：摘要要跟着打字实时变，所以优先读 DOM，读不到再退回 state。 */
function setVal(sel, fallback) {
  const n = $(sel);
  if (!n) return fallback === undefined ? '' : fallback;
  if (n.type === 'checkbox') return n.checked;
  return String(n.value === undefined || n.value === null ? '' : n.value);
}
/** Base URL 只显示主机部分，摘要行放不下整条地址。 */
function hostOf(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  return s.replace(/^[a-zA-Z]+:\/\//, '').replace(/\/.*$/, '');
}
/** 高级设置里偏离默认值的项数：收起行上「已自定义 N 项」徽章的数据源。 */
function advCustomCount(c) {
  const d = (window.WYPresets && window.WYPresets.DEFAULT_CHANNEL) || {};
  let n = 0;
  if ((c.authType || 'bearer') !== 'bearer') n++;
  if (String(c.endpoint || '').trim()) n++;
  if (String(c.extraHeaders || '').trim()) n++;
  if (String(c.extraBody || '').trim()) n++;
  if (Number(c.temperature) !== Number(d.temperature ?? 0)) n++;
  if (Number(c.maxTokens) !== Number(d.maxTokens ?? 2048)) n++;
  if (Number(c.timeoutMs) !== Number(d.timeoutMs ?? 120000)) n++;
  if (Number(c.maxRetries) !== Number(d.maxRetries ?? 2)) n++;
  if (Number(c.concurrency) !== Number(d.concurrency ?? 2)) n++;
  if (c.recogCompat) n++;
  // 识别专用接入（2.8.x 起也在高级卡）：任一字段有值即算自定义
  const rc = c.recognition || {};
  if (String(rc.baseUrl || '').trim() || String(rc.model || '').trim() || String(rc.apiKey || '').trim()) n++;
  return n;
}
function settingsGroupSummaries() {
  const c = state.channel || {};
  const demo = c.channel === 'demo';
  const host = hostOf(setVal('#cfgBaseUrl', c.baseUrl)) || hostOf(setVal('#cfgEndpoint', c.endpoint));
  const out = {
    conn: demo ? '演示通道 · 不发起外部请求'
      : (host || '未填接口地址') + ' · ' + (setVal('#cfgModel', c.model) || '未填模型名') + ' · '
      + (setVal('#cfgRememberKey', c.rememberKey) ? 'Key 已记住' : 'Key 不记住'),
    model: (setVal('#cfgModel', c.model) || '未填模型名') + ' · '
      + (setVal('#cfgPassMode', c.passMode) === 'single' ? '单次调用' : '两段') + ' · 并发 '
      + (setVal('#cfgConcurrency', c.concurrency) || 1),
    recog: (setVal('#cfgRecognitionEngine', c.recognitionEngine) === 'local' ? '本地 OCR' : '云端模型') + ' · 兼容'
      + (setVal('#cfgRecogCompat', c.recogCompat) ? '开' : '关') + ' · '
      + (hostOf(setVal('#cfgRecogBaseUrl', '')) ? '识别专用 ' + (setVal('#cfgRecogModel', '') || '未填模型') : '沿用主模型'),
    // 2.8.x 新布局摘要：判分方式卡（模式·识别·思考）与高级卡（非默认项计数）
    grade: (setVal('#cfgPassMode', c.passMode) === 'single' ? '单次调用' : '两段判分') + ' · '
      + (setVal('#cfgRecognitionEngine', c.recognitionEngine) === 'local' ? '本地 OCR' : '云端识别') + ' · 思考'
      + (({ '': '跟随默认', off: '关', low: '低', medium: '中', high: '高' })[(c.thinking && c.thinking.level) || '']),
    adv: advCustomCount(c) ? '已自定义 ' + advCustomCount(c) + ' 项' : '全部默认',
    theme: ({ light: '白天', dark: '夜间', auto: '跟随系统' })[state.theme] || '跟随系统'
      + ' · ' + ((($('#accentName') || {}).textContent) || '青绿'),
    // 缩放与版本由应用自己的只读回显维护（refreshZoomUI / 更新检查），摘要直接搬过来，
    // 不再另造一份状态，免得两处数字打架。
    zoom: ((( $('#zoomCurrent') || {}).textContent) || '当前：自动').replace(/^当前：/, ''),
    // installerVersion 里写的是"有没有更新版"，不是本机版本，摘要按它的真实含义措辞
    installer: ($('#installerCard') && !$('#installerCard').hidden)
      ? (((($('#installerVersion') || {}).textContent) || '').replace(/^最新版本：/, '有新版 ') || '可下载')
      : '未检查更新',
    lines: Math.round((Number(setVal('#cfgPassLine')) || 0) * 100) + '% · '
      + Math.round((Number(setVal('#cfgExcellentLine')) || 0) * 100) + '% · '
      + Math.round((Number(setVal('#cfgWeakThreshold')) || 0) * 100) + '% · ≥'
      + (setVal('#cfgMinQuestions', 2) || 2) + ' 题',
    aidims: (setVal('#aiDimsSubject', '') || '未选科目') + ' · '
      + String(setVal('#aiDimsList', '') || '').split('\n').filter((s) => s.trim()).length + ' 项'
  };
  const recogSet = !!(hostOf(setVal('#cfgRecogBaseUrl', '')) || setVal('#cfgRecogModel', ''));
  out.multi = (recogSet ? '识别专用 已设' : '识别沿用主模型')
    + ' · 按题 ' + (questionChannelActive() ? '开' : '关')
    + ' · 重读 ' + (setVal('#cfgRereadThreshold', '0.5') || '0.5');
  const rules = questionChannelRules();
  const live = rules.filter((r) => r.qid && r.profileId).length;
  out.qch = questionChannelActive()
    ? ('开 · 已填 ' + live + ' 条 · ' + questionChannelAccessCount() + ' 个接入'
      + (c.passMode === 'single' ? ' · 单次调用下不生效' : (demo ? ' · 演示通道下不生效' : '')))
    : '关 · 全部题目用主模型';
  return out;
}
/** 接口页签小圆点：只取现有测试结果，不额外发请求。 */
function connectionDotState() {
  const c = state.channel || {};
  if (c.channel === 'demo') return { s: 'ok', t: '演示通道，不发起外部请求' };
  if (state.runtime && state.runtime.localServiceConnected === false) {
    return { s: '', t: '本地服务未连接，暂时测不了' };
  }
  const mt = state.runtime && state.runtime.modelTest;
  if (!mt) return { s: '', t: '未测试连接' };
  if (mt.ok) {
    const hhmm = new Date(mt.time || Date.now()).toTimeString().slice(0, 5);
    return { s: 'ok', t: '主模型连接成功（' + hhmm + '）' };
  }
  return { s: 'bad', t: mt.message || '主模型连接失败，请检查接口地址、模型名称和密钥' };
}
function renderSettingsSummaries() {
  const mod = document.querySelector('.module[data-module="settings"]');
  if (!mod) return;
  const sum = settingsGroupSummaries();
  Object.keys(sum).forEach((k) => {
    const n = mod.querySelector('.set-sum[data-sum="' + k + '"]');
    if (n) n.textContent = sum[k];
  });
  const dot = $('#connDot');
  if (dot) {
    const st = connectionDotState();
    dot.className = 'tab-dot' + (st.s ? ' ' + st.s : '');
    dot.title = st.t;
    dot.setAttribute('aria-label', st.t);
  }
}
/** 折叠组的开合状态跨重启保留（沿用机读卡折叠那套做法）。 */
function applySettingsFolds() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_FOLDS_KEY) || 'null'); } catch (e) { saved = null; }
  if (!saved || typeof saved !== 'object') return;
  $$('#settingsTabs ~ * .set-group').forEach((d) => {
    const k = d.dataset.fold;
    if (k && Object.prototype.hasOwnProperty.call(saved, k)) d.open = !!saved[k];
  });
}
function saveSettingsFold(name, open) {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SETTINGS_FOLDS_KEY) || '{}') || {}; } catch (e) { saved = {}; }
  saved[name] = !!open;
  try { localStorage.setItem(SETTINGS_FOLDS_KEY, JSON.stringify(saved)); } catch (e) { /* 存不下就算了 */ }
}
function bindSettingsOverview() {
  const mod = document.querySelector('.module[data-module="settings"]');
  if (!mod) return;
  applySettingsFolds();
  mod.addEventListener('toggle', (e) => {
    const d = e.target && e.target.closest ? e.target.closest('.set-group') : null;
    if (!d || !d.dataset.fold) return;
    saveSettingsFold(d.dataset.fold, d.open);
  }, true);
  // 表单改动、分段按钮点击都会冒泡到这里：摘要与状态点跟着刷新
  ['input', 'change', 'click'].forEach((ev) => {
    mod.addEventListener(ev, () => { renderSettingsSummaries(); });
  });
  renderSettingsSummaries();
}

function bindQuestionChannels() {
  const fold = $('#qchFold');
  if (!fold) return;
  const enabled = $('#qchEnabled');
  if (enabled) enabled.addEventListener('change', () => {
    if (questionChannelLocked()) { toast('阅卷结束后再改', 'warn'); renderQuestionChannels(); return }
    state.questionChannel = { enabled: enabled.checked, rules: questionChannelRules() };
    saveQuestionChannels();
    renderQuestionChannels();
    renderRules();
  });
  const add = $('#btnQchAdd');
  if (add) add.addEventListener('click', () => {
    if (questionChannelLocked()) { toast('阅卷结束后再改', 'warn'); return }
    if (!(state.channelProfiles || []).length) { toast('先在上方「接入存档」里另存一条接口配置', 'warn'); return }
    if (questionChannelRules().length >= QUESTION_RULE_LIMIT) {
      setQuestionChannelNotice('按题指定接入最多 ' + QUESTION_RULE_LIMIT + ' 条。', 'warn');
      return;
    }
    if (questionChannelAccessCount() >= QUESTION_ACCESS_GROUP_LIMIT) {
      setQuestionChannelNotice('一份卷子最多拆给 ' + QUESTION_ACCESS_GROUP_LIMIT
        + ' 个不同接入判分（不含主通道）。请把新题号指向已用过的接入存档。', 'err');
      return;
    }
    const next = questionChannelRules().concat([{ qid: '', profileId: '' }]);
    state.questionChannel = { enabled: true, rules: next };
    saveQuestionChannels();
    renderQuestionChannels();
    const inputs = $('#qchRules') ? $('#qchRules').querySelectorAll('.qch-qid') : [];
    if (inputs.length) inputs[inputs.length - 1].focus();
    const chk = $('#qchEnabled');
    if (chk) chk.checked = true;
  });
  fold.addEventListener('toggle', () => {
    try { localStorage.setItem('answer-sheet-grader.question-channels.fold', fold.open ? '1' : '0'); } catch (e) { /* 忽略 */ }
  });
  try {
    if (localStorage.getItem('answer-sheet-grader.question-channels.fold') === '1') fold.open = true;
  } catch (e) { /* 忽略 */ }
}
function renderChannelProfiles() {
  const sel = $('#channelProfileSelect');
  if (!sel) return;
  const list = state.channelProfiles || [];
  sel.innerHTML = '';
  const none = el('option');
  none.value = '';
  none.textContent = list.length ? '（不套用存档，仅用当前手填配置）' : '暂无存档：填好下方配置后点「另存为」';
  sel.appendChild(none);
  list.forEach((p) => {
    const o = el('option');
    o.value = p.id;
    o.textContent = channelProfileLabel(p);
    sel.appendChild(o);
  });
  sel.value = state.channelProfileId;
  if (sel.value !== state.channelProfileId) sel.value = '';
  const active = currentChannelProfile();
  const upd = $('#btnProfileUpdate');
  const del = $('#btnProfileDelete');
  const save = $('#btnProfileSaveAs');
  const nameInput = $('#channelProfileName');
  if (upd) upd.hidden = !active;
  if (del) del.hidden = !active;
  if (nameInput && active) nameInput.placeholder = '存档名（留空沿用「' + active.name + '」）';
  // 演示通道不发起外部请求，也没有地址/Key 可存，不占存档位。
  const isDemo = state.channel.channel === 'demo';
  if (save) save.disabled = isDemo;
  if (upd) upd.disabled = isDemo;
  renderQuestionChannels();
}
/** 套用存档：整套替换接入配置 → 回填表单 → 自动测一次连接（失败只提示，不拦后续操作）。 */
function applyChannelProfile(id) {
  const p = (state.channelProfiles || []).find((x) => x.id === id);
  if (!p) return;
  const merged = snapshotChannelForProfile(p.channel);
  merged.recognition = Object.assign({}, p.channel.recognition || {});
  if (!merged.rememberKey) { merged.apiKey = ''; merged.recognition.apiKey = ''; }
  state.channel = Object.assign({}, state.channel, merged);
  state.channelProfileId = p.id;
  fillChannelForm();
  saveSettings();
  saveChannelProfiles();
  renderChannelProfiles();
  const noKey = !state.channel.apiKey && state.channel.channel === 'custom';
  toast(noKey
    ? ('已套用存档「' + p.name + '」：这条存档未保存 API Key，请重新填入')
    : ('已套用存档「' + p.name + '」'), noKey ? 'warn' : 'ok');
  // 不 await：本地服务冷启动可能要十几秒，等它会把界面提示压住。
  Promise.resolve().then(() => testModel()).catch(() => { /* testModel 自带提示 */ });
}
function saveAsChannelProfile() {
  if (state.channel.channel === 'demo') { toast('演示通道不发起外部请求，无需存档', ''); return; }
  readChannelForm();
  if (!state.channelProfiles) state.channelProfiles = [];
  const input = $('#channelProfileName');
  if (state.channelProfiles.length >= CHANNEL_PROFILE_LIMIT) {
    toast('存档已满 ' + CHANNEL_PROFILE_LIMIT + ' 条，请先删除一条再存', 'warn');
    if (input) input.value = '';
    return;
  }
  const typed = clipText(input ? String(input.value || '').trim() : '', 24);
  const name = typed || clipText(state.channel.model || '', 24) || ('接入 ' + (state.channelProfiles.length + 1));
  const p = { id: makeChannelProfileId(), name, savedAt: Date.now(), channel: snapshotChannelForProfile(state.channel) };
  state.channelProfiles.push(p);
  state.channelProfileId = p.id;
  saveChannelProfiles();
  saveSettings();
  renderChannelProfiles();
  if (input) input.value = '';
  toast('已存为「' + name + '」' + (p.channel.apiKey ? '' : '（未含 API Key：没有勾选「记住 Key」）'), 'ok');
}
async function updateChannelProfile() {
  const p = currentChannelProfile();
  if (!p) { toast('先在下拉里选一条存档', ''); return; }
  if (state.channel.channel === 'demo') { toast('演示通道不发起外部请求，无需存档', ''); return; }
  readChannelForm();
  const next = snapshotChannelForProfile(state.channel);
  const input = $('#channelProfileName');
  const typed = clipText(input ? String(input.value || '').trim() : '', 24);
  const ok = await confirmCard({
    title: '覆盖存档「' + p.name + '」？',
    lines: [
      // 名字输入框里的残留文字会顺手改名，所以改名必须写在卡片上，不能悄悄发生。
      (typed && typed !== p.name) ? ('存档名：' + p.name + ' → ' + typed) : ('存档名保持「' + p.name + '」'),
      '接口地址：' + (p.channel.baseUrl || '（空）') + ' → ' + (next.baseUrl || '（空）'),
      '模型名称：' + (p.channel.model || '（空）') + ' → ' + (next.model || '（空）'),
      '附加请求体参数：' + (p.channel.extraBody || '（空）') + ' → ' + (next.extraBody || '（空）'),
      '判分模式 / 识别方式：' + (p.channel.passMode || '') + ' + ' + (p.channel.recognitionEngine || '')
        + ' → ' + (next.passMode || '') + ' + ' + (next.recognitionEngine || '')
    ],
    okLabel: '覆盖保存',
    cancelLabel: '取消',
    danger: true
  });
  if (!ok) return;
  p.channel = next;
  if (typed) p.name = typed;
  p.savedAt = Date.now();
  saveChannelProfiles();
  saveSettings();
  renderChannelProfiles();
  if (input) input.value = '';
  toast('存档「' + p.name + '」已按当前配置更新', 'ok');
}
async function deleteChannelProfile() {
  const p = currentChannelProfile();
  if (!p) { toast('先在下拉里选一条要删除的存档', ''); return; }
  const ok = await confirmCard({
    title: '删除存档「' + p.name + '」？',
    lines: ['只删除这条存档，当前生效的接口配置保持不变，可以继续阅卷。', '删掉后如需再用这套配置，要重新填写并另存。'],
    okLabel: '删除存档',
    cancelLabel: '保留',
    danger: true
  });
  if (!ok) return;
  state.channelProfiles = (state.channelProfiles || []).filter((x) => x.id !== p.id);
  state.channelProfileId = '';
  saveChannelProfiles();
  saveSettings();
  renderChannelProfiles();
  toast('已删除存档「' + p.name + '」，当前配置仍在生效', 'ok');
}

function applyChannelVisibility() {
  const isCustom = state.channel.channel === 'custom';
  $('#customFields').classList.toggle('hidden', !isCustom);
  // 演示通道不发起外部请求：模型与调用、文字识别两组整组不适用，直接隐藏而不是留空壳
  $$('[data-demo-only]').forEach((n) => { n.hidden = !isCustom });
  setInfoTip($('#channelHint'), isCustom
    ? '将把你的答题卡图像发送至上述接口地址；请确认接口已开通视觉（多模态）能力。'
    : '演示通道不发起任何外部请求，可直接跑通全流程用于验证配置与流程。');
  $$('#channelSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.channel === state.channel.channel));
  // 接入存档行（1.3.0）：演示通道下另存为/更新置灰。
  const bar = $('#channelProfileBar');
  if (bar) bar.classList.toggle('is-demo', !isCustom);
  renderChannelProfiles();
  updateChannelSummary();
  renderAssistantModelStatus();
  renderSettingsSummaries();
}

/** 检测本地 OCR 引擎状态，更新全局设置里的提示行。 */
async function refreshOcrEngineStatus() {
  const hint = $('#ocrEngineStatus');
  if (!hint) return;
  const isLocal = state.channel.recognitionEngine === 'local';
  hint.classList.toggle('field-hint-warn', false);
  try {
    const res = await fetch('/api/ocr-status');
    const out = await res.json();
    if (out && out.available) {
      const ver = out.version ? ` v${out.version}` : '';
      hint.textContent = `✓ 本地 OCR 引擎就绪（${out.engine || 'RapidOCR-json'}${ver}），仅答题区域模式生效，原图不出本机。`;
    } else {
      hint.textContent = `⚠ 本地 OCR 引擎不可用：${out && out.reason ? out.reason : '未知原因'}。选此引擎时将自动回退云端视觉模型。`;
      hint.classList.toggle('field-hint-warn', isLocal);
    }
  } catch (e) {
    hint.textContent = '⚠ 无法检测本地 OCR 引擎状态（服务未就绪），选此引擎时将自动回退云端。';
  }
}

/** 模块一顶部的通道概览。 */
function updateChannelSummary() {  const badge = $('#channelBadge');
  const model = $('#channelModel');
  if (!badge || !model) return;
  const c = state.channel;
  const isCustom = c.channel === 'custom';
  badge.textContent = isCustom ? '自定义接口' : '演示通道';
  badge.className = 'badge' + (isCustom ? ' review' : '');
  model.textContent = isCustom ? (c.model || '未填写模型名称') : '离线演示，不发起外部请求';
}

/** 检测自动对齐引擎与模板状态，更新机读卡面板提示。 */
async function refreshAlignStatus() {
  const hint = $('#alignStatus');
  const api = window.AlignClient;
  if (!api) return;
  try {
    const out = await api.getStatus();
    state.align.available = !!out.available;
    state.align.templateReady = !!out.templateReady;
    state.align.reason = out.reason || '';
    if (hint) {
      let text;
      if (!out.available) {
        logUiError('自动对齐功能不可用', out);
        text = '⚠ 自动对齐暂时不可用。机读会直接用原图判分，不影响成绩；需要自动拉直时可重新启动桌面程序。';
        hint.className = 'field-hint field-hint-warn';
      } else if (!out.templateReady) {
        text = '⚠ 尚未上传空白模板卡。请扫一张未涂的空白卡上传，才能启用自动对齐。';
        hint.className = 'field-hint field-hint-warn';
      } else {
        text = '✓ 对齐引擎与空白模板就绪。开始批改时会先拉正、再 ECC 精对齐，然后识别涂卡。';
        hint.className = 'field-hint';
      }
      hint.textContent = text;
    }
    // 引擎或模板缺失时，自动关闭开关（但保留用户的开启意愿在 state 中，恢复可用后需重新确认）
    const sw = $('#alignEnabled');
    if (sw) sw.disabled = !out.available || !out.templateReady;
  } catch (e) {
    logUiError('对齐引擎状态检查失败', e);
    if (hint) {
      hint.textContent = '⚠ 暂时无法检查自动对齐功能。请刷新页面后重试；这不会影响正常阅卷。';
      hint.className = 'field-hint field-hint-warn';
    }
  }
}

/* ------------------------- 主模块切换 ------------------------- */

const MODULE_TITLE = {
  intake: '答卷导入',
  grading: '试卷批改',
  assistant: '文砚阅卷助手',
  settings: '全局设置'
};

/* ---- 各模块页签状态（互相独立、跨切换/重启保留） ----
 * 此前页签只活在 DOM class 上：模块 A 切走再切回，页签虽还在原位，
 * 但 switchModule 的渲染钩子只覆盖固定几个视图，当前页签的内容可能
 * 从未渲染（或在隐藏态渲染成 0 尺寸画布），表现为"下方页面空白"。
 * 现在页签进 state.ui.panes + localStorage，模块可见后按当前页签补渲染。 */
const PANE_RENDERERS = {
  intake: {
    gallery: () => { renderIntakeGallery(); },
    // 2.2.2：进入标注/机读页签时底稿跟随正在查看的那一份那一页——
    // 修「各界面永远显示第一份第一页」的误导根源（页签入口才同步，页内操作不抢）。
    annotate: () => { syncAnnoToActiveSheet(); renderAnnotate(); },
    omr: () => { syncOmrToActiveSheet(); renderOmr(); }
  },
  grading: {
    cards: () => { renderSheetList(); renderPreview(); renderOcr(); },
    scores: () => { renderScores(); },
    stats: () => { renderStats(); },
    weakness: () => { renderWeakness(); },
    help: () => { /* 静态内容，init 时已填充 */ }
  },
  // 全局设置（1.3.2）：页签内容是静态的，切过来只需要把摘要与状态点重算一遍。
  // 注册在这里还有一层作用：loadPanes 按 PANE_RENDERERS 的键校验，设置页签的停留位置才会被记住。
  settings: {
    api: () => { renderSettingsSummaries(); },
    look: () => { renderSettingsSummaries(); },
    stats: () => { renderSettingsSummaries(); },
    flow: () => { renderSettingsSummaries(); }
  }
};
const PANES_KEY = 'answer-sheet-grader.panes';

function loadPanes() {
  try {
    const saved = JSON.parse(localStorage.getItem(PANES_KEY) || '{}');
    Object.keys(PANE_RENDERERS).forEach((mod) => {
      if (saved && typeof saved[mod] === 'string' && PANE_RENDERERS[mod][saved[mod]]) {
        state.ui.panes[mod] = saved[mod];
      }
    });
  } catch (e) { /* noop */ }
}

function savePanes() {
  try { localStorage.setItem(PANES_KEY, JSON.stringify(state.ui.panes)); } catch (e) { /* noop */ }
}

/* ------------------------- 界面自适应缩放（任务 A，渲染侧） -------------------------
 * 桌面版：偏好镜像存独立 localStorage key（不污染 settings.v1），实际 setZoomFactor 由主进程执行；
 *         渲染进程只负责读快照、切换自动/手动档、并在改动后重渲染三处舞台（防旧尺寸位图发糊）。
 * 浏览器版：不实现缩放代码（A3.5），只给出 Ctrl + − 说明。
 */
const UISCALE_KEY = 'answer-sheet-grader.uiscale.v1';
function isDesktopZoom() { return !!(window.WenyanZoom && window.WenyanZoom.available); }
function readZoomMirror() {
  try { const o = JSON.parse(localStorage.getItem(UISCALE_KEY) || 'null'); if (o && (o.mode === 'auto' || o.mode === 'manual')) return o; } catch (e) { /* noop */ }
  return { mode: 'auto', factor: null };
}
function writeZoomMirror(o) { try { localStorage.setItem(UISCALE_KEY, JSON.stringify(o)); } catch (e) { /* noop */ } }
function reRenderStagesForZoom() {
  try {
    if (typeof renderAnnoStage === 'function') renderAnnoStage();
    if (typeof renderOmrStage === 'function') renderOmrStage();
    if (typeof renderPreview === 'function') renderPreview();
  } catch (e) { /* 舞台未就绪时忽略 */ }
}
function refreshZoomUI(snap) {
  if (!snap) return;
  const cur = $('#zoomCurrent'), tiers = $('#zoomTiers'), seg = $('#zoomModeSeg'), reset = $('#btnZoomResetAuto');
  const pct = Math.round(snap.effective * 100);
  if (cur) cur.textContent = snap.mode === 'manual' ? ('当前：' + pct + '%（来自手动调整）') : ('当前：自动（约 ' + pct + '%）');
  if (seg) $$('.seg-btn', seg).forEach((b) => b.classList.toggle('active', b.dataset.zoomMode === snap.mode));
  if (tiers) {
    tiers.hidden = snap.mode !== 'manual';
    $$('.btn', tiers).forEach((b) => b.classList.toggle('active', Math.abs(Number(b.dataset.zoomTier) - snap.effective) < 0.005));
  }
  if (reset) reset.hidden = snap.mode !== 'manual';
  renderSettingsSummaries();
}
async function applyZoomSet(mode, factor) {
  if (!isDesktopZoom()) return;
  let snap = null;
  try { snap = await window.WenyanZoom.set({ mode, factor }); } catch (e) { return; }
  writeZoomMirror({ mode, factor: mode === 'manual' ? snap.effective : null });
  reRenderStagesForZoom();
  refreshZoomUI(snap);
}
async function bindZoomControls() {
  const block = $('#zoomBlock');
  if (!block) return;
  const seg = $('#zoomModeSeg'), tiers = $('#zoomTiers'), reset = $('#btnZoomResetAuto'), note = $('#zoomBrowserNote'), cur = $('#zoomCurrent');
  if (!isDesktopZoom()) { // 浏览器版：只留说明，交互控件隐藏
    if (note) note.hidden = false;
    if (seg) seg.hidden = true;
    if (tiers) tiers.hidden = true;
    if (reset) reset.hidden = true;
    if (cur) cur.textContent = '浏览器版请按 Ctrl + −';
    return;
  }
  if (seg) $$('.seg-btn', seg).forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.zoomMode === 'auto') applyZoomSet('auto', null);
    else { const m = readZoomMirror(); applyZoomSet('manual', Number.isFinite(m.factor) ? m.factor : 1); }
  }));
  if (tiers) $$('.btn', tiers).forEach((b) => b.addEventListener('click', () => applyZoomSet('manual', Number(b.dataset.zoomTier))));
  if (reset) reset.addEventListener('click', () => applyZoomSet('auto', null));
  // 启动同步：以 localStorage 镜像为准推给主进程（主进程首帧前已用缓存文件应用，通常一致）。
  try {
    const m = readZoomMirror();
    if (m.mode === 'manual' && Number.isFinite(m.factor)) await window.WenyanZoom.set({ mode: 'manual', factor: m.factor });
    const snap = await window.WenyanZoom.get();
    writeZoomMirror({ mode: snap.mode, factor: snap.mode === 'manual' ? snap.effective : null });
    refreshZoomUI(snap);
  } catch (e) { /* IPC 不可用时不影响其它功能 */ }
}

/* ========================= 快速阅卷全屏工作区（任务 B） =========================
 * 设计原则：不新写界面，只给现有 DOM 叠一个"工作区状态"。body[data-quick-step] +
 * CSS 卡片白名单控制每步显示哪些 panel / 隐藏哪些区域；所有交互仍走原渲染函数、
 * 事件绑定与 state，绝不出现第二套 id 或第二份 DOM 状态。
 * 五步定义表在此集中维护（交付要求：落成注释/文档）。禁止事项见文件末 QUICK_DONTS。
 * -----------------------------------------------------------------------------
 * 字段：name 步名 | module 落点模块 | pane 落点页签 | panels 本步白名单（CSS 选择器）
 *       main 主按钮文案 | done 完成判据（仅用于顶栏 ✓ 显示，绝不拦前进）
 */
const QUICKSTEP_KEY = 'answer-sheet-grader.quickstep.v1';
const QUICK_STEPS = [
  { n: 1, name: '试卷导入', module: 'intake', pane: 'gallery',
    panels: ['[data-panel="upload"]'],
    main: '导入完成，下一步', done: () => state.files.length > 0 },
  { n: 2, name: '识别题号', module: 'intake', pane: 'gallery',
    panels: ['[data-panel="upload"]', '[data-panel="rules"]'],
    main: '题号确认好了，下一步', done: () => (state.grading.questions || []).length > 0 },
  { n: 3, name: '答题区标注', module: 'intake', pane: 'annotate',
    panels: ['[data-pane="annotate"]'],
    main: '标注完成，下一步', done: () => buildAllGroups().some((g) => annoAllRegionsOf(g).length) },
  // 机读卡批改已从快速模式撤销（功能尚不完善）：OMR 仍可在「答卷导入 → 机读卡批改」单独使用，只是不再作为必经步骤。
  { n: 4, name: '阅卷助手', module: 'assistant', pane: '',
    panels: ['.assistant-drafts-panel', '.assistant-chat-panel'],
    main: '答案和细则准备好了，开始阅卷', done: () => (state.grading.questions || []).some((q) => q && (q.reference || q.rubric)) || (state.reference.items || []).length > 0 },
  { n: 5, name: '试卷批改', module: 'grading', pane: 'cards',
    panels: ['[data-panel="rules"]', '[data-pane="cards"]'],
    main: '批完了，查看成绩', done: () => doneGroups().length > 0 && doneGroups().every((g) => g.files.some((f) => f.result)) }
];
function quickStepDef(step) { return QUICK_STEPS.filter((s) => s.n === step)[0] || QUICK_STEPS[0]; }
function quickAllowedModules(step) {
  const def = quickStepDef(step);
  // 第 2 步跨模块：intake 主体 + grading 的 rules 白名单，所以两个模块都算允许。
  const set = [def.module];
  if (def.panels.some((p) => p.indexOf('[data-panel="rules"]') >= 0) && def.module !== 'grading') set.push('grading');
  return set;
}
function readQuickStep() {
  try { const v = Number(localStorage.getItem(QUICKSTEP_KEY)); if (v >= 1 && v <= 5) return v; } catch (e) { /* noop */ }
  return 1;
}
function writeQuickStep(n) { try { localStorage.setItem(QUICKSTEP_KEY, String(n)); } catch (e) { /* noop */ } }

/** 顶栏细栏：5 步进度 + 唯一出口「退出快速模式」。 */
function renderQuickBar() {
  const bar = $('#quickBar'); if (!bar) return;
  const def = quickStepDef(state.quick.step);
  const chips = QUICK_STEPS.map((s) => {
    const cls = s.n === def.n ? 'current' : (s.done() ? 'done' : 'todo');
    return '<button class="quick-chip ' + cls + '" data-quick-goto="' + s.n + '">'
      + '<span class="qc-no">' + (cls === 'done' ? '✓' : s.n) + '</span><span class="qc-name">' + s.name + '</span></button>';
  }).join('');
  bar.innerHTML = '<div class="quick-bar-inner"><div class="quick-chips">' + chips + '</div>'
    + '<div class="quick-bar-actions"><button class="btn btn-ghost btn-sm" id="btnQuickPrev" ' + (def.n <= 1 ? 'disabled' : '') + '>上一步</button>'
    + '<button class="btn btn-next btn-sm" id="btnQuickNext">' + def.main + '</button>'
    + '<button class="btn btn-ghost btn-sm" id="btnQuickExit">退出快速模式</button></div></div>';
  const prev = bar.querySelector('#btnQuickPrev'); if (prev) prev.addEventListener('click', () => gotoQuickStep(def.n - 1));
  const next = bar.querySelector('#btnQuickNext'); if (next) next.addEventListener('click', () => onQuickNext());
  const exit = bar.querySelector('#btnQuickExit'); if (exit) exit.addEventListener('click', () => exitQuickMode());
  $$('.quick-chip', bar).forEach((c) => c.addEventListener('click', () => gotoQuickStep(Number(c.dataset.quickGoto))));
}

/** 进入某一步：设 body 属性 → 切模块/页签（system 放行）→ 渲染顶栏。 */
function gotoQuickStep(n) {
  if (n < 1) n = 1; if (n > 5) n = 5;
  state.quick.step = n; writeQuickStep(n);
  const def = quickStepDef(n);
  document.body.dataset.quickStep = String(n);
  switchModule(def.module, { intent: 'system' });
  if (def.pane) applyPane(def.module, def.pane, { intent: 'system' });
  // 第 2 步需要同时看到 grading 的 rules：把 grading 模块也点亮（CSS 控制只显示 rules 白名单）。
  renderQuickBar();
  resolveHintState();
}

/** 主按钮：第 5 步沿用现有开始阅卷校验，其余步直接前进（软推进，不做门禁）。 */
function onQuickNext() {
  const def = quickStepDef(state.quick.step);
  if (def.n === 5) {
    // 第 6 步「批完了，查看成绩」：已出成绩则退出快速模式直接看成绩；尚未阅卷才触发开始阅卷。
    if (def.done()) {
      exitQuickMode();
      switchModule('grading', { intent: 'system' });
      applyPane('grading', 'scores', { intent: 'system' });
      return;
    }
    const run = $('#btnRun'); if (run) run.click();
    return;
  }
  gotoQuickStep(def.n + 1);
}

function enterQuickMode(step) {
  state.quick.active = true;
  document.body.classList.add('quick-mode');
  gotoQuickStep(step || readQuickStep());
  const gate = $('#quickGate'); if (gate) gate.hidden = true;
}
function exitQuickMode() {
  state.quick.active = false;
  delete document.body.dataset.quickStep;
  document.body.classList.remove('quick-mode');
  // 退出后恢复正常界面：默认回到试卷批改（现成出口），不留任何隐藏样式。
  switchModule('grading', { intent: 'system' });
}

/** B7：用户主动切换模块时，快速模式给两个选项而非硬拦；system 跳转一律放行。 */
function quickGuard(name) {
  if (!state.quick.active) return true;
  if (quickAllowedModules(state.quick.step).indexOf(name) >= 0) return true;
  showQuickEscapePrompt(name);
  return false;
}
function showQuickEscapePrompt(name) {
  const def = quickStepDef(state.quick.step);
  const box = $('#quickEscapePrompt');
  if (box) {
    box.hidden = false;
    const stay = $('#quickEscStay'), leave = $('#quickEscLeave');
    if (stay) stay.onclick = () => { box.hidden = true; };
    if (leave) leave.onclick = () => { box.hidden = true; exitQuickMode(); switchModule(name, { intent: 'system' }); };
    const t = $('#quickEscText'); if (t) t.textContent = '快速模式正在第 ' + def.n + ' 步「' + def.name + '」，那里暂时用不上。';
  }
}

/** 统一的快速模式入口动作：先做通道检查，可用才进入，否则引导去设置。首屏弹窗与顶栏按钮共用。 */
function enterQuickFromEntry() {
  if (state.quick.active) return;
  if (!channelUsable()) { toast('先到全局设置配好模型通道，配好后自动回到快速阅卷', 'warn'); openChannelSettings(); return; }
  enterQuickMode(readQuickStep());
}

/** B11：首屏双入口。零数据时默认高亮「快速阅卷」。 */
function maybeShowQuickGate() {
  const gate = $('#quickGate'); if (!gate) return;
  const zeroData = state.files.length === 0 && (state.grading.questions || []).length === 0;
  if (!state.quick.active && zeroData) gate.hidden = false;
  const quickBtn = $('#btnGateQuick'), fullBtn = $('#btnGateFull');
  if (quickBtn) quickBtn.classList.toggle('btn-next', zeroData);
  if (fullBtn) fullBtn.classList.toggle('btn-next', !zeroData);
  if (quickBtn && !quickBtn._bound) {
    quickBtn._bound = true;
    quickBtn.addEventListener('click', () => { enterQuickFromEntry(); });
    fullBtn.addEventListener('click', () => { gate.hidden = true; });
  }
}

/** 通道是否可用（快速模式入口前置检查）：非演示通道且填了 baseUrl+model（key 视 authType）。 */
function channelUsable() {
  const c = state.channel;
  if (!c || c.channel === 'demo') return false;
  return !!(String(c.baseUrl || '').trim() && String(c.model || '').trim());
}

/**
 * 把某模块切到指定页签并渲染其内容（模块此时应已可见，画布才有正确尺寸）。
 * pane 为空或非法时回落到该模块当前 active 页签；返回实际生效的页签名。
 * opts.intent === 'system' 表示程序内部发起的跳转，快速阅卷工作区对此类跳转一律放行（B7）。
 */
function applyPane(moduleName, pane, opts) {
  const mod = document.querySelector('.module[data-module="' + moduleName + '"]');
  const workspace = mod && (mod.querySelector('.workspace') || mod);
  if (!workspace) return '';
  let tab = pane ? workspace.querySelector('.tabs .tab[data-tab="' + pane + '"]') : null;
  if (!tab) tab = workspace.querySelector('.tabs .tab.active') || workspace.querySelector('.tabs .tab');
  if (!tab) return '';
  const actual = tab.dataset.tab;
  $$('.tabs .tab', workspace).forEach((x) => x.classList.toggle('active', x === tab));
  $$('.tab-pane', workspace).forEach((p) => p.classList.toggle('active', p.dataset.pane === actual));
  state.ui.panes[moduleName] = actual;
  savePanes();
  if (!opts || opts.render !== false) {
    const fn = PANE_RENDERERS[moduleName] && PANE_RENDERERS[moduleName][actual];
    if (typeof fn === 'function') { try { fn(); } catch (e) { console.error('[pane] 渲染失败', moduleName, actual, e); } }
  }
  resolveHintState(); // 便利贴跨页签跟随
  return actual;
}

function switchModule(name, opts) {
  if (!MODULE_TITLE[name]) name = 'grading';
  // B7：快速模式下，只有"用户主动切换"参与拦截判断；程序内部跳转（intent:'system'）一律放行。
  if (!(opts && opts.intent === 'system') && !quickGuard(name)) return;
  state.module = name;
  $$('#moduleTabs .module-tab').forEach((b) => b.classList.toggle('active', b.dataset.module === name));
  $$('.module').forEach((m) => m.classList.toggle('active', m.dataset.module === name));
  // 切换主模块时回到该模块顶部，避免沿用上一个模块的滚动位置导致内容被截在屏幕外。
  const activeModule = document.querySelector('.module.active');
  if (activeModule) {
    activeModule.querySelectorAll('.module-body, .sidebar').forEach((box) => { box.scrollTop = 0; });
  }
  // 恢复该模块上次停留的页签，并在模块可见后渲染当前页签内容（防隐藏态 0 尺寸画布）
  if (PANE_RENDERERS[name]) applyPane(name, state.ui.panes[name] || '', { intent: (opts && opts.intent) || 'system' });
  if (name === 'intake' || name === 'grading') renderSourceWarnings();
  if (name === 'assistant') renderAssistant();
  resolveHintState(); // 便利贴跨模块跟随
  if (window.__sidebarReady) requestAnimationFrame(() => maybeShowSidebarGuide(name));
  try { localStorage.setItem('answer-sheet-grader.module', name); } catch (e) { /* noop */ }
}

/* ------------------------- 阅卷流程说明：节点跳转（1.0.22） ------------------------- */

/**
 * 点击流程节点 → 跳到对应模块/页签。
 * 必须先 switchModule 让目标模块可见，再 applyPane 切页签并渲染：
 * 隐藏态 canvas 是 0 尺寸，直接切 tab 会导致内容空白（历史坑）。
 */
function goWorkflowStep(step) {
  const node = document.querySelector('.wf-node[data-step="' + step + '"]');
  if (!node) return;
  const module = node.dataset.module || '';
  const pane = node.dataset.pane || '';
  if (!module) return;
  switchModule(module);
  if (pane) applyPane(module, pane);
}

function bindWorkflowFlow() {
  $$('.wf-node').forEach((node) => {
    const step = node.dataset.step;
    node.addEventListener('click', (e) => {
      // 点 ⓘ 说明图标时只弹提示、不跳转（info-tip 的 pointerdown 已拦截，这里再兜一层）
      if (e.target && e.target.closest && e.target.closest('.info-tip')) return;
      goWorkflowStep(step);
    });
    node.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      goWorkflowStep(step);
    });
  });
}

/* ------------------------- 下一步便利贴（1.0.28） -------------------------
 * 关键节点弹出一张小卡片，只说「去哪个板块做什么」，不做精准的流程状态判断。
 * 跳转复用 goWorkflowStep（流程图的节点跳转），保证落点与流程图一致。
 * 「这条不用再提醒」按 key 持久化到 localStorage。
 */
const HINT_DISMISS_KEY = 'answer-sheet-grader.hint-dismissed.v1';
// 关键节点提示表：step 对应流程图节点（决定跳转落点），target/action 是给老师看的白话。
const NEXT_HINTS = {
  imported:  { step: 3, anchor: 'btnQidDetect', module: 'intake', pane: 'gallery', target: '答卷导入 → 识别题号', label: '识别题号', action: '选中一张答题卡当底图，点「识别题号」框选题号区域。' },
  qidDone:   { step: 4, anchor: 'btnAnnoSaveTpl', module: 'intake', pane: 'annotate', target: '答卷导入 → 答题区标注', label: '答题区标注', action: '在底图上圈出每道题的答题范围，同版式卡可存模板套用。' },
  tplSaved:  { step: 4, anchor: 'btnAnnoApplyAll', module: 'intake', pane: 'annotate', target: '答卷导入 → 答题区标注', label: '答题区标注', action: '模板已存好，点「套用到全部卡」让全班用同一套标注。' },
  tplBound:  { step: 6, anchor: 'btnAssistantSend', module: 'assistant', pane: '', target: '文砚阅卷助手', label: '文砚阅卷助手', action: '把试卷和答案发给助手，生成逐题材料与答案草稿。' },
  drafts:    { step: 6, anchor: 'btnAssistantGenerateAll', module: 'assistant', pane: '', target: '文砚阅卷助手 → 待应用结果', label: '待应用结果', action: '草稿已生成，点「生成细则」补齐每题评分细则。' },
  rubric:    { step: 6, anchor: 'btnAssistantApplyAll', module: 'assistant', pane: '', target: '文砚阅卷助手 → 待应用结果', label: '待应用结果', action: '细则齐了，点「全部应用」写回试卷批改。' },
  applied:   { step: 7, anchor: 'btnRun', module: 'grading', pane: '', target: '试卷批改', label: '试卷批改', action: '题目已写回，点「开始阅卷」自动评分。' },
  graded:    { step: 8, anchor: 'btnExportExcel', module: 'grading', pane: 'scores', target: '试卷批改 → 评分结果', label: '评分结果', action: '阅卷完成，去结果页核对成绩，再导出 Excel。' }
};
const HINT_ARRIVE_HOLD_MS = 5000; // 到达后保留 5 秒
const HINT_CONFIRM_MS = 400;      // 点击后的确认态，避免瞬间消失

function hintDismissed(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(HINT_DISMISS_KEY) || '{}');
    return !!raw[key];
  } catch (e) { return false; }
}

function dismissHint(key) {
  try {
    const raw = JSON.parse(localStorage.getItem(HINT_DISMISS_KEY) || '{}');
    raw[key] = true;
    localStorage.setItem(HINT_DISMISS_KEY, JSON.stringify(raw));
  } catch (e) { /* 存储不可用不影响功能 */ }
}

let activeHintKey = '';
let hintArriveTimer = null;
let hintConfirmTimer = null;
let hintFadeTimer = null;
let hintAwaitingArrival = false; // 点过「去这里」后，等用户真正到达目标才启动 5 秒计时
let hintPlaced = false;          // 是否已经定位过，用于区分「首次提示在别处」与「用户主动走错」
let hintWasAway = false;         // 曾离开目标，到达后要启动计时
let hintArrived = false;         // 是否已到达目标，文案用「已到」
let hintEmphasizeTimer = null;   // 导航旁高亮 1 秒

function cancelHintTimers() {
  if (hintArriveTimer) { clearTimeout(hintArriveTimer); hintArriveTimer = null; }
  if (hintConfirmTimer) { clearTimeout(hintConfirmTimer); hintConfirmTimer = null; }
  if (hintFadeTimer) { clearTimeout(hintFadeTimer); hintFadeTimer = null; }
  if (hintEmphasizeTimer) { clearTimeout(hintEmphasizeTimer); hintEmphasizeTimer = null; }
  hintAwaitingArrival = false;
}

/** 贴导航时加箭头并短暂高亮，让"去这里"更显眼。 */
function emphasizeNavHint() {
  const box = $('#nextHint');
  if (!box) return;
  if (hintState !== 'near-nav' && hintState !== 'wrong-module') {
    box.classList.remove('nh-nav-pointing', 'nh-emphasize');
    return;
  }
  box.classList.add('nh-nav-pointing');
  box.classList.add('nh-emphasize');
  if (hintEmphasizeTimer) clearTimeout(hintEmphasizeTimer);
  hintEmphasizeTimer = setTimeout(() => {
    box.classList.remove('nh-emphasize');
    hintEmphasizeTimer = null;
  }, 1000);
}

/** 到达目标且此前离开过（或点过去这里），启动 5 秒停留计时。 */
function maybeStartArriveTimer() {
  if (hintState !== 'near-target' || hintArriveTimer) return;
  if (!hintAwaitingArrival && !hintWasAway) return;
  hintAwaitingArrival = false;
  hintWasAway = false;
  hintArriveTimer = setTimeout(hideNextHint, HINT_ARRIVE_HOLD_MS);
}

function hideNextHint(immediate) {
  const box = $('#nextHint');
  cancelHintTimers();
  hintState = 'idle';
  hintPlaced = false;
  hintWasAway = false;
  hintArrived = false;
  const finish = () => {
    if (!box) return;
    box.hidden = true;
    box.classList.remove('nh-fading', 'nh-following', 'nh-nav-pointing', 'nh-emphasize');
    box.style.left = '';
    box.style.top = '';
  };
  if (box && !immediate && !box.hidden) {
    box.classList.add('nh-fading');
    hintFadeTimer = setTimeout(finish, 180); // 与 CSS opacity 过渡时长一致
  } else {
    finish();
  }
  activeHintKey = '';
}

let hintState = 'idle'; // idle | near-target | near-nav | wrong-module

/** 把便利贴的文案写成当前状态对应的版本。 */
function renderHintText(info, forcedState) {
  const st = forcedState || hintState;
  const target = $('#nhTarget');
  const action = $('#nhAction');
  if (!target || !action || !info) return;
  // 1.2.4：标题只显示短步骤名（label），不再重复模块路径；target 仍用于跳转落点。
  const label = info.label || info.target;
  if (st === 'near-nav') {
    target.textContent = '去 → ' + label;
    action.textContent = '点「去这里」直接过去。';
  } else if (st === 'wrong-module') {
    target.textContent = '走错啦，去 → ' + label;
    action.textContent = '点「去这里」直接过去。';
  } else {
    target.textContent = (hintArrived ? '已到 ' : '下一步 → ') + label;
    action.textContent = info.action;
  }
  if (st === 'near-target' && hintArrived) {
    action.textContent = '点上面提示的按钮即可继续，这条提示稍后自动收起。';
  }
}

/** 统一计算停靠状态并定位；返回当前状态。 */
function resolveHintState() {
  const prev = hintState;
  const st = computeHintState();
  // 只在状态变化时重放高亮，滚动/resize 重算位置不打断
  if (st !== prev || (st === 'near-nav' && prev === 'idle')) emphasizeNavHint();
  else if (st === 'near-target') {
    const box = $('#nextHint');
    if (box) box.classList.remove('nh-nav-pointing', 'nh-emphasize');
  }
  maybeStartArriveTimer();
  return st;
}

function computeHintState() {
  const box = $('#nextHint');
  const info = NEXT_HINTS[activeHintKey];
  if (!box || !info) return 'idle';
  const clearPosition = () => {
    box.classList.remove('nh-following');
    box.style.left = '';
    box.style.top = '';
  };
  const sameModule = state.module === info.module;
  const samePane = !info.pane || state.ui.panes[info.module] === info.pane;
  const target = document.getElementById(info.anchor);
  const targetVisible = !!(target && target.getClientRects().length);
  // 移动端窄屏一律底部固定，不贴按钮/导航，但仍更新文案状态
  if (window.innerWidth <= 760) {
    clearPosition();
    hintState = sameModule && samePane ? 'near-target' : (sameModule ? 'near-nav' : 'wrong-module');
    hintArrived = hintState === 'near-target' && hintPlaced;
    if (hintState !== 'near-target' && hintPlaced) hintWasAway = true;
    if (!hintPlaced && hintState !== 'near-target') hintState = 'near-nav';
    hintPlaced = true;
    renderHintText(info);
    return hintState;
  }
  // 目标在当前模块当前页且按钮可见 → 贴按钮旁
  if (sameModule && samePane && targetVisible) {
    const r = target.getBoundingClientRect();
    const w = box.offsetWidth || 320;
    const h = box.offsetHeight || 132;
    const pad = 10;
    let left = r.left;
    let top = r.bottom + pad;
    if (top + h > window.innerHeight - pad) top = r.top - h - pad;
    if (top >= pad) {
      left = Math.max(pad, Math.min(left, window.innerWidth - w - pad));
      box.classList.add('nh-following');
      box.style.left = left + 'px';
      box.style.top = top + 'px';
      hintState = 'near-target';
      hintArrived = hintPlaced; // 首次显示就在目标不写「已到」，之后走回来才算到达
      renderHintText(info);
      return hintState;
    }
  }
  // 否则贴左侧模块导航项右侧（目标模块）
  const navItem = document.querySelector('#moduleTabs .module-tab[data-module="' + info.module + '"]');
  if (navItem && navItem.getClientRects().length) {
    const r = navItem.getBoundingClientRect();
    const w = box.offsetWidth || 320;
    const h = box.offsetHeight || 132;
    const pad = 10;
    let left = r.right + pad;
    let top = r.top - 6;
    top = Math.max(pad, Math.min(top, window.innerHeight - h - pad));
    if (left + w > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - w - pad);
    box.classList.add('nh-following');
    box.style.left = left + 'px';
    box.style.top = top + 'px';
  } else {
    clearPosition();
  }
  // 模块相同但页签不对/按钮不可见 → near-nav；模块不同 → wrong-module
  hintState = sameModule ? 'near-nav' : 'wrong-module';
  hintArrived = false;
  if (!hintPlaced) {
    // 首次显示时目标就在别处：这是正常引导，只贴导航不判走错
    hintState = 'near-nav';
  } else {
    hintWasAway = true; // 已经定位过又离开目标，回来时要启动计时
  }
  hintPlaced = true;
  renderHintText(info);
  return hintState;
}

/** 兼容旧调用：返回是否处于 near-target。 */
function placeHintNearTarget() {
  return resolveHintState() === 'near-target';
}

/** 显示一条便利贴；同一条不重复弹，被用户标记"不用再提醒"的永不弹。 */
function showNextHint(key) {
  const box = $('#nextHint');
  const info = NEXT_HINTS[key];
  if (!box || !info || hintDismissed(key)) return;
  hideSidebarGuide();
  if (activeHintKey === key && !box.hidden) return; // 当前正显示同一条，不重置
  cancelHintTimers();
  hintPlaced = false;
  hintWasAway = false;
  hintArrived = false;
  box.dataset.step = String(info.step);
  box.classList.remove('nh-fading');
  box.hidden = false;
  activeHintKey = key;
  resolveHintState(); // 内部按三态写文案与位置
}

function bindNextHint() {
  const close = $('#nhClose');
  const go = $('#nhGo');
  const dismiss = $('#nhDismiss');
  if (close) close.addEventListener('click', hideNextHint);
  if (go) go.addEventListener('click', () => {
    const box = $('#nextHint');
    const step = box && box.dataset.step;
    const info = NEXT_HINTS[activeHintKey];
    if (!step || !info || hintConfirmTimer) return; // 防连点
    // 第一段：确认态——便利贴不消失，按钮变「正在前往」。
    $('#nhAction').textContent = '正在前往 ' + info.target + '…';
    go.disabled = true;
    go.textContent = '正在前往…';
    hintConfirmTimer = setTimeout(() => {
      hintConfirmTimer = null;
      hintAwaitingArrival = true; // 等到真正到达目标才开始 5 秒
      goWorkflowStep(step);
      const st = resolveHintState();
      // 到达目标就近定位 → 文案提示稍后收起；没到目标 → 不计时，保留等用户自己走
      if (st === 'near-target') {
        $('#nhAction').textContent = '点上面提示的按钮即可继续，这条提示稍后自动收起。';
      } else {
        $('#nhAction').textContent = '已带你到目标板块附近，按提示操作即可。';
      }
      go.disabled = true;
      go.textContent = '已到达';
    }, HINT_CONFIRM_MS);
  });
  if (dismiss) dismiss.addEventListener('click', () => {
    if (activeHintKey) dismissHint(activeHintKey);
    hideNextHint();
  });
  // 目标按钮被点击 → 提前收起；滚动/resize → 就近位置重算
  document.addEventListener('click', (e) => {
    const info = NEXT_HINTS[activeHintKey];
    if (!info || !info.anchor || !e.target || !e.target.closest) return;
    if (e.target.closest('#' + info.anchor)) hideNextHint();
  }, true);
  const reposition = () => {
    if (!activeHintKey) return;
    const box = $('#nextHint');
    if (box && box.classList.contains('nh-following')) placeHintNearTarget();
  };
  window.addEventListener('scroll', reposition, true);
  window.addEventListener('resize', reposition);
}

/* ------------------------- 安装包下载与检查更新（1.0.25） ------------------------- */

function installerBaseUrl() {
  const raw = String(state.updateUrl || '').trim();
  if (raw) return raw.replace(/\/+$/, '');
  // 桌面程序（内置服务 5198）与网页服务 5188 在同一台电脑，默认查本机；
  // 若安装包在另一台机器，用户可在设置里改成那台机器的地址。
  if (window.WenyanArchive && location.port !== '5188') return 'http://127.0.0.1:5188';
  return location.origin;
}

// 当前安装包下载信息（含服务器提供的 sha256，用于下载后核验真伪）
let installerDownload = null;

function compareInstallerVersions(a, b) {
  const pa = String(a || '').split('.').map(Number);
  const pb = String(b || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function setInstallerNote(msg, kind) {
  const note = $('#installerNote');
  if (!note) return;
  note.textContent = msg;
  note.className = 'installer-note' + (kind ? ' ' + kind : '');
  renderSettingsSummaries();
}

function renderInstallerCard(info) {
  const card = $('#installerCard');
  const btn = $('#btnDownloadInstaller');
  const ver = $('#installerVersion');
  if (!card || !btn || !ver) return;
  if (!info || !info.installer) {
    card.hidden = true;
    installerDownload = null;
    return;
  }
  card.hidden = false;
  ver.textContent = '最新版本：' + info.installer.version + ' · 约 '
    + Math.round(info.installer.size / 1024 / 1024) + ' MB';
  btn.href = installerBaseUrl() + (info.downloadUrl || '');
  installerDownload = {
    url: btn.href,
    fileName: String(info.installer.fileName || ''),
    sha256: String(info.installer.sha256 || '').toLowerCase(),
    size: Number(info.installer.size) || 0
  };
  renderSettingsSummaries();
}

async function checkForUpdate(silent) {
  const btn = $('#btnCheckUpdate');
  if (btn) btn.disabled = true;
  setInstallerNote('正在检查更新…');
  const base = installerBaseUrl();
  try {
    const res = await fetch(base + '/api/installer/latest', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const info = await res.json();
    renderInstallerCard(info);
    if (!info.installer) {
      setInstallerNote('更新服务器上没有安装包。请在那台电脑上重新打包一次。', 'warn');
      return;
    }
    const localVersion = String(info.currentVersion || '').trim();
    const remoteVersion = String(info.installer.version || '').trim();
    const cmp = compareInstallerVersions(remoteVersion, localVersion);
    if (cmp > 0) {
      // 1.2.5：打开程序时的自动检查一律不弹窗（无论版本号是多少），只更新卡片与文字提示；
      // 需要下载时老师自己点卡片上的「下载最新版安装包」。手动点「检查更新」同样不弹窗。
      setInstallerNote('发现新版本 ' + remoteVersion + '（当前 ' + (localVersion || '未知')
        + '）。需要时点上方「下载最新版安装包」。', 'ok');
    } else {
      setInstallerNote('已是最新版本（' + localVersion + '）。', 'ok');
    }
  } catch (e) {
    if (!silent) {
      setInstallerNote('连不上更新服务器（' + base + '）。请确认那台电脑的网页服务已启动，且地址填写正确。', 'warn');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function bindInstallerUI() {
  const input = $('#cfgUpdateUrl');
  if (input) {
    input.value = state.updateUrl || installerBaseUrl();
    input.addEventListener('change', () => {
      const next = input.value.trim();
      state.updateUrl = next || (window.WenyanArchive ? 'http://127.0.0.1:5188' : location.origin);
      input.value = state.updateUrl;
      saveSettings();
      setInstallerNote('更新地址已保存。点「检查更新」试一下。');
    });
  }
  const btn = $('#btnCheckUpdate');
  if (btn) btn.addEventListener('click', () => checkForUpdate(false));
  // 下载核验：服务器提供 sha256 时，先下载→算指纹→比对，通过才保存；
  // 无校验信息或环境不支持（如局域网 http 页面）则退回直接下载，不打扰老师。
  const dl = $('#btnDownloadInstaller');
  if (dl && !dl._sha256Bound) {
    dl._sha256Bound = true;
    dl.addEventListener('click', async (ev) => {
      const d = installerDownload;
      if (!d || !d.sha256 || !window.crypto || !crypto.subtle) return;
      ev.preventDefault();
      setInstallerNote('正在下载并校验安装包（约 ' + Math.round(d.size / 1024 / 1024) + ' MB），请稍候…');
      try {
        const res = await fetch(d.url, { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const buf = await res.arrayBuffer();
        const digest = await crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
        if (hex !== d.sha256) {
          setInstallerNote('校验失败：下载到的安装包与更新服务器上的不一致，可能传输损坏或被掉包。请回到打包的那台电脑，使用原始文件安装。', 'err');
          return;
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([buf]));
        a.download = d.fileName || '文砚判安装包.exe';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 60000);
        setInstallerNote('校验通过，安装包已保存，双击即可安装。', 'ok');
      } catch (e) {
        logUiError('安装包下载失败', e);
        setInstallerNote('安装包没能下载下来。请确认更新服务器已启动、网络连接正常后再试。', 'warn');
      }
    });
  }
  // 进入设置页时自动查一次，把下载卡片填上；失败保持静默，不打扰
  if ($('#installerCard')) checkForUpdate(true);
}

/* ------------------------- 三页侧栏折叠（每页独立） ------------------------- */
const SIDEBAR_SCOPES = ['intake', 'grading', 'assistant'];
const sidebarKey = (scope) => 'answer-sheet-grader.sidebar.' + scope;
const SIDEBAR_NAMES = { intake: '答卷导入设置', grading: '题目与评分标准', assistant: '长期记忆与待应用结果' };

/** C 方案：收起态左缘竖标签的摘要（学段 · 学科 / 题数 / 总分）。 */
function gradingSidebarSummaryParts() {
  const g = state.grading || {};
  const scope = [g.stage, g.subject].filter(Boolean).join(' · ') || '学段 / 学科未设';
  const qs = Array.isArray(g.questions) ? g.questions : [];
  const total = Math.round(qs.reduce((s, q) => s + (Number(q.points) || 0), 0) * 100) / 100;
  return {
    scope: scope, count: qs.length + '题', points: total + '分',
    full: scope + ' ｜ ' + qs.length + ' 题 · ' + total + ' 分'
  };
}
/** 2.9.2：按 scope 刷新收起态竖标签的数字、aria-label 与 hover 摘要（展开态只更新数字）。 */
function updateSidebarSummary(scope) {
  let text = '';
  if (scope === 'grading') {
    const p = gradingSidebarSummaryParts();
    const count = document.getElementById('gradingTabCount');
    if (count) count.textContent = p.count;
    const points = document.getElementById('gradingTabPoints');
    if (points) points.textContent = p.points;
    text = p.full;
  } else if (scope === 'intake') {
    let n = 0;
    try { n = typeof buildAllGroups === 'function' ? buildAllGroups().length : 0; } catch (e) { n = 0; }
    const count = document.getElementById('intakeTabCount');
    if (count) count.textContent = n + '份';
    text = '已导 ' + n + ' 份';
  } else if (scope === 'assistant') {
    const n = (state.assistant && Array.isArray(state.assistant.drafts)) ? state.assistant.drafts.length : 0;
    const count = document.getElementById('assistantTabDraftCount');
    if (count) count.textContent = n + '条';
    text = '待应用结果 ' + n + ' 条';
  } else return;
  const btn = document.querySelector('.sidebar-toggle[data-sidebar-toggle="' + scope + '"]');
  if (!btn || btn.getAttribute('aria-expanded') !== 'false') return;
  const name = SIDEBAR_NAMES[scope];
  btn.setAttribute('aria-label', '展开' + name + '（' + text + '）');
  btn.title = '展开侧边栏：' + name;
  btn.dataset.tip = '展开「' + name + '」\n' + text + '\n点击竖条或 Ctrl+B 展开';
}
function updateGradingSidebarSummary() { updateSidebarSummary('grading'); }

/** 「本次考试批改完成」的判定：整场阅卷空闲、至少有一份答题卡、全部组都已判完。 */
function examGradingCompleteNow() {
  if (state.runStage && state.runStage !== 'idle') return false;
  if (typeof buildAllGroups !== 'function' || typeof isGroupDone !== 'function') return false;
  const groups = buildAllGroups();
  return groups.length > 0 && groups.every((g) => isGroupDone(g));
}

/** 完成批改：答卷导入设置恢复展开；阅卷助手恢复默认折叠。只设阶段标志与折叠态，不动成绩。 */
function applyExamGradingCompleteIfNeeded() {
  if (!examGradingCompleteNow()) return false;
  const f = state.sidebarFlow;
  const changed = f.intakeAfterImport || f.assistantExpanded;
  f.intakeAfterImport = false;
  f.assistantExpanded = false;
  setSidebarCollapsed('intake', false);
  setSidebarCollapsed('assistant', true);
  if (changed) saveSettings();
  return true;
}

/** 2.9.2：导入流程结束、文件进入列表后自动收起答卷导入设置（保持到本次考试批改完成）。 */
function noteIntakeImportCompleted() {
  state.sidebarFlow.intakeAfterImport = true;
  setSidebarCollapsed('intake', true);
}

/** 2.9.2：助手这轮拆出 ≥1 条待应用草稿后，自动展开并保持到本次考试批改完成（跨重启由 settings 恢复）。 */
function noteAssistantSplitCreated() {
  state.sidebarFlow.assistantExpanded = true;
  setSidebarCollapsed('assistant', false);
  updateSidebarSummary('assistant');
  saveSettings();
}

function setSidebarCollapsed(scope, collapsed, silent) {
  if (SIDEBAR_SCOPES.indexOf(scope) < 0) return;
  const box = document.querySelector('.side-collapsible[data-side-scope="' + scope + '"]');
  const btn = document.querySelector('.sidebar-toggle[data-sidebar-toggle="' + scope + '"]');
  if (!box || !btn) return;
  const next = !!collapsed;
  box.classList.toggle('sidebar-collapsed', next);
  const name = SIDEBAR_NAMES[scope];
  btn.setAttribute('aria-expanded', next ? 'false' : 'true');
  btn.setAttribute('aria-label', (next ? '展开侧边栏（' : '收起侧边栏（') + name + '）');
  btn.title = next ? '展开侧边栏：' + name : '收起侧边栏';
  btn.dataset.tip = next
    ? ('展开侧边栏，恢复「' + name + '」面板')
    : (scope === 'assistant' ? '收起侧边栏，扩大对话区' : '收起侧边栏，扩大右侧工作区');
  updateSidebarSummary(scope);
  try { localStorage.setItem(sidebarKey(scope), next ? '1' : '0'); } catch (e) { /* noop */ }
  if (silent) return;
  // 侧栏宽度过渡结束后重算依赖容器宽度的视图（预览与两处画布）
  let done = false;
  const redraw = () => {
    if (done) return;
    done = true;
    try { renderPreview(); renderAnnoStage(); renderOmrStage(); } catch (e) { /* noop */ }
  };
  const side = box.querySelector('.sidebar, .assistant-side');
  if (side) side.addEventListener('transitionend', redraw, { once: true });
  setTimeout(redraw, 260);
}

function showSidebarTip(btn) {
  const layer = infoTipLayer();
  layer.textContent = btn.dataset.tip || '';
  layer.hidden = false;
  const r = btn.getBoundingClientRect();
  const box = layer.getBoundingClientRect();
  let left = r.right + 10;
  if (left + box.width > window.innerWidth - 10) left = r.left - box.width - 10;
  left = Math.max(10, left);
  let top = r.top + Math.min(60, r.height / 3);
  top = Math.max(10, Math.min(top, window.innerHeight - box.height - 10));
  layer.style.left = Math.round(left) + 'px';
  layer.style.top = Math.round(top) + 'px';
}

function initSidebarToggles() {
  SIDEBAR_SCOPES.forEach((scope) => {
    const btn = document.querySelector('.sidebar-toggle[data-sidebar-toggle="' + scope + '"]');
    if (!btn) return;
    // 2.9.2 各模块启动默认：
    //  - grading：默认收起；本地已有手动偏好（0/1）时沿用。
    //  - intake：每次进入程序强制展开（覆盖上次的收起，优先级最高）。
    //  - assistant：默认收起；只有本场拆分后按持久化的阶段标志恢复展开。
    let saved;
    if (scope === 'grading') {
      saved = '1';
      try { saved = localStorage.getItem(sidebarKey(scope)) || saved; } catch (e) { /* noop */ }
    } else if (scope === 'assistant') {
      saved = state.sidebarFlow.assistantExpanded ? '0' : '1';
    } else {
      saved = '0';
    }
    setSidebarCollapsed(scope, saved === '1', true);
    btn.addEventListener('click', () => {
      const box = document.querySelector('.side-collapsible[data-side-scope="' + scope + '"]');
      const isCollapsed = box && box.classList.contains('sidebar-collapsed');
      setSidebarCollapsed(scope, !isCollapsed);
      hideInfoTip(true);
    });
    btn.addEventListener('pointerenter', () => showSidebarTip(btn));
    btn.addEventListener('pointerleave', () => hideInfoTip(true));
    btn.addEventListener('focus', () => showSidebarTip(btn));
    btn.addEventListener('blur', () => hideInfoTip(true));
  });
  SIDEBAR_SCOPES.forEach((scope) => updateSidebarSummary(scope));
  bindSidebarGuide();
  bindSidebarShortcut();
}

/* ------------------------- 侧栏折叠首启引导 + Ctrl+B（1.2.20） ------------------------- */
const GUIDE_SEEN_PREFIX = 'answer-sheet-grader.sidebar-guide-seen.';
let sidebarGuideTimer = null;

function hideSidebarGuide() {
  const g = $('#sidebarGuide');
  if (g) g.hidden = true;
  if (sidebarGuideTimer) { clearTimeout(sidebarGuideTimer); sidebarGuideTimer = null; }
}

/** 每页首次进入弹一次「小技巧」便利贴，贴在折叠竖栏右侧；8 秒自动收起，不再重复。 */
function maybeShowSidebarGuide(scope) {
  if ($('#nextHint')?.hidden === false) return;
  if (SIDEBAR_SCOPES.indexOf(scope) < 0) return;
  let seen = false;
  try { seen = !!localStorage.getItem(GUIDE_SEEN_PREFIX + scope); } catch (e) { /* noop */ }
  if (seen) return;
  const g = $('#sidebarGuide');
  const btn = document.querySelector('.sidebar-toggle[data-sidebar-toggle="' + scope + '"]');
  if (!g || !btn) return;
  g.hidden = false;
  const r = btn.getBoundingClientRect();
  const w = g.offsetWidth || 300;
  let left = r.right + 12;
  if (left + w > window.innerWidth - 12) left = Math.max(8, window.innerWidth - w - 12);
  g.style.left = Math.round(left) + 'px';
  g.style.top = Math.round(Math.max(8, Math.min(r.top + 8, window.innerHeight - (g.offsetHeight || 140) - 12))) + 'px';
  try { localStorage.setItem(GUIDE_SEEN_PREFIX + scope, '1'); } catch (e) { /* noop */ }
  if (sidebarGuideTimer) clearTimeout(sidebarGuideTimer);
  sidebarGuideTimer = setTimeout(hideSidebarGuide, 8000);
}

function bindSidebarGuide() {
  const ok = $('#btnSidebarGuideOk');
  if (ok) ok.addEventListener('click', hideSidebarGuide);
}

/** Ctrl/Cmd+B：折叠/展开当前可见模块的侧栏；输入框聚焦时让位于文本编辑。 */
function bindSidebarShortcut() {
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    if (String(e.key || '').toLowerCase() !== 'b') return;
    const el0 = document.activeElement;
    if (el0 && (el0.tagName === 'INPUT' || el0.tagName === 'TEXTAREA' || el0.tagName === 'SELECT' || el0.isContentEditable)) return;
    const scope = SIDEBAR_SCOPES.indexOf(state.module) >= 0 ? state.module : '';
    if (!scope) return;
    e.preventDefault();
    const box = document.querySelector('.side-collapsible[data-side-scope="' + scope + '"]');
    if (!box) return;
    setSidebarCollapsed(scope, !box.classList.contains('sidebar-collapsed'));
  });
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

/** 知识点标签（1.1.6）：题目私有字段，主/次均教材官方说法；旧数据/非法值归一为空。 */
function ensureKnowledgePoints(q) {
  if (!q || typeof q !== 'object') return { primary: '', secondary: '' };
  const kp = q.knowledgePoints && typeof q.knowledgePoints === 'object' && !Array.isArray(q.knowledgePoints)
    ? q.knowledgePoints : {};
  q.knowledgePoints = {
    primary: String(kp.primary || '').trim().slice(0, 80),
    secondary: String(kp.secondary || '').trim().slice(0, 80)
  };
  return q.knowledgePoints;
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
/* ------------------------- 细则可懂度体检（1.3.6 起，1.3.8 收窄） -------------------------
 * 静态部分只做三件绝不会错的核对：主观题细则为空、细则声明的满分与题目分值不一致、
 * 细则里出现同一大题别的小问题号。其余"这句话能不能稳定判分"交给模型自己读（见「让模型看一遍」）。
 * 结果只作提示，绝不改用户的字、绝不拦「开始阅卷」。
 */

/**
 * 体检一道题的评分细则，返回 [{ label, fix }]。
 * @param {Object} q 题目对象
 * @param {Array}  all 题目清单（用于判断是否多小问）
 */
function rubricClarityFindings(q, all) {
  const out = [];
  if (!q) return out;
  const text = String(rubricTextOf(q) || '').trim();
  const type = normalizeQuestionType(q.type);
  const points = Number(q.points) || 0;

  if (!text) {
    if (type === 'ai') out.push({ label: '这道主观题还没有写评分细则', fix: '模型只能凭自己的理解判，同一份卷每次分数可能不同。写清"答出什么给几分"最见效。' });
    return out;
  }

  // 满分核对：只认「本题满分X分／总分不超过X分／共X分」这类明确声明，与题目分值不一致才报。
  // 不做加总——真实细则里「每点1分」「最多给3分」「答出两点得4分」「总分不超过8分」都不是得分点，
  // 把它们相加必然远超满分，只会造出假问题（1.3.6 首版就误报了两位老师的正常细则）。
  const declared = [];
  const dRe = /(?:满分|总分不超过|总分|共)\s*(\d+(?:\.\d+)?)\s*分/g;
  let dm;
  while ((dm = dRe.exec(text))) {
    const v = Number(dm[1]);
    if (declared.indexOf(v) < 0) declared.push(v);
  }
  const wrong = declared.filter((v) => points > 0 && Math.abs(v - points) > 0.01);
  if (points > 0 && wrong.length) {
    out.push({
      label: '细则里写的是满分 ' + wrong.join('、') + ' 分，题目分值填的是 ' + points + ' 分',
      fix: '两者取其一改成一致；模型看到口径不一致时，可能按细则也可能按分值给分，同一份卷两次判的结果就不一样。'
    });
  }

  // 「言之有理」「只写扣分」「要点重叠」「一整段不分点」这类判断 1.3.8 起交给模型自己读，
  // 因为各科老师的写法无法用规则穷举，而误报的代价是没人再敢用这个功能。

  // 判分提示词里每条细则都已带上自己的题号，所以「没标题号」不是风险；真正会出错的是抄串了别的小问
  const base = materialBaseOf(q.id);
  const siblings = base ? (all || []).filter((x) => x && x !== q && materialBaseOf(x.id) === base) : [];
  const crossed = siblings.map((s) => String(s.id || '').trim()).filter((id) => id && text.includes(id));
  if (crossed.length) {
    out.push({
      label: '这道 ' + q.id + ' 的细则里写到了 ' + crossed.slice(0, 2).join('、'),
      fix: '可能是把别的小问细则抄串了行。每题只写自己那一问的得分点，判分才不会被带偏。'
    });
  }

  return out.slice(0, 4);
}

/** 把体检结果渲染进弹窗里的提示块（只提示，不影响判分）。 */
function renderRubricCheckInto(box, q) {
  if (!box) return;
  box.innerHTML = '';
  const items = rubricClarityFindings(q, state.grading.questions);
  if (!items.length) { box.hidden = true; return; }
  box.hidden = false;
  box.appendChild(el('div', 'q-check-head', '细则可懂度体检（只提示，不影响判分，也不改你的字）'));
  items.forEach((it) => {
    const one = el('div', 'q-check-item');
    one.appendChild(el('b', 'q-check-label', it.label));
    one.appendChild(el('span', 'q-check-fix', '建议：' + it.fix));
    box.appendChild(one);
  });
}

/** 题目行下方的体检摘要行：没有发现问题时整行不存在。 */
function rubricRowHint(idx) {
  const box = $('#rulesBody');
  if (!box) return;
  const q = state.grading.questions[idx];
  const row = box.querySelector(`.rule-row-item[data-q-index="${idx}"]`);
  const old = box.querySelector(`.rule-row-check[data-q-index="${idx}"]`);
  if (old) old.remove();
  if (!row || !q) return;
  const items = rubricClarityFindings(q, state.grading.questions);
  if (!items.length) return;
  const line = el('div', 'rule-row-check');
  line.dataset.qIndex = String(idx);
  const btn = el('button', 'rule-row-check-btn', '细则有 ' + items.length + ' 处可能判不稳 · 看建议');
  btn.type = 'button';
  btn.addEventListener('click', () => openQuestionEditor(idx, 'rubric'));
  line.appendChild(btn);
  row.after(line);
}

/* ------------------------- 让模型看一遍细则（1.3.8） -------------------------
 * 静态核对只能做不会错的事；"这句话能不能稳定判分"要问真正要判卷的模型。
 * 同一条细则文本只问一次（改一个字才重新问），失败不报错、不拦人、不影响判分。
 */
const rubricReviewCache = new Map();

function rubricReviewKey(q) {
  return String((q && q.id) || '') + '\n' + String(rubricTextOf(q) || '');
}

function clearRubricReview(note, list) {
  if (note) note.textContent = '';
  if (list) list.innerHTML = '';
}

function renderRubricReviewResult(out, note, list) {
  list.innerHTML = '';
  if (out.error) {
    note.textContent = out.error + '。细则照常判分，不受影响。';
    return;
  }
  note.textContent = '';
  if (!out.items.length) {
    list.appendChild(el('div', 'q-review-ok', '模型说这份细则它可以稳定判分。'));
    return;
  }
  out.items.forEach((it) => {
    const one = el('div', 'q-review-item');
    one.appendChild(el('b', 'q-review-quote', '「' + it.quote + '」'));
    one.appendChild(el('span', 'q-review-stuck', '卡在哪：' + it.stuck));
    if (it.fix) one.appendChild(el('span', 'q-review-fix', '可以这么写：' + it.fix));
    list.appendChild(one);
  });
}

async function runRubricReview(opts) {
  const q = opts.q;
  const text = String(rubricTextOf(q) || '').trim();
  clearRubricReview(opts.note, opts.list);
  if (!text) { opts.note.textContent = '这道题还没有细则可看。'; return; }
  const key = rubricReviewKey(q);
  const cached = rubricReviewCache.get(key);
  if (cached) { renderRubricReviewResult(cached, opts.note, opts.list); return; }
  if (state.channel.channel !== 'custom') {
    opts.note.textContent = '演示通道没有真实模型可问。要试这个功能，请先在「全局设置」配好接口接入。';
    return;
  }
  opts.btn.disabled = true;
  opts.note.textContent = '模型正在读这份细则…';
  try {
    const res = await fetch('/api/rubric-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: routeModel('review'),
        question: q,
        materials: q.materials || materialValueOf(materialBaseOf(q.id)) || '',
        subject: state.grading.subject || '',
        stage: state.grading.stage || ''
      })
    });
    const data = await res.json();
    const out = data && data.ok ? { items: Array.isArray(data.questions) ? data.questions : [] }
      : { error: (data && data.message) || '模型暂时没看完这份细则' };
    if (rubricReviewCache.size > 40) rubricReviewCache.clear();
    rubricReviewCache.set(key, out);
    renderRubricReviewResult(out, opts.note, opts.list);
  } catch (e) {
    opts.note.textContent = '暂时看不了：' + ((e && e.message) || '连接中断') + '。细则照常判分，不受影响。';
  } finally {
    opts.btn.disabled = false;
  }
}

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

/**
 * 题型归一化：把历史遗留 / 非法的 type 值映射到合法评分方式（与后端 pipeline.js 保持一致）。
 * 早期「识别题号生成题目」「助手草稿生成题目」写入过 type='essay'：
 * 该值不在 TYPE_LABEL 内，行内判分方式按钮会渲染成空文字（透明背景 → 隐形按钮），
 * 后端也会把它当未知类型记 0 分并附提示。essay 语义是主观问答，映射为 AI 智能判分。
 */
const LEGACY_TYPE_MAP = { essay: 'ai' };
/** 学科选项（1.1.6）：知识点标注与薄弱分析用，默认空。 */
const SUBJECTS = ['语文', '数学', '英语', '物理', '化学', '生物', '政治', '历史', '地理'];

/** 学段选项（1.2.26）：与 src/presets.js 的白名单一致，契约测试逐项比对。 */
const STAGES = ['初中', '高中'];

/** 当前学段/学科的可读串，用于提示文案；都没选返回空。 */
function scopeLabel() {
  return [String(state.grading.stage || '').trim(), String(state.grading.subject || '').trim()].filter(Boolean).join(' · ');
}

/**
 * 改了学段/学科后的非阻断提醒（1.2.26）：只告知"旧内容仍是旧口径"，
 * 不拦任何操作、不自动重算。没生成过细则与知识点时不打扰。
 */
function noticeScopeChanged() {
  const qs = state.grading.questions || [];
  const hasRubric = qs.some((q) => q && rubricTextOf(q).trim());
  const hasKnowledge = qs.some((q) => q && q.knowledgePoints
    && (q.knowledgePoints.primary || q.knowledgePoints.secondary));
  const stale = [hasRubric ? '评分细则' : '', hasKnowledge ? '知识点标签' : ''].filter(Boolean);
  const label = scopeLabel();
  toast('本卷范围已改为' + (label || '未选择') + '。'
    + (stale.length ? stale.join('与') + '仍是旧口径，需要时可重新生成；' : '')
    + '已判出的成绩要重跑阅卷才会按新口径计算。', 'warn', 9000);
}

/** 阅卷口径是否处于锁定态（1.2.27）：桌面版导入确认或恢复任务后锁定；浏览器版不归档，保持可随时改。 */
function scopeLockActive() {
  return !!archiveApi() && state.scopeLocked;
}

/** 按锁定态切换「试卷批改」区的下拉与只读行；解锁修改期间下拉重新可见。 */
function renderScopeLockUi() {
  const readout = $('#scopeReadout');
  const stageField = $('#cfgStageField');
  const subjectField = $('#cfgSubjectField');
  if (!readout || !stageField || !subjectField) return;
  updateGradingSidebarSummary();
  const locked = scopeLockActive();
  const editing = locked && state.scopeEditing;
  const hasScope = !!(String(state.grading.stage || '').trim() || String(state.grading.subject || '').trim());
  readout.hidden = !locked;
  stageField.hidden = locked && !editing;
  subjectField.hidden = locked && !editing;
  const text = $('#scopeReadoutText');
  if (text) text.textContent = scopeLabel() || '未选择（本场考试创建时未填）';
  // 两个值都空的老任务不给补选入口：补上学科会让已导出成绩的解释口径悄悄变化。
  const unlock = $('#btnUnlockScope');
  if (unlock) unlock.hidden = !locked || editing || !hasScope;
  const finish = $('#btnFinishScopeEdit');
  if (finish) finish.hidden = !editing;
}

/** 解锁修改：只弹一次确认，已有成绩一律不动，讲清"要重新阅卷才一致"。 */
async function unlockScopeEditing() {
  if (!scopeLockActive()) { state.scopeEditing = !state.scopeEditing; renderScopeLockUi(); return; }
  const ok = await confirmCard({
    title: '解锁修改阅卷口径？',
    lines: [
      '本场考试当前口径：' + (scopeLabel() || '未选择') + '（导入时已锁定）。',
      '改完之后，已经识别和已经判分的成绩不会重跑、也不会被删除；同一场考试里改前改后的批次口径会不一致。',
      '要让整场考试按新口径计算，需要重新阅卷。'
    ],
    okLabel: '解锁修改', cancelLabel: '先不改'
  });
  if (!ok) return;
  state.scopeEditing = true;
  renderScopeLockUi();
  const sel = $('#cfgStage');
  if (sel) sel.focus();
}

function finishScopeEditing() {
  state.scopeEditing = false;
  renderScopeLockUi();
  toast('阅卷口径已重新锁定为' + (scopeLabel() || '未选择') + '。已判出的成绩仍是旧口径，重新阅卷后才一致。', 'ok', 8000);
}

/* ------------------------- AI 建议评价维度（按科目，老师可自定义） -------------------------
 * 独立持久化到 answer-sheet-grader.aidims.v1，不混进 channel/settings 主对象。
 * 这些维度只作为"评价角度"喂给建议提示词；模型看不到手写图，字迹/书写类维度在 advice.js 里被剔除，
 * 由老师在报告卡"教师建议"手写区填写。
 */
const AIDIMS_KEY = 'answer-sheet-grader.aidims.v1';
const AI_DIM_DEFAULT = ['要点覆盖', '语言表达', '逻辑结构', '术语规范'];
const AI_DIM_PRESETS = {
  '语文': ['审题立意', '结构层次', '语言表达', '文言实词', '论证方法'],
  '数学': ['审题', '运算准确', '步骤完整', '建模与转化', '分类讨论'],
  '英语': ['语法准确', '词汇运用', '篇章连贯', '书面表达', '要点覆盖'],
  '物理': ['物理原理', '过程与受力分析', '公式与单位', '实验与误差', '结果表述'],
  '化学': ['概念原理', '方程式与配平', '实验操作与现象', '计算', '术语规范'],
  '生物': ['概念理解', '实验与探究', '图表信息', '因果表述', '术语规范'],
  '政治': ['概念原理', '材料分析', '观点与论证', '时政联系', '术语规范'],
  '历史': ['时空观念', '阶段特征', '史料实证', '历史解释', '答题逻辑'],
  '地理': ['时空分布', '原理规律', '图表判读', '区域认知', '术语规范']
};
function aiDimsPreset(subject) { return AI_DIM_PRESETS[subject] ? AI_DIM_PRESETS[subject].slice() : AI_DIM_DEFAULT.slice(); }
function loadAiDims() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(AIDIMS_KEY) || 'null'); } catch (e) { saved = null; }
  const out = {};
  SUBJECTS.forEach((s) => {
    const v = saved && Array.isArray(saved[s]) ? saved[s] : aiDimsPreset(s);
    out[s] = v.map((d) => String(d || '').trim()).filter(Boolean);
  });
  if (saved && Array.isArray(saved.__default)) out.__default = saved.__default.map((d) => String(d || '').trim()).filter(Boolean);
  else out.__default = AI_DIM_DEFAULT.slice();
  state.aiDims = out;
}
function saveAiDims() { try { localStorage.setItem(AIDIMS_KEY, JSON.stringify(state.aiDims)); } catch (e) { /* noop */ } }
function aiDimsForSubject(subject) {
  const s = String(subject || '').trim();
  const list = (state.aiDims && (state.aiDims[s] || state.aiDims.__default)) || aiDimsPreset(s);
  return Array.isArray(list) && list.length ? list : aiDimsPreset(s);
}
function renderAiDimsSettings() {
  const sel = $('#aiDimsSubject'); const ta = $('#aiDimsList');
  if (!sel || !ta) return;
  if (!sel.options.length) SUBJECTS.forEach((s) => { const o = document.createElement('option'); o.value = s; o.textContent = s; sel.appendChild(o); });
  const cur = sel.value || SUBJECTS[0];
  sel.value = cur;
  ta.value = (state.aiDims[cur] || []).join('\n');
  const hint = $('#aiDimsHint');
  if (hint) hint.textContent = '每行一个评价角度；建议 3–6 个。字迹/书写类不会被 AI 采用（模型看不到手写图），请在报告卡"教师建议"手写。';
}
function bindAiDimsSettings() {
  const sel = $('#aiDimsSubject'); const ta = $('#aiDimsList'); const reset = $('#btnAiDimsReset');
  if (!sel || !ta) return;
  const commit = () => {
    const s = sel.value;
    state.aiDims[s] = String(ta.value || '').split('\n').map((d) => d.trim()).filter(Boolean);
    saveAiDims();
  };
  sel.addEventListener('change', renderAiDimsSettings);
  ta.addEventListener('change', commit);
  if (reset) reset.addEventListener('click', () => { state.aiDims[sel.value] = aiDimsPreset(sel.value); saveAiDims(); renderAiDimsSettings(); toast('已恢复该学科默认维度', 'ok'); });
}

const VALID_QUESTION_TYPES = ['exact', 'numeric', 'multi', 'keyword', 'regex', 'ai', 'manual', 'choice'];

function normalizeQuestionType(type) {
  const t = String(type || '').trim();
  if (!t) return 'exact';
  if (LEGACY_TYPE_MAP[t]) return LEGACY_TYPE_MAP[t];
  return VALID_QUESTION_TYPES.indexOf(t) >= 0 ? t : 'exact';
}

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
  manual: '完全由您人工打分，系统先按 0 分计并给出提示，阅卷后在改分面板里填分数。'
};

/** 每种题型可用的规则键提示（给需要更多控制的用户）。 */
const RULE_TIP = {
  exact: '进阶设置：cs=1 区分大小写、ac=1 允许包含标准答案',
  numeric: '进阶设置：tol=0.1 容差、tolType=rel 按百分比算容差、unit=cm 单位',
  multi: '进阶设置：sep=; 分隔符、ig=1 不看先后顺序、pc=0 不给部分分',
  keyword: '进阶设置：kw=甲|乙 关键词、kp=2 每个关键词分值、ao=1 全部命中才得分',
  regex: '进阶设置：re=^A[、.] 正则写法',
  ai: '进阶设置：mr=0.3 至少给三成分（有内容但表述不完整时）',
  manual: '人工判分题：整题不发给模型，阅卷后在「人工阅卷」里逐份给分；没给分的暂按 0 分计并标「待人工给分」'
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

let questionEditorIndex = -1;

/** 清空题目（1.1.9）：只清题目清单与材料，不动草稿/校正/成绩；二次确认防手滑。 */
function clearAllQuestions() {
  const n = (state.grading.questions || []).length;
  if (!n) { toast('目前没有题目可清空', 'warn'); return; }
  const kp = state.grading.questions.filter((q) => q && q.knowledgePoints
    && (q.knowledgePoints.primary || q.knowledgePoints.secondary)).length;
  const msg = '确认清空全部 ' + n + ' 道题' + (kp ? '（其中 ' + kp + ' 题含知识点标签）' : '')
    + '及评分标准吗？\n\n不会删除：待应用草稿、人工校正、已判成绩、阅卷总体说明。';
  if (!window.confirm(msg)) return;
  state.grading.questions = [];
  state.grading.materials = {};
  questionEditorIndex = -1;
  markEditingRuleRow();
  const modal = $('#questionEditorModal');
  if (modal) modal.hidden = true;
  saveSettings();
  renderRules();
  renderWeakness();
  toast('已清空 ' + n + ' 道题', 'ok');
}

function questionRowStatus(q, base) {
  const material = base ? (materialValueOf(base).trim() ? '材料✓' : '材料·') : '';
  const answer = String(q.standard || '').trim() ? '答案✓' : '答案·';
  const rubric = rubricTextOf(q).trim() ? '细则✓' : '细则·';
  const kp = q && q.knowledgePoints ? q.knowledgePoints : {};
  const knowledge = (kp.primary || kp.secondary) ? '知识点✓' : '';
  // 作答形式在列表里就要认得出来：图形题与混合题的判分链路跟纯文字题不同
  const visual = q && q.visual === 'mixed' ? '图文题' : (q && q.visual ? '图形题' : '');
  return [material, answer, rubric, knowledge, visual].filter(Boolean).join('  ');
}

function refreshQuestionRow(idx) {
  const row = $(`#rulesBody .rule-row-item[data-q-index="${idx}"]`);
  const q = state.grading.questions[idx];
  if (!row || !q) return;
  const status = row.querySelector('.rule-row-status');
  if (status) {
    status.textContent = questionRowStatus(q, materialBaseOf(q.id));
    const kp = q.knowledgePoints || {};
    status.title = (kp.primary || kp.secondary)
      ? '主：' + (kp.primary || '（空）') + '　次：' + (kp.secondary || '（空）') : '';
  }
  const type = row.querySelector('.rule-row-type');
  // 未识别的题型值也要显示占位文字，避免透明按钮渲染成"隐形按钮"
  if (type) type.textContent = TYPE_LABEL[normalizeQuestionType(q.type)] || '未设置';
  const points = row.querySelector('.rule-row-points');
  if (points && points.tagName !== 'INPUT') points.textContent = (q.points ?? 0) + ' 分';
  rubricRowHint(idx);
}

/* 判分方式的小型二级选框：贴着当前行显示，点击外部、Esc 或滚动即关闭。 */
function typePopoverLayer() {
  let layer = $('#typePopover');
  if (!layer) {
    layer = el('div', 'ui-popover');
    layer.id = 'typePopover';
    layer.hidden = true;
    document.body.appendChild(layer);
  }
  return layer;
}

function closeTypePopover() {
  const layer = $('#typePopover');
  if (layer) layer.hidden = true;
  document.removeEventListener('mousedown', closeTypePopoverOnOutside, true);
}

function closeTypePopoverOnOutside(e) {
  const layer = $('#typePopover');
  if (layer && !layer.hidden && !layer.contains(e.target) && !e.target.closest('.rule-row-type')) closeTypePopover();
}

function openTypePopover(anchor, idx) {
  const q = state.grading.questions[idx];
  if (!q) return;
  closeTypePopover();
  const layer = typePopoverLayer();
  layer.innerHTML = '';
  const title = el('div', 'ui-popover-title', '判分方式');
  layer.appendChild(title);
  Object.keys(TYPE_LABEL).forEach((key) => {
    const b = el('button', 'ui-popover-item' + (normalizeQuestionType(q.type) === key ? ' active' : ''), TYPE_LABEL[key]);
    b.type = 'button';
    b.addEventListener('click', () => {
      const wasManual = isManualType(q);
      q.type = key;
      saveSettings();
      closeTypePopover();
      renderRules();
      if ($('#questionEditorModal') && !$('#questionEditorModal').hidden) renderQuestionEditor();
      if (isManualType(q) && !wasManual) {
        toast('第 ' + (q.id || '') + ' 题改为人工判分：不再发给模型，之后在「人工阅卷」里逐份给分', 'ok', 6000);
      }
    });
    layer.appendChild(b);
  });
  layer.hidden = false;
  const r = anchor.getBoundingClientRect();
  const box = layer.getBoundingClientRect();
  let left = r.left;
  left = Math.max(10, Math.min(left, window.innerWidth - box.width - 10));
  let top = r.bottom + 6;
  if (top + box.height > window.innerHeight - 10) top = r.top - box.height - 6;
  layer.style.left = Math.round(left) + 'px';
  layer.style.top = Math.round(Math.max(10, top)) + 'px';
  setTimeout(() => document.addEventListener('mousedown', closeTypePopoverOnOutside, true), 0);
}

function beginPointsEdit(btn, idx) {
  const q = state.grading.questions[idx];
  if (!q) return;
  closeTypePopover();
  const input = document.createElement('input');
  input.type = 'number';
  input.step = '0.5';
  input.min = '0';
  input.className = 'rule-row-points-input';
  input.value = q.points ?? 0;
  const oldPoints = q.points ?? 0;
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save) {
      const newVal = Number(input.value) || 0;
      q.points = newVal;
      ensureRubric(q);
      saveSettings();
      renderRules();
      // U3/U5：轻量确认直接执行，改分值后用 toast 里的「撤销」恢复原值（只回退数值，不重判）
      if (newVal !== oldPoints) {
        toastWithAction('分值已改为 ' + newVal + ' 分', 'ok', UNDO_TOAST_MS, '撤销', () => {
          q.points = oldPoints; ensureRubric(q); saveSettings(); renderRules();
        });
      }
      return;
    }
    renderRules();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  btn.replaceWith(input);
  input.focus();
  input.select();
}

function renderRules() {
  const box = $('#rulesBody');
  if (!box) return;
  renderQmarkEntry(); // 题目增删、改成人工判分，入口按钮上的题数与待给分份数都要跟着变
  updateGradingSidebarSummary();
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
      // 只有同一大题含多个小问时才在清单里单列共享材料行；单题材料放到弹窗内编辑，避免清单行数翻倍。
      if (members.length > 1) {
        const group = el('button', 'rule-group-row');
        group.type = 'button';
        group.dataset.materialBase = base;
        group.appendChild(el('span', 'rule-group-title', materialGroupLabel(base, members)));
        group.appendChild(el('span', 'rule-group-status', materialValueOf(base).trim() ? '已填写' : '待填写'));
        group.addEventListener('click', () => openQuestionEditor(state.grading.questions.indexOf(members[0]), 'material'));
        box.appendChild(group);
      }
    }

    const row = el('div', 'rule-row-item');
    row.dataset.qIndex = String(idx);
    if (idx === questionEditorIndex) row.classList.add('is-editing');

    const open = el('button', 'rule-row-open');
    open.type = 'button';
    open.appendChild(el('span', 'rule-row-qid', q.id || ('Q' + (idx + 1))));
    const status = el('span', 'rule-row-status', questionRowStatus(q, base));
    const kp = q.knowledgePoints || {};
    if (kp.primary || kp.secondary) {
      status.title = '主：' + (kp.primary || '（空）') + '　次：' + (kp.secondary || '（空）');
    }
    open.appendChild(status);
    open.addEventListener('click', () => openQuestionEditor(idx));

    const type = el('button', 'rule-row-type', TYPE_LABEL[normalizeQuestionType(q.type)] || '未设置');
    type.type = 'button';
    type.title = '点击修改判分方式';
    type.addEventListener('click', (e) => { e.stopPropagation(); openTypePopover(type, idx); });

    const points = el('button', 'rule-row-points', (q.points ?? 0) + ' 分');
    points.type = 'button';
    points.title = '点击修改分值';
    points.addEventListener('click', (e) => { e.stopPropagation(); beginPointsEdit(points, idx); });

    const del = el('button', 'del-btn', '×');
    del.title = '删除该题';
    del.addEventListener('click', () => {
      if (!window.confirm('确认删除题目 ' + (q.id || '') + ' 吗？')) return;
      state.grading.questions.splice(idx, 1);
      if (questionEditorIndex >= state.grading.questions.length) questionEditorIndex = state.grading.questions.length - 1;
      saveSettings();
      renderRules();
      if ($('#questionEditorModal') && !$('#questionEditorModal').hidden) renderQuestionEditor();
    });

    // 按题指定接入（1.3.1）：行上只留一颗红点，不占文字宽度；具体用哪个模型写进题目弹窗。
    // 每行都挂这个节点（没命中就保持透明），行是固定五列网格，少一个子元素会把 × 挤到第二行。
    const modelMark = el('span', 'rule-row-model');
    const modelTip = isManualType(q) ? '' : questionChannelRowLabel(q.id);
    if (modelTip) {
      modelMark.classList.add('is-on');
      modelMark.title = modelTip;
      modelMark.setAttribute('aria-label', modelTip);
    }
    row.append(open, type, points, modelMark, del);
    box.appendChild(row);
    rubricRowHint(idx);
  });
  box.scrollTop = Math.min(scrollTop, box.scrollHeight);
}

function closeQuestionEditor() {
  const modal = $('#questionEditorModal');
  if (modal) modal.hidden = true;
  questionEditorIndex = -1;
}

function editorField(label, node, hint) {
  const wrap = el('label', 'q-editor-field');
  const head = el('span', null, label);
  if (hint) head.appendChild(hint);
  wrap.appendChild(head);
  wrap.appendChild(node);
  return wrap;
}

/* 参考答案图（B1-a）：图随题目走，因为 task-archive.js 是 grading: clone(state.grading)
   整份进快照，归档 / 恢复 / 精简包都自动跟随，不必改数据格式。代价是 manifest.json 变大，
   所以上限卡死：单张压缩后 400KB、全卷合计 1.2MB。 */
const REF_IMAGE_MAX_BYTES = 400 * 1024;
const REF_IMAGE_TOTAL_MAX_BYTES = 1.2 * 1024 * 1024;
const REF_IMAGE_MAX_DIM = 1400;

/** dataURL 的近似字节数（base64 每 4 字符 ≈ 3 字节）。 */
function refImageBytes(dataUrl) {
  const s = String(dataUrl || '');
  const i = s.indexOf(',');
  if (i < 0) return 0;
  return Math.floor((s.length - i - 1) * 3 / 4);
}

/** 全卷已占用的参考答案图字节数（可排除某题，用于替换时重算）。 */
function refImageTotalBytes(exceptIndex) {
  return (state.grading.questions || []).reduce((sum, x, i) => {
    if (i === exceptIndex || !x || !x.refImage) return sum;
    return sum + refImageBytes(x.refImage);
  }, 0);
}

/** 从 dataURL 载入图片：主进程取回的剪贴板图走这条，不必先解成 Blob。 */
function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const done = (fn, value) => { clearTimeout(timer); fn(value); };
    const timer = setTimeout(() => done(reject, new Error('图片解码超时（超过 ' + Math.round(IMAGE_DECODE_TIMEOUT_MS / 1000) + ' 秒）')), IMAGE_DECODE_TIMEOUT_MS);
    img.onload = () => done(resolve, img);
    img.onerror = () => done(reject, new Error('图片无法解码'));
    img.src = dataUrl;
  });
}

/** 压缩并校验参考答案图：长边夹到 1400、JPEG 0.7；超限直接拒绝并说明怎么办。入参可为 File/Blob 或 dataURL。 */
async function compressRefImage(src) {
  const img = typeof src === 'string' ? await loadImageFromDataUrl(src) : await loadImageElement(src);
  const w0 = Number(img.naturalWidth || img.width) || 0;
  const h0 = Number(img.naturalHeight || img.height) || 0;
  if (!w0 || !h0) throw new Error('读不到图片尺寸，请换一张或重新截图');
  const scale = Math.min(1, REF_IMAGE_MAX_DIM / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);
  const out = canvas.toDataURL('image/jpeg', 0.7);
  const bytes = refImageBytes(out);
  if (!bytes) throw new Error('图片压缩失败');
  if (bytes > REF_IMAGE_MAX_BYTES) {
    throw new Error('这张图截得太大了（压缩后仍有 ' + Math.round(bytes / 1024) + 'KB，单张上限 '
      + Math.round(REF_IMAGE_MAX_BYTES / 1024) + 'KB）——只框答案图那一小块，别截整屏');
  }
  return out;
}

/* 参考答案图的四条取图入口（1.7.13）：上传 / 系统截图 / 粘贴 / 拖拽。
   全部汇到同一个 applyRefImage 出口——压缩、单张 400KB、全卷 1.2MB 只有这一处判断，
   任何入口都不给绕开的机会，也就不必在每个入口重复一遍上限判断。 */
async function applyRefImage(src, verb) {
  const q = state.grading.questions[questionEditorIndex];
  if (!q) return false;
  if (!visualModeOfLocal(q)) {
    toast('这道题的作答形式是「纯文字」，不看参考答案图；先把档位改成「图文混合」或「纯图形」', 'warn', 6000);
    return false;
  }
  try {
    const dataUrl = await compressRefImage(src);
    const next = refImageTotalBytes(questionEditorIndex) + refImageBytes(dataUrl);
    if (next > REF_IMAGE_TOTAL_MAX_BYTES) {
      toast('全卷参考答案图合计将超过 1.2MB，请先移除其它题的参考图', 'err', 6000);
      return false;
    }
    q.refImage = dataUrl;
    saveSettings();
    renderQuestionEditor();
    toast(verb + '（约 ' + Math.round(refImageBytes(dataUrl) / 1024) + 'KB）', 'ok');
    return true;
  } catch (e) {
    toast((e && e.message) || '参考答案图处理失败', 'err', 6000);
    return false;
  }
}

/* 借 Windows 自带截图做选区：我们只负责「把窗口藏好」和「把图取回来」，
   选区、多显示器、DPI 全交给系统，因此不需要常驻热键，也不与微信/QQ 的截图键冲突。
   refSnipWatch 只在点过「截图」之后非空，且只兑现一次——剪贴板里躺着早先复制的别的图时，
   靠指纹比对挡住，宁可不动也不误填。 */
let refSnipWatch = null;
const REF_SNIP_TTL_MS = 5 * 60 * 1000;
const REF_SNIP_FALLBACK = '唤不起系统截图：请直接按 Win+Shift+S，再回到这个窗口 Ctrl+V';

function refImageEditorOpen() {
  const modal = $('#questionEditorModal');
  return !!(modal && !modal.hidden && state.grading.questions[questionEditorIndex]);
}

function refImageSnipReady() {
  const cap = window.WenyanCapture;
  return !!(cap && cap.available && cap.snip && cap.clipboardImage);
}

async function launchSystemSnip() {
  if (!refImageSnipReady()) { toast(REF_SNIP_FALLBACK, 'warn', 7000); return; }
  const cap = window.WenyanCapture;
  let before = '';
  try {
    const r = await cap.clipboardImage({ wantImage: false });
    before = (r && r.hash) || '';
  } catch (e) { before = ''; }
  refSnipWatch = { hash: before, at: Date.now() };
  const r = await cap.snip().catch(() => null);
  if (!r || !r.ok) {
    refSnipWatch = null;
    toast((r && r.message) || REF_SNIP_FALLBACK, 'warn', 7000);
  }
}

async function consumeSnipImage() {
  if (!refSnipWatch) return;
  const seen = refSnipWatch;
  refSnipWatch = null;
  if (Date.now() - seen.at > REF_SNIP_TTL_MS) return;
  if (!refImageEditorOpen()) return;
  const r = await window.WenyanCapture.clipboardImage({ wantImage: true }).catch(() => null);
  if (!r || !r.ok || !r.dataUrl) {
    toast('没拿到图，也可以在这个窗口直接 Ctrl+V', 'warn', 6000);
    return;
  }
  if (seen.hash && r.hash === seen.hash) return;
  await applyRefImage(r.dataUrl, '已取用刚截的图');
}

/** 从粘贴/拖拽事件里挑出第一张图片；没有图片就返回 null（粘文字必须原样放行）。 */
function imageFromTransfer(transfer) {
  const items = transfer && transfer.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === 'file' && /^image\//i.test(it.type || '')) return it.getAsFile();
    }
  }
  const files = transfer && transfer.files;
  if (files) {
    for (let i = 0; i < files.length; i++) {
      if (/^image\//i.test(files[i].type || '')) return files[i];
    }
  }
  return null;
}

/** 把图片文件拖到参考答案图区块上即可取用；拖进来的不是图片就什么都不动。 */
function bindRefImageDrop(box) {
  box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drop'); });
  box.addEventListener('dragleave', () => box.classList.remove('drop'));
  box.addEventListener('drop', (e) => {
    e.preventDefault();
    box.classList.remove('drop');
    const f = imageFromTransfer(e.dataTransfer);
    if (f) applyRefImage(f, '已拖入参考答案图');
  });
}

/**
 * 按题目当前档位重新生成该题细则（方案 3）。
 * 正常流程是助手先出答案、之后老师才在批改区标作答形式，此时已生成的细则是按纯文字写的；
 * 这个入口让你标完档位就地重生成一次，不必回到助手区绕一圈。
 */
async function regenerateRubricForQuestion(index) {
  const q = (state.grading.questions || [])[index];
  if (!q) return;
  const sourceText = String(state.reference && state.reference.sourceText || '').trim();
  if (!sourceText) {
    toast('还没有参考答案原文：请先到「参考答案」或助手区放入答案内容，才能重新生成细则', 'warn', 6000);
    return;
  }
  const busy = beginBusy('正在按作答形式重新生成第 ' + q.id + ' 题细则…');
  try {
    const res = await fetch('/api/reference', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: routeModel('assistant'),
        questions: [{
          id: q.id, type: 'ai', points: Number(q.points) || 0,
          standard: String(q.standard || ''), rubric: { text: '' },
          visual: visualModeOfLocal(q)
        }],
        materials: { ...state.grading.materials || {} },
        referenceText: sourceText,
        only: q.id,
        memory: state.assistant.memory,
        subject: state.grading.subject || '',
        stage: state.grading.stage || ''
      })
    });
    const data = await res.json();
    if (!data.ok) throw new Error((data.code ? '[' + data.code + '] ' : '') + (data.message || '细则生成失败'));
    const item = (Array.isArray(data.items) ? data.items : [])
      .find((x) => normalizeQid(x.qid) === normalizeQid(q.id));
    const rubric = item && String(item.rubric || '').trim();
    if (!rubric) { toast('模型没有给出该题细则，请稍后重试或手动填写', 'warn', 6000); return; }
    const old = rubricTextOf(q).trim();
    if (old && !window.confirm('将用新细则覆盖第 ' + q.id + ' 题现有细则，确认？')) return;
    q.rubric = { text: rubric };
    if (item && String(item.standard || '').trim() && !String(q.standard || '').trim()) {
      q.standard = String(item.standard).trim();
    }
    saveSettings();
    renderRules();
    renderQuestionEditor();
    toast('第 ' + q.id + ' 题细则已按「' + (visualModeOfLocal(q) === 'mixed' ? '图文混合' : visualModeOfLocal(q) === 'figure' ? '纯图形' : '纯文字') + '」重新生成', 'ok', 5000);
  } catch (e) {
    toast('重新生成细则失败：' + ((e && e.message) || String(e)), 'err', 7000);
  } finally {
    endBusy(busy);
  }
}

/** 档位归一（前端侧）：历史布尔 true 按纯图形解释。 */
function visualModeOfLocal(q) {
  const v = q && q.visual;
  if (!v) return '';
  return v === 'mixed' ? 'mixed' : 'figure';
}

function renderQuestionEditor() {
  const body = $('#questionEditorBody');
  if (!body) return;
  const q = state.grading.questions[questionEditorIndex];
  if (!q) { closeQuestionEditor(); return; }
  ensureRubric(q);
  body.innerHTML = '';

  $('#questionEditorTitle').textContent = '编辑题目 · ' + (q.id || ('Q' + (questionEditorIndex + 1)));
  $('#questionEditorPos').textContent = (questionEditorIndex + 1) + ' / ' + state.grading.questions.length;
  $('#btnQuestionPrev').disabled = questionEditorIndex <= 0;
  $('#btnQuestionNext').disabled = questionEditorIndex >= state.grading.questions.length - 1;

  const inpId = document.createElement('input');
  inpId.type = 'text';
  inpId.value = q.id || '';
  inpId.addEventListener('change', () => {
    q.id = inpId.value.trim() || ('Q' + (questionEditorIndex + 1));
    saveSettings();
    renderRules();
    renderQuestionEditor();
  });
  body.appendChild(editorField('题号', inpId));

  // 按题指定接入（1.3.1）：模型名不占题目行的宽度，红点悬停或打开这里看详情
  // 人工判分的题根本不发给模型，接哪个都一样，直接把「互斥」说清楚。
  const manualQ = isManualType(q);
  const chanOut = el('div', 'q-editor-readonly', manualQ
    ? '本题判分方式为「人工判分」：不发给模型，识别与判分都跳过，请在「人工阅卷」里逐份给分'
    : questionChannelEditorLabel(q.id));
  body.appendChild(editorField(manualQ ? '判分方式' : '判分接入', chanOut));

  const base = materialBaseOf(q.id);
  if (base) {
    const members = state.grading.questions.filter((x) => materialBaseOf(x.id) === base);
    body.appendChild(renderMaterialBlock(base, members, 'editor-material', () => {
      const group = Array.from(document.querySelectorAll('#rulesBody .rule-group-row'))
        .find((g) => g.dataset.materialBase === base);
      if (group) {
        const badge = group.querySelector('.rule-group-status');
        if (badge) badge.textContent = materialValueOf(base).trim() ? '已填写' : '待填写';
      }
      refreshQuestionRow(questionEditorIndex);
    }));
  }

  const std = document.createElement('input');
  std.type = 'text';
  std.value = q.standard === undefined || q.standard === null ? '' : String(q.standard);
  std.placeholder = '正确答案；多空用 | 分隔';
  std.addEventListener('input', () => {
    q.standard = std.value;
    saveSettings();
    refreshQuestionRow(questionEditorIndex);
  });
  body.appendChild(editorField('标准答案', std));

  /* 图形作答档位：关闭 / 图文混合（写+画）/ 纯图形（只画）。
     理科卷上「纯作图」很少，多数是「算+画」「写+画」——一律按纯图形处理会把学生写的
     方程式、计算过程整个丢掉，所以必须分档。历史数据里的布尔 true 按纯图形解释。 */
  const vmode = visualModeOfLocal(q);
  const visualSeg = el('div', 'q-editor-visual');
  [['', '纯文字', '按文字作答判分，不看图'],
    ['mixed', '图文混合', '文字照常转录判分，图形另发原图给模型看'],
    ['figure', '纯图形', '不转录图形，整题只看原图判分']]
    .forEach(([val, text, tip]) => {
      const b = el('button', 'seg-btn' + (vmode === val ? ' active' : ''), text);
      b.type = 'button';
      b.title = tip;
      b.addEventListener('click', () => {
        if (vmode === val) return;
        q.visual = val;
        // 关档就丢掉参考图：留着没人读，只会白白撑大归档
        if (!val) q.refImage = '';
        saveSettings();
        refreshQuestionRow(questionEditorIndex);
        renderQuestionEditor();
      });
      visualSeg.appendChild(b);
    });
  body.appendChild(editorField('作答形式', visualSeg));

  // 参考答案图（可选）：判分时先给模型看参考图、再看学生图，按要素比对。
  // 上传 / 截图 / 粘贴 / 拖拽四个入口都只走 applyRefImage 这一个出口，压缩与上限不重复判。
  if (vmode) {
    const refBox = el('div', 'q-editor-ref');
    refBox.appendChild(el('span', 'q-editor-ref-label', '参考答案图'));
    const btnRow = el('div', 'q-editor-ref-btns');
    const pick = document.createElement('input');
    pick.type = 'file';
    pick.accept = 'image/*';
    pick.className = 'q-editor-ref-file';
    pick.addEventListener('change', () => {
      const f = pick.files && pick.files[0];
      pick.value = '';
      if (f) applyRefImage(f, '参考答案图已保存');
    });
    const upload = el('button', 'btn btn-ghost btn-sm', '上传文件');
    upload.type = 'button';
    upload.addEventListener('click', () => pick.click());
    btnRow.appendChild(upload);
    // 「截图」只在桌面版出现：浏览器版没有主进程，粘贴和拖拽照常可用
    if (refImageSnipReady()) {
      const snip = el('button', 'btn btn-ghost btn-sm', '截图');
      snip.type = 'button';
      snip.title = '唤起 Windows 截图：框住答案图后回到这里，图会自动填进来';
      snip.addEventListener('click', () => { launchSystemSnip(); });
      btnRow.appendChild(snip);
    }
    refBox.append(btnRow, pick,
      el('p', 'q-editor-ref-hint', '只框答案图那一小块，别截整屏（单张压缩后上限 400KB）。也可以直接 Ctrl+V 粘贴，或把图拖进来。'));
    if (q.refImage) {
      const cur = el('div', 'q-editor-ref-cur');
      const thumb = el('img', 'q-ref-thumb');
      thumb.src = q.refImage;
      thumb.alt = '参考答案图';
      cur.append(thumb,
        el('span', 'muted', Math.round(refImageBytes(q.refImage) / 1024) + ' KB'),
        Object.assign(el('button', 'btn btn-ghost btn-sm', '移除'), { type: 'button' }));
      cur.querySelector('button').addEventListener('click', () => {
        q.refImage = '';
        saveSettings();
        renderQuestionEditor();
      });
      refBox.appendChild(cur);
    }
    bindRefImageDrop(refBox);
    body.appendChild(refBox);

    // 标完档位就地重生成细则：正常流程里细则是在标档之前生成的，不重算就还是纯文字那套
    const regen = el('button', 'btn btn-ghost btn-sm', '按此档位重新生成该题细则');
    regen.type = 'button';
    regen.addEventListener('click', () => regenerateRubricForQuestion(questionEditorIndex));
    body.appendChild(regen);
  }

  // 知识点标签（1.1.6）：教材官方说法，主/次分开填；只展示与校对，不拦分。
  const kp = ensureKnowledgePoints(q);
  const kpRow = el('div', 'row-2 knowledge-row');
  const primary = document.createElement('input');
  primary.type = 'text';
  primary.value = kp.primary || '';
  primary.placeholder = '主知识点（教材说法）';
  primary.addEventListener('input', () => { kp.primary = primary.value.trim(); saveSettings(); refreshQuestionRow(questionEditorIndex); });
  const secondary = document.createElement('input');
  secondary.type = 'text';
  secondary.value = kp.secondary || '';
  secondary.placeholder = '次知识点（可空）';
  secondary.addEventListener('input', () => { kp.secondary = secondary.value.trim(); saveSettings(); refreshQuestionRow(questionEditorIndex); });
  kpRow.append(
    editorField('主知识点', primary),
    editorField('次知识点', secondary)
  );
  body.appendChild(kpRow);

  // 判分方式与满分已移到题目行内直接编辑，弹窗只呈现其余内容。
  const advanced = document.createElement('input');
  advanced.type = 'text';
  advanced.value = formatRules(q);
  advanced.placeholder = '一般不用填';
  advanced.addEventListener('change', () => {
    state.grading.questions[questionEditorIndex] = parseRules(advanced.value, q);
    saveSettings();
    renderRules();
    renderQuestionEditor();
  });
  body.appendChild(editorField('进阶设置', advanced, infoTipNode(RULE_TIP[q.type || 'exact'] || '进阶规则说明')));

  const rubricHead = el('div', 'q-editor-section-head');
  rubricHead.appendChild(el('span', 'q-editor-section-title', '评分细则'));
  const rubricSummaryEl = el('span', 'rb-toggle-s', rubricSummary(q.rubric));
  rubricSummaryEl.hidden = true;
  rubricHead.appendChild(rubricSummaryEl);
  body.appendChild(rubricHead);
  const rubricCheck = el('div', 'q-rubric-check');
  rubricCheck.hidden = true;
  const review = el('div', 'q-review');
  const reviewBtn = el('button', 'q-review-btn', '让模型看一遍细则');
  reviewBtn.type = 'button';
  reviewBtn.title = '把这份细则交给当前接入的模型读一遍，请它回报自己无法确定该给几分的地方；不改动你的细则，也不影响判分';
  const reviewNote = el('div', 'q-review-note');
  const reviewList = el('div', 'q-review-list');
  review.append(reviewBtn, reviewNote, reviewList);
  reviewBtn.addEventListener('click', () => runRubricReview({ btn: reviewBtn, note: reviewNote, list: reviewList, q }));

  body.appendChild(renderRubricEditor(q, () => {
    rubricSummaryEl.textContent = rubricSummary(q.rubric);
    saveSettings();
    refreshQuestionRow(questionEditorIndex);
    renderRubricCheckInto(rubricCheck, q);
    clearRubricReview(reviewNote, reviewList);
  }));
  body.appendChild(rubricCheck);
  renderRubricCheckInto(rubricCheck, q);
  body.appendChild(review);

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
    renderQuestionEditor();
    refreshQuestionRow(questionEditorIndex);
  });
  const bClear = el('button', 'rb-mini', '清空');
  bClear.addEventListener('click', () => {
    q.rubric = { text: '' };
    renderQuestionEditor();
    refreshQuestionRow(questionEditorIndex);
  });
  actions.append(bSample, bClear);
  body.appendChild(actions);

  const bDelete = el('button', 'btn btn-ghost btn-sm q-editor-delete', '删除这道题');
  bDelete.addEventListener('click', () => {
    if (!window.confirm('确认删除题目 ' + (q.id || '') + ' 吗？')) return;
    state.grading.questions.splice(questionEditorIndex, 1);
    saveSettings();
    renderRules();
    if (!state.grading.questions.length) { closeQuestionEditor(); return; }
    questionEditorIndex = Math.min(questionEditorIndex, state.grading.questions.length - 1);
    renderQuestionEditor();
  });
  body.appendChild(bDelete);
}

/** 只切换「当前编辑行」的高亮类，不重绘整张清单（重绘会丢滚动位置与输入焦点）。 */
function markEditingRuleRow() {
  const box = $('#rulesBody');
  if (!box) return;
  Array.from(box.querySelectorAll('.rule-row-item')).forEach((r) => {
    r.classList.toggle('is-editing', Number(r.dataset.qIndex) === questionEditorIndex);
  });
}

function openQuestionEditor(idx, focus) {
  if (!state.grading.questions[idx]) return;
  questionEditorIndex = idx;
  markEditingRuleRow();
  const modal = $('#questionEditorModal');
  if (!modal) return;
  modal.hidden = false;
  renderQuestionEditor();
  if (focus === 'material') {
    const ta = $('#questionEditorBody .rule-material-text');
    if (ta) { ta.scrollIntoView({ block: 'center' }); ta.focus(); }
  }
  if (focus === 'rubric') {
    const ta = $('#questionEditorBody .rb-text');
    const check = $('#questionEditorBody .q-rubric-check');
    const target = check && !check.hidden ? check : ta;
    if (target) target.scrollIntoView({ block: 'center' });
    if (ta) ta.focus({ preventScroll: true });
  }
}

/* ------------------------- 文砚阅卷助手 ------------------------- */

let assistantBusy = false;
let assistantThinking = null; // { text } 助手回复前的「思考中」占位气泡，不入 history、不持久化
// 待发附件：文件在本地提取为文字后随下一条消息发出；只存内存，不持久化、不上传文件本身
let assistantAttachments = []; // [{ name, chars, text, error }]
const assistantMemoryUi = { category: 'all', search: '', editingId: '', editingCategoryKey: '' };

// 整段答案拆题模式：只在本次发送生效，不写 localStorage / 不进任务快照。
const ASSISTANT_SPLIT_MARKER = '【整段答案拆题模式】';
const ASSISTANT_INPUT_PLACEHOLDER = '例如：第 16 题的材料是……；标准答案是……。也可以点「发送文件」直接发 Word / PDF。';
const ASSISTANT_SPLIT_PLACEHOLDER = '粘贴一整段带题号的参考答案，例如「16.（1）…… 16.（2）…… 17. ……」，发送后助手会按题号拆成逐题草稿。';
let assistantSplitMode = false;
// 诊断块「复制原文」用：模型这次返回的原始内容（1.2.28）。
// 解析失败时不再把整坨 JSON 铺进气泡，原文改由这里按需复制给协助者定位。
let assistantDiagnosticRaw = '';

function syncAssistantSplitModeUI() {
  const btn = $('#btnAssistantSplitMode');
  const hint = $('#assistantSplitHint');
  const input = $('#assistantInput');
  if (btn) {
    btn.setAttribute('aria-pressed', assistantSplitMode ? 'true' : 'false');
    btn.textContent = assistantSplitMode ? '拆题模式：开' : '整段答案拆题';
  }
  if (hint) hint.hidden = !assistantSplitMode;
  if (input) input.placeholder = assistantSplitMode ? ASSISTANT_SPLIT_PLACEHOLDER : ASSISTANT_INPUT_PLACEHOLDER;
}

function setAssistantSplitMode(on) {
  assistantSplitMode = !!on;
  syncAssistantSplitModeUI();
}

/** 生成知识点标签按钮（1.1.6）：仅当存在含材料或答案的草稿时可用，与 applied 状态无关。 */
function syncKnowledgeButton() {
  const btn = $('#btnAssistantKnowledge');
  if (!btn) return;
  const hasSource = (state.assistant.drafts || []).some((d) => d
    && (String(d.material || '').trim() || String(d.answer || '').trim()));
  btn.disabled = !hasSource || !!assistantBusy;
  btn.title = hasSource ? '用于薄弱分析：基于已生成的材料/答案草稿，再请求模型为每题生成知识点标签'
    : '请先发送试卷/题干与答案，生成材料或答案草稿后再使用';
}

/** 生成知识点标签（1.1.6）：基于已有草稿二次请求模型，结果直接写回题目清单。 */
async function generateKnowledgeTags() {
  if (assistantBusy) return;
  const btn = $('#btnAssistantKnowledge');
  if (!btn || btn.disabled) return;
  const entries = (state.assistant.drafts || [])
    .filter((d) => d && (String(d.material || '').trim() || String(d.answer || '').trim()))
    .map((d) => ({ qid: String(d.qid || '').trim(), material: String(d.material || '').trim(), answer: String(d.answer || '').trim() }))
    .filter((e) => e.qid);
  if (!entries.length || !state.grading.questions.length) {
    assistantSetNotice('请先在助手里生成材料/答案草稿，并确认题目清单已配置', 'warn');
    return;
  }
  assistantBusy = true;
  syncKnowledgeButton();
  assistantSetNotice('正在为每题生成知识点标签…');
  try {
    readChannelForm();
    const res = await fetch('/api/knowledge/tags', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: routeModel('analysis'),
        subject: state.grading.subject || '',
        stage: state.grading.stage || '',
        entries,
        questions: state.grading.questions.map((q) => ({ id: q.id }))
      })
    });
    const out = await res.json();
    if (!out.ok) {
      logUiError('知识点生成失败', out);
      assistantSetNotice('知识点没有生成成功。请检查网络和模型连接后重试，也可以手动填写每题知识点，不影响阅卷。', 'warn');
      return;
    }
    let n = 0;
    (out.items || []).forEach((it) => {
      const q = state.grading.questions.find((x) => String(x.id).trim() === String(it.qid).trim());
      if (!q) return;
      const kp = ensureKnowledgePoints(q);
      kp.primary = String(it.primary || '').trim().slice(0, 80);
      kp.secondary = String(it.secondary || '').trim().slice(0, 80);
      n++;
    });
    const unmatched = out.unmatched || [];
    const extra = unmatched.length ? '；' + unmatched.length + ' 题未对齐，请手动补' : '';
    assistantSetNotice('已生成 ' + n + ' 题知识点标签' + extra + '，可在题目编辑里校对', n ? 'ok' : 'warn');
    saveSettings();
    renderRules();
    renderQuestionEditor();
  } catch (e) {
    logUiError('知识点生成失败', e);
    assistantSetNotice('知识点没有生成成功。请检查网络和模型连接后重试，也可以手动填写每题知识点，不影响阅卷。', 'warn');
  } finally {
    assistantBusy = false;
    syncKnowledgeButton();
  }
}

function assistantSetNotice(msg, kind, retry, retryLabel) {
  const box = $('#assistantNotice');
  if (!box) return;
  box.hidden = !msg;
  box.className = 'notice' + (kind ? ' ' + kind : '');
  box.textContent = msg || '';
  if (typeof retry === 'function') {
    const btn = el('button', 'link-btn assistant-retry', String(retryLabel || '重试发送'));
    btn.style.marginLeft = '10px';
    btn.addEventListener('click', retry);
    box.appendChild(btn);
  }
}

function syncAssistantGenerateButtonState() {
  const btn = $('#btnAssistantGenerateAll');
  if (!btn) return;
  const drafts = (state.assistant.drafts || []).filter((d) => d && String(d.qid || '').trim());
  const filled = drafts.filter((d) => String(d.rubric || '').trim()).length;
  const needsRubric = drafts.length > 0 && filled < drafts.length;
  btn.textContent = filled > 0 ? '重新生成细则' : '生成细则';
  btn.className = 'btn btn-sm ' + (needsRubric ? 'btn-next' : 'btn-step');
  btn.disabled = !!assistantBusy || drafts.length === 0;
  btn.title = drafts.length === 0
    ? '请先发送消息生成材料 / 答案草稿'
    : (needsRubric ? '部分草稿还没有细则，点此一次生成全部细则' : '按当前全部草稿重新生成细则');
}

function assistantSetBusy(busy) {
  assistantBusy = busy;
  ['#btnAssistantSend', '#btnAssistantGenerateAll', '#btnAssistantApplyAll'].forEach((sel) => {
    const b = $(sel);
    if (b) b.disabled = busy;
  });
  $$('.assistant-retry').forEach((b) => { b.disabled = busy; });
  syncAssistantGenerateButtonState();
  // U1：助手批量生成属于长任务，进度反馈走常驻底部状态条，不再只靠顶栏忙碌 chip 静默等待。
  if (busy) taskBar.update({ kind: 'assistant', name: '阅卷助手批量生成中', done: (state.assistant.drafts || []).length, total: (state.assistant.drafts || []).length, cancelable: false });
  else if (!taskBar.state || taskBar.state.kind === 'assistant') taskBar.hide();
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
    const data = await withBusy('正在检测模型连接…', async () => {
      const res = await fetch('/api/test-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: routeModel('test'), withRecognition: false })
      });
      return await res.json();
    });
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
  const scroll = $('#assistantMessagesScroll') || box;
  scroll.innerHTML = '';
  const history = state.assistant.history || [];
  if (!history.length) {
    const w = el('div', 'assistant-welcome');
    w.appendChild(el('b', null, '你好，我是文砚阅卷助手。'));
    w.appendChild(el('p', null, '你可以直接发题干材料、标准答案，我会按题号整理成草稿；评分细则请点「生成细则」单独生成。说「以后都这样」时，我会提出长期记忆更新建议。'));
    scroll.appendChild(w);
    return;
  }
  history.forEach((h) => {
    const bubble = el('div', 'assistant-msg ' + (h.role === 'assistant' ? 'bot' : 'me'));
    bubble.appendChild(el('div', 'assistant-msg-role', h.role === 'assistant' ? '文砚阅卷助手' : '我'));
    bubble.appendChild(el('div', 'assistant-msg-text', String(h.content || '')));
    scroll.appendChild(bubble);
  });
  renderAssistantThinkingBubble(scroll);
  scroll.scrollTop = scroll.scrollHeight;
}

/** 助手回复前的「思考中」占位气泡：三点跳动，明确告诉用户任务正在执行。 */
function renderAssistantThinkingBubble(scroll) {
  const host = scroll || $('#assistantMessagesScroll') || $('#assistantMessages');
  if (!host) return;
  const old = host.querySelector('.assistant-thinking');
  if (old) old.remove();
  if (!assistantThinking) return;
  const bubble = el('div', 'assistant-msg bot assistant-thinking');
  bubble.setAttribute('role', 'status');
  bubble.setAttribute('aria-live', 'polite');
  bubble.appendChild(el('div', 'assistant-msg-role', '文砚阅卷助手'));
  const body = el('div', 'assistant-msg-text assistant-thinking-body');
  const dots = el('span', 'thinking-dots');
  dots.appendChild(el('i')); dots.appendChild(el('i')); dots.appendChild(el('i'));
  body.appendChild(dots);
  body.appendChild(el('span', 'assistant-thinking-text', String(assistantThinking.text || '正在理解你的阅卷需求…')));
  bubble.appendChild(body);
  host.appendChild(bubble);
  host.scrollTop = host.scrollHeight;
}
function setAssistantThinking(text) {
  assistantThinking = text === null ? null : { text };
  const host = $('#assistantMessagesScroll') || $('#assistantMessages');
  renderAssistantThinkingBubble(host);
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
  const seen = new Set();
  let created = 0;
  parsed.qids.forEach((raw0) => {
    const raw = String(raw0 || '').trim();
    const key = normalizeQid(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const material = lookupAssistantValue(parsed.materials, raw).trim();
    const answer = lookupAssistantValue(parsed.answers, raw).trim();
    if (!material && !answer) return;
    const qidNote = (parsed.qidNotes && parsed.qidNotes[raw]) || '';
    // 助手对「含画图作答」的建议（只可能是 mixed）：挂在草稿上，写回题目时再生效
    const visualHint = (parsed.visual && parsed.visual[raw]) || '';
    const existing = state.assistant.drafts.find((d) => !d.applied && normalizeQid(d.qid) === key);
    if (existing) {
      if (material) existing.material = material;
      if (answer) existing.answer = answer;
      if (qidNote) existing.qidNote = qidNote;
      if (visualHint) existing.visual = visualHint;
      created++;
      return;
    }
    state.assistant.drafts.push({
      id: makeAssistantDraftId(),
      qid: raw,
      material,
      answer,
      rubric: '',
      applied: false,
      createdAt: Date.now(),
      ...(visualHint ? { visual: visualHint } : {}),
      ...(qidNote ? { qidNote } : {})
    });
    created++;
  });
  while (state.assistant.drafts.length > ASSISTANT_DRAFT_LIMIT) state.assistant.drafts.shift();
  return created;
}

function draftRowStatus(d) {
  const bits = [];
  bits.push(String(d.material || '').trim() ? '材料✓' : '材料·');
  bits.push(String(d.answer || '').trim() ? '答案✓' : '答案·');
  bits.push(String(d.rubric || '').trim() ? '细则✓' : '细则·');
  // 助手猜出来的「这题含画图」只是个待确认建议，带问号显示，避免被当成已设定
  if (d.visual === 'mixed') bits.push('含作图?');
  return bits.join('  ');
}

function refreshDraftRow(idx) {
  const row = $(`#assistantDrafts .assistant-draft-row[data-draft-index="${idx}"]`);
  const d = (state.assistant.drafts || [])[idx];
  const status = row && row.querySelector('.assistant-draft-status');
  if (status && d) status.textContent = draftRowStatus(d);
}

/** 长期记忆建议：挂在上半区「长期记忆」面板，紧凑提示条 + 弹窗逐条确认。 */
function renderAssistantPendingMemory() {
  const box = $('#assistantMemorySuggestions');
  if (!box) return null;
  box.innerHTML = '';
  const pm = state.assistant.pendingMemory;
  if (!pm || !Array.isArray(pm.suggestions) || !pm.suggestions.length) return null;
  const row = el('button', 'pending-memory-row');
  row.type = 'button';
  row.appendChild(el('b', null, '长期记忆更新建议'));
  row.appendChild(el('span', 'qid-detect-tag', pm.suggestions.length + ' 条待确认'));
  row.appendChild(el('span', 'assistant-draft-status', '点开逐条确认'));
  row.addEventListener('click', openMemorySuggestionModal);
  box.appendChild(row);
  return row;
}

function openMemorySuggestionModal() {
  const modal = $('#memorySuggestionModal');
  if (!modal) return;
  modal.hidden = false;
  renderMemorySuggestionModal();
}

function closeMemorySuggestionModal() {
  const modal = $('#memorySuggestionModal');
  if (modal) modal.hidden = true;
}

function renderMemorySuggestionModal() {
  const body = $('#memorySuggestionBody');
  if (!body) return;
  body.innerHTML = '';
  const pm = state.assistant.pendingMemory;
  if (!pm || !Array.isArray(pm.suggestions) || !pm.suggestions.length) {
    closeMemorySuggestionModal();
    return;
  }
  const MS = window.MemoryStore;
  const actionLabels = { add: '新增', replace: '替换', disable: '停用', reclassify: '改类' };
  pm.suggestions.forEach((s) => {
    const item = el('div', 'assistant-memory-suggestion');
    const row = el('div', 'assistant-draft-head');
    row.appendChild(el('span', 'qid-detect-tag', actionLabels[s.action] || s.action));
    row.appendChild(el('span', 'qid-detect-tag',
      MS ? MS.categoryLabel(state.assistant.memory, s.category) : (s.category || '其他')));
    item.appendChild(row);
    if (s.reason) item.appendChild(el('p', 'assistant-memory-reason', s.reason));
    if (s.targetId) {
      const target = (state.assistant.memory.items || []).find((x) => x.id === s.targetId);
      item.appendChild(el('p', 'assistant-memory-target', target ? ('原条目：' + String(target.text).slice(0, 60)) : '原条目已不存在'));
    }
    let ta = null;
    if (s.action === 'add' || s.action === 'replace') {
      const labelEl = el('label', 'q-editor-field');
      labelEl.appendChild(el('span', null, '建议内容'));
      ta = document.createElement('textarea');
      ta.className = 'ref-text';
      ta.rows = 4;
      ta.spellcheck = false;
      ta.dataset.suggestionId = s.id;
      ta.value = s.text || '';
      labelEl.appendChild(ta);
      item.appendChild(labelEl);
    }
    const actions = el('div', 'btn-row wrap');
    const accept = el('button', 'btn btn-secondary btn-sm', '采纳');
    accept.addEventListener('click', () => {
      const suggestion = (state.assistant.pendingMemory.suggestions || []).find((x) => x.id === s.id);
      if (!suggestion) return;
      if (ta) suggestion.text = ta.value.trim();
      const msg = MS ? MS.applySuggestion(state.assistant.memory, suggestion) : '已采纳长期记忆更新';
      state.assistant.pendingMemory.suggestions = state.assistant.pendingMemory.suggestions.filter((x) => x.id !== s.id);
      if (!state.assistant.pendingMemory.suggestions.length) state.assistant.pendingMemory = null;
      saveSettings();
      renderAssistant();
      renderAssistantMemoryModal();
      renderMemorySuggestionModal();
      assistantSetNotice(msg || '已采纳长期记忆更新', 'ok');
    });
    const ignore = el('button', 'btn btn-ghost btn-sm', '忽略');
    ignore.addEventListener('click', () => {
      state.assistant.pendingMemory.suggestions = state.assistant.pendingMemory.suggestions.filter((x) => x.id !== s.id);
      if (!state.assistant.pendingMemory.suggestions.length) state.assistant.pendingMemory = null;
      saveSettings();
      renderAssistant();
      renderMemorySuggestionModal();
      assistantSetNotice('已忽略本条记忆建议', '');
    });
    actions.append(accept, ignore);
    item.appendChild(actions);
    body.appendChild(item);
  });
}

/** 助手草稿：按行紧凑清单，编辑放进中央弹窗。 */
function renderAssistantDrafts() {
  const box = $('#assistantDrafts');
  if (!box) return;
  box.innerHTML = '';
  renderAssistantPendingMemory();
  const drafts = state.assistant.drafts || [];
  syncKnowledgeButton();
  if (!drafts.length) {
    box.appendChild(el('div', 'empty', '与助手对话后，识别到的材料 / 答案 / 细则草稿会出现在这里'));
    return;
  }
  drafts.forEach((d, idx) => {
    const row = el('div', 'assistant-draft-row' + (d.applied ? ' applied' : ''));
    row.dataset.draftIndex = String(idx);
    const open = el('button', 'assistant-draft-open');
    open.type = 'button';
    open.appendChild(el('b', null, d.qid));
    open.appendChild(el('span', 'qid-detect-tag', d.applied ? '已应用' : '待应用'));
    open.appendChild(el('span', 'assistant-draft-status', draftRowStatus(d)));
    if (d.qidNote) {
      const tag = el('span', 'qid-merge-tag', '已归并');
      tag.title = d.qidNote;
      open.appendChild(tag);
    }
    open.addEventListener('click', () => openDraftEditor(idx));
    row.appendChild(open);
    box.appendChild(row);
  });
}

let draftEditorIndex = -1;

function closeDraftEditor() {
  const modal = $('#draftEditorModal');
  if (modal) modal.hidden = true;
  draftEditorIndex = -1;
}

function renderDraftEditor() {
  const body = $('#draftEditorBody');
  if (!body) return;
  const d = (state.assistant.drafts || [])[draftEditorIndex];
  if (!d) { closeDraftEditor(); return; }
  body.innerHTML = '';

  $('#draftEditorTitle').textContent = '编辑待应用 · ' + d.qid;
  $('#draftEditorPos').textContent = (draftEditorIndex + 1) + ' / ' + state.assistant.drafts.length;
  $('#btnDraftPrev').disabled = draftEditorIndex <= 0;
  $('#btnDraftNext').disabled = draftEditorIndex >= state.assistant.drafts.length - 1;

  // 草稿题号可改：参考模块移除后，这里是修正助手识别题号的唯一入口。
  const inpQid = document.createElement('input');
  inpQid.type = 'text';
  inpQid.className = 'draft-qid-input';
  inpQid.value = d.qid || '';
  inpQid.placeholder = '例如 16（1）';
  inpQid.addEventListener('change', () => {
    const next = inpQid.value.trim();
    if (!next) { inpQid.value = d.qid || ''; return; }
    if (next === d.qid) return;
    d.qid = next;
    // 旧题号已经应用过，但新题号还没有：回到待应用，避免误导老师。
    d.applied = false;
    saveSettings();
    renderAssistantDrafts();
    renderDraftEditor();
    syncAssistantGenerateButtonState();
    toast('题号已改为「' + next + '」，请重新应用到试卷批改', 'ok');
  });
  body.appendChild(editorField('题号', inpQid));

  const fields = [['material', '题干 / 材料', 5], ['answer', '标准答案', 4], ['rubric', '评分细则草稿', 8]];
  fields.forEach(([key, label, rows]) => {
    const ta = document.createElement('textarea');
    ta.className = 'ref-text';
    ta.rows = rows;
    ta.spellcheck = false;
    ta.value = d[key] || '';
    ta.placeholder = key === 'rubric' ? '可点「生成细则」自动填写，也可直接手写' : '助手没有识别到时留空';
    ta.addEventListener('input', () => {
      d[key] = ta.value;
      saveSettings();
      refreshDraftRow(draftEditorIndex);
    });
    body.appendChild(editorField(label, ta));
  });

  const actions = el('div', 'btn-row wrap');
  const gen = el('button', 'btn btn-ghost btn-sm', '重新生成该细则');
  gen.addEventListener('click', () => generateAssistantDrafts(d.id));
  const apply = el('button', 'btn btn-primary btn-sm', d.applied ? '再次应用' : '应用到试卷批改');
  apply.addEventListener('click', () => {
    if (applyAssistantDraft(d.id)) closeDraftEditor();
  });
  const del = el('button', 'btn btn-ghost btn-sm', '删除');
  del.addEventListener('click', () => {
    if (!window.confirm('确认删除草稿 ' + d.qid + ' 吗？')) return;
    state.assistant.drafts = state.assistant.drafts.filter((x) => x.id !== d.id);
    draftEditorIndex = Math.min(draftEditorIndex, state.assistant.drafts.length - 1);
    saveSettings();
    renderAssistant();
    if (draftEditorIndex < 0) closeDraftEditor();
    else renderDraftEditor();
  });
  actions.append(gen, apply, del);
  body.appendChild(actions);
}

function openDraftEditor(idx) {
  if (!(state.assistant.drafts || [])[idx]) return;
  draftEditorIndex = idx;
  const modal = $('#draftEditorModal');
  if (!modal) return;
  modal.hidden = false;
  renderDraftEditor();
}

function openAssistantMemoryModal() {
  const modal = $('#assistantMemoryModal');
  if (!modal) return;
  modal.hidden = false;
  renderAssistantMemoryModal();
}

function closeAssistantMemoryModal() {
  const modal = $('#assistantMemoryModal');
  if (!modal) return;
  modal.hidden = true;
  assistantMemoryUi.editingId = '';
  assistantMemoryUi.editingCategoryKey = '';
}

/** 把动态分类表同步到左侧快捷添加与管理弹窗的分类下拉。 */
function renderAssistantMemoryCategoryOptions() {
  const MS = window.MemoryStore;
  if (!MS) return;
  const cats = MS.getCategories(state.assistant.memory);
  ['#assistantMemoryCategory', '#assistantMemoryModalCategory'].forEach((sel) => {
    const node = $(sel);
    if (!node) return;
    const previous = node.value;
    node.innerHTML = '';
    cats.forEach((c) => {
      const o = document.createElement('option');
      o.value = c.key;
      o.textContent = c.label;
      node.appendChild(o);
    });
    const auto = document.createElement('option');
    auto.value = 'auto';
    auto.textContent = '自动判断（交给助手）';
    node.appendChild(auto);
    if (previous && Array.from(node.options).some((o) => o.value === previous)) node.value = previous;
    else node.value = cats.length ? cats[0].key : 'other';
  });
}

function renderAssistantMemoryCats() {
  const box = $('#assistantMemoryCats');
  if (!box) return;
  const MS = window.MemoryStore;
  if (!MS) return;
  const items = (state.assistant.memory.items || []);
  const cats = MS.getCategories(state.assistant.memory);
  box.innerHTML = '';
  const all = el('button', 'assistant-memory-cat' + (assistantMemoryUi.category === 'all' ? ' active' : ''),
    '全部（' + items.length + '）');
  all.dataset.cat = 'all';
  all.addEventListener('click', () => {
    assistantMemoryUi.category = 'all';
    assistantMemoryUi.editingCategoryKey = '';
    renderAssistantMemoryModal();
  });
  box.appendChild(all);

  function categoryEditRow(titleKey, initialValue, onSave) {
    const wrap = el('div', 'assistant-memory-cat-edit');
    const input = document.createElement('input');
    input.type = 'text';
    input.maxLength = MS.MAX_LABEL;
    input.value = initialValue || '';
    input.placeholder = '分类名称';
    const save = el('button', 'assistant-memory-cat-mini', '保存');
    const cancel = el('button', 'assistant-memory-cat-mini', '取消');
    save.addEventListener('click', () => {
      if (!onSave(input.value)) return;
      assistantMemoryUi.editingCategoryKey = '';
      saveSettings();
      renderAssistant();
    });
    cancel.addEventListener('click', () => {
      assistantMemoryUi.editingCategoryKey = '';
      renderAssistantMemoryModal();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); save.click(); }
      if (e.key === 'Escape') { e.preventDefault(); cancel.click(); }
    });
    wrap.append(input, save, cancel);
    box.appendChild(wrap);
    setTimeout(() => { try { input.focus(); input.select(); } catch (e) { /* noop */ } }, 0);
  }

  cats.forEach((c) => {
    const row = el('div', 'assistant-memory-cat-row');
    if (assistantMemoryUi.editingCategoryKey === c.key) {
      categoryEditRow(c.key, c.label, (value) => {
        const updated = MS.renameCategory(state.assistant.memory, c.key, value);
        if (!updated) { assistantSetNotice('分类名称不能为空或与其它分类重复', 'warn'); return false; }
        assistantSetNotice('分类已改名为「' + updated.label + '」，原有记忆保持不变', 'ok');
        return true;
      });
      return;
    }
    const n = items.filter((x) => x.category === c.key).length;
    const b = el('button', 'assistant-memory-cat' + (assistantMemoryUi.category === c.key ? ' active' : ''),
      c.label + '（' + n + '）');
    b.dataset.cat = c.key;
    b.title = c.label + '（' + n + ' 条）';
    b.addEventListener('click', () => {
      assistantMemoryUi.category = c.key;
      assistantMemoryUi.editingCategoryKey = '';
      renderAssistantMemoryModal();
    });
    row.appendChild(b);

    const rename = el('button', 'assistant-memory-cat-mini', '改名');
    rename.title = '重命名分类';
    rename.addEventListener('click', () => {
      assistantMemoryUi.editingCategoryKey = c.key;
      renderAssistantMemoryModal();
    });
    row.appendChild(rename);

    if (!c.builtin) {
      const del = el('button', 'assistant-memory-cat-mini', '删除');
      del.title = '删除空分类';
      del.addEventListener('click', () => {
        if (!window.confirm('确定删除分类「' + c.label + '」吗？')) return;
        const res = MS.deleteCategory(state.assistant.memory, c.key);
        if (!res.ok) {
          assistantSetNotice(res.reason === '请先改类' ? '该分类下已有记忆，请先改类' : res.reason, 'warn');
          return;
        }
        if (assistantMemoryUi.category === c.key) assistantMemoryUi.category = 'all';
        saveSettings();
        renderAssistant();
        assistantSetNotice('已删除分类「' + c.label + '」', 'ok');
      });
      row.appendChild(del);
    }
    box.appendChild(row);
  });

  if (assistantMemoryUi.editingCategoryKey === '__new__') {
    categoryEditRow('__new__', '', (value) => {
      const created = MS.addCategory(state.assistant.memory, value);
      if (!created) { assistantSetNotice('分类名称不能为空或与其它分类重复', 'warn'); return false; }
      assistantMemoryUi.category = created.key;
      assistantSetNotice('已新增分类「' + created.label + '」', 'ok');
      return true;
    });
    return;
  }

  const add = el('button', 'assistant-memory-cat-add', '＋ 新增分类');
  add.addEventListener('click', () => {
    assistantMemoryUi.editingCategoryKey = '__new__';
    renderAssistantMemoryModal();
  });
  box.appendChild(add);
}

function renderAssistantMemoryModal() {
  const modal = $('#assistantMemoryModal');
  if (!modal || modal.hidden) return;
  const MS = window.MemoryStore;
  if (!MS) return;
  renderAssistantMemoryCats();
  const box = $('#assistantMemoryList');
  if (!box) return;
  box.innerHTML = '';
  const items = state.assistant.memory.items || [];
  const q = String(assistantMemoryUi.search || '').trim().toLowerCase();
  const shown = items.filter((x) => (
    (assistantMemoryUi.category === 'all' || x.category === assistantMemoryUi.category)
    && (!q || String(x.text).toLowerCase().indexOf(q) >= 0)
  ));
  if (!shown.length) {
    box.appendChild(el('div', 'empty', '这个分类下还没有长期记忆，可在上方新增一条。'));
    return;
  }

  shown.forEach((item) => {
    const card = el('div', 'assistant-memory-item' + (item.enabled === false ? ' disabled' : ''));
    const head = el('div', 'assistant-draft-head');
    head.appendChild(el('span', 'qid-detect-tag', MS.categoryLabel(state.assistant.memory, item.category)));
    head.appendChild(el('span', 'qid-detect-tag', item.source === 'assistant' ? '助手建议' : item.source === 'legacy' ? '旧版迁移' : item.source === 'builtin' ? '内置默认' : '手动添加'));
    if (item.enabled === false) head.appendChild(el('span', 'qid-detect-tag', '已停用'));
    card.appendChild(head);

    let editTa = null;
    if (assistantMemoryUi.editingId === item.id) {
      editTa = document.createElement('textarea');
      editTa.className = 'assistant-memory-edit-input';
      editTa.rows = 3;
      editTa.value = item.text;
      card.appendChild(editTa);
    } else {
      const text = el('p', 'assistant-memory-text', item.text);
      card.appendChild(text);
      card.appendChild(el('p', 'hint', '更新于 ' + new Date(item.updatedAt || item.createdAt).toLocaleString('zh-CN')));
    }

    const actions = el('div', 'btn-row wrap');
    if (assistantMemoryUi.editingId === item.id) {
      const save = el('button', 'btn btn-secondary btn-sm', '保存');
      save.addEventListener('click', () => {
        const val = String(editTa && editTa.value || '').trim();
        if (!val) { assistantSetNotice('记忆内容不能为空', 'warn'); return; }
        item.text = val.slice(0, MS.MAX_TEXT);
        item.updatedAt = Date.now();
        assistantMemoryUi.editingId = '';
        MS.syncLegacy(state.assistant.memory);
        saveSettings();
        renderAssistantMemoryModal();
        renderAssistant();
      });
      const cancel = el('button', 'btn btn-ghost btn-sm', '取消');
      cancel.addEventListener('click', () => {
        assistantMemoryUi.editingId = '';
        renderAssistantMemoryModal();
      });
      actions.append(save, cancel);
    } else {
      const edit = el('button', 'btn btn-ghost btn-sm', '编辑');
      edit.addEventListener('click', () => {
        assistantMemoryUi.editingId = item.id;
        renderAssistantMemoryModal();
      });
      actions.appendChild(edit);
    }

    const catSel = document.createElement('select');
    catSel.className = 'assistant-memory-cat-select';
    MS.getCategories(state.assistant.memory).forEach((c) => {
      const o = document.createElement('option');
      o.value = c.key;
      o.textContent = c.label;
      if (c.key === item.category) o.selected = true;
      catSel.appendChild(o);
    });
    const setCat = el('button', 'btn btn-ghost btn-sm', '改类');
    setCat.addEventListener('click', () => {
      item.category = MS.categoryOf(catSel.value, state.assistant.memory);
      item.updatedAt = Date.now();
      MS.syncLegacy(state.assistant.memory);
      saveSettings();
      renderAssistantMemoryModal();
      renderAssistant();
      assistantSetNotice('已更新记忆分类', 'ok');
    });
    actions.append(catSel, setCat);

    const toggle = el('button', 'btn btn-ghost btn-sm', item.enabled === false ? '启用' : '停用');
    toggle.addEventListener('click', () => {
      item.enabled = item.enabled === false;
      item.updatedAt = Date.now();
      MS.syncLegacy(state.assistant.memory);
      saveSettings();
      renderAssistantMemoryModal();
      renderAssistant();
    });
    actions.appendChild(toggle);

    const del = el('button', 'btn btn-ghost btn-sm', '删除');
    del.addEventListener('click', () => {
      if (!window.confirm('确定删除这条长期记忆吗？此操作不可撤销。')) return;
      state.assistant.memory.items = items.filter((x) => x.id !== item.id);
      // 内置默认条目：记入 dismissed 名单，重启后不再自动注入（用户删除意愿优先）
      if (item.source === 'builtin') {
        const dismissed = loadBuiltinMemDismissed();
        if (dismissed.indexOf(item.id) < 0) dismissed.push(item.id);
        saveBuiltinMemDismissed(dismissed);
      }
      MS.syncLegacy(state.assistant.memory);
      saveSettings();
      renderAssistantMemoryModal();
      renderAssistant();
      assistantSetNotice('已删除一条长期记忆', 'ok');
    });
    actions.appendChild(del);
    card.appendChild(actions);
    box.appendChild(card);
  });
}

function renderAssistant() {
  const MS = window.MemoryStore;
  if (MS && state.assistant.memory) MS.syncLegacy(state.assistant.memory);
  renderAssistantMemoryCategoryOptions();
  const meta = $('#assistantMemoryMeta');
  if (meta) {
    const items = (state.assistant.memory.items || []).filter((x) => x && x.enabled !== false);
    meta.textContent = items.length ? '已存 ' + items.length + ' 条' : '尚未保存';
  }
  const manage = $('#btnAssistantMemoryManage');
  if (manage) manage.textContent = '查看 / 管理（' + (state.assistant.memory.items || []).length + '）';
  updateSidebarSummary('assistant');
  renderAssistantMessages();
  renderAssistantDrafts();
  syncAssistantGenerateButtonState();
  renderAssistantModelStatus();
  renderAssistantMemoryModal();
}

/* ---------- 助手附件：把 Word / PDF / 文本文件在本地提取为文字后随消息发送 ---------- */
const ASSISTANT_ATTACH_PER_FILE = 12000; // 单个附件随消息发送的字符上限
const ASSISTANT_MESSAGE_LIMIT = 30000;   // 与 src/assistant.js 的消息上限保持一致

function formatAttachSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  return (v / 1024 / 1024).toFixed(1) + ' MB';
}

function renderAssistantAttachChips() {
  const box = $('#assistantAttachChips');
  if (!box) return;
  box.innerHTML = '';
  if (!assistantAttachments.length) { box.hidden = true; return; }
  box.hidden = false;
  assistantAttachments.forEach((a, i) => {
    const chip = el('span', 'assistant-attach-chip' + (a.error ? ' err' : ''));
    chip.appendChild(el('span', 'chip-name', a.name));
    chip.appendChild(el('span', 'chip-size', a.error ? '提取失败' : formatAttachSize(a.size) + ' · ' + a.chars + ' 字'));
    const rm = el('button', null, '✕');
    rm.type = 'button';
    rm.title = '移除该文件（不发送）';
    rm.addEventListener('click', () => { assistantAttachments.splice(i, 1); renderAssistantAttachChips(); });
    chip.appendChild(rm);
    box.appendChild(chip);
  });
}

/** 选择文件后立即在本地提取文字；失败的文件以红色 chip 展示原因，不阻塞其他文件。 */
async function assistantAddFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const DE = window.DocExtract;
  if (!DE) { toast('文档提取组件未载入，请刷新页面后重试', 'err'); return; }
  for (const f of files) {
    const size = f.size || 0;
    if (size > 20 * 1024 * 1024) {
      assistantAttachments.push({ name: f.name, size, chars: 0, text: '', error: '文件超过 20MB' });
      continue;
    }
    try {
      const r = await DE.extractDocumentText(f, { pdfJs: window.WenyanPdfJs || null });
      assistantAttachments.push({ name: r.name, size, chars: r.chars, text: r.text, error: '' });
    } catch (e) {
      logUiError('助手附件读取失败', e);
      assistantAttachments.push({ name: f.name, size, chars: 0, text: '', error: '文件没能读出来，请换一个文件后重试' });
    }
  }
  renderAssistantAttachChips();
  const failed = assistantAttachments.filter((a) => a.error);
  if (failed.length) {
    assistantSetNotice('部分文件未能提取：' + failed.map((a) => a.name + '（' + a.error + '）').join('；'), 'warn');
  }
}

/** 组装发送内容：附件文字块在前、用户输入在后；超长附件按单文件上限截断并标注。 */
function composeAssistantMessageWithAttachments(inputText) {
  const ok = assistantAttachments.filter((a) => !a.error && a.text);
  if (!ok.length) return { message: inputText, truncatedFiles: [] };
  const truncatedFiles = [];
  const blocks = ok.map((a) => {
    let t = a.text;
    if (t.length > ASSISTANT_ATTACH_PER_FILE) {
      t = t.slice(0, ASSISTANT_ATTACH_PER_FILE) + '\n……（本文件较长，仅发送前 ' + ASSISTANT_ATTACH_PER_FILE + ' 字）';
      truncatedFiles.push(a.name);
    }
    return '【附件文件：' + a.name + '（提取文字 ' + a.chars + ' 字）】\n' + t;
  });
  const message = blocks.join('\n\n') + (inputText ? '\n\n【我的留言】\n' + inputText : '');
  return { message, truncatedFiles };
}

async function assistantSend() {
  if (assistantBusy) return null;
  const input = $('#assistantInput');
  const typed = input ? input.value.trim() : '';
  const pendingFiles = assistantAttachments.filter((a) => !a.error && a.text);
  if (!typed && !pendingFiles.length) { assistantSetNotice('请先输入要发送给助手的内容', 'warn'); return null; }
  const composed = composeAssistantMessageWithAttachments(typed);
  const usedSplitMode = assistantSplitMode;
  const message = usedSplitMode
    ? ASSISTANT_SPLIT_MARKER + '\n' + composed.message
    : composed.message;
  if (message.length > ASSISTANT_MESSAGE_LIMIT) {
    toast('本次发送约 ' + message.length + ' 字，模型只会读取前 ' + ASSISTANT_MESSAGE_LIMIT + ' 字，建议拆分文件', 'warn');
  }

  const historyBefore = (state.assistant.history || []).slice();
  state.assistant.history.push({ role: 'user', content: message });
  while (state.assistant.history.length > ASSISTANT_HISTORY_LIMIT) state.assistant.history.shift();
  renderAssistant();
  saveSettings();

  assistantSetBusy(true);
  setAssistantThinking(state.channel.channel === 'demo' ? '正在模拟理解你的阅卷需求…' : '正在理解你的阅卷需求…');
  const diagBox = $('#assistantDiagnostic');
  const diagBody = $('#assistantDiagnosticBody');
  if (diagBox) diagBox.hidden = true;
  if (diagBody) diagBody.textContent = '';
  try {
    const data = await withBusy('正在等待助手回复…', async () => {
      const res = await fetch('/api/assistant-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: routeModel('assistant'),
          memory: state.assistant.memory,
          history: historyBefore,
          message,
          // 试卷批改区当前题号（1.2.1）：助手生成的材料/答案/细则必须以此为基准
          questions: (state.grading.questions || []).map((q) => ({ id: q.id, points: q.points, standard: q.standard || '' })),
          subject: state.grading.subject || '',
          stage: state.grading.stage || ''
        })
      });
      return await res.json();
    });
    if (!data.ok) throw new Error((data.code ? '[' + data.code + '] ' : '') + (data.message || '助手请求失败'));
    const reply = String(data.reply || '（助手未给出回复）');
    // 解析失败时展示真实诊断，避免只有一句「未给出文字回复」让人无从下手
    const diagCopy = $('#assistantDiagnosticCopy');
    if (diagBox && diagBody) {
      if (data.diagnostics) {
        diagBody.textContent = String(data.diagnostics.text || '');
        assistantDiagnosticRaw = String(data.raw || data.diagnostics.preview || '');
        if (diagCopy) diagCopy.hidden = false;
        diagBox.hidden = false;
      } else {
        diagBody.textContent = '';
        assistantDiagnosticRaw = '';
        if (diagCopy) diagCopy.hidden = true;
        diagBox.hidden = true;
      }
    }
    state.assistant.history.push({ role: 'assistant', content: reply });
    while (state.assistant.history.length > ASSISTANT_HISTORY_LIMIT) state.assistant.history.shift();
    const created = createAssistantDrafts(data.parsed);
    let suggestionCount = 0;
    if (data.memoryUpdate) {
      const MS = window.MemoryStore;
      const incoming = MS ? MS.normalizeSuggestions(data.memoryUpdate, state.assistant.memory) : [];
      if (incoming.length) {
        const current = (state.assistant.pendingMemory && state.assistant.pendingMemory.suggestions) || [];
        state.assistant.pendingMemory = { suggestions: current.concat(incoming).slice(0, 10) };
        suggestionCount = incoming.length;
      }
    }
    if (state.channel.channel === 'custom') {
      state.runtime.modelTest = { ok: true, message: '最近一次助手对话成功', time: Date.now() };
    }
    if (input) input.value = ''; // 发送成功才清空，失败时保留原文便于重试
    assistantAttachments = [];   // 附件随消息发出后清空；失败时保留便于重试
    if (usedSplitMode) setAssistantSplitMode(false); // 拆题模式只管这一次发送
    renderAssistantAttachChips();
    setAssistantThinking(null);
    saveSettings();
    renderAssistant();
    const notes = [];
    const losses = Array.isArray(data.losses) ? data.losses.filter((x) => String(x || '').trim()) : [];
    if (usedSplitMode) notes.push('已按整段答案拆题模式处理');
    if (created) notes.push('已生成 ' + created + ' 条草稿');
    if (suggestionCount) notes.push('有 ' + suggestionCount + ' 条长期记忆建议待确认');
    if (composed.truncatedFiles.length) notes.push('附件过长已截断：' + composed.truncatedFiles.join('、'));
    // 抢救掉的内容如实列出（1.2.28）：只在真有东西没接住时说话，正常回复不加噪音。
    if (losses.length) notes.push('这次有 ' + losses.length + ' 处没接住：' + losses.join('；'));
    assistantSetNotice(notes.length ? notes.join('；') + '。' : '', losses.length ? 'warn' : (notes.length ? 'ok' : ''));
    if (created > 0) {
      noteAssistantSplitCreated();
      showNextHint('drafts');
    }
    return data;
  } catch (e) {
    // 失败不伪装成助手发言：回滚本次用户消息，恢复输入（只恢复手打文字，附件仍在 chips 里），提供重试
    state.assistant.history = historyBefore.slice();
    if (input) input.value = typed;
    if (diagBox) diagBox.hidden = true;
    if (diagBody) diagBody.textContent = '';
    assistantDiagnosticRaw = '';
    logUiError('助手没有回应', e);
    if (state.channel.channel === 'custom') {
      state.runtime.modelTest = {
        ok: false,
        message: '助手没有回应，请检查网络和模型连接后重试',
        time: Date.now()
      };
    }
    setAssistantThinking(null);
    saveSettings();
    renderAssistant();
    assistantSetNotice(
      '助手没有回应。请检查网络和模型连接后重试；你说的内容还在输入框里，不会丢失。',
      'err',
      () => assistantSend()
    );
    return null;
  } finally {
    setAssistantThinking(null);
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
    return !!(String(d.material || '').trim() || String(d.answer || '').trim());
  });
  if (!usable.length) return null;
  // 满分以「试卷批改」题目清单为唯一基准（修复：此前硬编码 points:2，
  // 导致提示词告诉模型"满分 2 分"，生成的细则总分被强行压成 2 分）。
  // 草稿题号先按归一化精确匹配，再按题号族（base）兜底匹配；
  // 清单里确实没有该题时，回退 2 分——与 applyAssistantDraft 新建题目的默认分值一致。
  const questions = usable.map((d) => {
    const q = assistantTargetQuestion(d.qid);
    const fallback = !q
      ? (state.grading.questions || []).find((x) => parseQid(x.id).base && parseQid(x.id).base === parseQid(d.qid).base)
      : null;
    const hit = q || fallback || null;
    return {
      id: d.qid,
      type: 'ai',
      points: hit && Number(hit.points) > 0 ? Number(hit.points) : 2,
      standard: String(d.answer || '').trim(),
      rubric: { text: String(d.rubric || '').trim() },
      // 档位随题目一起送进 /api/reference：细则生成才知道这题要拆图形要素
      visual: d.visual || (hit && hit.visual) || ''
    };
  });
  const materials = {};
  usable.forEach((d) => {
    const m = String(d.material || '').trim();
    if (m) materials[materialBaseOf(d.qid)] = m;
  });
  const referenceText = usable.map((d) => {
    const lines = ['【' + d.qid + '】'];
    if (String(d.material || '').trim()) lines.push('题干 / 材料：' + d.material.trim());
    if (String(d.answer || '').trim()) lines.push('标准答案：' + d.answer.trim());
    return lines.join('\n');
  }).join('\n\n');
  return { usable, questions, materials, referenceText };
}

/** 复用 /api/reference 生成细则草稿，不写入 state.reference，也不改题目字段。 */
async function generateAssistantDrafts(onlyId = null) {
  if (assistantBusy) return;
  const all = state.assistant.drafts || [];
  const target = onlyId ? all.filter((d) => d.id === onlyId) : all;
  const source = assistantReferenceSource(target);
  if (!source) { assistantSetNotice('还没有可生成细则的草稿：请先发送材料 / 答案，或在草稿里填写内容', 'warn'); return; }

  assistantSetBusy(true);
  assistantSetNotice('正在整理试卷、答案和细则…', '');
  try {
    const data = await withBusy('正在整理试卷、答案和细则…', async () => {
      const res = await fetch('/api/reference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: routeModel('assistant'),
          questions: source.questions,
          materials: source.materials,
          referenceText: source.referenceText,
          only: onlyId ? source.usable[0].qid : null,
          memory: state.assistant.memory,
          subject: state.grading.subject || '',
          stage: state.grading.stage || ''
        })
      });
      return await res.json();
    });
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
    if (updated > 0) showNextHint('rubric');
  } catch (e) {
    logUiError('评分细则生成失败', e);
    assistantSetNotice(
      '评分细则没有生成成功。请检查网络和模型连接后重试；材料与答案草稿都已保留，不会丢失。',
      'err',
      () => generateAssistantDrafts(onlyId),
      '重新生成细则'
    );
  } finally {
    assistantSetBusy(false);
  }
}

function assistantTargetQuestion(qid) {
  // 只按归一化题号精确落位；同族其它小问不视为目标，避免误写到 16（2）
  const key = normalizeQid(qid);
  return state.grading.questions.find((q) => normalizeQid(q.id) === key) || null;
}

/**
 * 助手应用草稿后，把批改侧的最新答案 / 细则同步到参考答案模块中同题号的已生成条目。
 * 用户在参考答案模块手工改过的条目不覆盖，只留下批改侧快照与本行标记，避免丢工作。
 */
function syncReferenceFromAssistant(qid, values) {
  const key = normalizeQid(qid);
  const std = typeof values.standard === 'string' ? values.standard : '';
  const rub = typeof values.rubric === 'string' ? values.rubric : '';
  let updated = 0;
  let kept = 0;
  (state.reference.items || []).forEach((it) => {
    if (normalizeQid(it.qid) !== key) return;
    if (!it.edited) {
      if (std) it.standard = std;
      if (rub) it.rubric = rub;
      it.syncedFromAssistant = true;
      it.assistantUpdated = false;
      it.assistantStandard = '';
      it.assistantRubric = '';
      updated++;
    } else if (std || rub) {
      it.assistantUpdated = true;
      it.assistantStandard = std;
      it.assistantRubric = rub;
      kept++;
    }
  });
  return { updated, kept };
}

/**
 * 保守的细则总分校验：只有当细则文本里**明确写出整题总分**
 * （「本题满分 / 全题满分 / 总分 / 共 / 总计 X 分」）且与题目满分不一致时才报告；
 * 单独出现的「满分 X 分」常指小问分值（如「第(1)问满分 4 分」），不作为整题总分解析。
 * 提取不到明确总分（如「每点 2 分」「酌情给分」）一律返回 null 不拦截——
 * 宁可漏报不误报，校验只作提示、不是硬门禁（用户仍可确认写回）。
 */
function rubricTotalMismatch(rubricText, points) {
  const t = String(rubricText || '');
  const full = Number(points);
  if (!t.trim() || !(full > 0)) return null;
  const m = t.match(/(?:本题满分|全题满分|总分|总计|共)\s*([0-9]+(?:\.[0-9]+)?)\s*分/);
  if (!m) return null;
  const declared = Number(m[1]);
  return Math.abs(declared - full) > 1e-6 ? { declared, points: full } : null;
}

function applyAssistantDraft(id, opts) {
  const d = (state.assistant.drafts || []).find((x) => x.id === id);
  if (!d) return false;
  const approved = (opts && opts.materialApproved) || null;
  const denied = (opts && opts.materialDenied) || null;
  const qidBase = materialBaseOf(d.qid);
  let q = assistantTargetQuestion(d.qid);
  const conflicts = [];
  if (q) {
    const base = materialBaseOf(q.id);
    const oldMat = materialValueOf(base);
    if (String(d.answer || '').trim() && String(q.standard || '').trim() && String(q.standard).trim() !== String(d.answer).trim()) conflicts.push('标准答案');
    if (String(d.rubric || '').trim() && rubricTextOf(q).trim() && rubricTextOf(q).trim() !== String(d.rubric).trim()) conflicts.push('评分细则');
    // 材料冲突：全部应用时已按大题去重预确认，这里不再重复弹
    const preHandled = !!(approved && approved.has(qidBase)) || !!(denied && denied.has(qidBase));
    if (String(d.material || '').trim() && oldMat.trim() && oldMat.trim() !== String(d.material).trim() && !preHandled) conflicts.push('题干 / 材料');
  }
  if (conflicts.length) {
    if (!window.confirm('题目 ' + d.qid + ' 的「' + conflicts.join('、') + '」已有内容，确认用草稿覆盖吗？')) return false;
  }
  // 写回前校验：细则里明确写了整题总分、且与试卷批改的题目满分不一致时提示（不硬拦）。
  // 基准以写回时刻的题目分值为准（生成时的快照可能已过期）。
  if (q && String(d.rubric || '').trim()) {
    const mismatch = rubricTotalMismatch(d.rubric, q.points);
    if (mismatch) {
      const ok = window.confirm('题目 ' + d.qid + ' 的细则草稿写明「总分 ' + mismatch.declared + ' 分」，与试卷批改里该题满分 ' + mismatch.points + ' 分不一致。\n\n判分以题目满分 ' + mismatch.points + ' 分为准，细则文字可能误导 AI 压低给分。\n\n建议取消后重新生成或手动修正细则；如仍要原样写入，点「确定」。');
      if (!ok) return false;
    }
  }
  if (!q) {
    // 1.2.1：题号以试卷批改区为准，草稿题号不存在时跳过、绝不自动新增题目。
    assistantSetNotice('草稿题号「' + d.qid + '」不在试卷批改区，已跳过该条。补充漏题请前往「试卷批改」', 'warn');
    return false;
  }
  if (String(d.answer || '').trim()) q.standard = String(d.answer).trim();
  if (String(d.rubric || '').trim()) q.rubric = { text: String(d.rubric).trim() };
  // 助手的作图建议只在老师没手动设过档位时生效，绝不覆盖已选的纯图形/图文混合
  if (!q.visual && d.visual === 'mixed') q.visual = 'mixed';
  if (String(d.material || '').trim() && !(denied && denied.has(qidBase))) {
    setMaterialValueOf(materialBaseOf(q.id), String(d.material).trim());
  }
  d.applied = true;
  const syncValues = {};
  if (String(d.answer || '').trim()) syncValues.standard = String(d.answer).trim();
  if (String(d.rubric || '').trim()) syncValues.rubric = String(d.rubric).trim();
  syncReferenceFromAssistant(d.qid, syncValues);
  renderRules();
  renderAssistant();
  saveSettings();
  toast('已把「' + d.qid + '」的草稿应用到试卷批改', 'ok');
  return true;
}

async function applyAllAssistantDrafts() {
  const drafts = (state.assistant.drafts || []).filter((d) => d && !d.applied);
  const ids = drafts.map((d) => d.id);
  if (!ids.length) { assistantSetNotice('没有待应用的草稿', 'warn'); return; }
  // U3：全部应用会覆盖题目 / 材料 / 细则，属不可逆风险动作，先给应用内确认卡片
  const okApply = await confirmCard({
    title: '把 ' + ids.length + ' 条草稿全部应用到题目？', danger: false, okLabel: '全部应用',
    lines: [
      '会发生什么：草稿里的答案 / 材料 / 细则写回「试卷批改」，同题已有内容会被覆盖。',
      '能不能撤回：可以，应用后 toast 里点「撤销」即恢复本次应用前的内容（仅这一次）。',
      '想逐条核对：可先只应用单条草稿，全部应用适合口径已确认的情况。'
    ]
  });
  if (!okApply) return;
  // U5：执行前记下受影响对象的旧值（浅拷贝），供一次撤销
  const undoSnap = {
    questions: JSON.parse(JSON.stringify(state.grading.questions || [])),
    materials: JSON.parse(JSON.stringify(state.grading.materials || {})),
    refItems: JSON.parse(JSON.stringify(state.reference.items || [])),
    draftApplied: drafts.map((d) => ({ id: d.id, applied: d.applied }))
  };
  // 同一大题共用材料：按 base 去重，每个 base 只弹一次覆盖确认（1.0.32）
  const materialApproved = new Set();
  const materialDenied = new Set();
  const seenBases = new Set();
  for (const d of drafts) {
    const mat = String(d.material || '').trim();
    if (!mat) continue;
    const base = materialBaseOf(d.qid);
    if (seenBases.has(base)) continue;
    seenBases.add(base);
    const oldMat = materialValueOf(base);
    if (oldMat.trim() && oldMat.trim() !== mat) {
      if (window.confirm('题目 ' + base + ' 的「题干 / 材料」已有内容，多条小问共用该材料，确认用草稿覆盖吗？')) materialApproved.add(base);
      else materialDenied.add(base);
    }
  }
  let n = 0;
  for (const id of ids) {
    if (applyAssistantDraft(id, { materialApproved, materialDenied })) n++;
  }
  assistantSetNotice('已应用 ' + n + ' / ' + ids.length + ' 条草稿', n ? 'ok' : 'warn');
  if (n) {
    toastWithAction('已应用 ' + n + ' 条草稿', 'ok', UNDO_TOAST_MS, '撤销', () => {
      state.grading.questions = undoSnap.questions;
      state.grading.materials = undoSnap.materials;
      state.reference.items = undoSnap.refItems;
      const byId = {}; undoSnap.draftApplied.forEach((x) => { byId[x.id] = x.applied; });
      (state.assistant.drafts || []).forEach((d) => { if (byId[d.id] !== undefined) d.applied = byId[d.id]; });
      saveSettings();
      renderRules(); renderAssistant();
      assistantSetNotice('已撤销本次全部应用', 'warn');
    });
  }
  // 点击「全部应用」就是一次明确操作：无论成功几条都给下一步提示（1.0.32）
  showNextHint('applied');
}

function addAssistantMemoryFromForm(modalMode) {
  const MS = window.MemoryStore;
  if (!MS) return;
  const input = $(modalMode ? '#assistantMemoryModalInput' : '#assistantMemoryInput');
  const select = $(modalMode ? '#assistantMemoryModalCategory' : '#assistantMemoryCategory');
  const text = input ? String(input.value || '').trim() : '';
  if (!text) { assistantSetNotice('请先输入要记住的内容', 'warn'); return; }
  const category = select ? select.value : 'other';
  const item = MS.addItem(state.assistant.memory, { category, text, source: 'manual' });
  if (!item) { assistantSetNotice('记忆内容过长或无效', 'warn'); return; }
  if (input) input.value = '';
  saveSettings();
  renderAssistant();
  renderAssistantMemoryModal();
  const msg = item.category === 'unclassified'
    ? '已记录，等待助手归类'
    : '已记住到「' + MS.categoryLabel(state.assistant.memory, item.category) + '」';
  assistantSetNotice(msg, 'ok');
}

/* ------------------------- 图片处理 ------------------------- */

/** 单张图片解码超时：坏图/超大图若始终不触发 onload/onerror，不能让整批恢复永久挂住。 */
const IMAGE_DECODE_TIMEOUT_MS = 15000;
function loadImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('图片解码超时（超过 ' + Math.round(IMAGE_DECODE_TIMEOUT_MS / 1000) + ' 秒）')), IMAGE_DECODE_TIMEOUT_MS);
    img.onload = () => finish(resolve, img);
    img.onerror = () => finish(reject, new Error('图片无法解码'));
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

async function processImage(file, opts) {
  const img = await loadImageElement(file);
  const maxDim = Math.max(600, Number(state.image.maxDim) || 1600);
  const quality = Math.min(1, Math.max(0.4, Number(state.image.quality) || 0.85));
  const full = drawScaled(img, maxDim);
  const dataUrl = full.toDataURL('image/jpeg', quality);

  // 3) 缩略图
  const tScale = 120 / Math.max(full.width, full.height);
  const tc = document.createElement('canvas');
  tc.width = Math.max(1, Math.round(full.width * tScale));
  tc.height = Math.max(1, Math.round(full.height * tScale));
  tc.getContext('2d').drawImage(img, 0, 0, tc.width, tc.height);

  return {
    dataUrl,
    thumb: tc.toDataURL('image/jpeg', 0.7),
    width: full.width,
    height: full.height,
  };
}

// 单个 PDF 允许导入的最大页数。页以「占位」形式登记，用到才渲染（懒渲染），
// 150 页覆盖常见整班扫描卷，又不至于让单次 PDF 解析/归档过重。
const PDF_MAX_PAGES = 150;

function isPdfFile(f) {
  return !!f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));
}

async function ensurePdfJs() {
  if (window.WenyanPdfJs) return window.WenyanPdfJs;
  if (window.WenyanPdfJsReady) return await window.WenyanPdfJsReady;
  throw new Error('PDF 组件尚未载入，请稍后重试');
}

/* ------------------------- PDF 懒渲染 -------------------------
 * 大 PDF（数百页）若一次性把每页渲染成图片常驻，内存会到数 GB 直接崩。
 * 改为：
 *   1) pdfToSourceFiles 只登记每页的「占位」——持有 PDF 文档句柄 + 页号，不渲染；
 *   2) 真正用到某页（预览/标注/阅卷/归档）时才 ensureMaterialized 物化它：
 *      渲染该页为 JPEG（单页约 300KB，是旧 PNG 的 ~1/6）→ 生成 sourceFile → processImage；
 *   3) 已物化页结果缓存复用；归档时未物化的页只保存共享的 PDF 原文件，
 *      恢复后按 _pdfRef 重新懒渲染，落盘体积与内存都降一个量级。
 */

// PDF 文档句柄缓存：同一源 PDF 的多个页共享一个 document，避免重复解析。
// key = 源文件标识；value = { pdf, refCount }。句柄在 resetTaskScopedData 时统一销毁。
const PDF_DOC_CACHE = new Map();
// docKey -> 原始 PDF File。每页在缓存丢失时都能从这里重建，不再只靠第一页的 pdfOriginalFile。
const PDF_FILES_BY_DOCKEY = new Map();

/** 每次导入给一份 PDF 发唯一身份证，避免同名/同大小/同修改时间的文件互相串页。 */
function makePdfDocId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return 'pdf-' + globalThis.crypto.randomUUID();
    }
  } catch (e) { /* 非安全上下文回退到时间戳 + 随机数 */ }
  return 'pdf-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/** forcedKey 用于同一份 PDF 的预检与正式导入共用同一个唯一 docId。 */
async function getPdfDoc(file, forcedKey) {
  const key = forcedKey || ((file.name || 'pdf') + '#' + file.size + '#' + (file.lastModified || 0));
  PDF_FILES_BY_DOCKEY.set(key, file);
  if (PDF_DOC_CACHE.has(key)) return { key, pdf: PDF_DOC_CACHE.get(key).pdf };
  const PdfJs = await ensurePdfJs();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const pdf = await PdfJs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false }).promise;
  PDF_DOC_CACHE.set(key, { pdf, refCount: 1 });
  return { key, pdf };
}

function releasePdfDoc(key) {
  const entry = PDF_DOC_CACHE.get(key);
  if (!entry) return;
  entry.refCount--;
  if (entry.refCount <= 0) {
    PDF_DOC_CACHE.delete(key);
    try { entry.pdf.destroy(); } catch (e) { /* noop */ }
  }
}

function destroyAllPdfDocs() {
  PDF_DOC_CACHE.forEach((entry) => { try { entry.pdf.destroy(); } catch (e) { /* noop */ } });
  PDF_DOC_CACHE.clear();
  PDF_FILES_BY_DOCKEY.clear();
}

/** 渲染 PDF 的某一页为 JPEG File（懒物化的原子操作）。 */
async function renderPdfPageToJpeg(pdf, pageNo, baseName) {
  const targetDim = Math.max(1200, Number(state.image.regionMaxDim) || 2600);
  const quality = Math.min(1, Math.max(0.4, Number(state.image.quality) || 0.85));
  const page = await pdf.getPage(pageNo);
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(4, targetDim / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale: scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: viewport }).promise;
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    if (!blob) throw new Error('第 ' + pageNo + ' 页渲染失败');
    const name = baseName + '-第' + pageNo + '页.jpg';
    return new File([blob], name, { type: 'image/jpeg' });
  } finally {
    if (typeof page.cleanup === 'function') page.cleanup();
  }
}

/** 把 PDF 登记为「页占位」列表（不渲染）。每页持有文档句柄引用，真正用到才渲染。 */
async function pdfToSourceFiles(file, docKey) {
  const { key, pdf } = await getPdfDoc(file, docKey || makePdfDocId());
  const rawPages = pdf.numPages;
  const total = Math.max(0, rawPages);
  if (!total) { releasePdfDoc(key); throw new Error('PDF 没有可导入的页面'); }
  if (rawPages > PDF_MAX_PAGES) {
    releasePdfDoc(key);
    throw new Error('《' + file.name + '》共 ' + rawPages + ' 页，超过单份 PDF 上限 ' + PDF_MAX_PAGES + ' 页，请拆分后导入');
  }
  const baseName = String(file.name || '答题卡').replace(/\.pdf$/i, '');
  const pages = [];
  for (let pageNo = 1; pageNo <= total; pageNo++) {
    pages.push({
      // 占位：此时没有 sourceFile。_pdfRef 记录「从哪份文档的哪一页渲染」。
      sourceFile: null,
      name: baseName + '-第' + pageNo + '页.jpg',
      pageNo: pageNo,
      _pdfRef: { docKey: key, pageNo: pageNo, baseName: baseName }
    });
  }
  return pages;
}

/**
 * 懒物化一份答题卡：若是 PDF 占位页且尚未物化，则渲染该页为 JPEG 并跑 processImage，
 * 回填 sourceFile / dataUrl / thumb。非 PDF 页或已物化页直接返回。
 * 渲染期该卡 dataUrl 仍为空，调用方负责在物化后刷新对应视图。
 * @returns {Promise<Object>} 该文件对象（物化后）
 */
async function ensureMaterialized(f) {
  if (!f) return f;
  if (f.sourceFile) return f; // 已物化
  if (f._pdfSourceDirty) throw new Error('该页编辑后的原图不可用，请从任务归档重新导入');
  if (!f._pdfRef) return f;   // 非 PDF 占位（普通图片导入在 addFilesInner 已物化）
  if (f._materializePromise) return await f._materializePromise;
  f._materializePromise = (async () => {
    const ref = f._pdfRef;
    let entry = PDF_DOC_CACHE.get(ref.docKey);
    const pdfFile = f.pdfOriginalFile || PDF_FILES_BY_DOCKEY.get(ref.docKey);
    if (!entry && pdfFile) {
      // 文档被释放后仍可从共享 PDF 重建：本页原文件优先，其次按 docKey 找回同一份 PDF。
      const PdfJs = await ensurePdfJs();
      const bytes = new Uint8Array(await pdfFile.arrayBuffer());
      const pdf = await PdfJs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false }).promise;
      PDF_FILES_BY_DOCKEY.set(ref.docKey, pdfFile);
      PDF_DOC_CACHE.set(ref.docKey, { pdf, refCount: 1 });
      entry = PDF_DOC_CACHE.get(ref.docKey);
    }
    if (!entry) throw new Error('PDF 源文档不可用，无法渲染第 ' + ref.pageNo + ' 页（docKey=' + ref.docKey + '）');
    const jpeg = await renderPdfPageToJpeg(entry.pdf, ref.pageNo, ref.baseName);
    const estimated = Number(f.size) || PDF_PAGE_ESTIMATE_BYTES;
    const nextBytes = taskUsage().bytes - estimated + jpeg.size;
    if (nextBytes > MAX_TASK_TOTAL_BYTES) {
      throw new Error('第 ' + ref.pageNo + ' 页渲染后会使任务原图达到 ' + formatBytes(nextBytes) + '，超过 2.00 GB 上限；请分批新建考试或调低图像质量');
    }
    const p = await processImage(jpeg);
    // processImage 完成后再提交字段，避免失败时留下半物化状态。
    f.sourceFile = jpeg;
    f.size = jpeg.size;
    f.dataUrl = p.dataUrl;
    f.thumb = p.thumb;
    f.width = p.width;
    f.height = p.height;
    f._materialized = true;
    return f;
  })();
  try { return await f._materializePromise; }
  finally { delete f._materializePromise; }
}

/** 阅卷批次结束后释放未编辑 PDF 页的像素，保留 result/omrResult 与 _pdfRef。
 *  下次预览、标注或重阅可从共享 PDF 重建；物理旋转后的页面必须保留 JPEG。
 *  可恢复模式烘成的独立 JPG 页：独立文件是「换机也能恢复」的本钱，只清像素和裁图画布。 */
function releaseMaterializedPdfFiles(files) {
  (files || []).forEach((f) => {
    if(f) {delete f._alignedCrop;if(f.sourceFile)f._srcInfo=null;}
    if (!f || f._pdfSourceDirty || !f.sourceFile) return;
    if (f._pdfRef) {
      // 共享 PDF 页：整页像素随时能从 PDF 重新渲染，连原文件引用一起释放。
      f.sourceFile = null;
      f.size = PDF_PAGE_ESTIMATE_BYTES;
      f._materialized = false;
    } else if (!f._bakedStandalone) {
      return; // 普通图片导入的页没有可重建的后端，不释放
    }
    f.dataUrl = '';
    f.thumb = '';
    f._srcInfo = null; // 区域/机读裁图缓存的高分辨率画布也必须释放
  });
}

/**
 * 同步上传面板里的「下次默认」选项：
 * - radio 选中态跟随 state.pdfPageMode（已从 localStorage 恢复）；
 * - 每 N 页输入框跟随 state.pdfPagesPerSheet；
 * - 始终可编辑。真正导入前会在确认窗再问一次，确认窗里的选择仅对当次生效，
 *   不影响这里保存的默认值。
 */
function renderPdfPageModeAvailability() {
  const box = $('#pdfPageModeBox');
  if (!box) return;
  const pagesInput = $('#pdfPagesPerSheet');
  $$('input[name="pdfPageMode"]').forEach((r) => {
    r.checked = r.value === state.pdfPageMode;
    r.disabled = false;
  });
  if (pagesInput) {
    pagesInput.value = normalizePdfPagesPerSheet(state.pdfPagesPerSheet);
    pagesInput.disabled = false;
  }
  box.classList.remove('is-idle');
  setInfoTip($('#pdfPageModeHint'),
    '这里设置下次导入的默认归组方式；真正导入前还会再确认一次，弹窗里的选择只对当次生效。');
}

/* ------------------------- 单任务容量上限 -------------------------
 * 防止一次导入过多/过大把内存与归档撑爆。导入入口前置校验 + 主进程落盘兜底。
 * 取值：单任务 500 页（可由多份 PDF/图片累计）；总大小按 500 页 JPEG 富余设定为 2GB。
 */
const PDF_PAGE_ESTIMATE_BYTES = 300 * 1024;       // 未物化页的保守预估值，渲染后改记实际大小
const MAX_TASK_FILES = 500;                       // 单任务最多容纳的答题卡页数（PDF 每页计一个）
const MAX_TASK_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 单任务原图 + PDF 原文件累计上限 2GB

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024 * 1024) return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return Math.max(1, Math.round(v / 1024)) + ' KB';
}

/** 当前任务已占用（份数 / 字节）。PDF 占位页按估算单页字节计入。 */
function taskUsage() {
  const count = state.files.length;
  let bytes = 0;
  const pdfs = new Set();
  state.files.forEach((f) => {
    bytes += Number(f.size) || (f._pdfRef ? PDF_PAGE_ESTIMATE_BYTES : 0);
    if (f.pdfOriginalFile && f._pdfRef && !pdfs.has(f._pdfRef.docKey)) {
      pdfs.add(f._pdfRef.docKey);
      bytes += Number(f.pdfOriginalFile.size) || 0;
    }
  });
  return { count, bytes };
}

/**
 * 导入前容量校验：本次新增会不会让任务超上限。
 * @param {Number} addCount 本次新增份数（PDF 已按页展开）
 * @param {Number} addBytes 本次新增字节（PDF 按页估算）
 * @returns {{ok:boolean, message:string}}
 */
function checkTaskCapacity(addCount, addBytes) {
  const u = taskUsage();
  const nextCount = u.count + addCount;
  const nextBytes = u.bytes + addBytes;
  if (nextCount > MAX_TASK_FILES) {
    return {
      ok: false,
      message: '本次导入后将达 ' + nextCount + ' 份，超过单任务上限 ' + MAX_TASK_FILES +
        ' 份（当前已导入 ' + u.count + ' 份）。请减少本次导入数量，或分批新建考试。'
    };
  }
  if (nextBytes > MAX_TASK_TOTAL_BYTES) {
    return {
      ok: false,
      message: '本次导入后原图累计约 ' + formatBytes(nextBytes) + '，超过单任务上限 ' +
        formatBytes(MAX_TASK_TOTAL_BYTES) + '（当前已用 ' + formatBytes(u.bytes) +
        '）。请减少导入页数或调低图像质量，或分批新建考试。'
    };
  }
  return { ok: true, message: '' };
}

/* ------------------------- 导入进度与取消 -------------------------
 * 复用全局忙碌 chip：导入期间登记一个 busy token，进度通过改写 busyTasks 标签体现。
 * chip 点击触发 requestImportCancel 取消本次导入（保留已登记的占位页）。
 */
let importProgress = null; // { token, total, cancel }

function renderImportProgress() {
  if (!importProgress) return;
  busyTasks.set(importProgress.token, '导入答题卡 ' + importProgress.current + '/' + importProgress.total + '（点此处取消）');
  renderBusyChip();
}

function requestImportCancel() {
  if (importProgress) importProgress.cancel = true;
}

/** 新导入前把任务私有数据清空；调用方必须先 flush 旧任务快照。 */
function resetTaskScopedData() {
  // 名册库是全局资产（2.3.0）：新导入只清「关联」不清「名册」——rosterIdentity 随 files 一起消失，
  // state.roster 重新指向当前生效名册即可。
  window.WYDesk?.reset();syncRosterActive();
  destroyAllPdfDocs(); // 释放上一批 PDF 文档句柄，避免句柄/字节泄漏
  state.files = [];
  // 2.9.2：新一场考试从默认阶段开始——答题卡导入后才会自动收起，助手回到默认折叠。
  state.sidebarFlow.intakeAfterImport = false;
  state.sidebarFlow.assistantExpanded = false;
  setSidebarCollapsed('assistant', true, true);
  // 清空期间不再属于任何任务，避免延时写回把旧任务覆盖成空快照。
  state.currentTask = null;
  state.taskSnapshotReady = false;
  allowEmptyArchiveSave = false;
  state.activeFileId = null;
  state.editingQid = null;
  state.scoreStudentId = null;
  state.scoreHintsOnly = false;
  state.importSessionMode = 'reusable'; // 新导入默认回到可恢复模式；确认窗可按勾选改为 onetime
  // 任务级数据清空后口径回到未锁定：下一次导入在确认窗里重新选（1.2.27）。
  state.scopeLocked = false;
  state.scopeEditing = false;
  state.sessionExported = false;
  syncOnetimeSessionUI();
  markQidDetectDone(false); // 新导入后「识别题号」恢复为可执行醒目态
  state.corrections = {};
  state.grading.questions = [];
  state.grading.materials = {};
  state.reference = { sourceText: '', items: [], raw: '', demo: false, running: false };
  state.annotate.byGroup = {};
  if(state.annotate.templateBindings) delete state.annotate.templateBindings.__no_task__;
  state.annotate.templateBinding = null;
  state.annotate.groupId = null;
  state.annotate.page = 1;
  state.annotate.selectedId = null;
  state.omr.groupId = null;
  state.omr.grid = null;
  state.omr.regions = [];
  state.omr.rules = [];
  state.omr.answerKey = '';
  state.omr.scores = normalizeOmrScores([], 15);
  state.omr.preview = [];
  state.omr.locatedBoxes = null;
  // 待应用草稿是任务私有数据（1.1.4）：一次性会话清空时一并清掉，不残留到下次打开。
  state.assistant.drafts = [];
  state.assistant.history = [];
  state.assistant.pendingMemory = null;
  saveAnnotations();
}

/* ------------------------- 导入会话模式：可恢复 / 一次性 ------------------------- */

/** 同步一次性会话的界面提示与「结束并清空」按钮显隐。 */
function syncOnetimeSessionUI() {
  const onetime = state.importSessionMode === 'onetime';
  const btn = $('#btnEndOnetimeSession');
  if (btn) btn.hidden = !onetime;
  const notice = $('#onetimeSessionNotice');
  if (notice) {
    notice.hidden = !onetime;
    if (onetime) {
      notice.textContent = '本次为一次性阅卷：答卷与成绩只在当前窗口保留，不写入归档。请在「评分结果」导出成绩，然后在「更多」菜单里点「结束并清空」；直接关窗也会再次提醒。';
    }
  }
}

/** 成绩已导出标记：一次性模式关窗/清空前的拦截依据。 */
function markSessionExported() {
  state.sessionExported = true;
}

/** 本次会话是否按一次性阅卷（仅桌面版导入时可选）。 */
function isOnetimeSession() {
  return state.importSessionMode === 'onetime';
}

/** 一次性会话是否有尚未导出的成绩：有阅卷结果且尚未标记导出。 */
function hasUnexportedScores() {
  if (!isOnetimeSession()) return false;
  const graded = (Array.isArray(state.files) ? state.files : []).some((f) => f && (f.result || f.omrResult));
  return graded && !state.sessionExported;
}

/** 清空一次性会话的运行时状态与本地设置缓存；磁盘从不写入，故无需删文件。 */
function clearOnetimeSessionRuntime() {
  resetTaskScopedData();          // 清文件/题目/细则/校正/标注/机读，并同步 UI
  state.importSessionMode = 'reusable';
  state.sessionExported = false;
  state.scoreStudentId = null;
  state.scoreHintsOnly = false;
  state.intakeSelection = [];
  state.corrections = {};
  saveSettings();                // currentTask 已为 null，localStorage 不再残留任务指针
  // 一次性会话从不归档：确保没有任何延时写回把数据写进磁盘
  archiveDirty = false;
  state.taskSnapshotReady = false;
  try {
    ['renderSheetList', 'renderPreview', 'renderOcr', 'renderScores', 'renderStats',
      'renderAnnotate', 'renderOmr', 'renderIntakeGallery', 'renderRunButton', 'renderAssistant']
      .forEach((name) => { if (typeof window[name] === 'function') window[name](); });
  } catch (e) { /* 刷新失败不影响清理本身 */ }
}

/** 用户主动点「结束并清空」：未导出成绩时先拦截确认。 */
async function endOnetimeSession() {
  if (!isOnetimeSession()) return;
  if (hasUnexportedScores()) {
    const okEnd = await confirmCard({
      title: '结束并清空本次一次性阅卷？', danger: true, okLabel: '仍要结束并清空',
      lines: [
        '会发生什么：本次答卷、成绩、题目配置与待应用草稿全部清空。',
        '能不能撤回：不能，关闭后无法恢复。',
        '撤回入口：无。建议先点「导出学生成绩 Excel」保存成绩再结束。'
      ]
    });
    if (!okEnd) return;
  }
  clearOnetimeSessionRuntime();
  toast('一次性阅卷已结束，本次答卷与成绩已清空', 'ok');
}

/**
 * 主进程退出握手：渲染进程判定是否需要在关窗前拦截。
 * 返回 true 表示可以退出；一次性会话未导出成绩时弹确认，取消则阻止退出。
 */
function onExitRequested() {
  // 非一次性会话：一切照旧，直接退出（归档已由各视图的 saveSettings 流程维护）
  if (!isOnetimeSession()) return true;
  // 一次性会话：关窗一律清空题目区 + 待应用草稿区（1.1.4）。
  // 有未导出成绩时先拦截确认，避免误关丢成绩；无成绩则静默清空。
  if (hasUnexportedScores()) {
    const ok = window.confirm('本次为一次性阅卷，成绩尚未导出。退出后本次答卷、成绩、题目配置与待应用草稿将被清空且无法恢复。\n\n点「确定」退出并清空，点「取消」返回继续导出成绩。');
    if (!ok) return false;
  }
  clearOnetimeSessionRuntime();
  return true;
}

/**
 * 可恢复模式：把 PDF 占位页逐页烘焙成独立高清 JPG，并抹掉全部 PDF 身份字段。
 * 烘焙后这份任务在软件眼里就是「一堆普通图片」，归档/恢复/看图/阅卷全走现成的普通图片路径，
 * 不再依赖共享 PDF 与那套多字段账本（_pdfRef/pdfSourceArchiveName/PDF_DOC_CACHE）。
 * 每页烘焙后释放非首屏像素，只留 sourceFile（JPG File）与元数据，避免数百页 dataUrl 撑爆内存。
 * @returns {Promise<number>} 已烘焙页数
 */
async function bakePdfPagesForReusable() {
  const pages = state.files.filter((f) => f && f._pdfRef && !f.sourceFile);
  if (!pages.length) return 0;
  const token = beginBusy('正在烘焙答题图 0/' + pages.length);
  let baked = 0;
  try {
    for (const f of pages) {
      await ensureMaterialized(f); // 渲染 JPG + processImage，填 sourceFile/dataUrl/thumb
      // 抹掉 PDF 身份：此后完全按普通图片处理
      f._pdfRef = null;
      f.pdfOriginalFile = null;
      f.pdfPage = 0;
      f.pdfSourceName = '';
      f.pdfSourceArchiveName = '';
      f._bakedStandalone = true;
      // 非首屏页释放像素，只保留 sourceFile（独立 JPG）与元数据
      if (!state.activeFileId || f.id !== state.activeFileId) {
        f.dataUrl = '';
        f.thumb = '';
        f._srcInfo = null;
      }
      baked++;
      busyTasks.set(token, '正在烘焙答题图 ' + baked + '/' + pages.length);
      renderBusyChip();
      if (baked % 3 === 0) await new Promise((r) => setTimeout(r, 0)); // 让出主线程
    }
  } finally {
    endBusy(token);
    renderBusyChip();
  }
  destroyAllPdfDocs(); // 烘焙完成，PDF 文档句柄与 docKey 映射不再需要
  return baked;
}

// 导入加锁：一次只处理一批，避免重复点击/拖拽让两批答题卡串到同一任务。
let importingFiles = false;

async function addFiles(fileList) {
  if (importingFiles) { toast('正在导入上一批，请稍候', 'warn'); return; }
  if (state.galleryLoading) { toast('正在恢复上次会话的答题卡，请稍候', 'warn'); return; }
  importingFiles = true;
  try {
    await addFilesInner(fileList);
  } finally {
    importingFiles = false;
  }
}

async function addFilesInner(fileList) {
  const arr = Array.from(fileList).filter((f) =>
    /^image\//.test(f.type) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || '') || isPdfFile(f));
  if (!arr.length) { toast('未检测到可用的图片或 PDF 文件', 'err'); return; }
  const hasPdf = arr.some((f) => isPdfFile(f));
  // 导入前一次性确认：桌面版同窗确认考试归属与 PDF 归组；浏览器版仅确认 PDF 归组。
  // 这里的归组选择只作用于本次文件，不写回 state，也不改上传面板里的默认值。
  let archiveExamName = '';
  let importPdfChoice = null;
  let importReusable = true; // 桌面版确认窗传入；浏览器版本来就不归档，恒为可继续语义
  let importScope = null;    // 本次导入确定的阅卷口径（1.2.27）
  if (archiveApi()) {
    const liveInput = $('#examNameInput');
    const suggested = String((liveInput && liveInput.value) || '').trim() || state.archive.lastExamName || '';
    const picked = await openImportExamPrompt(arr.length, suggested, hasPdf);
    if (!picked) return;
    archiveExamName = picked.name;
    importPdfChoice = picked;
    importReusable = picked.reusable !== false;
    importScope = { stage: String(picked.stage || ''), subject: String(picked.subject || '') };
  } else if (hasPdf) {
    importPdfChoice = await openPdfImportPrompt(arr.length);
    if (!importPdfChoice) return;
  }
  // 每次导入都是独立任务：先把当前任务存好，再清空任务级数据，避免旧题 / 旧校正串入新任务。
  // 桌面版旧任务已完整落盘（含题目、材料、参考答案与细则），点「继续任务」可原样恢复。
  const hadTaskContent = !!(state.grading.questions.length || (state.reference.items || []).length || state.reference.sourceText);
  if (archiveApi() && state.files.length) {
    await flushArchiveSave();
    if (archiveDirty || archiveFlushing) { toast('请等待当前任务成功保存后再导入','err'); return; }
  }
  if(!archiveApi() && state.files.length)await window.WYDesk?.persist();
  resetTaskScopedData();
  // 口径在清空任务级数据之后写入：resetTaskScopedData 只清题目与校正，这两个值由本次导入独占。
  if (importScope) {
    state.grading.stage = importScope.stage;
    state.grading.subject = importScope.subject;
  }
  state.importSessionMode = importReusable ? 'reusable' : 'onetime';
  syncOnetimeSessionUI();
  if (!archiveApi() && hadTaskContent) toast('已清空上一批题目与参考答案（浏览器模式不归档，无法恢复）', 'warn');
  // PDF 多页归属：separate 每页各自一份；chunk 每 N 页并入一份。
  // 用本次确认窗里的值；每个 PDF 独立从第 1 页计数，末组不足 N 页独立成卷。
  const pagesPerSheet = importPdfChoice && importPdfChoice.pdfPageMode === 'chunk'
    ? normalizePdfPagesPerSheet(importPdfChoice.pdfPagesPerSheet) : 0;

  // ---- 容量预检：先算出本次将新增多少份 / 多少字节，超上限直接拒绝，不做无效导入 ----
  // PDF 页数需先解析文档获得 numPages（不渲染）。普通图片按文件实际大小计。
  let plannedCount = 0;
  let plannedBytes = 0;
  const pdfPlanCache = new Map(); // file -> 页数（解析后缓存，避免后面重复 getPdfDoc）
  for (const file of arr) {
    if (isPdfFile(file)) {
      try {
        const docKey = makePdfDocId(); // 每份 PDF 独立身份，下面正式拆页复用同一个 key
        const { key, pdf } = await getPdfDoc(file, docKey);
        if (pdf.numPages > PDF_MAX_PAGES) {
          throw new Error('《' + file.name + '》共 ' + pdf.numPages + ' 页，超过单份 PDF 上限 ' + PDF_MAX_PAGES + ' 页，请拆分后导入');
        }
        const pages = Math.max(0, pdf.numPages);
        pdfPlanCache.set(file, { key, pages });
        plannedCount += pages;
        // 估算单页 JPEG 大小（经验值 ~300KB），用于容量预检；实际以物化后为准。
        plannedBytes += pages * PDF_PAGE_ESTIMATE_BYTES + file.size; // + PDF 原文件本身（归档只保存一份）
      } catch (e) {
        logUiError('PDF 解析', e);
        toast('这份 PDF 没能打开。请确认文件未损坏、未加密；也可以先导出为图片再导入。', 'err', 7000);
        return;
      }
    } else {
      plannedCount += 1;
      plannedBytes += file.size;
    }
  }
  const cap = checkTaskCapacity(plannedCount, plannedBytes);
  if (!cap.ok) { toast(cap.message, 'err', 7000); return; }

  // ---- 导入循环：PDF 页登记为占位（不预渲染），普通图片立即物化 ----
  const totalPlanned = plannedCount;
  importProgress = { token: beginBusy('导入答题卡 0/' + totalPlanned), current: 0, total: totalPlanned, cancel: false };
  let cancelled = false;
  try {
    for (const file of arr) {
      if (importProgress.cancel) { cancelled = true; break; }
      const sha256 = await fileDigest(file).catch(() => "");
      let sourcePages;
      if (isPdfFile(file)) {
        const planned = pdfPlanCache.get(file);
        sourcePages = await pdfToSourceFiles(file, planned && planned.key); // 占位，不渲染
        const pageWord = sourcePages.length + ' 页';
        toast('已把《' + file.name + '》拆成 ' + pageWord + '（按需渲染，翻到才加载），' +
          (pagesPerSheet
            ? `每 ${pagesPerSheet} 页并入一份答题卡（末组不足 ${pagesPerSheet} 页独立成卷）`
            : '每页各自作为一份答题卡'), 'ok', 5000);
      } else {
        sourcePages = [{ sourceFile: file, name: file.name, pageNo: 0 }];
      }
      for (let pageIndex = 0; pageIndex < sourcePages.length; pageIndex++) {
        if (importProgress.cancel) { cancelled = true; break; }
        const src = sourcePages[pageIndex];
        const id = globalThis.crypto?.randomUUID?.() || 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + pageIndex;
        const item = {
          id, sheetId:id, sha256, name: src.name, size: src.sourceFile ? src.sourceFile.size : (src._pdfRef ? PDF_PAGE_ESTIMATE_BYTES : 0), status: 'pending', dataUrl: '', thumb: '',
          result: null, logs: [],
          continuation: isPdfFile(file) && pagesPerSheet > 0 && pageIndex > 0 && (pageIndex % pagesPerSheet !== 0),
          sourceFile: src.sourceFile || null,          // PDF 占位页此时为 null，ensureMaterialized 时物化
          pdfOriginalFile: isPdfFile(file) ? file : null, // 同 PDF 共享同一 File；取消导入后从任一页均可归档与恢复
          pdfPage: src.pageNo || 0,
          pdfSourceName: isPdfFile(file) ? file.name : '',
          _pdfRef: src._pdfRef || null                  // PDF 懒渲染引用（文档句柄 key + 页号）
        };
        state.files.push(item);
        if (!isPdfFile(file)) {
          // 普通图片：立即物化（沿用旧行为）
          try {
            const p = await processImage(src.sourceFile);
            item.dataUrl = p.dataUrl; item.thumb = p.thumb;
            item.width = p.width; item.height = p.height;
          } catch (e) {
            logUiError('图片导入失败', e);
            item.status = 'error';
            item.error = { code: 'IMAGE_DECODE', message: '这张图片没能读出来。请换一张清晰的 JPG 或 PNG 图片后重试。' };
          }
        }
        importProgress.current++;
        renderImportProgress();
        // 让出主线程，避免大批量导入时 UI 冻结
        if (importProgress.current % 20 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      if (cancelled) break;
    }
  } finally {
    endBusy(importProgress.token);
    importProgress = null;
    renderBusyChip();
  }

  if (!state.activeFileId && state.files.length) state.activeFileId = state.files[0].id;
  // 可恢复模式：把 PDF 占位页烘焙成独立 JPG 并抹掉 PDF 身份（慢，但换来零 PDF 依赖的稳定恢复）。
  // 一次性模式跳过烘焙，PDF 页在本次会话内保持懒渲染占位即可。
  // 取消导入时不烘焙：保留的已登记页仍是 PDF 占位，按一次性语义不归档。
  let bakeFailed = null;
  if (importReusable && hasPdf && state.files.length && !cancelled) {
    try {
      const baked = await bakePdfPagesForReusable();
      if (baked) toast('已把 ' + baked + ' 页 PDF 烘焙为独立答题图，之后可稳定恢复', 'ok', 4000);
    } catch (e) {
      logUiError('答题图整理', e);
      bakeFailed = true;
    }
  }
  if (!cancelled && !bakeFailed && state.activeFileId) {
    // 首屏物化：可恢复模式烘焙已覆盖首屏；一次性模式仍物化首张让预览立即可见。
    const first = state.files.find((f) => f.id === state.activeFileId);
    if (first && first._pdfRef) {
      try { await ensureMaterialized(first); } catch (e) { /* 失败则保持占位，预览时再重试 */ }
    }
  }
  renderSheetList();
  renderPreview();
  renderOcr();
  renderRules();
  renderAnnotate();
  renderOmr();
  if (cancelled) toast('已取消导入，保留已登记的 ' + state.files.length + ' 份（未渲染的页翻到时会继续加载）', 'warn', 5000);
  if (bakeFailed) {
    toast('答题图整理失败，本次内容尚未归档。请重新导入这份 PDF，或改用「一次性阅卷」；当前已导入内容仍在。', 'err', 9000);
    return;
  }
  // 导入成功后提示去识别题号：一次性 / 可恢复两种模式都要覆盖（原只在归档函数里触发，漏了一次性模式）
  if (state.files.length) {
    showNextHint('imported');
    noteIntakeImportCompleted();
  }
  if (state.importSessionMode === 'onetime') {
    // 一次性会话：不写任何归档、不建任务，但口径同样锁定，改它要走解锁确认。
    applyScopeLockAfterImport(importScope);
    saveSettings();
    // 一次性会话：不写任何归档、不建任务、关窗后自然无残留。
    toast('一次性阅卷：本次不归档，退出后不保留。请先到「评分结果」导出成绩。', 'warn', 7000);
    return;
  }
  if (archiveApi() && state.files.length) {
    try {
      await createTaskFromImport(archiveExamName || state.archive.lastExamName || '');
      // 落盘成功才锁定并记住这次口径：失败的导入不该留下幽灵默认值（与 lastExamName 同规则）。
      applyScopeLockAfterImport(importScope);
      saveSettings();
      toast('已创建独立任务《' + (state.currentTask && state.currentTask.examName || '未命名考试') + '》，原图已归档', 'ok');
    } catch (e) {
      logUiError('导入后归档', e);
    toast('答卷已导入，但没有保存成可继续的任务。请先导出成绩或规则备份，再检查归档目录后重试。', 'err', 9000);
    }
  }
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

/** 每题判分规则：单选 / 多选部分给分 / 多选完全一致。 */
function normalizeOmrRules(src, n, scores) {
  const count = Math.max(1, Math.min(100, Number(n) || 15));
  const list = Array.isArray(src) ? src : [];
  const out = [];
  for (let i = 0; i < count; i++) {
    const r = list[i] && typeof list[i] === 'object' ? list[i] : {};
    const mode = r.mode === 'partial' || r.mode === 'exact' ? r.mode : 'single';
    const maxSelect = Math.max(2, Math.min(8, Math.round(Number(r.maxSelect) || 3)));
    const point = Number(scores && scores[i]);
    const full = Number.isFinite(point) && point >= 0 ? point : 2;
    const cp = Number(r.correctPoint);
    const wrong = Number(r.wrongPoint);
    out.push({
      mode,
      maxSelect,
      correctPoint: Number.isFinite(cp) && cp >= 0 ? cp : Math.round(full / maxSelect * 100) / 100,
      wrongPoint: Number.isFinite(wrong) ? wrong : 0
    });
  }
  return out;
}

/** 填涂区列表：新数据按 part 顺序保存；旧单块 grid 自动迁移为第一块。 */
function normalizeOmrRegions(src, grid, locatedBoxes) {
  const valid = (r) => r && Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.y))
    && Number(r.w) > 0.001 && Number(r.h) > 0.001;
  // 手写表格的格子框只用于底图画标记，不参与判分，随区域一起存即可复用。
  const handBoxes = (r) => (r && Array.isArray(r.handBoxes) && r.handBoxes.length ? r.handBoxes : null);
  if (Array.isArray(src) && src.length) {
    return src.filter(valid).map((r, i) => ({
      id: String(r.id || ('R' + (i + 1))),
      page: Math.max(1, Math.round(Number(r.page) || 1)),
      part: i + 1,
      x: Number(r.x), y: Number(r.y), w: Number(r.w), h: Number(r.h),
      questionCount: Number.isFinite(Number(r.questionCount)) && Number(r.questionCount) >= 1
        ? Math.max(1, Math.min(100, Math.round(Number(r.questionCount)))) : 0,
      columns: Number.isFinite(Number(r.columns)) && Number(r.columns) >= 1
        ? Math.max(1, Math.min(20, Math.round(Number(r.columns)))) : 0,
      optionCount: Number.isFinite(Number(r.optionCount)) && Number(r.optionCount) >= 2
        ? Math.max(2, Math.min(8, Math.round(Number(r.optionCount)))) : 0,
      locatedBoxes: Array.isArray(r.locatedBoxes) ? r.locatedBoxes : null,
      handBoxes: handBoxes(r)
    }));
  }
  if (valid(grid)) {
    return [{
      id: 'R1', page: 1, part: 1,
      x: Number(grid.x), y: Number(grid.y), w: Number(grid.w), h: Number(grid.h),
      questionCount: Number.isFinite(Number(grid.questionCount)) && Number(grid.questionCount) >= 1
        ? Math.max(1, Math.min(100, Math.round(Number(grid.questionCount)))) : 0,
      columns: Number.isFinite(Number(grid.columns)) && Number(grid.columns) >= 1
        ? Math.max(1, Math.min(20, Math.round(Number(grid.columns)))) : 0,
      optionCount: Number.isFinite(Number(grid.optionCount)) && Number(grid.optionCount) >= 2
        ? Math.max(2, Math.min(8, Math.round(Number(grid.optionCount)))) : 0,
      locatedBoxes: Array.isArray(locatedBoxes) ? locatedBoxes : null,
      handBoxes: handBoxes(grid)
    }];
  }
  return [];
}

function omrGroup() {
  const groups = buildAllGroups();
  return groups.find((g) => g.id === state.omr.groupId) || groups[0] || null;
}

/**
 * 多页底稿三件套（2.2.2 补漏洞）：
 *   omrStageFile    —— 机读舞台当前该显示哪一页（此前硬编码 files[0]，答案表在第 2 页时根本框不了）；
 *   renderPageTabs  —— 页签条公用渲染（机读舞台与题号弹窗共用 anno-page 样式）；
 *   syncAnno/syncOmr —— 进入页签时底稿跟随「正在查看的那一份」，不再永远停在第一份第一页。
 */
/** 机读舞台当前页（clamp 到该份卡的真实页数；旧档案缺 page 字段按第 1 页）。 */
function omrStagePage() {
  const g = omrGroup();
  const n = g && g.files ? g.files.length : 0;
  const p = Math.round(Number(state.omr.page) || 1);
  return Math.min(Math.max(1, p), Math.max(1, n));
}

/** 阅卷进行中 / 识别题号进行中：页签条暂不可点，防止中途换底图串位。 */
function qidOrOmrBusy() { return !!(state.running || qidDetectState.busy); }

function omrStageFile() {
  const g = omrGroup();
  if (!g || !g.files || !g.files.length) return null;
  const p = omrStagePage();
  return g.files[p - 1];
}

function renderPageTabs(box, count, current, onPick, disabled) {
  if (!box) return;
  /* 2.4.x 修复「偶发切页无效」：旧实现把渲染时刻的 disabled 布尔快照封进点击闭包，
   * 阅卷结束后若无重渲染，点击被旧快照永久吞掉。现支持传函数：点击时实时判定；
   * 动态模式下不再设 DOM disabled（那会在浏览器层面掐死事件），用 class 标视觉态。
   * 同时去掉 i!==current 的陈旧守卫——onPick 对同页本就幂等。 */
  const isOff = () => (typeof disabled === 'function' ? !!disabled() : !!disabled);
  box.innerHTML = '';
  box.hidden = count < 2;
  if (count < 2) return;
  for (let i = 1; i <= count; i++) {
    const b = el('button', 'anno-page' + (i === current ? ' active' : ''), '第 ' + i + ' 页');
    b.type = 'button';
    if (typeof disabled === 'function') {
      if (disabled()) b.classList.add('page-tab-off');
    } else if (disabled) {
      b.disabled = true;
    }
    b.addEventListener('click', () => { if (!isOff()) onPick(i); });
    box.appendChild(b);
  }
}

/** 进入「选择题批改」页签：底稿与页码跟随正在查看的那一份（仅页签入口调用，不干扰页内手选）。 */
function syncOmrToActiveSheet() {
  const f = activeFile();
  if (!f) return;
  const g = buildAllGroups().find((x) => x.files.indexOf(f) >= 0);
  if (!g) return;
  state.omr.groupId = g.id;
  state.omr.page = g.files.indexOf(f) + 1;
}

/** 进入「答题区标注」页签：底稿跟随正在查看的那一份，页码停在它所在页。 */
function syncAnnoToActiveSheet() {
  const f = activeFile();
  if (!f) return;
  const g = buildAllGroups().find((x) => x.files.indexOf(f) >= 0);
  if (!g) return;
  if (state.annotate.groupId !== g.id) {
    state.annotate.groupId = g.id;
    state.annotate.page = g.files.indexOf(f) + 1;
    state.annotate.selectedId = null;
  } else {
    state.annotate.page = Math.max(1, Math.min(g.files.length, Number(state.annotate.page) || 1));
  }
}

function omrSetNotice(msg, kind) {
  const n = $('#omrNotice');
  if (!n) return;
  n.hidden = !msg;
  n.className = 'notice' + (kind ? ' ' + kind : '');
  n.textContent = msg || '';
}

/* 机读卡左侧折叠状态记忆（1.1.3）：展开/收起写 localStorage，进 omr 页签时恢复。 */
const OMR_FOLDS_KEY = 'answer-sheet-grader.omr-folds';

function saveOmrFolds() {
  const stateMap = {};
  $$('.omr-group[data-omr-fold]').forEach((d) => { stateMap[d.dataset.omrFold] = !!d.open; });
  try { localStorage.setItem(OMR_FOLDS_KEY, JSON.stringify(stateMap)); } catch (e) { /* noop */ }
}

function restoreOmrFolds() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(OMR_FOLDS_KEY) || '{}') || {}; } catch (e) { saved = {}; }
  $$('.omr-group[data-omr-fold]').forEach((d) => {
    const key = d.dataset.omrFold;
    if (Object.prototype.hasOwnProperty.call(saved, key)) d.open = !!saved[key];
  });
}

function bindOmrFoldsOnce() {
  if (window.__omrFoldsBound) return;
  window.__omrFoldsBound = true;
  $$('.omr-group[data-omr-fold]').forEach((d) => d.addEventListener('toggle', saveOmrFolds));
}

const OMR_MODE_TIPS = {
  bubble: '填涂框：由浏览器本地识别涂痕，不调用模型、不上传图片。',
  hand: '手写表格：把整块答案表交给支持图片的模型一次认完，按图中印刷体题号对齐，不逐格识别。会上传这一块的裁剪图。'
};

/** 手写表格是否具备识别条件。判断不了时不拦人，交给接口自己报错。 */
function omrHandReady() {
  if (state.omr.mode !== 'hand') return true;
  try { return routeModel('recognition').channel === 'custom'; } catch (e) { return true; }
}

/** 手写表格模式把填涂专用参数收掉：选项数、栏数、版式、采样参数只在逐格比黑度时才用得上。 */
function applyOmrMode() {
  const hand = state.omr.mode === 'hand';
  $$('.omr-bubble-only').forEach((n) => { n.hidden = hand; });
  [['#omrModeBubble', !hand], ['#omrModeHand', hand]].forEach((pair) => {
    const b = $(pair[0]);
    if (!b) return;
    b.classList.toggle('on', pair[1]);
    b.setAttribute('aria-pressed', pair[1] ? 'true' : 'false');
  });
  const tip = $('#omrModeTip');
  if (tip) tip.setAttribute('data-tip', OMR_MODE_TIPS[hand ? 'hand' : 'bubble']);
  const kind = $('#omrGridKind');
  if (kind) kind.textContent = hand ? '答案表区' : '填涂区';
  const gridTip = $('#omrGridTip');
  if (gridTip) gridTip.setAttribute('data-tip', hand
    ? '每框一块答案表，要框住印刷体题号那一行；按框选顺序累加题号，整块一次识别、不逐格框。各块题数合计应等于题目数量，不一致会标红提醒。点已框的区域可重新设置。'
    : '每框一块会问这块有几题、分几栏；按框选顺序累加题号。各块题数合计应等于题目数量，不一致会标红提醒。点已框的区域可重新设置。');
  const run = $('#btnOmrRun');
  // 手写表格要靠支持图片的接口：没配好就把话说在前面，别等点了按钮转完圈才知道。
  // 提示写在侧栏末尾，工具栏不增减内容，切换时界面不会重排。
  const ready = omrHandReady();
  const hint = $('#omrModeHint');
  if (hint) {
    hint.hidden = !hand || ready;
    hint.textContent = '手写表格需要支持图片的模型接口，请先在「全局设置 → 模型与调用」把识别接口配成自定义模型。';
  }
  if (run) run.disabled = hand && !ready;
  const sel = $('#omrSheetSel');
  if (sel) sel.title = hand ? '当前查看并复核的这张卡' : '用哪一份卡作为定位底图';
  const img = $('#omrImg');
  if (img) img.alt = hand ? '手写答案表原图' : '机读卡定位底图';
}

/** 切换作答方式。切到手写表格时底图跟随正在看的那张卡，复核才看得见学生原图。 */
function setOmrMode(mode) {
  const next = mode === 'hand' ? 'hand' : 'bubble';
  if (state.omr.mode === next) return;
  state.omr.mode = next;
  // 切到手写表格：底稿/页码跟随正在查看的那一页（此前只认首页 id，多页卡会停错页）。
  if (next === 'hand' && state.activeFileId) {
    const g = buildAllGroups().find((x) => x.files.some((f) => f.id === state.activeFileId));
    if (g) { state.omr.groupId = g.id; state.omr.page = Math.max(1, g.files.findIndex((f) => f.id === state.activeFileId) + 1); }
  }
  saveSettings();
  renderOmr();
}

function renderOmr() {
  const sel = $('#omrSheetSel');
  if (!sel) return;
  bindOmrFoldsOnce();
  restoreOmrFolds();
  applyOmrMode();
  const groups = buildAllGroups();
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

const OMR_RULE_LABEL = { single: '单选', partial: '多选·部分', exact: '多选·全对' };

function closeOmrRulePopover() {
  const layer = $('#omrRulePopover');
  if (layer) layer.hidden = true;
  document.removeEventListener('mousedown', closeOmrRulePopoverOnOutside, true);
}

function closeOmrRulePopoverOnOutside(e) {
  const layer = $('#omrRulePopover');
  if (layer && !layer.hidden && !layer.contains(e.target) && !e.target.closest('.omr-rule-btn')) closeOmrRulePopover();
}

function openOmrRulePopover(anchor, idx) {
  closeOmrRulePopover();
  let layer = $('#omrRulePopover');
  if (!layer) {
    layer = el('div', 'ui-popover omr-rule-popover');
    layer.id = 'omrRulePopover';
    layer.hidden = true;
    document.body.appendChild(layer);
  }
  layer.innerHTML = '';
  layer.appendChild(el('div', 'ui-popover-title', '第 ' + (idx + 1) + ' 题判分方式'));
  const rule = state.omr.rules[idx];
  if (!rule) return;
  [['single', '单选：与答案完全相同才得分'],
    ['partial', '多选·部分：按填涂正确 / 错误计分'],
    ['exact', '多选·全对：必须不多不少']].forEach(([mode, hint]) => {
    const b = el('button', 'ui-popover-item' + (rule.mode === mode ? ' active' : ''), OMR_RULE_LABEL[mode]);
    b.type = 'button';
    b.title = hint;
    b.addEventListener('click', () => {
      if (rule.mode !== mode) {
        rule.mode = mode;
        if (mode !== 'single' && rule.correctPoint <= 0) {
          rule.correctPoint = Math.round((state.omr.scores[idx] || 2) / Math.max(1, rule.maxSelect) * 100) / 100;
        }
        saveSettings();
        renderOmrScores();
        openOmrRulePopover(anchor, idx);
      }
    });
    layer.appendChild(b);
  });
  if (rule.mode !== 'single') {
    const addNum = (label, key, min, step) => {
      const lab = el('label', 'field');
      lab.appendChild(el('span', null, label));
      const input = document.createElement('input');
      input.type = 'number';
      input.min = String(min);
      input.step = String(step);
      input.value = String(rule[key]);
      input.addEventListener('change', () => {
        const v = Number(input.value);
        if (Number.isFinite(v)) {
          if (key === 'maxSelect') rule.maxSelect = Math.max(2, Math.min(8, Math.round(v)));
          else if (key === 'correctPoint') rule.correctPoint = Math.max(0, v);
          else rule.wrongPoint = v;
          saveSettings();
        }
      });
      lab.appendChild(input);
      layer.appendChild(lab);
    };
    addNum('最多填涂数（2—7）', 'maxSelect', 2, 1);
    addNum('每填涂正确一项给分', 'correctPoint', 0, 0.5);
    addNum('每填涂错误一项给分（可为负）', 'wrongPoint', -100, 0.5);
  }
  layer.hidden = false;
  const r = anchor.getBoundingClientRect();
  const box = layer.getBoundingClientRect();
  let left = Math.max(10, Math.min(r.left, window.innerWidth - box.width - 10));
  let top = r.bottom + 6;
  if (top + box.height > window.innerHeight - 10) top = r.top - box.height - 6;
  layer.style.left = Math.round(left) + 'px';
  layer.style.top = Math.round(Math.max(10, top)) + 'px';
  setTimeout(() => document.addEventListener('mousedown', closeOmrRulePopoverOnOutside, true), 0);
}

function renderOmrScores() {
  const box = $('#omrScores');
  if (!box) return;
  box.innerHTML = '';
  state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
  state.omr.rules = normalizeOmrRules(state.omr.rules, state.omr.questionCount, state.omr.scores);
  state.omr.scores.forEach((score, i) => {
    const row = el('div', 'omr-score-row');
    row.appendChild(el('span', null, String(i + 1) + '.'));
    const ruleBtn = el('button', 'btn btn-ghost btn-xs omr-rule-btn', OMR_RULE_LABEL[state.omr.rules[i].mode]);
    ruleBtn.type = 'button';
    ruleBtn.setAttribute('aria-label', '设置第 ' + (i + 1) + ' 题判分方式');
    ruleBtn.addEventListener('click', () => openOmrRulePopover(ruleBtn, i));
    row.appendChild(ruleBtn);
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

/** 结果区取的是当前底图这张卡的机读结果（含人工校正）；没有就退回最近一次识别预览。 */
function omrPreviewRows() {
  const g = omrGroup();
  const res = g && groupOmrResult(g);
  if (res && Array.isArray(res.results) && res.results.length) {
    return mergedResults(res, g).map((r) => ({
      qid: r.qid, answer: String(r.studentAnswer || ''), standard: String(r.standard || ''),
      answers: String(r.studentAnswer || '').split(''),
      score: Number(r.score) || 0, points: Number(r.points) || 0,
      status: r.status, reason: r.reason || '',
      attention: !!r.needsAttention, edited: !!r.edited
    }));
  }
  return Array.isArray(state.omr.preview) ? state.omr.preview : [];
}

function omrCellState(r) {
  if (!r.answer) return 'miss';
  if (r.attention) return 'warn';
  return r.status === 'correct' ? 'ok' : 'err';
}

/** 就地改判：写进与「评分结果」页同一份 corrections 的 obj: 命名空间，分数按判分规则重算。 */
function omrSetAnswer(qid, answer) {
  const g = omrGroup();
  if (!g) { toast('请先选择要改判的这份卡', 'err'); return; }
  const rows = omrPreviewRows();
  const row = rows.find((x) => String(x.qid) === String(qid));
  if (!row) return;
  const core = omrCore();
  const rule = (state.omr.rules && state.omr.rules[Number(qid) - 1]) || { mode: 'single' };
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '')
    .split('').filter((c, i, a) => a.indexOf(c) === i).sort().join('');
  const next = answer === null ? '' : (rule.mode === 'single'
    ? answer
    : norm(norm(row.answer).split('').includes(answer)
      ? norm(row.answer).split('').filter((c) => c !== answer).join('')
      : norm(row.answer) + answer));
  const score = core && next ? core.scoreChoice(next, row.standard, rule, row.points) : 0;
  const status = rule.mode === 'partial'
    ? (next && score >= (row.points || 0) && score > 0 ? 'correct' : 'wrong')
    : (next && norm(next) === norm(row.standard) ? 'correct' : 'wrong');
  const corr = correctionsFor(g);
  const key = 'obj:' + qid;
  const had = Object.prototype.hasOwnProperty.call(corr, key);
  const prev = had ? corr[key] : null;
  recordRevision(g, '教师校正');
  if (answer === null) delete corr[key];
  else corr[key] = { answer: next, score, status, note: '在选择题批改页改判' };
  saveSettings();
  renderOmr();
  renderScores();
  renderStats();
  renderPreview();
  toastWithAction(answer === null
    ? '第 ' + qid + ' 题已撤销校正'
    : '第 ' + qid + ' 题改为 ' + (next || '未作答') + '，得 ' + score + ' 分（已自动保存）',
    'ok', UNDO_TOAST_MS, '撤销', () => {
      const c2 = correctionsFor(g);
      if (had) c2[key] = prev; else delete c2[key];
      saveSettings();
      renderOmr(); renderScores(); renderStats(); renderPreview();
    });
}

/** 选中那题的改判条：单选直接换字母，多选按集合增删。 */
function renderOmrFix(rows) {
  const fix = $('#omrFix');
  if (!fix) return;
  const row = rows.find((r) => String(r.qid) === String(state.omr.selQid));
  if (!row) { fix.hidden = true; fix.innerHTML = ''; return; }
  const core = omrCore();
  const rule = (state.omr.rules && state.omr.rules[Number(row.qid) - 1]) || { mode: 'single' };
  const letters = core ? core.optionLetters(Math.max(2, Math.min(8, Number(state.omr.optionCount) || 4))) : [];
  fix.hidden = false;
  fix.innerHTML = '';
  fix.appendChild(el('span', 'omr-fix-lab', '第 ' + row.qid + ' 题　识别 ' + (row.answer || '未认到')
    + '　标准 ' + (row.standard || '未填') + '　' + row.score + ' / ' + row.points + ' 分'));
  letters.forEach((L) => {
    const picked = normLetters(row.answer).includes(L);
    const b = el('button', 'omr-fix-opt' + (picked ? (L === row.standard ? ' hit' : ' miss') : ''), L);
    b.type = 'button';
    b.addEventListener('click', () => omrSetAnswer(row.qid, L));
    fix.appendChild(b);
  });
  if (row.edited) {
    const undo = el('button', 'omr-fix-undo', '撤销校正');
    undo.type = 'button';
    undo.addEventListener('click', () => omrSetAnswer(row.qid, null));
    fix.appendChild(undo);
  }
  fix.appendChild(el('span', 'omr-fix-why', (rule.mode === 'single' ? '点字母即改判，' : '多选题可连点多个字母，')
    + (row.reason || '要复核就看上面原图里描粗的那一格。')));
}

function normLetters(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z]/g, '')
    .split('').filter((c, i, a) => a.indexOf(c) === i).sort().join('');
}

/** 本页汇总：得分、答对、答错、需留意。需留意只提示，不动已计入的分数。 */
function renderOmrSummary(rows) {
  const sum = $('#omrSummary');
  if (!sum) return;
  sum.innerHTML = '';
  if (!rows.length) { sum.hidden = true; return; }
  sum.hidden = false;
  const got = rows.reduce((s, r) => s + (Number(r.score) || 0), 0);
  const full = rows.reduce((s, r) => s + (Number(r.points) || 0), 0);
  const correct = rows.filter((r) => r.status === 'correct').length;
  const warn = rows.filter((r) => r.attention).length;
  const mk = (label, value, cls) => {
    const d = el('span', 'omr-sum' + (cls ? ' ' + cls : ''));
    d.appendChild(el('b', null, value));
    d.appendChild(el('span', null, label));
    return d;
  };
  sum.appendChild(mk('客观题得分', (Math.round(got * 100) / 100) + ' / ' + full));
  sum.appendChild(mk('答对', String(correct), 'good'));
  sum.appendChild(mk('答错', String(rows.length - correct), 'bad'));
  sum.appendChild(mk('需留意', String(warn), warn ? 'warn' : ''));
  sum.appendChild(el('span', 'omr-sum-note', warn ? '需留意只提示，不影响已计入的分数' : '全部题目已可靠读出'));
}

/** 识别结果：格子网格 + 需留意筛选 + 就地改判 + 本页汇总，和底图同屏。 */
function renderOmrPreview() {
  const box = $('#omrPreview');
  const stat = $('#omrPreviewStat');
  if (!box) return;
  const rows = omrPreviewRows();
  const warnCount = rows.filter((r) => r.attention).length;
  const onlyWarn = state.omr.filter === 'warn' && warnCount > 0;
  const pa = $('#btnOmrFilterAll');
  const pw = $('#btnOmrFilterWarn');
  if (pa) { pa.textContent = '全部 ' + rows.length; pa.classList.toggle('on', !onlyWarn); }
  if (pw) {
    pw.textContent = '需留意 ' + warnCount;
    pw.classList.toggle('on', onlyWarn);
    pw.disabled = !warnCount;
  }
  if (stat) stat.textContent = rows.length ? rows.length + ' 题' : '';
  renderOmrSummary(rows);
  if (!rows.length) {
    box.innerHTML = '<div class="empty">尚未识别</div>';
    renderOmrFix([]);
    return;
  }
  box.innerHTML = '';
  rows.forEach((r) => {
    if (onlyWarn && !r.attention) return;
    const cell = el('button', 'omr-cell ' + omrCellState(r)
      + (String(state.omr.selQid) === String(r.qid) ? ' sel' : ''));
    cell.type = 'button';
    cell.dataset.qid = String(r.qid);
    cell.setAttribute('aria-label', '第 ' + r.qid + ' 题，识别 ' + (r.answer || '未认到')
      + '，标准答案 ' + (r.standard || '未填') + '，得分 ' + r.score + '/' + r.points
      + (r.reason ? '，' + r.reason : ''));
    cell.title = '第 ' + r.qid + ' 题：识别 ' + (r.answer || '未认到') + ' · 标准 ' + (r.standard || '未填')
      + ' · ' + r.score + '/' + r.points + ' 分' + (r.reason ? '\n' + r.reason : '');
    cell.appendChild(el('span', 'omr-cell-no', r.qid + (r.edited ? ' · 已校正' : '')));
    cell.appendChild(el('span', 'omr-cell-an', r.answer || '—'));
    box.appendChild(cell);
  });
  if (!box.children.length) box.appendChild(el('div', 'empty', '没有需留意的题'));
  // 点格子 ↔ 点底图那一格，双向定位，方便对着原图复核
  box.onclick = (e) => {
    const cell = e.target.closest('.omr-cell');
    if (!cell) return;
    state.omr.selQid = Number(cell.dataset.qid) || 0;
    renderOmrPreview();
    renderOmrSampleBoxes();
  };
  renderOmrFix(rows);
}

function renderOmrStage() {
  const stage = $('#omrStage');
  const wrap = $('#omrImgWrap');
  const img = $('#omrImg');
  const overlay = $('#omrOverlay');
  const empty = $('#omrStageEmpty');
  if (!stage || !wrap || !img || !overlay) return;
  const g = omrGroup();
  // 舞台跟随页码（2.2.2）：多页卡可在页签条上切到第 2/3 页框答案表，不再锁死首页。
  renderPageTabs($('#omrPages'), g && g.files ? g.files.length : 0, omrStagePage(), (p) => {
    state.omr.page = p;
    if (state.omr.mode === 'hand') {
      const ff = g.files[p - 1];
      if (ff) state.activeFileId = ff.id;   // 手写模式底图语义=正在看的卡，页码同步选中态
      if (ff && !ff.dataUrl) { ensurePreviewData(ff, () => renderOmr()); }
    }
    renderOmr();
    saveSettings();
  }, () => qidOrOmrBusy());
  const lbl = $('#omrPageLabel');
  if (lbl) {
    const n = g && g.files ? g.files.length : 0;
    lbl.hidden = n < 2;
    if (n >= 2) lbl.textContent = '底图第 ' + omrStagePage() + ' / ' + n + ' 页';
  }
  const f = omrStageFile();
  if (!f || !f.dataUrl) {
    wrap.hidden = true;
    overlay.innerHTML = '';
    if (materializeIfNeeded(f, () => { renderOmrStage(); renderIntakeGallery(); })) {
      if (empty) { empty.hidden = false; empty.textContent = '正在加载该页…'; }
      return;
    }
    if (empty) { empty.hidden = false; empty.textContent = f ? previewUnavailableText(f) : '请先在「答卷导入」页上传答题卡图片'; }
    return;
  }
  if (empty) empty.hidden = true;
  wrap.hidden = false;
  img.src = f.dataUrl;

  // 与标注器同样：wrapper 尺寸 = 图片显示尺寸（叠加机读区独立缩放），overlay 与采样层严格重合
  const availW = Math.max(240, (stage.clientWidth || 720) - 24);
  const availH = Math.max(240, (stage.clientHeight || 520) - 24);
  const nw = f.width || 1000;
  const nh = f.height || 1400;
  const fit = Math.min(1, availW / nw, availH / nh);
  const zoom = stageZoom('omr');
  const dispW = Math.max(1, Math.round(nw * fit * zoom));
  const dispH = Math.max(1, Math.round(nh * fit * zoom));
  wrap.style.width = dispW + 'px';
  wrap.style.height = dispH + 'px';
  img.style.width = '100%';
  img.style.height = '100%';
  const zl = $('#omrZoomLabel');
  if (zl) zl.textContent = Math.round(zoom * 100) + '%';
  renderOmrOverlay();
}

/** 题号按框选顺序累加：每块自带题数；旧档案缺题数时按全局版式推算补齐。 */
function omrBlockRanges() {
  const core = omrCore();
  const regions = Array.isArray(state.omr.regions) ? state.omr.regions : [];
  if (!regions.length) return [];
  const fallback = core && core.blockQuestionRanges
    ? core.blockQuestionRanges(state.omr.questionCount, regions.length,
      state.omr.layout.columns, state.omr.layout.rowsPerColumn)
    : [];
  let used = 0;
  return regions.map((r, i) => {
    let count = Math.round(Number(r && r.questionCount));
    if (!Number.isFinite(count) || count < 1) count = fallback[i] ? fallback[i].count : 1;
    count = Math.max(1, Math.min(100, count));
    // 每块可单独设选项数；旧档案缺该字段时回退全局，保证升级前行为不变。
    let optionCount = Math.round(Number(r && r.optionCount));
    if (!Number.isFinite(optionCount) || optionCount < 2) optionCount = state.omr.optionCount;
    optionCount = Math.max(2, Math.min(8, optionCount));
    const range = {
      start: used + 1, count,
      columns: Math.max(1, Math.round(Number(r && r.columns) || 1)),
      optionCount,
      // 页码透传：叠加层按页过滤、统计文案标页都读它（缺省第 1 页，旧档案行为不变）。
      page: Math.max(1, Math.round(Number(r && r.page) || 1))
    };
    used += count;
    return range;
  });
}

/** 一块区域内按用户填的栏数排布，每栏题数自动均分。 */
function omrRegionLayout(range) {
  const count = Math.max(1, Number(range && range.count) || 1);
  const columns = Math.max(1, Math.min(20, Number(range && range.columns) || 1));
  return Object.assign({}, state.omr.layout, {
    columns,
    rowsPerColumn: Math.max(1, Math.ceil(count / columns))
  });
}

/** 顶部提示：各块题数合计与总题数的差额，不阻断保存。 */
function renderOmrCountWarn(ranges) {
  const node = $('#omrCountWarn');
  if (!node) return;
  const sum = ranges.reduce((s, r) => s + r.count, 0);
  const diff = sum - state.omr.questionCount;
  node.hidden = !ranges.length || diff === 0;
  if (!node.hidden) node.textContent = diff > 0 ? `多 ${diff} 题` : `还差 ${-diff} 题`;
}

function renderOmrOverlay() {
  const overlay = $('#omrOverlay');
  const stat = $('#omrGridStat');
  if (!overlay) return;
  overlay.innerHTML = '';
  const regions = Array.isArray(state.omr.regions) ? state.omr.regions : [];
  const ranges = omrBlockRanges();
  renderOmrCountWarn(ranges);
  if (stat) {
    stat.textContent = regions.length
      ? `${regions.length} 块 · ` + ranges.map((r, i) => `第${i + 1}块${r.page > 1 ? `·第${r.page}页` : ''} ${r.start}-${r.start + r.count - 1}题${r.columns > 1 ? `·${r.columns}栏` : ''}·${r.optionCount}选项`).join(' / ')
      : '未框选';
  }
  const pageNow = omrStagePage();
  regions.forEach((g, i) => {
    // 只画当前页的块；跨页时其他页的块不在这一页底图上，否则会错位重叠。
    const rp = g.page || 1;
    if (rp !== pageNow) return;
    const box = el('div', 'omr-grid-box');
    box.style.left = (g.x * 100) + '%';
    box.style.top = (g.y * 100) + '%';
    box.style.width = (g.w * 100) + '%';
    box.style.height = (g.h * 100) + '%';
    const range = ranges[i];
    box.appendChild(el('span', 'anno-tag', range
      ? `填涂区 ${i + 1}（第 ${rp} 页·${range.start}-${range.start + range.count - 1}题·${range.optionCount}选项）`
      : `填涂区 ${i + 1}`));
    box.addEventListener('click', (e) => { e.stopPropagation(); openOmrRegionPrompt(i); });
    overlay.appendChild(box);
  });
  // 当前页没有块、但其他页有：给一句明确提示，避免老师以为「框消失了」。
  if (regions.length && !regions.some((g) => (g.page || 1) === pageNow)) {
    const hint = el('div', 'omr-page-hint',
      `第 ${pageNow} 页没有填涂区，切上方页签或换一页再框`);
    hint.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);'
      + 'background:var(--panel-3);color:var(--text-2);padding:8px 12px;border-radius:8px;font-size:var(--fs-caption)';
    overlay.appendChild(hint);
  }
  renderOmrSampleBoxes();
}

/** 在图片上画出每个采样小框（蓝色），让老师能直观确认框是否套住选项。 */
function renderOmrSampleBoxes() {
  const layer = $('#omrSampleOverlay');
  if (!layer) return;
  layer.innerHTML = '';
  const core = omrCore();
  const regions = Array.isArray(state.omr.regions) ? state.omr.regions : [];
  const ranges = omrBlockRanges();
  if (!core || !regions.length) return;
  const f = omrStageFile();
  if (!f) return;
  const cw = f.width || 1000, ch = f.height || 1400;
  const answers = omrPreviewRows();
  const pageNow = omrStagePage();
  if (state.omr.mode === 'hand') {
    renderOmrHandBoxes(layer, regions, ranges, cw, ch, answers, pageNow);
    return;
  }
  ranges.forEach((range, ri) => {
    const region = regions[ri];
    if ((range.page || 1) !== pageNow) return;
    const letters = core.optionLetters(range.optionCount);
    const rects = core.resolveRects(range.count, range.optionCount, region, cw, ch,
      omrRegionLayout(range), region.locatedBoxes);
    rects.forEach((cells, qi) => {
      const qid = range.start + qi;
      cells.forEach((rc, ci) => {
        if (!rc) return;
        const d = el('div', 'omr-sample-box');
        d.style.left = (rc.x / cw * 100) + '%';
        d.style.top = (rc.y / ch * 100) + '%';
        d.style.width = (rc.w / cw * 100) + '%';
        d.style.height = (rc.h / ch * 100) + '%';
        const pickedItem = answers[qid - 1];
        const picked = pickedItem && (pickedItem.answers || [pickedItem.answer]).indexOf(letters[ci]) >= 0;
        if (picked) d.classList.add('picked');
        layer.appendChild(d);
        if (ci === 0) {
          const lab = el('span', 'omr-sample-label', String(qid));
          lab.style.left = (rc.x / cw * 100) + '%';
          lab.style.top = (rc.y / ch * 100) + '%';
          layer.appendChild(lab);
        }
      });
    });
  });
}

/** 手写表格：把模型回传的格子框画在底图上，只用于对照原图复核，不参与判分。pageNow 时只画当前页。 */
function renderOmrHandBoxes(layer, regions, ranges, cw, ch, answers, pageNow) {
  const selQid = Number(state.omr.selQid) || 0;
  let drawn = 0;
  regions.forEach((region, ri) => {
    const range = ranges[ri];
    if (pageNow && (range.page || 1) !== pageNow) return;
    const boxes = region && Array.isArray(region.handBoxes) ? region.handBoxes : null;
    if (!range || !boxes) return;
    boxes.forEach((rc, qi) => {
      if (!rc || !(Number(rc.w) > 0) || !(Number(rc.h) > 0)) return;
      const qid = range.start + qi;
      const item = answers[qid - 1];
      const d = el('div', 'omr-sample-box hand');
      d.style.left = (rc.x / cw * 100) + '%';
      d.style.top = (rc.y / ch * 100) + '%';
      d.style.width = (rc.w / cw * 100) + '%';
      d.style.height = (rc.h / ch * 100) + '%';
      if (item) {
        if (!item.answer) d.classList.add('miss');
        else if (item.attention) d.classList.add('warn');
      }
      if (qid === selQid) d.classList.add('sel');
      d.dataset.qid = String(qid);
      d.title = '第 ' + qid + ' 题' + (item ? '：' + (item.answer || '未认到') + (item.reason ? '（' + item.reason + '）' : '') : '');
      layer.appendChild(d);
      const lab = el('span', 'omr-sample-label', String(qid));
      lab.style.left = (rc.x / cw * 100) + '%';
      lab.style.top = (rc.y / ch * 100) + '%';
      layer.appendChild(lab);
      drawn++;
    });
  });
  if (!drawn) return;
  // 格子框本身可点：点原图那一格 ↔ 点下面结果行，双向定位。
  // 框在 #omrSampleOverlay 里，与 #omrOverlay 是兄弟节点，点击不会误触发新建区域。
  layer.onclick = (e) => {
    const box = e.target.closest('.omr-sample-box.hand');
    if (!box) return;
    state.omr.selQid = Number(box.dataset.qid) || 0;
    renderOmrSampleBoxes();
    renderOmrPreview();
  };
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

/** 框选后询问本块题数/栏数；index 为已有区块时表示重新编辑。 */
let omrRegionDraft = null;
let omrRegionResolver = null;

function openOmrRegionPrompt(index, rect) {
  const modal = $('#omrRegionModal');
  const qInput = $('#omrRegionQCount');
  const cInput = $('#omrRegionColumns');
  const oInput = $('#omrRegionOptCount');
  const summary = $('#omrRegionSummary');
  if (!modal || !qInput || !cInput || !oInput) return Promise.resolve(null);
  if (!modal.hidden) return Promise.resolve(null);
  const editing = Number.isInteger(index) && index >= 0 && index < (state.omr.regions || []).length;
  omrRegionDraft = { index: editing ? index : -1, rect: rect || null };
  const ranges = omrBlockRanges();
  const used = ranges.slice(0, editing ? index : ranges.length).reduce((s, r) => s + r.count, 0);
  const remaining = Math.max(1, state.omr.questionCount - used);
  qInput.value = String(editing ? (state.omr.regions[index].questionCount || ranges[index].count) : remaining);
  cInput.value = String(editing ? (state.omr.regions[index].columns || 1) : 1);
  // 编辑时回填本块已存选项数；新建时默认继承全局设置。
  const regionOpt = editing ? Number(state.omr.regions[index].optionCount) : 0;
  const initialOpt = Number.isFinite(regionOpt) && regionOpt >= 2 ? regionOpt : state.omr.optionCount;
  oInput.value = String(Math.max(2, Math.min(8, initialOpt)));
  // 本块所在页：单页卡隐藏该项（不给人添负担），多页卡默认当前舞台页。
  const grp = omrGroup();
  const pageCount = grp && grp.files ? grp.files.length : 1;
  const pSel = $('#omrRegionPage');
  const pRow = $('#omrRegionPageRow');
  if (pRow) pRow.hidden = pageCount <= 1;
  if (pSel && pageCount > 1) {
    pSel.innerHTML = '';
    for (let i = 1; i <= pageCount; i++) {
      const o = document.createElement('option');
      o.value = String(i); o.textContent = '第 ' + i + ' 页';
      pSel.appendChild(o);
    }
    const curP = editing ? Math.max(1, Math.min(pageCount, Number(state.omr.regions[index].page) || 1)) : omrStagePage();
    pSel.value = String(curP);
  }
  if (summary) {
    const title = $('#omrRegionTitle');
    const hand = state.omr.mode === 'hand';
    if (title) title.textContent = hand ? '这块答案表包含几道题？' : '这块填涂区包含几道题？';
    summary.textContent = hand
      ? (editing
        ? `重新设置第 ${index + 1} 块的题数；题号会按新的顺序重新累加。`
        : `总共 ${state.omr.questionCount} 题，已安排 ${used} 题，本块可填 1—${Math.max(1, state.omr.questionCount)} 题。手写表格整块一次识别，不需要设栏数和选项数。${pageCount > 1 ? '答案表在第几页就选第几页，' : ''}合计不符会标红提示，不会阻止保存。`)
      : (editing
        ? `重新设置第 ${index + 1} 块的题数、栏数与选项数；题号会按新的顺序重新累加。`
        : `总共 ${state.omr.questionCount} 题，已安排 ${used} 题，本块可填 1—${Math.max(1, state.omr.questionCount)} 题；选项数默认继承全局设置，可单独改。${pageCount > 1 ? '填涂区在第几页就选第几页（跨页各块题号按顺序累加），' : ''}合计不符会标红提示，不会阻止保存。`);
  }
  modal.hidden = false;
  setTimeout(() => { qInput.focus(); qInput.select(); }, 0);
  return new Promise((resolve) => { omrRegionResolver = resolve; });
}

function closeOmrRegionPrompt(result) {
  const modal = $('#omrRegionModal');
  if (modal) modal.hidden = true;
  omrRegionDraft = null;
  const resolve = omrRegionResolver;
  omrRegionResolver = null;
  if (resolve) resolve(result || null);
}

function applyOmrRegionConfirm() {
  const q = Math.max(1, Math.min(100, Math.round(Number($('#omrRegionQCount').value) || 1)));
  const c = Math.max(1, Math.min(20, Math.round(Number($('#omrRegionColumns').value) || 1)));
  const oc = Math.max(2, Math.min(8, Math.round(Number($('#omrRegionOptCount').value) || state.omr.optionCount)));
  const draft = omrRegionDraft;
  if (!draft) return;
  if (!Array.isArray(state.omr.regions)) state.omr.regions = [];
  // 页码：弹窗里选了就用选的；没有选择项（单页卡）时新建用当前舞台页、编辑保持原页。
  const grp = omrGroup();
  const pageCount = grp && grp.files ? grp.files.length : 1;
  const pSel = $('#omrRegionPage');
  const pg = pSel && pageCount > 1
    ? Math.max(1, Math.min(pageCount, Math.round(Number(pSel.value) || 1)))
    : (draft.index >= 0 && state.omr.regions[draft.index] ? (state.omr.regions[draft.index].page || 1) : omrStagePage());
  if (draft.index >= 0 && state.omr.regions[draft.index]) {
    Object.assign(state.omr.regions[draft.index], { questionCount: q, columns: c, optionCount: oc, page: pg, locatedBoxes: null });
  } else if (draft.rect) {
    state.omr.regions.push({
      id: 'R' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      page: pg, part: state.omr.regions.length + 1,
      x: draft.rect.x, y: draft.rect.y, w: draft.rect.w, h: draft.rect.h,
      questionCount: q, columns: c, optionCount: oc, locatedBoxes: null
    });
  }
  state.omr.regions.forEach((r, i) => { r.part = i + 1; });
  state.omr.grid = state.omr.regions.length ? Object.assign({}, state.omr.regions[0]) : null;
  state.omr.locatedBoxes = state.omr.regions.length === 1 ? (state.omr.regions[0].locatedBoxes || null) : null;
  // 块落在别的页时舞台自动跟过去，让老师立刻看到刚框的块（避免「保存了却消失」的错觉）。
  const saved = state.omr.regions[draft.index >= 0 ? draft.index : state.omr.regions.length - 1];
  if (saved && (saved.page || 1) !== state.omr.page) state.omr.page = saved.page || 1;
  saveSettings();
  // 页码可能变了：整块舞台重渲染（换底图 + 重画叠加与采样框），不只是叠加层。
  renderOmr();
  const ranges = omrBlockRanges();
  const last = ranges[ranges.length - 1];
  closeOmrRegionPrompt({ questionCount: q, columns: c, optionCount: oc, page: pg });
  toast(last ? `已设置第 ${ranges.length} 块（第 ${saved && saved.page > 1 ? saved.page + ' 页·' : ''}${last.start}-${last.start + last.count - 1} 题·${oc} 选项），可继续框选` : '填涂区已设置', 'ok');
}

function onOmrMouseUp() {
  if (!omrDrag) return;
  const d = omrDrag;
  omrDrag = null;
  if (d.tempEl) d.tempEl.remove();
  if (d.temp.w < 0.01 || d.temp.h < 0.01) { renderOmrOverlay(); return; }
  openOmrRegionPrompt(-1, Object.assign({}, d.temp)).then((picked) => {
    if (!picked) renderOmrOverlay();
  });
}

/** 从当前表单读取机读配置。 */
function readOmrForm() {
  const qc = $('#omrQCount'), oc = $('#omrOptCount'), ak = $('#omrAnswerKey');
  if (qc) state.omr.questionCount = Math.max(1, Math.min(100, Number(qc.value) || 15));
  if (oc) state.omr.optionCount = Math.max(2, Math.min(8, Number(oc.value) || 4));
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
  state.omr.rules = normalizeOmrRules(state.omr.rules, state.omr.questionCount, state.omr.scores);
  saveSettings();
}

function clamp01(v) { return Math.max(0, Math.min(1, Number(v) || 0)); }

/** 把一张原始分辨率画布按归一化区域裁剪成 dataURL，限制尺寸以控制接口体积。 */
function cropCanvasRegion(cv, g) {
  if (!cv || !cv.width || !cv.height || !g) return '';
  const gx = clamp01(g.x) * cv.width;
  const gy = clamp01(g.y) * cv.height;
  const gw = Math.max(1, clamp01(g.w) * cv.width);
  const gh = Math.max(1, clamp01(g.h) * cv.height);
  const MAX = 1400;
  const scale = Math.min(1, MAX / Math.max(gw, gh));
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(gw * scale));
  out.height = Math.max(1, Math.round(gh * scale));
  const ctx = out.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cv, gx, gy, gw, gh, 0, 0, out.width, out.height);
  return out.toDataURL('image/jpeg', 0.85);
}

/** 把原图按指定填涂区裁剪成 dataURL，交给视觉模型定位。 */
async function cropOmrGridDataUrl(region) {
  const grp = omrGroup();
  const g = region || (state.omr.regions && state.omr.regions[0]) || state.omr.grid;
  if (!grp || !g) return null;
  const f = grp.files?.[(g.page || 1)-1];
  if (!f) return null;
  const srcInfo = await cropSourceCanvas(f);
  if (!srcInfo || !srcInfo.canvas || srcInfo.degraded) return null;
  return cropCanvasRegion(srcInfo.canvas, g);
}

/** 调用视觉模型自动定位每个选项框，替代手动对齐网格。 */
async function autoLocateOmr() {
  const core = omrCore();
  if (!core) { toast('机读模块未加载，请刷新页面', 'err'); return; }
  readOmrForm();
  const regions = Array.isArray(state.omr.regions) ? state.omr.regions : [];
  const ranges = omrBlockRanges();
  if (!regions.length) { toast('请先在图片上框选填涂区', 'err'); return; }
  if (!omrGroup()) { toast('请先选择一份答题卡作为底稿', 'err'); return; }

  const btn = $('#btnOmrLocate');
  if (btn) btn.disabled = true;
  let done = 0, valid = 0, total = 0;
  const failures = [];
  try {
    for (let i = 0; i < regions.length; i++) {
      const range = ranges[i];
      if (!range) continue;
      const label = `第 ${i + 1}/${regions.length} 块（${range.start}-${range.start + range.count - 1} 题）`;
      omrSetNotice('正在定位' + label + '的选项框…', '');
      const dataUrl = await cropOmrGridDataUrl(regions[i]);
      if (!dataUrl) { failures.push(label + '：无法获取图片'); continue; }
      let data;
      try {
        data = await withBusy('正在定位' + label + '…', async () => {
          const res = await fetch('/api/omr-locate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              channel: routeModel('recognition'),
              imageDataUrl: dataUrl,
              questionCount: range.count,
              optionCount: range.optionCount,
              columns: range.columns,
              questionStart: range.start
            })
          });
          return await res.json();
        });
      } catch (e) {
        logUiError('填涂区自动定位失败', e);
        failures.push(label + '：暂时没能定位，请检查网络后重试');
        continue;
      }
      if (!data || !data.ok) {
        logUiError('填涂区自动定位未完成', data);
        failures.push(label + '：暂时没能定位，请检查底图后重试');
        continue;
      }
      regions[i].locatedBoxes = Array.isArray(data.boxes) ? data.boxes : null;
      const cov = data.coverage || {};
      valid += Number(cov.valid) || 0;
      total += Number(cov.total) || 0;
      done++;
    }
    state.omr.locatedBoxes = regions.length === 1 ? (regions[0].locatedBoxes || null) : null;
    saveSettings();
    renderOmrOverlay();
    const ratio = total ? Math.round((valid / total) * 100) : 0;
    const summary = '已定位 ' + done + '/' + regions.length + ' 块、' + valid + '/' + total + ' 个选项框（' + ratio + '%）。';
    if (failures.length) {
      omrSetNotice(summary + '失败：' + failures.join('；'), 'warn');
      toast('部分填涂区定位失败，请核对', 'warn');
    } else {
      omrSetNotice(summary + '蓝色框即实际采样位置，可逐块核对。', ratio >= 90 ? 'ok' : 'warn');
      toast(done ? '自动定位完成' : '未定位到选项框', done ? 'ok' : 'err');
    }
  } catch (e) {
    logUiError('自动定位', e);
    omrSetNotice('自动定位没有完成。请确认底图清晰、填涂区完整，再点「自动定位」重试；也可以手动框选填涂区。', 'err');
    toast('自动定位失败', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

/** 清除模型定位结果，回到手动网格模式。 */
function clearOmrLocate() {
  state.omr.locatedBoxes = null;
  (state.omr.regions || []).forEach((r) => { r.locatedBoxes = null; });
  saveSettings();
  renderOmrOverlay();
  omrSetNotice('已切换回手动网格对齐', '');
  toast('已清除自动定位', 'ok');
}

/**
 * 对一份答题卡的各页做自动对齐（四角黑方块 → 透视矫正 → ECC）。
 * 结果直接替换 file._srcInfo.canvas，后续采样沿用归一化区域坐标。
 * 任何失败都静默降级：保持原 canvas，并把降级原因记到 file._alignMeta。
 */
async function alignGroupForOmr(g) {
  for(const f of g?.files || []) {delete f._alignedCrop;delete f._alignMeta;}
  const api = window.AlignClient;
  if (!api || !state.align.enabled || !state.align.templateReady) return null;
  const files = (g && g.files ? g.files : []).slice();
  if (!files.length) return null;

  const canvases = [];
  const srcInfos = [];
  for (const f of files) {
    let info = null;
    try { info = await cropSourceCanvas(f); } catch (_) { /* 物化失败交给原流程报错 */ }
    if (!info || !info.canvas || info.degraded) {
      canvases.push(null);
      srcInfos.push(null);
      continue;
    }
    canvases.push(info.canvas);
    srcInfos.push(info);
  }

  const usable = canvases.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
  if (!usable.length) return null;

  try {
    const options = {
      minCorrelation: Number(state.align.minCorrelation) || 0.85,
      maxSide: Number(state.align.maxSide) || 1600,
      motion: state.align.motion === 'homography' ? 'homography' : 'affine'
    };
    const dataUrls = usable.map((i) => api.canvasToDataUrl(canvases[i], 0.92));
    const out = await api.align(dataUrls, options);
    let applied = 0, flagged = 0;
    const decodeJobs = [];

    usable.forEach((fileIdx, outIdx) => {
      const item = out.items[outIdx];
      const f = files[fileIdx];
      const info = srcInfos[fileIdx];
      if (!f || !info) return;
      if (item && item.status !== 'fallback' && item.image) {
        // 必须等 canvas 解码完成后才能采样，否则会读到旧图
        decodeJobs.push(api.dataUrlToCanvas(item.image).then((canvas) => {
          f._alignedCrop = { ...info, canvas, width:canvas.width, height:canvas.height };
          applied++;
        }).catch(() => { /* 解码失败保持原图 */ }));
      }
      const low = !!(item && (item.status === 'review' || (item.correlation && item.correlation < options.minCorrelation)));
      f._alignMeta = {
        status: item ? item.status : 'fallback',
        correlation: item ? Number(item.correlation) || 0 : 0,
        reason: item ? item.reason : '自动对齐暂时没有完成，将先用原图批改',
        needsReview: low
      };
      if (low) flagged++;
    });

    await Promise.all(decodeJobs);
    return { applied, flagged, ok: out.ok, error: out.error || '' };
  } catch (e) {
    logUiError('自动对齐失败', e);
    files.forEach((f) => { if (f) f._alignMeta = { status: 'fallback', correlation: 0, reason: '自动对齐暂时没有完成，将先用原图批改', needsReview: false }; });
    return null;
  }
}

/**
 * 手写答案表：整块交给模型识别一次，返回与填涂识别同形的 detections。
 * 认得出但可疑（改涂、形近）→ 答案照计，只加待核提示；认不出或越界 → 空答案按 0 分并写明原因。
 * 失败直接抛出，交给 runOmr 保留这张卡原有成绩，不会静默清零。
 */
async function detectHandTable(canvas, region, range) {
  const dataUrl = cropCanvasRegion(canvas, region);
  if (!dataUrl) throw new Error('无法获取答案表裁剪图');
  const data = await withBusy('正在识别手写答案表…', async () => {
    const res = await fetch('/api/omr-handwrite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: routeModel('recognition'),
        imageDataUrl: dataUrl,
        questionCount: range.count,
        questionStart: range.start,
        optionCount: range.optionCount,
        region: { x: region.x, y: region.y, w: region.w, h: region.h }
      })
    });
    return await res.json();
  });
  if (!data || !data.ok) {
    logUiError('手写答案表识别未完成', data);
    throw new Error((data && data.message) || '手写答案表识别失败');
  }
  const byQid = new Map();
  (data.answers || []).forEach((a) => {
    const id = Math.round(Number(a && a.qid));
    if (Number.isFinite(id) && id >= 1 && !byQid.has(id)) byQid.set(id, a);
  });
  const detections = [];
  const boxes = [];
  for (let i = 0; i < range.count; i++) {
    const a = byQid.get(range.start + i);
    const letter = a && a.letter ? String(a.letter) : '';
    const raw = a ? String(a.raw || '') : '';
    const flag = a ? String(a.flag || '') : '空缺';
    boxes.push(a && a.box ? a.box : null);
    detections.push({
      qid: String(i + 1),
      answer: letter,
      answers: letter ? [letter] : [],
      status: '',
      confidence: letter ? (flag ? 0.6 : 1) : 0,
      reason: letter ? '' : (flag === '越界'
        ? '手写内容「' + (raw || '？') + '」不在选项范围内，按 0 分计，请核对'
        : '这一格没认到内容（可能未作答，也可能框选偏了），按 0 分计，请核对'),
      handNote: letter && flag === '改涂'
        ? '这一格有多处笔迹，已按最后写的「' + letter + '」计'
        : (letter && flag === '形近' ? '手写更像「' + raw + '」，已按「' + letter + '」计，请核对' : ''),
      scores: [],
      solidities: []
    });
  }
  region.handBoxes = boxes.some(Boolean) ? boxes : null;
  return { detections, rects: [] };
}

/** 开始机读批改：逐卡采样填涂点 → 生成与现有阅卷链路兼容的结果。 */
async function runOmr() {
  const core = omrCore();
  if (!core) { toast('机读模块未加载，请刷新页面', 'err'); return; }
  readOmrForm();
  const groups = buildAllGroups();
  if (!groups.length) { toast('请先导入答题卡图片', 'err'); return; }
  const regions = Array.isArray(state.omr.regions) ? state.omr.regions : [];
  const ranges = omrBlockRanges();
  const handMode = state.omr.mode === 'hand';
  if (!regions.length || !ranges.length) { toast(handMode ? '请先在右侧图片上框住答案表（含印刷体题号那一行）' : '请先在右侧图片上框选填涂区', 'err'); return; }

  const btn = $('#btnOmrRun');
  if (btn) btn.disabled = true;
  const stepMsg = handMode ? '正在逐卡识别手写答案表…' : '正在逐卡采样填涂区…';
  omrSetNotice(stepMsg, '');
  // 只把结构分组作为计划，不能一开始物化整批 PDF 页。
  // 每组完成后立即释放未编辑 PDF 页的 JPEG、压缩图和高分辨率画布。
  const plannedGroups = buildAllGroups();

  const n = state.omr.questionCount;
  const parsed = core.parseAnswerKey(state.omr.answerKey, n);
  const keyAnswers = parsed.answers;
  const points = state.omr.scores;
  const rules = state.omr.rules;
  const optCount = state.omr.optionCount;
  const multiFlags = rules.map((r) => r.mode === 'partial' || r.mode === 'exact');
  let firstResult = null;
  let processed = 0, reviewSheets = 0, reviewItems = 0, retained = 0;

  try {
    for (let gi = 0; gi < groups.length; gi++) {
      const g = groups[gi];
      if(g.files[0]?.locked)continue;
      omrSetNotice(stepMsg + '（' + (gi + 1) + '/' + groups.length + '）', '');
      try {
        await materializeGradingGroups([g.id], false, null);
      } catch (e) { /* cropSourceCanvas 会生成每卡明确的原图不可用原因 */ }
      // 自动对齐：在采样之前把歪卡拉正；失败会静默降级为原图
      let alignInfo = null;
      try { alignInfo = await alignGroupForOmr(g); } catch (_) { /* 对齐异常不影响判分 */ }
      const detections = new Array(n);
      let failReason = '';
      try {
        for (let bi = 0; bi < regions.length; bi++) {
          const range = ranges[bi];
          if (!range) continue;
          const region = regions[bi];
          const f = g.files[(region.page||1)-1];
          if (!f) throw new Error('缺少机读区对应的第 '+region.page+' 页');
          const srcInfo = f._alignedCrop || await cropSourceCanvas(f);
          if (!srcInfo || !srcInfo.canvas || srcInfo.degraded) {
            throw new Error((srcInfo && srcInfo.reason) || '原图不可用');
          }
          const detected = state.omr.mode === 'hand'
            ? await detectHandTable(srcInfo.canvas, region, range)
            : await (window.WenyanVision?.detectOmr || core.detectFromCanvas)(srcInfo.canvas, range.count, range.optionCount, region, {
              layout: omrRegionLayout(range),
              locatedBoxes: region.locatedBoxes || null,
              multiFlags: multiFlags.slice(range.start - 1, range.start - 1 + range.count)
            });
          (detected.detections || []).forEach((d, qi) => { detections[range.start - 1 + qi] = d; });
        }
        for (let i = 0; i < n; i++) {
          if (!detections[i]) detections[i] = { answer: '', answers: [], confidence: 0, reason: handMode ? '该题答案表未框选' : '该题填涂区未框选', scores: [] };
        }
      } catch (e) {
        logUiError(handMode ? '手写答案表识别失败' : '机读卡原图读取失败', e);
        failReason = handMode
          ? '这一块手写答案没能识别出来（接口或图片问题），请检查模型接口后重试'
          : '这张答题卡的原图暂时读不出来，请重新导入后再试';
        for (let i = 0; i < n; i++) {
          detections[i] = { answer: '', answers: [], confidence: 0, reason: failReason, scores: [] };
        }
      }

      const prev = groupResult(g) || {};
      const identity = {
        studentId: prev.studentId || '',
        studentName: prev.studentName || '',
        grade: prev.grade || '',
        className: prev.className || '', ...window.WYRoster?.identity(g)
      };
      const result = core.buildOmrResult({
        sheetId: g.id,
        name: g.name,
        pageCount: g.files.length,
        keyAnswers,
        detections,
        points,
        rules,
        optionCount: optCount,
        identity,
        failReason,
        layout: state.omr.layout
      });
      // 对齐信息只标记、不拦分：附加到结果不影响 score/status。
      const alignMetas = g.files.map((x) => x && x._alignMeta).filter(Boolean);
      const reviewCards = alignMetas.filter((m) => m.needsReview).length;
      const failedCards = alignMetas.filter((m) => m.status === 'fallback').length;
      const alignedCards = alignMetas.filter((m) => m.status === 'ok' || m.status === 'review').length;
      result.alignment = {
        enabled: !!state.align.enabled,
        applied: alignedCards,
        review: reviewCards,
        failed: failedCards,
        avgCorrelation: alignMetas.length
          ? alignMetas.reduce((s, m) => s + (Number(m.correlation) || 0), 0) / alignMetas.length : 0,
        notes: reviewCards
          ? `⚠ ${reviewCards} 份卡对齐相关系数低于 ${state.align.minCorrelation}，建议人工看一眼（分数照常计入）`
          : (failedCards ? `⚠ ${failedCards} 份卡对齐失败，已用原图判分` : '')
      };
      if (result.alignment.notes) {
        result.logs.push(result.alignment.notes);
        omrSetNotice(result.alignment.notes, 'warn');
      }
      g.files.forEach(f=>{delete f._alignedCrop});
      const previousOmr=groupOmrResult(g);
      if(failReason && previousOmr && previousOmr.status!=='error'){
        retained++;
        g.files[0].omrFailure=failReason;
        releaseMaterializedPdfFiles(g.files);
        continue;
      }
      if(previousOmr)recordRevision(g,'更新机读成绩');
      g.files[0].omrFailure=failReason||'';
      processed++;
      const attention = result.results.filter(r => r.needsAttention).length;
      if (attention) { reviewSheets++; reviewItems += attention; }
      if (!firstResult) firstResult = result;
      // 客观题结果独立存放，绝不覆盖已有的主观题（AI 阅卷）结果。
      g.files.forEach((x) => {
        x.omrResult = result;
        if(!x.result) x.status = 'done';
        x.logs = (x.logs || []).concat(result.logs.slice());
      });
      releaseMaterializedPdfFiles(g.files);
      await new Promise((r) => setTimeout(r, 0));
    }

    if (!state.activeFileId && groups.length) state.activeFileId = groups[0].id;
    state.omr.preview = (firstResult && firstResult.results || []).map((r) => ({
      qid: r.qid, answer: r.studentAnswer,
      answers: String(r.studentAnswer || '').split(''),
      standard: r.standard, score: r.score, status: r.status, reason: r.reason,
      attention: !!r.needsAttention
    }));
    saveSettings();
    renderSheetList();
    renderPreview();
    renderOcr();
    renderScores();
    renderStats();
    renderOmr();

    const doneWord = handMode ? '手写答案批改完成' : '机读批改完成';
    let msg = `${doneWord}：已处理 ${processed} 份答题卡，每份 ${n} 题。`;
    if (reviewItems) msg += ` ${reviewSheets} 份卷共 ${reviewItems} 题需核对，请检查原图后确认成绩。`;
    if (retained) msg += ` ${retained} 份读取失败，已保留原成绩。`;
    const skipped = groups.length - processed - retained;
    if (skipped) msg += ` 已跳过 ${skipped} 份锁定答卷。`;
    if (parsed.missing.length) msg += ` 第 ${parsed.missing.join('、')} 题未填答案键，按 0 分计。`;
    omrSetNotice(msg, parsed.missing.length || reviewItems || retained ? 'warn' : 'ok');
    toast(doneWord, 'ok');
  } catch (e) {
    logUiError(handMode ? '手写答案批改' : '机读批改', e);
    omrSetNotice(handMode
      ? '手写答案没有识别完成。请确认框住的是答案表（含印刷体题号那一行）、模型接口支持图片，再点「开始识别并批改」重试；其他题目的成绩不受影响。'
      : '机读批改没有完成。请检查填涂区和标准答案，再点「开始机读批改」重试；其他题目的成绩不受影响。');
    toast(handMode ? '手写答案识别失败' : '机读批改失败', 'err');
  } finally {
    if (btn) btn.disabled = handMode && !omrHandReady();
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
  const groups = buildAllGroups();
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
  g.files[0].fromTemplate=false;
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
  const groups = buildAllGroups();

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
    pageBox.hidden = !(g && g.files.length > 1);
  }
  const albl = $('#annoPageLabel');
  if (albl) {
    const g2 = annoGroup();
    const n2 = g2 && g2.files ? g2.files.length : 0;
    albl.hidden = n2 < 2;
    if (n2 >= 2) albl.textContent = '底稿第 ' + Math.min(state.annotate.page || 1, n2) + ' / ' + n2 + ' 页';
  }

  renderAnnoStage();
  renderAnnoIdentityStatus();
  renderAnnoQList();
  renderAnnoRegionList();
  renderAnnoTemplates();
  const bindHint = $('#annoBindHint');
  if (bindHint) {
    /* 1.7.1：常态「本任务已绑定模板 X」不再常驻显示——它常年占着一行，
       而绑定的是哪个模板，模板列表的高亮行与顶部下拉已经同时说明了。
       只保留一种情况：用户把下拉换成了别的模板，此时本任务其实没变，
       这个「以为改了其实没改」的提醒别处看不到，所以只有不一致时才弹。 */
    const bound = currentTemplateBinding();
    const active = state.templates.find((t) => t.id === state.annotate.templateId);
    const switched = !!(bound && active && active.name !== bound.name);
    if (switched) {
      bindHint.hidden = false;
      bindHint.textContent = '本任务仍绑定模板「' + bound.name + '」（' + bound.regions.length + ' 块区域）；'
        + '当前选中的是「' + active.name + '」，未点「套用到全部卡」不会改变本任务。';
    } else {
      bindHint.hidden = true;
      bindHint.textContent = '';
    }
  }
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
    if (materializeIfNeeded(f, () => { renderAnnoStage(); renderIntakeGallery(); })) {
      if (empty) { empty.hidden = false; empty.textContent = '正在加载该页…'; }
      return;
    }
    if (empty) {
      empty.hidden = false;
      empty.textContent = isLitePackage() ? (LITE_NO_IMAGE_TIP + '，标注界面无法显示底图；成绩与导出不受影响')
        : (f ? previewUnavailableText(f) : '请先在上方选择一份答题卡作为底稿');
    }
    return;
  }
  if (empty) empty.hidden = true;
  wrap.hidden = false;
  img.src = f.dataUrl;

  // 让图片完整落在舞台里（等比缩放）再叠加标注区独立缩放；
  // wrapper 尺寸 = 图片显示尺寸，overlay/采样层铺满 wrapper，
  // 因此标注坐标、鼠标坐标、裁剪坐标三者统一为「相对图片」，缩放不会错位。
  const availW = Math.max(240, (stage.clientWidth || 720) - 24);
  const availH = Math.max(240, (stage.clientHeight || 520) - 24);
  const nw = f.width || 1000;
  const nh = f.height || 1400;
  const fit = Math.min(1, availW / nw, availH / nh);
  const zoom = stageZoom('anno');
  const dispW = Math.max(1, Math.round(nw * fit * zoom));
  const dispH = Math.max(1, Math.round(nh * fit * zoom));
  wrap.style.width = dispW + 'px';
  wrap.style.height = dispH + 'px';
  img.style.width = '100%';
  img.style.height = '100%';
  const zl = $('#annoZoomLabel');
  if (zl) zl.textContent = Math.round(zoom * 100) + '%';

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
      // 状态优先于 select 的旧值：模板列表行点击/程序切换后不能被旧下拉值回退。
      if (state.templates.some((t) => t.id === state.annotate.templateId)) sel.value = state.annotate.templateId;
      else if (state.templates.some((t) => t.id === cur)) sel.value = cur;
      else sel.value = state.templates[0].id;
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
  showNextHint('tplSaved');
}

/** 把模板套用到指定答题卡（可多份）。opts.bindTask 会把模板快照锁到当前任务。 */
function annoApplyTemplate(targetGroups, opts) {
  const core = annoCore();
  const tpl = state.templates.find((t) => t.id === state.annotate.templateId);
  if (!tpl) { toast('请先选择一个模板', 'err'); return; }
  if (!targetGroups || !targetGroups.length) { toast('没有可套用的答题卡', 'err'); return; }
  let skipped = 0;
  targetGroups.forEach((g) => {
    if (!g) return;
    const pageCount = Math.max(1, g.files ? g.files.length : 1);
    const usable = core.templateRegionsForPages(tpl, pageCount);
    skipped += Math.max(0, core.regionsFromTemplate(tpl).length - usable.length);
    const byPage = {};
    usable.forEach((r) => {
      const p = r.page || 1;
      if (!byPage[p]) byPage[p] = [];
      byPage[p].push(r);
    });
    state.annotate.byGroup[annoKeyOf(g)] = byPage;
    g.files[0].fromTemplate = true;
  });
  // 套用到全部时锁定模板版本：即使之后切换当前模板，这批卡的裁图口径也不漂移。
  const binding = opts && opts.bindTask ? bindTaskTemplate(tpl) : null;
  if (!binding) saveAnnotations();
  renderAnnotate();
  const lazyCount = targetGroups.filter((g) => (g.files || []).some(
    (f) => !f.dataUrl && !f.sourceFile && !!f._pdfRef
  )).length;
  toast('已覆盖 ' + targetGroups.length + ' 份答题卡' +
    (lazyCount ? '（含 ' + lazyCount + ' 份未加载 PDF 页，无需打开图片）' : '') +
    (binding ? '，已绑定模板「' + binding.name + '」' : '') +
    (skipped ? '；自动忽略 ' + skipped + ' 块超出页数的模板区域' : ''), 'ok');
  if (binding) showNextHint('tplBound');
}

function annoExportTemplate() {
  const tpl = state.templates.find((t) => t.id === state.annotate.templateId);
  if (!tpl) { toast('请先选择一个模板', 'err'); return; }
  download(tpl.name + '.json', JSON.stringify(tpl, null, 2), 'application/json');
}

function annoImportTemplate(file) {
  const reader = new FileReader();
  reader.onload = async () => {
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
      if (obj.singleChoice) {
        const config = omrCore().singleChoiceTemplate(obj.singleChoice);
        if (!config) throw new Error('单选题模板无效');
        const apply = await confirmCard({
          title:'同时导入单选题设置？',
          lines:[config.questionCount+' 题，每题 '+config.scores[0]+' 分，'+config.regions.length+' 个填涂区。',
            '将替换当前机读区域、标准答案和计分规则。已批成绩保持原样，重新机读前请核对预览。'],
          okLabel:'导入机读设置', cancelLabel:'只导入答题区'
        });
        if (apply) {
          Object.assign(state.omr,config,{regions:normalizeOmrRegions(config.regions),
            rules:normalizeOmrRules([],config.questionCount,config.scores),preview:[],grid:null,locatedBoxes:null});
          renderOmr();
          saveSettings();
        }
      }
      state.templates = state.templates.filter((t) => t.id !== tpl.id);
      state.templates.push(tpl);
      state.annotate.templateId = tpl.id;
      saveTemplates();
      renderAnnotate();
      toast('已导入模板「' + tpl.name + '」', 'ok');
    } catch (e) {
      logUiError('模板文件读取失败', e);
      toast('这个模板文件没能读出来。请确认它是从文砚判导出的 JSON 文件，再重新选择。', 'err');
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
  return state.files.filter((f) => f && (f.dataUrl||f.result||f.omrResult) && !f.sourceFile && !f._srcInfo && !f._pdfRef);
}

/**
 * 在顶部栏、开始阅卷面板、答卷导入文件夹视图、评阅情况列表、标注页五处同步提示原图缺失。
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
    ['#sourceNoticeGallery', msg],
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
  if (actionHint) actionHint.textContent = n ? '（按文件指纹找回，不会覆盖原成绩）' : '';

  // 顶部 chip 可点击：切到答题卡列表并高亮
  const chip = $('#sourceChip');
  if (chip && !chip._bound) {
    chip._bound = true;
    chip.style.cursor = 'pointer';
    chip.addEventListener('click', () => {
      switchModule('intake');
      applyPane('intake', 'gallery');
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
  // PDF 占位页：先懒物化出高分辨率 JPEG 再裁图
  if (!file.sourceFile && file._pdfRef) {
    try { await ensureMaterialized(file); }
    catch (e) { return { canvas: null, degraded: true, width: file.width || 0, height: file.height || 0, reason: 'PDF 页渲染失败：' + (e && e.message ? e.message : String(e)) }; }
  }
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
  // 只有教师明确绑定的任务模板才能用于没有独立标注的新页。
  if(Object.hasOwn(state.annotate.byGroup,annoKeyOf(group)))return [];
  const tpl = currentTemplateBinding();
  if (!tpl) return [];
  const pageCount = Math.max(1, group.files ? group.files.length : 1);
  return core.templateRegionsForPages(tpl, pageCount).map((r) => ({
    id: r.id, qid: r.qid, page: r.page, x: r.x, y: r.y, w: r.w, h: r.h, note: '', part: r.part
  }));
}

/** 把一份答题卡的标注区域裁成图片（身份区单独裁，不做答案区域）。 */
/** 2.9.x B：低置信度重读用的增强裁图 —— 墨迹裁边 → 放大 → 灰阶自动对比度 → 轻锐化。失败返回 ''。 */
async function enhanceRegionForReread(dataUrl) {
  if (!dataUrl || typeof document === 'undefined') return '';
  try {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im); im.onerror = () => reject(new Error('图片解码失败'));
      im.src = dataUrl;
    });
    const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    if (!W || !H) return '';
    const c0 = document.createElement('canvas'); c0.width = W; c0.height = H;
    const g0 = c0.getContext('2d', { willReadFrequently: true });
    if (!g0) return '';
    g0.drawImage(img, 0, 0);
    let src;
    try { src = g0.getImageData(0, 0, W, H); } catch (e) { return ''; }
    const d = src.data;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const v = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
      if (v < 150) {
        const x = p % W, y = (p / W) | 0;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    if (maxX < 0) return '';
    const bw = maxX - minX + 1, bh = maxY - minY + 1;
    const px = Math.max(2, Math.round(bw * 0.06)), py = Math.max(2, Math.round(bh * 0.06));
    const sx = Math.max(0, minX - px), sy = Math.max(0, minY - py);
    const sw = Math.min(W, maxX + px + 1) - sx, sh = Math.min(H, maxY + py + 1) - sy;
    const long = Math.max(sw, sh);
    const scale = Math.min(2.4, Math.max(1, 1500 / long));
    const ow = Math.max(1, Math.round(sw * scale)), oh = Math.max(1, Math.round(sh * scale));
    const c1 = document.createElement('canvas'); c1.width = ow; c1.height = oh;
    const g1 = c1.getContext('2d', { willReadFrequently: true });
    if (!g1) return '';
    g1.imageSmoothingEnabled = true; g1.imageSmoothingQuality = 'high';
    g1.drawImage(c0, sx, sy, sw, sh, 0, 0, ow, oh);
    const out = g1.getImageData(0, 0, ow, oh);
    const o = out.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < o.length; i += 4) hist[((o[i] * 299 + o[i + 1] * 587 + o[i + 2] * 114) / 1000) | 0]++;
    const total = ow * oh;
    let acc = 0, lo = 0, hi = 255;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.02) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.02) { hi = v; break; } }
    if (hi - lo < 16) { lo = 0; hi = 255; }
    const k = 255 / Math.max(1, hi - lo);
    for (let i = 0; i < o.length; i += 4) {
      let v = (o[i] * 299 + o[i + 1] * 587 + o[i + 2] * 114) / 1000;
      v = Math.max(0, Math.min(255, (v - lo) * k));
      o[i] = o[i + 1] = o[i + 2] = v; o[i + 3] = 255;
    }
    // 轻锐化：3×3 十字均值的 unsharp，内边距 1px 不处理
    const gray = new Uint8ClampedArray(ow * oh);
    for (let p = 0, i = 0; p < gray.length; p++, i += 4) gray[p] = o[i];
    for (let y = 1; y < oh - 1; y++) {
      for (let x = 1; x < ow - 1; x++) {
        const p = y * ow + x;
        const avg = (gray[p - 1] + gray[p + 1] + gray[p - ow] + gray[p + ow]) / 4;
        let v = gray[p] + 0.7 * (gray[p] - avg);
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        o[p * 4] = o[p * 4 + 1] = o[p * 4 + 2] = v;
      }
    }
    g1.putImageData(out, 0, 0);
    return c1.toDataURL('image/jpeg', 0.92);
  } catch (e) { return ''; }
}

async function cropGroupRegions(group) {
  const core = annoCore();
  const all = regionsForGroup(group);
  if (!all.length) return { crops: [], identity: '', count: 0, degraded: [] };

  const align=state.image.alignTemplate && state.align.enabled && state.align.templateReady &&
    (group.files[0]?.fromTemplate || !annoAllRegionsOf(group).length);
  if (align) await alignGroupForOmr(group);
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
    // 少页卡绝不能把第 2 页区域裁到第 1 页图上：宁可标记退化，也不做错误归位。
    if (page > (group.files ? group.files.length : 0)) {
      degraded.push({ name: group.name || '答题卡', reason: '标注了第 ' + page + ' 页区域，但该文件只有 ' + (group.files ? group.files.length : 0) + ' 页' });
      continue;
    }
    const file = group.files[page - 1];
    if (!file) continue;
    const srcInfo = (align && file._alignedCrop) || await cropSourceCanvas(file);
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
    const neighbors = [...(byPage.get(page) || [])];
    if (identityPage === page && identityRegion) neighbors.push(identityRegion);
    for (const r of byPage.get(page) || []) {
      const scan = await window.WenyanVision?.inspect(srcInfo.canvas, r, {
        adaptive: !!state.image.adaptiveEdges, neighbors
      });
      const out = core.cropFromCanvas(srcInfo.canvas, scan?.region || r,
        { maxDim, quality: Math.max(quality, 0.9), pad: scan ? 0 : 8 });
      // 2.8.x 空白短路：把 vision 的判空标记随裁图带进 payload，服务端不再为空白区发模型
      if (out && out.dataUrl) crops.push({ region: r, dataUrl: out.dataUrl, blank: scan?.blank === true, warnings: [...(scan?.warnings || []), ...(align && (!file._alignedCrop || file._alignMeta?.needsReview) ? ['模板对齐需核对'] : [])] });
    }
  }
  return { crops, identity: identity, count: regions.length, degraded: degraded };
}

/* ------------------------- 答题卡分组（跨页） ------------------------- */

/**
 * 把导入的图片按「续页」标记合并成一份份答题卡。
 * 规则：一张图片默认独立成卷；若某张被标记为「续页」，它会并入上一张，
 * 同一份答题卡的多个页面会一起送去做识别，跨页的同一道题按一道题处理。
 */
function buildGroups(includePlaceholders) {
  const groups = [];
  let cur = null;
  state.files.forEach((f) => {
    // 按元数据分组：有原图（sourceFile）、有预览（dataUrl）或未加载 PDF 页都算一份，
    // 浏览/成绩视图据此显示所有文件；真正提交时再由 materializeGradingGroups 补建像素。
    // 精简包导入后没有原图/预览，但有逐题成绩：这些页仍须进入分组，
    // 否则评分结果页与学情统计会空（1.2.3）。
    const usable = f.sourceFile || f.dataUrl || f.result || f.omrResult
      || (includePlaceholders && f._pdfRef);
    if (!usable) return;
    if (!cur || !f.continuation) {
      cur = { id: f.id, name: f.name, files: [], pages: [] };
      groups.push(cur);
    }
    cur.files.push(f);
    cur.pages.push(f.dataUrl || '');
  });
  return groups;
}

/** 全体逻辑卡：包括只登记了 PDF 引用、尚未加载像素的页。 */
function buildAllGroups() {
  return buildGroups(true);
}

/** 已加载卡：只有已经持有原图或预览像素的页，供实际绘图使用。 */
function buildLoadedGroups() {
  return buildGroups();
}

/** 已完成阅卷的答题卡（按份计，不按图片计）。 */
function doneGroups() {
  return buildAllGroups().filter((g) => g.files.some((f) =>
    (f.status === 'done' && f.result) || f.omrResult));
}

/**
 * 判分失败、整卷没有结果的卡（v1.7.7 审计 A3）。
 * doneGroups 不收它们，于是它们既不进均分分母、也不进任何导出，老师看不到是谁没判上，
 * 「失败计数」还恒为 0。统计与导出都该把它们显式列出来。
 * 按 g.id 比对：buildGroups 每次重建组对象，引用比较会把已判完的卷也算成失败。
 */
function failedGroups() {
  const doneIds = new Set(doneGroups().map((g) => g.id));
  return buildAllGroups().filter((g) => !doneIds.has(g.id)
    && g.files.some((f) => f.status === 'error'));
}

/** 零分来路的短标签：导出表里区分「没识别到 / 没作答 / 分值读不出」，无异常返回空串。 */
function zeroReasonTag(r) {
  if (r.edited) return '';
  if (r.gradeMissing) return '未判分';
  if (r.scoreIssues?.length) return '分值待核';
  if (r.zeroReason === 'missing') return '未识别';
  if (r.zeroReason === 'blank') return '未作答';
  if (r.zeroReason === 'unparsed') return '分值待核';
  return '';
}

/** 一份卷的「需留意」单元格，如「3未作答、5未识别」；人工校正过的题不再重复标。 */
function attentionCellOf(results) {
  const parts = [];
  (results || []).forEach((r) => {
    const tag = r.pending ? '待人工给分'
      : (r.ungraded ? '未判'
        : (zeroReasonTag(r) || (r.needsAttention
          ? (r.visual === 'mixed' ? '图文题待复核' : r.visual ? '图形题待复核' : '')
          : '')));
    if (tag) parts.push(String(r.qid) + tag);
  });
  return parts.join('、');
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
  const res = groupResult(group);
  const subj = mergedResults(res, group)
    .filter((r) => !isManualQid(r.qid))
    .map((r) => Object.assign({}, r, { _category: r.category === 'objective' ? 'objective' : 'subjective' }));
  const obj = mergedResults(groupOmrResult(group), group).map((r) =>
    Object.assign({}, r, { _category: 'objective' }));
  // 整份卷没跑过 AI 判分（只有机读卡）时 AI 题不补行：那是「未判分」，另有专门口径。
  // 但人工题照补（2.5.x 修复）：人工判分不依赖模型结果——老师机读完就能直接批
  // 「人工判分」题，分数也要能进统计与导出；此前这里整段跳过导致人工阅卷面板
  // 对着有标注裁图的题报「这份答卷里没有这道题」。
  if (!res) {
    const manualRows = synthesizedRows(group, res).filter((r) => r.manual);
    const subj2 = subj.slice();
    manualRows.forEach((row) => {
      const idx = questionIndexOfQid(row.qid);
      let pos = 0;
      subj2.forEach((r, i) => {
        const ci = questionIndexOfQid(r.qid);
        if (ci >= 0 && ci < idx) pos = i + 1;
      });
      subj2.splice(pos, 0, row);
    });
    return obj.concat(subj2);
  }
  // 人工判 / 未判的题按题目配置补行，并插回题目顺序里（AI 行之间的相对顺序不动）。
  synthesizedRows(group, res).forEach((row) => {
    const idx = questionIndexOfQid(row.qid);
    let pos = 0;
    subj.forEach((r, i) => {
      const ci = questionIndexOfQid(r.qid);
      if (ci >= 0 && ci < idx) pos = i + 1;
    });
    subj.splice(pos, 0, row);
  });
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
  const groups = buildAllGroups();
  for (const g of groups) {
    const idx = g.files.indexOf(file);
    if (idx >= 0) return { index: idx + 1, total: g.files.length, group: g };
  }
  return { index: 1, total: 1, group: null };
}

/* ========================= 学生名册库（2.3.0） =========================
 * 库存本机独立键（ROSTER_LIB_KEY），跨考试共用；「确认保存」写入的学号关联
 * （rosterIdentity）仍是任务私有、随任务归档。state.roster 永远指向生效名册的
 * students 数组——reports / absent / 快照等既有消费者零改动。
 */
function rosterActiveEntry() {
  return (state.rosterLib || []).find((e) => e.id === state.rosterActiveId) || null;
}

function saveRosterLib() {
  try {
    const json = JSON.stringify({ list: state.rosterLib, activeId: state.rosterActiveId });
    if (json.length > ROSTER_LIB_MAX_CHARS) {
      toast('名册库接近本机上限，请先删除旧名册或只保留学号/姓名/班级列', 'err', 8000);
      return false;
    }
    localStorage.setItem(ROSTER_LIB_KEY, json);
    return true;
  } catch (e) { storageWarn(); return false; }
}

function syncRosterActive() {
  const e = rosterActiveEntry();
  state.roster = e ? e.students : [];
  syncRosterBadges();
}

function rosterSetActive(id) {
  state.rosterActiveId = id || '';
  syncRosterActive();
  saveRosterLib();
}

function rosterAddEntry(students, fileName) {
  const name = String(fileName || '').replace(/\.(csv|xlsx)$/i, '').trim().slice(0, 40) || ('名册 ' + (state.rosterLib.length + 1));
  const entry = {
    id: 'rs-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name, fileName: String(fileName || '').slice(0, 120),
    count: students.length, createdAt: Date.now(), students
  };
  state.rosterLib.push(entry);
  state.rosterActiveId = entry.id;
  if (!saveRosterLib()) { state.rosterLib.pop(); state.rosterActiveId = state.rosterLib.length ? state.rosterLib[0].id : ''; syncRosterActive(); return null; }
  syncRosterActive();
  return entry;
}

function rosterRemoveEntry(id) {
  const i = (state.rosterLib || []).findIndex((e) => e.id === id);
  if (i < 0) return false;
  state.rosterLib.splice(i, 1);
  if (state.rosterActiveId === id) state.rosterActiveId = state.rosterLib.length ? state.rosterLib[0].id : '';
  saveRosterLib();
  syncRosterActive();
  return true;
}

function rosterRenameEntry(id, name) {
  const e = (state.rosterLib || []).find((x) => x.id === id);
  if (!e) return false;
  e.name = (String(name || '').trim().slice(0, 40)) || e.name;
  saveRosterLib();
  syncRosterActive();
  return true;
}

/** 从独立键装载名册库；脏数据整条丢弃，activeId 失效自动落回首条。 */
function loadRosterLib() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(ROSTER_LIB_KEY) || 'null'); } catch (e) { raw = null; }
  if (raw && Array.isArray(raw.list)) {
    state.rosterLib = raw.list.filter((e) => e && Array.isArray(e.students) && e.students.length
      && e.students.every((p) => p && String(p.studentId || '').trim() && String(p.studentName || '').trim()))
      .slice(0, 50).map((e, i) => ({
        id: String(e.id || ('rs-' + (e.createdAt || i))),
        name: String(e.name || '名册').slice(0, 40),
        fileName: String(e.fileName || '').slice(0, 120),
        count: e.students.length,
        createdAt: Number(e.createdAt) || 0,
        students: e.students.map((p) => ({
          studentId: String(p.studentId).trim(),
          studentName: String(p.studentName).trim(),
          className: String(p.className || '').trim()
        }))
      }));
    state.rosterActiveId = String(raw.activeId || '');
    if (!state.rosterLib.some((e) => e.id === state.rosterActiveId)) {
      state.rosterActiveId = state.rosterLib.length ? state.rosterLib[0].id : '';
    }
  }
  syncRosterActive();
}

/** 旧任务快照名册 → 迁入库（按学号集合去重；库内已有同一批人就不再复制）。 */
function rosterAdoptTaskCopy(students, label) {
  if (!Array.isArray(students) || !students.length) return;
  const clean = students.map((p) => ({
    studentId: String((p && p.studentId) || '').trim(),
    studentName: String((p && p.studentName) || '').trim(),
    className: String((p && p.className) || '').trim()
  })).filter((p) => p.studentId && p.studentName);
  if (!clean.length) return;
  const sig = clean.map((p) => p.studentId).sort().join('|');
  if ((state.rosterLib || []).some((e) => e.students.map((p) => p.studentId).sort().join('|') === sig)) return;
  const entry = {
    id: 'rs-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: String(label || '任务名册').slice(0, 40), fileName: '',
    count: clean.length, createdAt: Date.now(), students: clean
  };
  state.rosterLib.push(entry);
  state.rosterActiveId = entry.id;
  saveRosterLib();
  syncRosterActive();
}

/** 入口痕迹：工具条按钮显示当前名册名（未选时保持原文案）。 */
function syncRosterBadges() {
  const e = rosterActiveEntry();
  const btn = document.getElementById('btnRosterOpen');
  if (!btn) return;
  btn.textContent = e ? ('学生名册 · ' + e.name) : '学生名册';
  btn.setAttribute('aria-label', e ? ('学生名册，当前使用 ' + e.name + '，' + e.count + ' 人') : '学生名册');
}

/* ------------------------- 任务归档界面 ------------------------- */

function renderArchiveStatus() {
  const rootLabel = $('#archiveRootLabel');
  const hint = $('#archiveHint');
  const openBtn = $('#btnOpenArchiveFolder');
  const chooseBtn = $('#btnChooseArchiveRoot');
  const nameInput = $('#examNameInput');
  const api = archiveApi();
  if (!api) {
    if (rootLabel) rootLabel.textContent = '浏览器模式';
    setInfoTip(hint, '任务归档仅桌面版可用；浏览器中仍可正常阅卷，关闭前请自行导出结果。');
    if (openBtn) openBtn.disabled = true;
    if (chooseBtn) chooseBtn.disabled = true;
    return;
  }
  if (rootLabel) rootLabel.textContent = state.archive.root || '尚未设置';
  setInfoTip(hint, state.archive.root
    ? '每次导入会创建一个独立任务，原图与成绩快照保存在工作目录；关闭程序后可从下方考试卡片继续。'
    : '先选择工作目录，之后每次导入都会自动建立任务归档。');
  if (openBtn) openBtn.disabled = !state.archive.root;
  if (chooseBtn) chooseBtn.disabled = false;
  if (nameInput && document.activeElement !== nameInput) nameInput.value = state.archive.lastExamName || '';
}

let taskGroupActionName = '';
let taskMoveId = '';
let importExamResolver = null;
let pdfImportResolver = null;
const IMPORT_EXAM_NEW = '__new_exam__';

function sameTaskGroup(name, t) {
  const raw = String(name || '').trim();
  const manifestName = String((t && t.examName) || '');
  return manifestName === raw || manifestName.replace(/[\\/:*?"<>|\s]+/g, '_') === raw.replace(/[\\/:*?"<>|\s]+/g, '_');
}

function tasksOfGroup(name) {
  return (Array.isArray(state.archive.tasks) ? state.archive.tasks : []).filter((t) => sameTaskGroup(name, t));
}

// 归档摘要里的 fileCount 是页数；sheetCount 才是按续页合并后的实际答题卡份数。
// 旧任务没有 sheetCount 时回退到 fileCount，保证升级前的数据也能正常显示。
function taskSheetCount(t) {
  return Number(t && t.sheetCount) || Number(t && t.fileCount) || 0;
}

/* ------------------------- 任务包导出 / 导入（1.2.3） ------------------------- */

/** 当前任务是否为精简包（无原图）。只用于三处提示，不影响成绩/统计/导出。 */
function isLitePackage() {
  return !!(state.currentTask && state.currentTask.packageKind === 'lite');
}
const LITE_NO_IMAGE_TIP = '本包不含原图，需导入完整包';
/** 在容器顶部插一条精简包缺原图提示（幂等）。 */
function ensureLiteTip(container) {
  if (!isLitePackage() || !container) return;
  if (container.querySelector('.lite-no-image-tip')) return;
  const tip = el('div', 'notice lite-no-image-tip', LITE_NO_IMAGE_TIP);
  container.insertBefore(tip, container.firstChild);
}

/** 打包导出：由任务行按钮触发，弹两档选择（含完整包体积估算）。 */
let taskPackageTargetId = '';
function openTaskPackageExport(taskId, examName) {
  const api = archiveApi();
  if (!api) { toast('浏览器模式不支持任务包', 'err'); return; }
  taskPackageTargetId = String(taskId || '');
  const meta = $('#taskPackageExportMeta');
  if (meta) meta.textContent = '考试：' + (examName || '未命名考试') + '。导出后把 zip 发给同事，对方在自己电脑的文砚判里点「导入任务包」即可复现。';
  const notice = $('#taskPackageExportNotice');
  if (notice) notice.hidden = true;
  const modal = $('#taskPackageExportModal');
  if (modal) modal.hidden = false;
  // 估算完整包体积（只读，不打包）
  if (api.estimatePackage) {
    api.estimatePackage({ taskId: taskPackageTargetId, kind: 'full' }).then((out) => {
      const box = $('#taskPackageSize');
      if (box) box.textContent = out && out.ok
        ? (out.bytes >= 1024 * 1024 ? (out.bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.round(out.bytes / 1024) + ' KB')
        : '未知';
    }).catch(() => { const box = $('#taskPackageSize'); if (box) box.textContent = '未知'; });
  }
}

function closeTaskPackageExport() {
  const modal = $('#taskPackageExportModal');
  if (modal) modal.hidden = true;
  taskPackageTargetId = '';
}

async function runTaskPackageExport() {
  const api = archiveApi();
  if (!api || !taskPackageTargetId) return;
  const picked = document.querySelector('input[name="pkgKind"]:checked');
  const kind = picked && picked.value === 'full' ? 'full' : 'lite';
  const notice = $('#taskPackageExportNotice');
  if (notice && kind === 'full' && $('#taskPackageSize') && $('#taskPackageSize').textContent === '未知') {
    notice.hidden = false;
    notice.textContent = '无法估算完整包体积，仍可继续导出。';
    notice.className = 'notice';
  }
  try {
    const out = await withBusy('正在打包任务…', async () => {
      const t = (state.archive.tasks || []).find((x) => x && x.id === taskPackageTargetId);
      return api.exportPackage({ taskId: taskPackageTargetId, kind, examName: t && t.examName });
    });
    if (!out || !out.ok) {
      if (out && out.canceled) return;
      throw new Error((out && out.message) || '导出失败');
    }
    closeTaskPackageExport();
    toast('任务包已导出：' + (out.path || '') + '（' + Math.round(out.bytes / 1024) + ' KB）', 'ok', 5000);
  } catch (e) {
    logUiError('任务包打包', e);
    if (notice) { notice.hidden = false; notice.className = 'notice err'; notice.textContent = '任务包打包失败。请先关闭正在占用导出文件的 Excel，确认保存位置可写后重试。'; }
  }
}

/** 导入任务包第一步：只读检查包，拿 taskId / 版本 / 类型。 */
let pendingPackageToken = '';
async function inspectTaskPackage() {
  const api = archiveApi();
  if (!api) return;
  try {
    const info = await withBusy('正在检查任务包…', async () => api.inspectPackage());
    if (!info || !info.ok) {
      if (info && info.canceled) return;
      if (info && info.reason === 'PACKAGE_NEWER') {
        window.alert('该包由更新版本的程序创建（包版本 ' + info.version + '，当前 ' + info.current + '），请升级后再导入。');
        return;
      }
      throw new Error((info && info.message) || '任务包校验失败');
    }
    pendingPackageToken = info.token;
    const exists = (state.archive.tasks || []).some((t) => t && String(t.id) === String(info.taskId));
    if (exists) {
      const text = $('#taskPackageConflictText');
      if (text) text.textContent = '任务包「' + (info.examName || info.taskId) + '」与现有任务的编号相同（' + info.taskId + '）。请选择处理方式：';
      const modal = $('#taskPackageConflictModal');
      if (modal) modal.hidden = false;
      return;
    }
    await finishTaskPackageImport('new');
  } catch (e) {
    logUiError('任务包导入', e);
    toast('任务包导入失败。请确认这是文砚判导出的 ZIP 文件，且文件完整、未损坏；也可以重新导出一份任务包。', 'err', 8000);
  }
}

/** 导入任务包第二步：按用户选择写入（默认另存）。 */
async function finishTaskPackageImport(conflict) {
  const api = archiveApi();
  if (!api || !pendingPackageToken) return;
  try {
    const out = await withBusy('正在导入任务包…', async () => api.importPackage({ token: pendingPackageToken, conflict }));
    pendingPackageToken = '';
    const modal = $('#taskPackageConflictModal');
    if (modal) modal.hidden = true;
    if (!out || !out.ok) throw new Error((out && out.message) || '导入失败');
    await refreshArchiveTasks();
    renderTaskGroups();
    renderArchiveStatus();
    toast('任务包已导入：' + (out.examName || '') + (out.kind === 'lite' ? '（精简包，无原图）' : ''), 'ok', 5000);
  } catch (e) {
    logUiError('任务包导入', e);
    toast('任务包导入失败。请确认这是文砚判导出的 ZIP 文件，且文件完整、未损坏；也可以重新导出一份任务包。', 'err', 8000);
  }
}

function buildTaskRow(t) {
  const active = state.currentTask && state.currentTask.id === t.id;
  const row = el('div', 'task-row' + (active ? ' active' : ''));
  const meta = el('div', 'task-meta');
  meta.appendChild(el('b', null, window.TaskArchive.taskTime(t.createdAt)));
  meta.appendChild(el('span', 'muted',
    `${taskSheetCount(t)} 份 · 已阅卷 ${t.gradedCount || 0} 份`));
  if (t.imagesCleaned) meta.appendChild(el('span', 'badge cleaned', '仅保留成绩'));
  if (active) meta.appendChild(el('span', 'badge demo', '当前任务'));
  row.appendChild(meta);
  const actions = el('div', 'task-actions');
  const packageBtn = el('button', 'btn btn-ghost btn-sm', '打包导出');
  packageBtn.dataset.action = 'package';
  packageBtn.dataset.id = t.id;
  packageBtn.title = t.imagesCleaned ? '当前任务原图已清理，只能导出精简包' : '导出为 zip 发给同事，可选精简 / 完整两档';
  actions.appendChild(packageBtn);
  const continueBtn = el('button', 'btn btn-secondary btn-sm', '继续');
  continueBtn.dataset.action = 'continue';
  continueBtn.dataset.id = t.id;
  if (t.imagesCleaned) continueBtn.textContent='查看成绩';
  continueBtn.title = t.imagesCleaned ? '原图已清理，无法继续阅卷' : '恢复这份任务的全部答题区、标注与结果';
  actions.appendChild(continueBtn);
  const openBtn = el('button', 'btn btn-ghost btn-sm', '打开目录');
  openBtn.dataset.action = 'open';
  openBtn.dataset.id = t.id;
  actions.appendChild(openBtn);
  const moveBtn = el('button', 'btn btn-ghost btn-sm', '移动');
  moveBtn.dataset.action = 'move-task';
  moveBtn.dataset.id = t.id;
  moveBtn.title = '把这次导入移到另一场考试名下（用于纠正归错考试）';
  actions.appendChild(moveBtn);
  const cleanBtn = el('button', 'btn btn-ghost btn-sm', '清理原图');
  cleanBtn.dataset.action = 'clean';
  cleanBtn.dataset.id = t.id;
  cleanBtn.disabled = !!t.imagesCleaned;
  cleanBtn.title = t.imagesCleaned ? '该任务原图已清理' : '只删除原图，永久保留成绩与校正';
  actions.appendChild(cleanBtn);
  row.appendChild(actions);
  return row;
}

function renderTaskGroups() {
  const box = $('#taskGroups');
  if (!box) return;
  box.innerHTML = '';
  if (!archiveApi()) { box.hidden = true; return; }
  box.hidden = false;
  const tasks = Array.isArray(state.archive.tasks) ? state.archive.tasks : [];
  if (!tasks.length) {
    box.appendChild(el('div', 'task-group-empty', '还没有归档任务。选择工作目录并导入答题卡后，这里会按考试名称列出每次导入。'));
    return;
  }
  const groups = new Map();
  tasks.forEach((t) => {
    const key = String(t.examName || '未命名考试');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  });
  groups.forEach((list, name) => {
    const sheets = list.reduce((s, t) => s + taskSheetCount(t), 0);
    const card = el('section', 'exam-card');
    card.dataset.exam = name;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `查看 ${name} 下的任务`);
    const head = el('div', 'exam-card-head');
    head.appendChild(el('h4', null, name));
    head.appendChild(el('span', 'exam-card-count', list.length + ' 次导入'));
    card.appendChild(head);
    const latestTask = list[0] || {};
    const examScopeText = [String(latestTask.stage || '').trim(), String(latestTask.subject || '').trim()].filter(Boolean).join(' · ') || '未选口径';
    card.appendChild(el('div', 'exam-card-meta', `${sheets} 份答题卡 · 最近 ${window.TaskArchive.taskTime(latestTask.createdAt)} · ${examScopeText}`));
    const actions = el('div', 'exam-card-actions');
    const renameBtn = el('button', 'btn btn-ghost btn-sm', '改名');
    renameBtn.dataset.action = 'rename-group';
    renameBtn.dataset.name = name;
    actions.appendChild(renameBtn);
    const deleteBtn = el('button', 'btn btn-ghost btn-sm danger', '删除');
    deleteBtn.dataset.action = 'delete-group';
    deleteBtn.dataset.name = name;
    actions.appendChild(deleteBtn);
    card.appendChild(actions);
    box.appendChild(card);
  });
}

/* ------------------------- 导入前确认考试归属 ------------------------- */

function examNamesForImport(suggested) {
  const names = [];
  const push = (value) => {
    const text = String(value || '').trim();
    if (text && names.indexOf(text) < 0) names.push(text);
  };
  push(suggested);
  push(state.archive.lastExamName);
  (Array.isArray(state.archive.tasks) ? state.archive.tasks : []).forEach((t) => push(t && t.examName));
  return names;
}

// 导入确认窗里的 PDF 归组只是一次性选择：读写都在弹窗 DOM 内完成，不碰 state。
function setImportPdfChoice(modal, radioName, pagesId, mode, pages) {
  if (!modal) return;
  const chosen = mode === 'chunk' ? 'chunk' : 'separate';
  modal.querySelectorAll(`input[name="${radioName}"]`).forEach((r) => { r.checked = r.value === chosen; });
  const input = modal.querySelector('#' + pagesId);
  if (input) input.value = normalizePdfPagesPerSheet(pages);
}

function readImportPdfChoice(modal, radioName, pagesId) {
  const checked = modal && modal.querySelector(`input[name="${radioName}"]:checked`);
  const mode = checked && checked.value === 'chunk' ? 'chunk' : 'separate';
  const input = modal && modal.querySelector('#' + pagesId);
  return {
    pdfPageMode: mode,
    pdfPagesPerSheet: normalizePdfPagesPerSheet(input ? input.value : state.pdfPagesPerSheet)
  };
}

function bindImportPdfPagesInput(id, radioName) {
  const input = document.getElementById(id);
  if (!input) return;
  input.addEventListener('change', () => {
    input.value = normalizePdfPagesPerSheet(input.value);
    const modal = input.closest('.modal');
    const chunk = modal && modal.querySelector(`input[name="${radioName}"][value="chunk"]`);
    if (chunk) chunk.checked = true;
  });
}

/** 已有考试的已锁定口径：取同名考试下最近一次导入的任务归档值。 */
function examScopeByName(name) {
  const tasks = Array.isArray(state.archive.tasks) ? state.archive.tasks : [];
  const hit = tasks.filter((t) => String(t.examName || '') === String(name))
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))[0];
  if (!hit) return null;
  return { stage: String(hit.stage || '').trim(), subject: String(hit.subject || '').trim() };
}

function readImportScope() {
  const stage = String(($('#importExamStage') || {}).value || '').trim();
  const subject = String(($('#importExamSubject') || {}).value || '').trim();
  return {
    stage: STAGES.indexOf(stage) >= 0 ? stage : '',
    subject: SUBJECTS.indexOf(subject) >= 0 ? subject : ''
  };
}

/** 弹窗里的口径区：新建走下拉+必填，归入已有走只读回显、不可改。 */
function syncImportExamScope() {
  const choice = $('#importExamChoice');
  const isNew = !choice || choice.value === IMPORT_EXAM_NEW;
  const fields = $('#importExamScopeFields');
  if (fields) fields.hidden = !isNew;
  const echo = $('#importExamScopeEcho');
  if (echo) {
    echo.hidden = isNew;
    if (!isNew) {
      const scoped = examScopeByName(choice.value);
      echo.textContent = scoped && (scoped.stage || scoped.subject)
        ? '本考试口径：' + [scoped.stage, scoped.subject].filter(Boolean).join(' · ') + '（已锁定，本次沿用）'
        : '本场考试创建时未选学科，新批次将按通用口径判分。';
    }
  }
  const carry = $('#importExamScopeCarry');
  const carryLabel = [state.archive.lastScope.stage, state.archive.lastScope.subject].filter(Boolean).join(' · ');
  if (carry) {
    carry.hidden = !isNew || !carryLabel;
    if (isNew && carryLabel) carry.textContent = '↑ 沿用上次导入的选择：' + carryLabel + '。本次不同请手动更改。';
  }
  updateImportExamConfirmState();
}

/** 新建考试时学段与学科必填：缺任一项就把「确认导入」置灰，并在旁边写明缺什么。 */
function updateImportExamConfirmState() {
  const btn = $('#btnImportExamConfirm');
  const err = $('#importExamScopeError');
  if (!btn) return;
  const choice = $('#importExamChoice');
  const isNew = !choice || choice.value === IMPORT_EXAM_NEW;
  const scope = readImportScope();
  const missing = isNew && (!scope.stage || !scope.subject);
  btn.disabled = missing;
  if (err) err.hidden = !missing;
  return missing;
}

/** 导入确认后锁定口径，并把这次选择记为下一场考试的默认预选。 */
function applyScopeLockAfterImport(scope) {
  if (!archiveApi()) return;
  state.scopeLocked = true;
  state.scopeEditing = false;
  if (scope) state.archive.lastScope = { stage: String(scope.stage || ''), subject: String(scope.subject || '') };
  renderScopeLockUi();
}

function openImportExamPrompt(fileCount, suggested, hasPdf) {
  const modal = $('#importExamModal');
  const choice = $('#importExamChoice');
  const nameInput = $('#importExamNameInput');
  const summary = $('#importExamSummary');
  if (!modal || !choice || !nameInput) return Promise.resolve(null);
  if (importExamResolver) return Promise.resolve(null);
  const names = examNamesForImport(suggested);
  choice.innerHTML = '';
  // 默认落在「新建考试」：绝不预选上一次的考试，避免整批答题卡误入旧考试。
  const newOption = document.createElement('option');
  newOption.value = IMPORT_EXAM_NEW;
  newOption.textContent = '＋ 新建考试（请在下方输入名称）';
  choice.appendChild(newOption);
  names.forEach((name) => {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = '归入：' + name;
    choice.appendChild(option);
  });
  choice.value = IMPORT_EXAM_NEW;
  nameInput.value = '';
  // 每次打开默认勾选「可恢复」：一次性模式必须用户主动取消勾选，避免误清空。
  const reusableChk = $('#importReusableChk');
  if (reusableChk) reusableChk.checked = true;
  if (summary) {
    summary.textContent = `即将导入 ${fileCount} 个文件${hasPdf ? '（含 PDF）' : ''}；单份 PDF 最多 ${PDF_MAX_PAGES} 页，单任务最多 ${MAX_TASK_FILES} 个文件条目、原图合计 ${formatBytes(MAX_TASK_TOTAL_BYTES)}。默认新建考试，请填写名称；归入已有考试请从下拉中明确选择。`;
  }
  const pdfGroup = $('#importExamPdfGroup');
  if (pdfGroup) pdfGroup.hidden = !hasPdf;
  setImportPdfChoice(modal, 'importPdfPageMode', 'importPdfPagesPerSheet',
    state.pdfPageMode, state.pdfPagesPerSheet);
  // 口径预选上一次导入的选择；必填校验在 syncImportExamScope 里统一处理。
  const stageSel = $('#importExamStage');
  const subjectSel = $('#importExamSubject');
  if (stageSel) stageSel.value = state.archive.lastScope.stage || '';
  if (subjectSel) subjectSel.value = state.archive.lastScope.subject || '';
  syncImportExamScope();
  modal.hidden = false;
  return new Promise((resolve) => {
    importExamResolver = resolve;
    setTimeout(() => { if (document.activeElement !== choice) nameInput.focus(); }, 0);
  });
}

function closeImportExamPrompt(result) {
  const modal = $('#importExamModal');
  if (modal) modal.hidden = true;
  const resolve = importExamResolver;
  importExamResolver = null;
  if (resolve) resolve(result || null);
}

function applyImportExamConfirm() {
  const modal = $('#importExamModal');
  const choice = $('#importExamChoice');
  const nameInput = $('#importExamNameInput');
  let name = String((nameInput && nameInput.value) || '').trim();
  if (!name && choice && choice.value !== IMPORT_EXAM_NEW) name = String(choice.value).trim();
  if (!name) {
    toast('请先输入考试名称', 'err');
    if (nameInput) nameInput.focus();
    return;
  }
  // 新建考试必须选好口径：确认按钮平时已置灰，这里兜住回车提交那条路径。
  const isNewExam = !choice || choice.value === IMPORT_EXAM_NEW;
  const scope = isNewExam ? readImportScope() : (examScopeByName(choice.value) || { stage: '', subject: '' });
  if (isNewExam && (!scope.stage || !scope.subject)) {
    syncImportExamScope();
    const miss = !scope.stage ? $('#importExamStage') : $('#importExamSubject');
    if (miss) miss.focus();
    return;
  }
  // 这里只回传用户选择，不写 lastExamName：只有任务真正落盘成功后才更新默认值，
  // 否则一次失败的导入也会留下「幽灵默认值」，下一次导入就被默认预选走。
  const pdfChoice = readImportPdfChoice(modal, 'importPdfPageMode', 'importPdfPagesPerSheet');
  const reusableChk = $('#importReusableChk');
  const reusable = !reusableChk || !!reusableChk.checked; // 找不到勾选框时按默认可恢复处理
  closeImportExamPrompt(Object.assign({ name, reusable, stage: scope.stage, subject: scope.subject }, pdfChoice));
}

/* ---------------- 浏览器版：仅确认本次 PDF 归组 ---------------- */

function openPdfImportPrompt(fileCount) {
  const modal = $('#pdfImportModal');
  const fallback = () => ({
    pdfPageMode: state.pdfPageMode === 'chunk' ? 'chunk' : 'separate',
    pdfPagesPerSheet: normalizePdfPagesPerSheet(state.pdfPagesPerSheet)
  });
  if (!modal) return Promise.resolve(fallback());
  if (pdfImportResolver) return Promise.resolve(null);
  const summary = $('#pdfImportSummary');
  if (summary) {
    summary.textContent = `即将导入 ${fileCount} 个文件（含 PDF）；单份 PDF 最多 ${PDF_MAX_PAGES} 页，单任务最多 ${MAX_TASK_FILES} 个文件条目、原图合计 ${formatBytes(MAX_TASK_TOTAL_BYTES)}。选择仅对本次生效，不会改动上传面板里的默认设置。`;
  }
  setImportPdfChoice(modal, 'pdfImportPageMode', 'pdfImportPagesPerSheet',
    state.pdfPageMode, state.pdfPagesPerSheet);
  modal.hidden = false;
  return new Promise((resolve) => {
    pdfImportResolver = resolve;
    setTimeout(() => {
      const checked = modal.querySelector('input[name="pdfImportPageMode"]:checked');
      if (checked) checked.focus();
    }, 0);
  });
}

function closePdfImportPrompt(result) {
  const modal = $('#pdfImportModal');
  if (modal) modal.hidden = true;
  const resolve = pdfImportResolver;
  pdfImportResolver = null;
  if (resolve) resolve(result || null);
}

function applyPdfImportConfirm() {
  const modal = $('#pdfImportModal');
  const picked = readImportPdfChoice(modal, 'pdfImportPageMode', 'pdfImportPagesPerSheet');
  closePdfImportPrompt(picked);
}

function openTaskGroupDetail(name) {
  const modal = $('#taskGroupModal');
  const body = $('#taskGroupModalBody');
  if (!modal || !body) return;
  modal.dataset.exam = String(name || '');
  const list = tasksOfGroup(name);
  const title = $('#taskGroupModalTitle');
  if (title) title.textContent = String(name || '考试任务');
  const meta = $('#taskGroupModalMeta');
  if (meta) {
    const sheets = list.reduce((s, t) => s + taskSheetCount(t), 0);
    meta.textContent = `${list.length} 次导入 · ${sheets} 份答题卡`;
  }
  body.innerHTML = '';
  if (!list.length) body.appendChild(el('div', 'task-group-empty', '该考试下暂无归档任务。'));
  list.forEach((t) => body.appendChild(buildTaskRow(t)));
  modal.hidden = false;
}

function closeTaskGroupModal() {
  const modal = $('#taskGroupModal');
  if (modal) { modal.hidden = true; delete modal.dataset.exam; }
}

function openTaskGroupRename(name) {
  taskGroupActionName = String(name || '');
  const modal = $('#taskGroupRenameModal');
  const input = $('#taskGroupRenameInput');
  const hint = $('#taskGroupRenameHint');
  if (!modal || !input) return;
  if (hint) hint.textContent = `将《${taskGroupActionName}》下所有导入任务一起改名，原图目录与成绩快照同步迁移。`;
  input.value = taskGroupActionName;
  modal.hidden = false;
  input.focus();
  input.select();
}

function closeTaskGroupRename() {
  const modal = $('#taskGroupRenameModal');
  if (modal) modal.hidden = true;
}

async function applyTaskGroupRename() {
  const api = archiveApi();
  const input = $('#taskGroupRenameInput');
  const from = taskGroupActionName;
  const to = String((input && input.value) || '').trim();
  if (!api || !from || !to) { toast('请输入新的考试名称', 'err'); return; }
  try {
    const out = await withBusy('正在迁移考试归档…', async () => api.renameTaskGroup(from, to));
    if (!out || !out.ok) throw new Error((out && out.message) || '改名失败');
    if (state.currentTask && sameTaskGroup(from, { examName: state.currentTask.examName })) state.currentTask.examName = out.to || to;
    if (state.archive.lastExamName === from) state.archive.lastExamName = out.to || to;
    closeTaskGroupRename();
    await refreshArchiveTasks();
    renderTaskGroups();
    renderArchiveStatus();
    saveSettings();
    toast(`已改名并迁移 ${out.renamed || 0} 次导入任务`, 'ok');
  } catch (e) {
    logUiError('修改考试名称', e);
    toast('考试名称没有改成功。请换一个不含斜杠、冒号等特殊字符的名称后重试。', 'err', 7000);
  }
}

function openTaskGroupDelete(name) {
  taskGroupActionName = String(name || '');
  const modal = $('#taskGroupDeleteModal');
  const warning = $('#taskGroupDeleteWarning');
  const input = $('#taskGroupDeleteInput');
  const confirmBtn = $('#btnTaskGroupDeleteConfirm');
  if (!modal || !warning || !input || !confirmBtn) return;
  const list = tasksOfGroup(name);
  const sheets = list.reduce((s, t) => s + taskSheetCount(t), 0);
  warning.textContent = `将删除《${taskGroupActionName}》下的 ${list.length} 次导入、${sheets} 份答题卡及其成绩数据；整个任务目录将移入工作目录的 .trash，可从「备份与恢复」恢复独立副本。`;
  input.value = '';
  confirmBtn.disabled = true;
  modal.hidden = false;
  input.focus();
}

function closeTaskGroupDelete() {
  const modal = $('#taskGroupDeleteModal');
  if (modal) modal.hidden = true;
}

async function applyTaskGroupDelete() {
  const api = archiveApi();
  const input = $('#taskGroupDeleteInput');
  const name = taskGroupActionName;
  if (!api || !name) return;
  if (String((input && input.value) || '').trim() !== name) {
    toast('考试名称输入不一致，未执行删除', 'err');
    return;
  }
  try {
    const ids = tasksOfGroup(name).map((t) => String(t.id));
    const deletingCurrent = ids.some((id) => state.currentTask && state.currentTask.id === id);
    const staleKeys = deletingCurrent ? buildAllGroups().map(annoKeyOf).filter(Boolean) : [];
    if (deletingCurrent) {
      await flushArchiveSave();
      if (archiveDirty || archiveFlushing || state.runStage !== 'idle') throw new Error('任务仍在处理或未能保存，暂未移除');
    }
    const out = await withBusy('正在删除考试归档…', async () => api.deleteTaskGroup(name));
    if (!out || !out.ok) throw new Error((out && out.message) || '删除失败');
    // 双保险：先从内存列表剔除已成功删除的，界面立刻不再显示；失败的保留，
    // 随后再以磁盘实际结果刷新校准。
    const failedIds = Array.isArray(out.failed) ? out.failed.map((f) => String(f.id)) : [];
    state.archive.tasks = state.archive.tasks.filter((t) => ids.indexOf(String(t.id)) < 0 || failedIds.indexOf(String(t.id)) >= 0);
    renderTaskGroups();
    if (deletingCurrent && !failedIds.includes(String(state.currentTask.id))) {
      staleKeys.forEach((k) => {
        delete state.corrections[k];
        if (state.annotate.byGroup) delete state.annotate.byGroup[k];
      });
      clearTaskTemplateBinding(state.currentTask && state.currentTask.id);
      state.annotate.templateBinding = null;
      state.currentTask = null;
      state.taskSnapshotReady = false;
      allowEmptyArchiveSave = false;
      state.files = [];
      state.activeFileId = null;
      saveAnnotations();
      saveSettings();
      renderSheetList();
      renderPreview();
      renderScores();
      renderStats();
      renderAnnotate();
    }
    closeTaskGroupDelete();
    closeTaskGroupModal();
    await refreshArchiveTasks();
    renderTaskGroups();
    renderArchiveStatus();
    if (failedIds.length) {
      toast(`已删除 ${out.deleted || 0} 次导入任务；${failedIds.length} 次删除失败仍保留，请重试`, 'warn');
    } else {
      toast(`已删除 ${out.deleted || 0} 次导入任务，目录已移入回收站`, 'ok');
    }
  } catch (e) {
    logUiError('删除归档任务', e);
    toast('这次删除没有完成，已归档任务仍保留。请先关闭正在查看该任务的窗口，再重试。', 'err', 7000);
  }
}

/* ---------------- 移动单次导入任务到另一场考试 ---------------- */

function openTaskMoveModal(taskId) {
  const api = archiveApi();
  const modal = $('#taskMoveModal');
  const choice = $('#taskMoveChoice');
  const nameInput = $('#taskMoveNameInput');
  const summary = $('#taskMoveSummary');
  if (!api || !modal || !choice || !nameInput) return;
  const t = (Array.isArray(state.archive.tasks) ? state.archive.tasks : []).find((x) => String(x && x.id) === String(taskId));
  if (!t) { toast('找不到这次导入任务', 'err'); return; }
  taskMoveId = String(taskId);
  const from = String(t.examName || '未命名考试');
  const names = [];
  (Array.isArray(state.archive.tasks) ? state.archive.tasks : []).forEach((x) => {
    const n = String((x && x.examName) || '').trim();
    if (n && n !== from && names.indexOf(n) < 0) names.push(n);
  });
  choice.innerHTML = '';
  names.forEach((name) => {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    choice.appendChild(option);
  });
  const newOption = document.createElement('option');
  newOption.value = IMPORT_EXAM_NEW;
  newOption.textContent = '＋ 新建考试（请在下方输入名称）';
  choice.appendChild(newOption);
  choice.value = names.length ? names[0] : IMPORT_EXAM_NEW;
  nameInput.value = names.length ? names[0] : '';
  if (summary) {
    summary.textContent = `这次导入目前归在《${from}》（${taskSheetCount(t)} 份答题卡）。选择目标考试后，原图目录、成绩与标注会一起迁移。`;
  }
  modal.hidden = false;
  setTimeout(() => { try { nameInput.focus(); nameInput.select(); } catch (_) {} }, 0);
}

function closeTaskMoveModal() {
  const modal = $('#taskMoveModal');
  if (modal) modal.hidden = true;
  taskMoveId = '';
}

async function applyTaskMove() {
  const api = archiveApi();
  const choice = $('#taskMoveChoice');
  const nameInput = $('#taskMoveNameInput');
  let to = String((nameInput && nameInput.value) || '').trim();
  if (!to && choice && choice.value !== IMPORT_EXAM_NEW) to = String(choice.value).trim();
  if (!to) { toast('请输入或选择目标考试名称', 'err'); if (nameInput) nameInput.focus(); return; }
  if (!taskMoveId) { toast('没有选中要移动的任务', 'err'); return; }
  try {
    const out = await withBusy('正在移动任务归档…', async () => api.moveTask(taskMoveId, to));
    if (!out || !out.ok) throw new Error((out && out.message) || '移动失败');
    if (state.currentTask && String(state.currentTask.id) === String(taskMoveId)) {
      state.currentTask.examName = out.to || to;
      state.archive.lastExamName = out.to || to;
      const mainInput = $('#examNameInput');
      if (mainInput) mainInput.value = state.currentTask.examName;
    }
    closeTaskMoveModal();
    closeTaskGroupModal();
    await refreshArchiveTasks();
    renderTaskGroups();
    renderArchiveStatus();
    saveSettings();
    toast(`已把这次导入移到《${out.to || to}》`, 'ok');
  } catch (e) {
    logUiError('移动归档任务', e);
    toast('任务移动没有完成，原位置的内容仍在。请确认目标考试可写，再重试。', 'err', 7000);
  }
}

async function handleArchiveTaskAction(btn) {
  const action = btn.dataset.action;
  const name = btn.dataset.name;
  const id = btn.dataset.id;
  if (btn.disabled) return;
  if (action === 'rename-group') { openTaskGroupRename(name); return; }
  if (action === 'delete-group') { openTaskGroupDelete(name); return; }
  if (action === 'move-task') { openTaskMoveModal(id); return; }
  if (action === 'package') {
    const t = (state.archive.tasks || []).find((x) => x && x.id === id);
    openTaskPackageExport(id, t && t.examName);
    return;
  }
  try {
    if (action === 'continue') {
      await loadArchivedTask(id);
      closeTaskGroupModal();
    } else if (action === 'open') {
      const api = archiveApi();
      if (api) await api.openFolder(id);
    } else if (action === 'clean') {
      await cleanTaskOriginals(id);
    }
  } catch (err) {
    logUiError('归档操作', err);
    toast('这次归档操作没有完成，原有任务仍在。请检查工作目录是否可写，再重试。', 'err', 7000);
  }
}

function applyArchivedSnapshot(manifest) {
  const snap = manifest.snapshot || {};
  // 名册库（2.3.0）：快照名册迁入全局库（同批人已有则跳过），不再整份替换全局状态
  if (Array.isArray(snap.roster) && snap.roster.length) rosterAdoptTaskCopy(snap.roster, '任务名册');
  else syncRosterActive();
  const doc = window.document;
  const setVal = (sel, v) => { const e = doc.querySelector(sel); if (e) e.value = v; };
  const setChk = (sel, v) => { const e = doc.querySelector(sel); if (e) e.checked = !!v; };
  if (snap.grading) Object.assign(state.grading, snap.grading);
  // 学段/学科收口（1.2.26）：老归档里没有 stage，缺失一律归为未选择，
  // 否则切换任务会带上上一个任务的残留值，判分口径就悄悄变了。
  state.grading.subject = SUBJECTS.indexOf(String(state.grading.subject || '').trim()) >= 0
    ? String(state.grading.subject).trim() : '';
  state.grading.stage = STAGES.indexOf(String(state.grading.stage || '').trim()) >= 0
    ? String(state.grading.stage).trim() : '';
  // 参考答案原文与生成细则是任务私有数据：随任务快照恢复，不污染其他任务。
  if (snap.reference && typeof snap.reference === 'object' && !Array.isArray(snap.reference)) {
    state.reference.sourceText = String(snap.reference.sourceText || '');
    state.reference.raw = String(snap.reference.raw || '');
    state.reference.items = Array.isArray(snap.reference.items) ? snap.reference.items.map((it) => Object.assign({}, it)) : [];
    state.reference.demo = !!snap.reference.demo;
    state.reference.running = false;
  } else {
    state.reference = { sourceText: '', items: [], raw: '', demo: false, running: false };
  }
  if (snap.image) Object.assign(state.image, snap.image);
  if (snap.pdfPagesPerSheet !== undefined) state.pdfPagesPerSheet = normalizePdfPagesPerSheet(snap.pdfPagesPerSheet);
  if (snap.pdfPageMode === 'merge') {
    state.pdfPageMode = 'chunk';
    state.pdfPagesPerSheet = 999;
  } else if (snap.pdfPageMode === 'separate' || snap.pdfPageMode === 'chunk') {
    state.pdfPageMode = snap.pdfPageMode;
  }
  if (snap.omr) Object.assign(state.omr, snap.omr);
  state.omr.questionCount = Math.max(1, Math.min(100, Number(state.omr.questionCount) || 15));
  state.omr.optionCount = Math.max(2, Math.min(8, Number(state.omr.optionCount) || 4));
  state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
  state.omr.rules = normalizeOmrRules(state.omr.rules, state.omr.questionCount, state.omr.scores);
  state.omr.regions = normalizeOmrRegions(state.omr.regions, state.omr.grid, state.omr.locatedBoxes);
  state.annotate.templateBinding = null;
  if (snap.annotate && typeof snap.annotate === 'object') {
    // P0 修复：归档快照优先，但绝不整体清空。旧任务的快照可能没有 byGroup
    // （标注只写 localStorage 的时代），若直接赋 {} 会抹掉本机会话刚载入的标注。
    // 合并策略：以快照为准，快照缺失的卡键保留内存/localStorage 里的值。
    const snapByGroup = (snap.annotate.byGroup && typeof snap.annotate.byGroup === 'object'
      && !Array.isArray(snap.annotate.byGroup)) ? snap.annotate.byGroup : null;
    if (snapByGroup) {
      state.annotate.byGroup = Object.assign({}, state.annotate.byGroup || {}, snapByGroup);
    }
    // 没有 snapByGroup 时保留现有 state.annotate.byGroup，不清空。
    state.annotate.activeQid = snap.annotate.activeQid || '';
    state.annotate.templateId = snap.annotate.templateId || '';
    const b = snap.annotate.templateBinding;
    state.annotate.templateBinding = b && Array.isArray(b.regions) ? {
      templateId: String(b.templateId || ''),
      name: String(b.name || ''),
      regions: b.regions,
      boundAt: Number(b.boundAt) || 0
    } : null;
    state.annotate.groupId = null;
    state.annotate.page = 1;
    state.annotate.selectedId = null;
  }
  state.templates = Array.isArray(snap.templates) ? snap.templates : [];
  state.corrections = normalizeCorrections(snap.corrections || {});
  // 任务私有草稿（1.1.4）：归档有则恢复、无则清空，覆盖 localStorage 里上一任务的残留。
  // 经 normalizeAssistantState 走同一套清洗规则，保证字段与条数上限一致。
  state.assistant.drafts = normalizeAssistantState({ drafts: snap.assistantDrafts || [] }).drafts;
  setVal('#cfgThreshold', state.grading.confidenceThreshold);
  setVal('#cfgRereadThreshold', rereadThresholdValue());
  if (doc.querySelector('#cfgRereadAuto')) doc.querySelector('#cfgRereadAuto').checked = state.grading.rereadAuto !== false;
  setVal('#cfgSubject', state.grading.subject || '');
  setVal('#cfgStage', state.grading.stage || '');
  setVal('#cfgRounding', state.grading.rounding);
  setVal('#cfgGlobalNotes', state.grading.notes || '');
  setVal('#cfgMaxDim', state.image.maxDim);
  setVal('#cfgQuality', state.image.quality);
  setVal('#pdfPagesPerSheet', normalizePdfPagesPerSheet(state.pdfPagesPerSheet));
  const pdfRadio = doc.querySelector(`input[name="pdfPageMode"][value="${state.pdfPageMode}"]`);
  if (pdfRadio) pdfRadio.checked = true;
  renderPdfPageModeAvailability();
  // 恢复已有任务 = 口径回到该考试创建时的值并重新锁定（1.2.27）。
  state.scopeLocked = true;
  state.scopeEditing = false;
  renderScopeLockUi();
}

/** 2.5.x 存量迁移：历史结果里保存的「重叠/贴边」提示一次性清除——这两类文案
 *  已从程序彻底移除（重叠是合理圈选，触边由扩边逻辑自动处理）。行的提示被清到
 *  为空且没有其它关注理由时，needsAttention 一并回落，「需留意」列与提示条不再空响。 */
function stripLegacyRegionNotes(files) {
  const legacy = /手动画框已有重叠|笔迹贴边/;
  let touched = 0;
  (files || []).forEach((f) => {
    [f && f.result, f && f.omrResult].forEach((res) => {
      const rows = res && Array.isArray(res.results) ? res.results : null;
      if (!rows) return;
      rows.forEach((r) => {
        if (!r || !Array.isArray(r.infoNotes)) return;
        const kept = r.infoNotes.filter((n) => !legacy.test(String(n)));
        if (kept.length === r.infoNotes.length) return;
        r.infoNotes = kept;
        touched++;
        if (!kept.length && !r.zeroReason && !(r.reviewReasons && r.reviewReasons.length)
          && !r.gradeMissing && r.needsAttention) r.needsAttention = false;
      });
    });
  });
  return touched;
}

async function loadArchivedTask(taskId) {
  const api = arguments[1] || archiveApi();
  if (!api) { toast('当前不是桌面版，无法读取任务归档', 'err'); return; }
  // 只有当前内存确实是已恢复的完整任务，才允许先把未写盘修改保存；
  // 启动时只是空壳 currentTask，绝不能在读取目标档案前写回。
  if (archiveDirty && state.taskSnapshotReady) await flushArchiveSave();
  if (archiveFlushing) {
    for(let i=0;i<200 && archiveFlushing;i++) await new Promise(resolve=>setTimeout(resolve,50));
  }
  if (archiveDirty && state.currentTask && state.taskSnapshotReady && !archiveFlushing) await flushArchiveSave();
  if ((archiveDirty && state.currentTask) || archiveFlushing) throw new Error('当前任务尚未保存，无法切换');
  if(state.runStage && state.runStage!=='idle')throw new Error('请先暂停阅卷');
  const task = await api.loadTask(taskId);
  if (!task || !task.ok) throw new Error((task && task.message) || '读取任务失败');
  const manifest = task.manifest || {};
  if(!Array.isArray(manifest.files))throw new Error('档案文件清单损坏');
  if(archiveDirty && state.currentTask || archiveFlushing || state.runStage!=='idle')throw new Error('当前任务仍有变化，请稍后重试');
  state.taskSnapshotReady = false;
  // 兼容旧档案：磁盘原图若缺 ownerId，按文件名与 manifest 的原图索引 / 文件归档名推断归属。
  const nameToOwner = new Map();
  (Array.isArray(manifest.originalIndex) ? manifest.originalIndex : []).forEach((x) => {
    if (x && x.name && x.ownerId) nameToOwner.set(String(x.name), { ownerId: String(x.ownerId), role: x.role || 'file' });
  });
  (Array.isArray(manifest.files) ? manifest.files : []).forEach((f) => {
    if (!f || !f.id) return;
    if (f.archiveName) nameToOwner.set(String(f.archiveName), { ownerId: String(f.id), role: 'file' });
    if (f.pdfSourceArchiveName) nameToOwner.set(String(f.pdfSourceArchiveName), { ownerId: String(f.id), role: 'pdf' });
  });
  const byOwner = new Map();
  (Array.isArray(task.originals) ? task.originals : []).forEach((o) => {
    if (!o) return;
    const inferred = (!o.ownerId && o.name) ? nameToOwner.get(String(o.name)) : null;
    const ownerId = o.ownerId || (inferred && inferred.ownerId);
    const role = o.role || (inferred && inferred.role) || 'file';
    if (!ownerId) return;
    if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
    byOwner.get(ownerId).push(Object.assign({}, o, { ownerId, role }));
  });
  state.files = (Array.isArray(manifest.files) ? manifest.files : []).map((f) => Object.assign({}, f, {
    sourceFile: null,
    pdfOriginalFile: null,
    dataUrl: '',
    thumb: '',
    status: f.status || 'pending'
  }));
  // 存量提示迁移（2.5.x）：恢复即清洗，老师不必重阅
  stripLegacyRegionNotes(state.files);
  // 还原阅卷续跑进度（1.1.0）：只接受属于本任务且状态为 paused 的快照。
  const rr = manifest.runResume;
  state.runResume = (rr && rr.taskId === taskId && ['paused','running'].includes(rr.status)
    && Array.isArray(rr.plan)) ? Object.assign({}, rr, {
      status:'paused', done: Array.isArray(rr.done) ? rr.done.slice() : [],
      updatedAt: Number(rr.updatedAt) || 0
    }) : null;
  destroyAllPdfDocs(); // 恢复前清空上一任务的 PDF 句柄缓存与 docKey -> File 映射
  state.pdfRestoreErrors = [];
  // 第一遍：把每页的 JPEG 原图 / PDF 原文件还回（PDF 原文件暂存，待注册为文档句柄）
  const pdfBytesByDocKey = new Map(); // docKey -> File（同一 PDF 的共享原文件）
  for (const f of state.files) {
    const items = byOwner.get(f.id) || [];
    for (const o of items) {
      const file = new File([o.bytes], o.name, { type: window.TaskArchive.mimeOf(o.name) });
      if (o.role === 'pdf') {
        f.pdfOriginalFile = file;
        if (f._pdfRef) pdfBytesByDocKey.set(f._pdfRef.docKey, file);
      } else {
        f.sourceFile = file;
      }
    }
  }
  // 同一 docKey 的所有页都持有共享 PDF：缓存失效时任何一页都能重建，不再只有第一页有源。
  for (const f of state.files) {
    if (!f._pdfRef) continue;
    const pdfFile = pdfBytesByDocKey.get(f._pdfRef.docKey);
    if (pdfFile) {
      f.pdfOriginalFile = pdfFile;
      PDF_FILES_BY_DOCKEY.set(f._pdfRef.docKey, pdfFile);
    }
  }
  // 把 PDF 原文件注册为懒渲染文档句柄（未物化页恢复后可重新渲染）
  for (const [docKey, file] of pdfBytesByDocKey) {
    try {
      const PdfJs = await ensurePdfJs();
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pdf = await PdfJs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false }).promise;
      PDF_DOC_CACHE.set(docKey, { pdf, refCount: 1 });
    } catch (e) {
      logUiError('PDF 文档预加载失败', e);
      state.pdfRestoreErrors.push({ docKey, message: '这份 PDF 暂时没能打开，将在查看对应页时重试。' });
    }
  }
  applyArchivedSnapshot(manifest);
  for(const key of ['adaptiveEdges','alignTemplate']) {const box=document.getElementById(key);if(box)box.checked=!!state.image[key];}
  // 恢复任务按题目配置推断流程态：已有题目说明识别步骤已完成，按钮保持弱化。
  markQidDetectDone(state.grading.questions.length > 0);
  state.currentTask = {
    id: manifest.id,
    examName: manifest.examName || '未命名考试',
    createdAt: Number(manifest.createdAt) || Date.now(),
    updatedAt: Number(manifest.updatedAt) || Date.now(),
    imagesCleaned: !!manifest.imagesCleaned,
    cleanedAt: Number(manifest.cleanedAt) || 0,
    packageKind: manifest.packageKind || ''
  };
  // 恢复的归档任务一律按可恢复模式处理（一次性会话从不归档，不可能走到这里）。
  state.importSessionMode = 'reusable';
  state.sessionExported = false;
  syncOnetimeSessionUI();
  // 归档快照里的绑定同步进 localStorage 索引，浏览器模式/旧快照也能按任务找回。
  if (state.annotate.templateBinding && state.annotate.templateBindings) {
    state.annotate.templateBindings[state.currentTask.id] = state.annotate.templateBinding;
  }
  state.activeFileId = manifest.activeFileId || (state.files[0] && state.files[0].id) || null;
  state.editingQid = null;
  resetAllZooms();
  state.rotation = 0;
  archiveDirty = false;
  // 纯元数据恢复：原图 File 与清单字段已就位，但一份图片都不解码。
  // 浏览区是纯文件名多列列表，预览/缩略图推迟到用户二次点击打开二级菜单时按需生成；
  // 阅卷则在 materializeGradingGroups 里按批补建。恢复 200 份也只在毫秒级完成。
  // 恢复收尾会刷新多个视图，其中预览/标注/机读页遇到无 dataUrl 的底图会自动补解码；
  // 这里用一次性抑制标志挡住这种隐式加载，只在显式看图、题号识别、阅卷准备时加载。
  state.previewDecodeDeferred = true;
  try {
    switchModule('intake', { intent: 'system' });
    applyPane('intake', 'gallery', { intent: 'system' });
    state.galleryLoading = false;
    state.resumeProgress = null;
    saveAnnotations();
    // 文件列表、原图 File 与任务快照已全部就位，之后才允许归档写回。
    state.taskSnapshotReady = true;
    saveSettings();
    renderRules();
    renderRunButton();
    // 续跑（1.1.0）：恢复暂停态的进度条，让用户一眼看到已完成 X/N。
    const rr = state.runResume;
    if (rr && rr.status === 'paused') {
      const prog = runResumeProgress();
      setRunProgress(prog.done, prog.total, {
        title: '已暂停',
        detail: '已完成 ' + prog.done + ' / ' + prog.total + ' 份，点「继续阅卷」接着判'
      });
    } else {
      setRunProgress(0, 0, { hide: true });
    }
    renderSheetList();
    renderPreview();
    renderOcr();
    renderScores();
    renderStats();
    renderAssistant();
    renderAnnotate();
    renderOmr();
    renderIntakeGallery();
    renderTaskGroups();
  } finally {
    state.previewDecodeDeferred = false;
  }
  toast('已恢复任务《' + state.currentTask.examName + '》'
    + (state.pdfRestoreErrors.length ? '（部分 PDF 文档将在打开对应页时重试）' : ''),
  state.pdfRestoreErrors.length ? 'warn' : 'ok');
}

/* ------------------------- 启动时询问是否继续上次阅卷（桌面版会话恢复终态） ------------------------- */
const RESUME_DISMISS_KEY = 'answer-sheet-grader.resume-dismissed';

function resumeDismissedId() {
  try { return localStorage.getItem(RESUME_DISMISS_KEY) || ''; } catch (e) { return ''; }
}

function fmtResumeTime(ts) {
  const d = new Date(Number(ts) || 0);
  if (!Number.isFinite(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 启动检测：存在可恢复的上次会话时弹窗询问「是否继续上一次的阅卷」。
 *
 * 触发条件（全部满足才弹）：桌面版 + state.currentTask 存在 + 任务清单里能找到该任务
 * 的 manifest 摘要 + 任务至少有一份答卷 + 未被「本场考试不再询问」标记。
 * 检测阶段只读 manifest 摘要（listTasks，不读原图字节）；原图加载只发生在用户点「是」之后。
 *
 * 取消语义（点「开始新会话」/×/遮罩/ESC）：不加载、也不删除或清空任何数据——
 * currentTask、manifest、localStorage 全部原样保留，卡片区「继续」入口照常可用。
 */
async function maybeOfferResumeSession() {
  const api = archiveApi();
  if (!api || !state.currentTask || !state.currentTask.id) return;
  if (resumeDismissedId() === state.currentTask.id) return;
  let summary = null;
  try {
    const out = await api.listTasks();
    summary = (out && Array.isArray(out.tasks)) ? out.tasks.find((t) => t.id === state.currentTask.id) : null;
  } catch (e) { return; } // 归档不可读：静默跳过，不阻塞启动
  if (!summary || !(Number(summary.fileCount) > 0)) return;

  const lines = [
    `考试《${summary.examName || '未命名考试'}》：${summary.sheetCount || 0} 份答卷，其中 ${summary.gradedCount || 0} 份已阅卷。`,
    '上次保存：' + fmtResumeTime(summary.updatedAt)
  ];
  if (summary.imagesCleaned) lines.push('注意：该考试原图已清理，继续后成绩与统计可查看，但预览无法恢复。');
  const info = $('#resumeSessionInfo');
  if (info) info.textContent = lines.join('\n');
  const chk = $('#chkResumeDismiss');
  if (chk) chk.checked = false;
  const modal = $('#resumeSessionModal');
  if (!modal) return;

  const choice = await new Promise((resolve) => {
    const btnYes = $('#btnResumeYes');
    const btnNo = $('#btnResumeNo');
    const btnClose = $('#btnResumeClose');
    const done = (v) => {
      modal.hidden = true;
      btnYes.removeEventListener('click', onYes);
      btnNo.removeEventListener('click', onNo);
      btnClose.removeEventListener('click', onNo);
      modal.removeEventListener('click', onMask);
      document.removeEventListener('keydown', onKey);
      resolve(v);
    };
    const onYes = () => done('yes');
    const onNo = () => done('no');
    const onMask = (e) => { if (e.target === modal) done('no'); };
    const onKey = (e) => { if (e.key === 'Escape') done('no'); };
    btnYes.addEventListener('click', onYes);
    btnNo.addEventListener('click', onNo);
    btnClose.addEventListener('click', onNo);
    modal.addEventListener('click', onMask);
    document.addEventListener('keydown', onKey);
    modal.hidden = false;
  });

  if (chk && chk.checked && state.currentTask) {
    try { localStorage.setItem(RESUME_DISMISS_KEY, state.currentTask.id); } catch (e) { /* noop */ }
  }
  if (choice !== 'yes') return; // 「否」：什么都不加载、什么都不清
  try {
    await loadArchivedTask(state.currentTask.id);
  } catch (e) {
    // manifest 损坏 / 目录缺失：回退空会话并提示，不清 currentTask、不白屏
    logUiError('上次任务恢复失败', e);
    toast('上次的任务档案没能读出来，已以新会话开始。你可以重新导入答卷，或从任务归档中再试一次。', 'err', 8000);
  }
}

async function cleanTaskOriginals(taskId) {
  const api = archiveApi();
  if (!api) return;
  const task = (state.archive.tasks || []).find((t) => t.id === taskId);
  const label = task ? `《${task.examName} · ${window.TaskArchive.taskTime(task.createdAt)}》` : '该任务';
  if (!confirm(`确定只清理${label}的原图吗？\n\n成绩、答案、评分细则、人工校正会永久保留；原图会移入系统回收站。清理后该任务不能再继续阅卷，但仍可导出成绩。`)) return;
  if (archiveDirty && state.currentTask && state.currentTask.id === taskId) await flushArchiveSave();
  const out = await api.cleanOriginals(taskId);
  if (!out || !out.ok) throw new Error((out && out.message) || '清理原图失败');
  if (state.currentTask && state.currentTask.id === taskId) {
    state.currentTask.imagesCleaned = true;
    state.currentTask.cleanedAt = Date.now();
    saveSettings();
  }
  await refreshArchiveTasks();
  const detail = $('#taskGroupModal');
  if (detail && !detail.hidden && detail.dataset.exam) renderTaskGroupDetail(detail.dataset.exam);
  toast(out.trashed ? '原图已移入回收站，成绩已保留' : '原图已移出任务目录，成绩已保留', 'ok');
}

/* ------------------------- 列表与预览 ------------------------- */

/** 答题卡浏览区：纯文件名多列列表，默认不加载任何缩略图/图片资源。
 *  单击=选中底图；再次单击已选中项=打开二级菜单按需加载并显示该份图像。
 *  Ctrl/Shift 多选与批量旋转/删除语义保持不变。state.files 仍是唯一真源。 */
function renderIntakeGallery() {
  const box = $('#intakeGallery');
  if (!box) return;
  syncQidDetectButtonState();
  box.innerHTML = '';

  const explicit = (Array.isArray(state.intakeSelection) ? state.intakeSelection : [])
    .filter((id) => state.files.some((f) => f.id === id));
  const counter = $('#galleryCounter');
  if (counter) counter.textContent = state.files.length + ' 个文件'
    + (explicit.length > 1 ? ` · 已选 ${explicit.length} 份` : '');
  const delBtn = $('#btnGalleryDelete');
  if (delBtn) delBtn.disabled = !state.activeFileId;
  const reuploadBtn = $('#btnGalleryReupload');
  if (reuploadBtn) reuploadBtn.hidden = !missingSourceFiles().length;
  const selAllBtn = $('#btnGallerySelectAll');
  if (selAllBtn) selAllBtn.textContent = explicit.length >= state.files.length && state.files.length ? '取消全选' : '全选';

  if (!state.files.length) {
    box.appendChild(el('div', 'empty gallery-empty', '上传答题卡后，这里会以文件列表显示所有答题卡'));
    return;
  }

  state.files.forEach((f) => {
    const wasActive = f.id === state.activeFileId;
    const item = el('div', 'gallery-file' + (wasActive ? ' active' : '')
      + (explicit.indexOf(f.id) >= 0 ? ' selected' : ''));
    item.dataset.id = f.id;
    item.title = f.name + '（单击选中；再次单击查看图像；Ctrl/Shift 点可多选用于批量旋转/删除）';
    item.appendChild(el('span', 'gallery-file-name', f.name));
    if (!f.sourceFile && !f._pdfRef && state.currentTask && state.currentTask.imagesCleaned) {
      item.appendChild(el('span', 'badge cleaned', '原图已清理'));
    }
    item.addEventListener('click', (ev) => {
      if (ev.ctrlKey || ev.metaKey || ev.shiftKey) {
        toggleIntakeSelection(f.id);
        return;
      }
      if (wasActive) {
        // 二次点击已选中项：打开二级菜单，此刻才加载该份图像
        state.intakeSelection = [f.id];
        openGalleryImage(f.id);
        return;
      }
      setActiveFile(f.id, { lazyPreview: true });
      state.intakeSelection = [f.id];
      renderIntakeGallery();
    });
    // U4：卡片列表项可 Tab 聚焦，Enter/空格执行与单击相同的动作
    makeRowKeyboardAccessible(item, () => {
      if (wasActive) { state.intakeSelection = [f.id]; openGalleryImage(f.id); return; }
      setActiveFile(f.id, { lazyPreview: true });
      state.intakeSelection = [f.id];
      renderIntakeGallery();
    }, f.name);
    box.appendChild(item);
  });
}

/** 打开答题卡图像二级菜单：只解码被点开的那一份，关闭时释放其像素。 */
function openGalleryImage(fileId) {
  const f = state.files.find((x) => x.id === fileId);
  const modal = $('#galleryImageModal');
  const body = $('#galleryImageBody');
  const title = $('#galleryImageTitle');
  if (!f || !modal || !body) return;
  if (title) title.textContent = displayNameOfFile(f) || f.name;
  body.innerHTML = '';
  modal.hidden = false;
  ensureLiteTip(body);
  const draw = () => {
    if (modal.hidden) return;
    body.innerHTML = '';
    ensureLiteTip(body);
    if (f.dataUrl) {
      const img = el('img', 'gallery-image-img');
      img.src = f.dataUrl;
      img.alt = f.name;
      body.appendChild(img);
    } else if (f.status === 'error' && f.error) {
      body.appendChild(el('div', 'empty', f.error.message || '图像加载失败'));
    } else {
      body.appendChild(el('div', 'empty', '图像暂不可用'));
    }
  };
  if (f.dataUrl) { draw(); return; }
  body.appendChild(el('div', 'gallery-loading'));
  const spin = el('span', 'busy-spinner gallery-loading-spinner');
  body.appendChild(spin);
  body.appendChild(el('div', 'gallery-loading-text', '正在加载该份图像…'));
  if (!ensurePreviewData(f, draw)) {
    body.innerHTML = '';
    body.appendChild(el('div', 'empty', '原图不可用（可能已清理或缺失）'));
  }
}

function closeGalleryImage() {
  const modal = $('#galleryImageModal');
  const body = $('#galleryImageBody');
  if (modal) modal.hidden = true;
  if (body) body.innerHTML = ''; // 释放该份图像的 img 引用；dataUrl 留待下次阅卷复用
}

/** 显式勾选集合（可能为空），只用于卡片勾选态与全选按钮文案。 */
function explicitSelection() {
  return (Array.isArray(state.intakeSelection) ? state.intakeSelection : [])
    .filter((id) => state.files.some((f) => f.id === id));
}
/** 批量操作目标：显式勾选集合，空集时退化为当前底图。 */
function intakeSelection() {
  const ids = (Array.isArray(state.intakeSelection) ? state.intakeSelection : [])
    .filter((id) => state.files.some((f) => f.id === id));
  // 外部切换底图后，多选集合若不含当前底图则退化为单选，避免"选中的和看到的不一致"。
  if (state.activeFileId && ids.indexOf(state.activeFileId) < 0) return [state.activeFileId];
  if (!ids.length && state.activeFileId) return [state.activeFileId];
  return ids;
}
function toggleIntakeSelection(id) {
  const ids = intakeSelection().slice();
  const i = ids.indexOf(id);
  if (i >= 0) ids.splice(i, 1); else ids.push(id);
  state.intakeSelection = ids;
  if (ids.indexOf(id) >= 0) {
    // 加选时把最后点的作为当前底图（保持各视图已有语义）
    const changed = state.activeFileId !== id;
    state.activeFileId = id;
    if (changed) { resetAllZooms(); state.rotation = 0; state.editingQid = null; }
    renderPreview(); renderAnnoStage(); renderOmrStage(); renderOcr(); renderScores();
  }
  renderSheetList();
  renderIntakeGallery();
}

/**
 * 物理旋转一张答题卡（90° 步进）。看到的、识别用的、归档保存的都是旋转后的像素。
 * 关键：同步旋转该卡的标注区坐标（归一化精确变换），否则框会与图错位。
 * @param {Object} f  state.files 中的文件对象
 * @param {Number} deg 90 / -90 / 180
 */
async function rotateFile(f, deg) {
  const source = f.sourceFile || f;
  const img = await loadImageElement(source);
  const cw = img.naturalWidth, ch = img.naturalHeight;
  if (!cw || !ch) throw new Error('图片无法解码，无法旋转');

  // 1) canvas 物理旋转 → Blob → 新 File（沿用原文件名，保证标注稳定键不变）
  const quarter = Math.abs(deg) === 90 || Math.abs(deg) === 270;
  const canvas = document.createElement('canvas');
  canvas.width = quarter ? ch : cw;
  canvas.height = quarter ? cw : ch;
  const ctx = canvas.getContext('2d');
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(deg * Math.PI / 180);
  ctx.drawImage(img, -cw / 2, -ch / 2);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('旋转后导出失败'))), 'image/jpeg', 0.92);
  });
  const newFile = new File([blob], (f.sourceFile && f.sourceFile.name) || f.name, { type: 'image/jpeg' });

  // 2) 重新走图片处理管线，得到新方向的预览图/缩略图
  const processed = await processImage(newFile);

  // 3) 找到该 file 所属的 group 与页号，旋转该页的标注区
  const core = annoCore();
  const groups = buildAllGroups();
  let owner = null, pageNo = 1;
  for (const g of groups) {
    const idx = g.files.indexOf(f);
    if (idx >= 0) { owner = g; pageNo = idx + 1; break; }
  }
  if (owner && core && core.rotateRegions) {
    const key = annoKeyOf(owner);
    const byPage = state.annotate.byGroup[key];
    if (byPage && Array.isArray(byPage[pageNo])) {
      byPage[pageNo] = core.rotateRegions(byPage[pageNo], deg);
    }
  }

  // 4) 若该文件是当前机读底图，同步旋转机读框与定位点（同为归一化坐标）
  const omrG = omrGroup && omrGroup();
  if (omrG && omrG.files.indexOf(f) >= 0 && core && core.rotateRegions) {
    state.omr.regions = core.rotateRegions(state.omr.regions || [], deg);
    (state.omr.regions || []).forEach((r) => {
      if (Array.isArray(r.locatedBoxes)) {
        r.locatedBoxes = core.rotateRegions(r.locatedBoxes, deg);
      }
    });
    if (state.omr.grid) state.omr.grid = core.rotateRegions([state.omr.grid], deg)[0];
  }

  // 5) 更新文件对象本身（旋转角度累加，用于恢复原方向）
  const prevRot = Number(f.rotation) || 0;
  Object.assign(f, processed, {
    sourceFile: newFile,
    size: blob.size,
    rotation: ((prevRot + deg) % 360 + 360) % 360,
    _pdfSourceDirty: true // 已旋转像素不得被共享 PDF 的原始页面替换
  });
}

/** 批量旋转选中的答题卡；deg 为 90/-90。 */
async function rotateSelectedFiles(deg) {
  const ids = intakeSelection();
  if (!ids.length) { toast('请先选中答题卡', 'err'); return; }
  const files = ids.map((id) => state.files.find((f) => f.id === id)).filter(Boolean);
  if (!files.length) { toast('请先选中答题卡', 'err'); return; }
  const busy = beginBusy(files.length > 1 ? `正在旋转 ${files.length} 份答题卡…` : '正在旋转答题卡…');
  try {
    for (const f of files) await rotateFile(f, deg);
    saveAnnotations();
    saveSettings();
    renderSheetList();
    renderIntakeGallery();
    renderPreview();
    renderAnnoStage();
    renderOmrStage();
    renderOcr();
    renderScores();
    renderAnnotate();
    renderOmr();
    scheduleArchiveSave();
    toast(`已将 ${files.length} 份答题卡旋转 ${deg > 0 ? '顺时针' : '逆时针'} 90°，标注与机读框已同步`, 'ok');
  } catch (e) {
    logUiError('图片旋转', e);
    toast('图片旋转没有成功，原图保持不变。请关闭其他正在使用这张图片的程序后重试。', 'err', 7000);
  } finally {
    endBusy(busy);
  }
}

/**
 * 删除答卷导入中选中的单个文件。
 * 标注 / 人工校正按「文件名#页数」稳定键保存，重传同名文件可自动找回，
 * 因此这里只从当前批次移除图片，不删除已保存的标注与校正。
 */
function deleteSelectedFile(id, silent) {
  const idx = state.files.findIndex((f) => f.id === id);
  if (idx < 0) return;
  const removed = state.files.splice(idx, 1)[0];
  if (state.activeFileId === id) {
    state.activeFileId = state.files.length ? state.files[Math.min(idx, state.files.length - 1)].id : null;
  }
  state.editingQid = null;
  resetAllZooms();
  state.rotation = 0;
  renderSheetList();
  renderIntakeGallery();
  renderPreview();
  renderOcr();
  renderScores();
  renderStats();
  renderAnnotate();
  renderOmr();
  if (!silent) toast('已移除《' + (removed && removed.name || '该答题卡') + '》', 'ok');
}

/**
 * 切换当前选中的答题卡（唯一依据 state.activeFileId），并同步「评阅情况」相关视图。
 * 评分区已解耦：这里不再刷新评分结果，也不写评分区独立选中态。
 * 列表高亮、文件夹视图、预览图、识别结果始终指向同一份答题卡。
 */
function setActiveFile(id, opts) {
  if (!id) return;
  const changed = state.activeFileId !== id;
  state.activeFileId = id;
  // 切底图只复位预览视图；标注区/机读区的缩放是视图偏好，保留不互相干扰。
  if (changed) {
    if (state.zooms) state.zooms.preview = 1;
    state.rotation = 0;
    state.editingQid = null;
  }
  renderSheetList();
  renderIntakeGallery();
  renderOcr();
  // 浏览区第一次点击只是选中底图，不生成任何图片像素；再次点击才在二级菜单按需解码。
  // 评阅列表等显式切卡入口仍照常渲染预览，保持原有看图体验。
  if (opts && opts.lazyPreview) return;
  renderPreview();
  renderAnnoStage();
  renderOmrStage();
}

/** 评阅情况检索：只筛列表，不改 activeFileId / scoreStudentId / 评分结果。 */
function sheetSearchKeyword() {
  const search = $('#sheetNameSearch');
  return search && search.value ? search.value.trim().toLowerCase() : '';
}
/** 2.9.x 低置信度重读阈值（高级设置，0–1，默认 0.5）。 */
function rereadThresholdValue() {
  const v = Number(state.grading.rereadThreshold);
  return Number.isFinite(v) && v > 0 ? Math.min(1, v) : 0.5;
}
/** 答题卡列表「低置信度答卷」筛选 + 标签，只读现有结果，不调用模型；口径与后端 needsReread 一致。 */
let sheetFilterMode = 'all';
let previewOnlyMode = false;
/** 2.9.x：只看原卷 —— 收起右侧识别结果列；再点「显示识别结果」恢复。 */
function applyPreviewOnlyUi() {
  const ocrCol = $('#ocrCol');
  if (ocrCol) ocrCol.hidden = previewOnlyMode;
  const b = $('#btnFocusPreview');
  if (b) {
    b.textContent = previewOnlyMode ? '显示识别结果' : '只看原卷';
    b.setAttribute('aria-pressed', previewOnlyMode ? 'true' : 'false');
    b.classList.toggle('on', previewOnlyMode);
  }
}
function togglePreviewOnly() {
  previewOnlyMode = !previewOnlyMode;
  applyPreviewOnlyUi();
  renderPreview();
}
function lowConfHitsOfGroup(g) {
  const res = groupResult(g);
  const rows = res && (Array.isArray(res.results) && res.results.length ? res.results : (Array.isArray(res.items) ? res.items : []));
  if (!rows || !rows.length) return [];
  const th = rereadThresholdValue();
  return rows.filter((r) => {
    if (!r) return false;
    if (r.failed) return true;
    const ans = String(r.studentAnswer !== undefined ? r.studentAnswer : (r.answer || '')).trim();
    if (!ans) return false;
    const conf = r.confidence;
    if (conf !== null && conf !== undefined && Number.isFinite(Number(conf)) && Number(conf) < th) return true;
    if (/模糊|涂改|不清|无法辨认|潦草|□/.test(String(r.note || ''))) return true;
    if (ans.indexOf('□') >= 0) return true;
    return false;
  });
}
/** 「重阅低置信度答卷」：只对当前筛选到的低置信度答卷整份重新识别并判分（独立入口，不与其他阅卷按钮混用）。 */
async function rereadLowConfidenceSheets() {
  if ((state.runStage || 'idle') !== 'idle') { toast('正在阅卷中，请等结束或停止后再重阅', 'warn'); return; }
  const targets = buildAllGroups().filter((g) => lowConfHitsOfGroup(g).length > 0);
  if (!targets.length) { toast('当前没有低置信度答卷', 'warn'); return; }
  if (!window.confirm('将把当前 ' + targets.length + ' 份低置信度答卷整份重新识别并判分（重新调用模型，消耗额度）。\n\n只重做这些答卷，其他答卷不动。是否继续？')) return;
  let done = 0;
  for (const g of targets) {
    if ((state.runStage || 'idle') !== 'idle') break;
    const job = runGrading(g.id);
    await new Promise((r) => setTimeout(r, 0));
    const ctrl = state.runAbort;
    await job;
    if (!ctrl) break; // 未真正开跑（接口缺字段 / 演示通道取消 / 锁定等提前返回）
    if (ctrl.signal && ctrl.signal.aborted) break;
    done++;
  }
  toast('低置信度答卷重阅结束：已处理 ' + done + ' / ' + targets.length + ' 份', 'ok', 5000);
}

function identityTextOfGroup(group) {
  const res = groupResult(group);
  return [
    displayNameOfGroup(group), group && group.name,
    res && res.grade, res && (res.className || res.class), res && res.studentName,
    ...((group && group.files) || []).map((f) => f && f.name)
  ].filter(Boolean).join(' ').toLowerCase();
}
function identityTextOfFile(f) {
  const res = f && f.result;
  return [
    displayNameOfFile(f), f && f.name,
    res && res.grade, res && (res.className || res.class), res && res.studentName
  ].filter(Boolean).join(' ').toLowerCase();
}
/** 2.2.3：列表行＝一份答题卡（与评分结果侧栏同单位）；检索按份命中（身份/任一页文件名）。 */
function visibleSheetGroups() {
  const groups = buildAllGroups();
  const kw = sheetSearchKeyword();
  if (!kw) return groups;
  return groups.filter((g) => identityTextOfGroup(g).indexOf(kw) >= 0);
}

/** 份级状态：有结果即已阅；无结果但任一页失败/停止按对应态；否则待阅。
 *  2.4.0 口径修正：只有客观（机读）结果而卷面还有 AI/人工题时算「半阅」，
 *  不再冒充已阅——续跑队列（isGroupDone）不受影响，仍按主观结果判定。 */
function sheetStatusOf(g) {
  const fs = (g && g.files) || [];
  const hasObj = fs.some((f) => f.omrResult);
  const hasSubj = fs.some((f) => f.result);
  if (hasObj || hasSubj) {
    const qs = (state.grading && state.grading.questions) || [];
    const needObj = qs.some((q) => { const t = normalizeQuestionType(q.type); return t !== 'ai' && t !== 'manual'; });
    const needSubj = qs.some((q) => { const t = normalizeQuestionType(q.type); return t === 'ai' || t === 'manual'; });
    if ((hasObj || !needObj) && (hasSubj || !needSubj)) return 'done';
    return 'partial';
  }
  if (fs.some((f) => f.status === 'error')) return 'error';
  if (fs.some((f) => f.status === 'stopped')) return 'stopped';
  return 'pending';
}

function renderSheetList() {
  const box = $('#sheetList');
  box.innerHTML = '';
  syncQidDetectButtonState();
  $('#fileCounter').textContent = state.files.length + ' 张';
  updateSidebarSummary('intake');
  const groups = buildAllGroups();
  const sheetCount = groups.length;

  const regCount = groups.filter(g => regionsForGroup(g).length).length;
  const kw = sheetSearchKeyword();
  const lowAll = groups.filter((g) => lowConfHitsOfGroup(g).length > 0);
  const shownAll = visibleSheetGroups();
  const shown = sheetFilterMode === 'low' ? shownAll.filter((g) => lowConfHitsOfGroup(g).length > 0) : shownAll;
  // 2.9.x 筛选条 / 低置信度横幅 / 独立重阅按钮
  if ($('#sheetFilterRow')) $('#sheetFilterRow').hidden = !state.files.length;
  if ($('#sheetFilterAll')) $('#sheetFilterAll').classList.toggle('on', sheetFilterMode !== 'low');
  if ($('#sheetFilterLow')) $('#sheetFilterLow').classList.toggle('on', sheetFilterMode === 'low');
  if ($('#sheetFilterAllCount')) $('#sheetFilterAllCount').textContent = String(sheetCount);
  if ($('#sheetFilterLowCount')) $('#sheetFilterLowCount').textContent = String(lowAll.length);
  const lowBanner = $('#lowConfBanner');
  if (lowBanner) {
    lowBanner.hidden = !(state.files.length && sheetFilterMode === 'low');
    if (!lowBanner.hidden) {
      if ($('#lowConfTitle')) $('#lowConfTitle').textContent = '低置信度答卷 ' + lowAll.length + ' 份';
      if ($('#lowConfThreshold')) $('#lowConfThreshold').textContent = String(rereadThresholdValue());
      const rbtn = $('#btnRereadLowConf');
      if (rbtn) {
        rbtn.textContent = '重阅低置信度答卷（' + lowAll.length + ' 份）';
        rbtn.disabled = (state.runStage || 'idle') !== 'idle' || !lowAll.length;
      }
    }
  }
  $('#cardsHint').textContent = state.files.length
    ? `共 ${state.files.length} 张图片 · ${sheetCount} 份答题卡` +
      (regCount ? ` · ${regCount} 份按区域识别` : '') +
      (kw || sheetFilterMode === 'low' ? ` · 匹配 ${shown.length} 份` : '')
    : '尚未导入图片';
  if (!state.files.length || !shown.length) {
    box.appendChild(el('div', 'empty', state.files.length
      ? (sheetFilterMode === 'low' ? '当前没有低置信度答卷（阈值 ' + rereadThresholdValue() + '）' : '没有匹配的答题卡，请换个姓名 / 班级 / 文件名，或清空搜索框')
      : '上传答题卡后将在这里显示列表'));
    renderSourceWarnings();
    renderIntakeGallery();
    renderPdfPageModeAvailability();
    return;
  }
  // 行＝份（2.2.3）：与评分结果侧栏同单位；翻页与「独立/并入」收进预览区页条（renderPreviewPageBar）。
  shown.forEach((g) => {
    const head = g.files[0];
    const inSheet = g.files.some((f) => f.id === state.activeFileId);
    const item = el('div', 'sheet-item' + (inSheet ? ' active' : ''));
    if (inSheet) item.setAttribute('aria-current', 'true');
    if (head.thumb) {
      const im = el('img', 'sheet-thumb');
      im.alt = head.name;
      im.dataset.src = head.thumb;   // U2：进入视口才解码，占位保留固定尺寸防列表跳动
      im.loading = 'lazy';
      item.appendChild(im);
      lazyObserve(im);
    }
    const meta = el('div', 'sheet-meta');
    const shownName = displayNameOfGroup(g) || head.name;
    const nameRow = el('div', 'sheet-name-row');
    nameRow.appendChild(el('span', 'sheet-name', shownName));
    if (inSheet) nameRow.appendChild(el('span', 'cur-chip', '● 正在查看'));
    meta.appendChild(nameRow);
    const sub = el('div', 'sheet-sub');
    if (shownName && shownName !== head.name) {
      sub.appendChild(el('span', 'muted', '原文件：' + head.name));
    }
    const st = sheetStatusOf(g);
    const badgeClass = st === 'done' ? 'done' : st === 'error' ? 'error'
      : st === 'stopped' ? 'review' : st === 'partial' ? 'review' : 'pending';
    const badgeText = st === 'done' ? '已阅' : st === 'error' ? '失败'
      : st === 'stopped' ? '已停止' : st === 'partial'
        ? (g.files.some((f) => f.omrResult) ? '客观已阅' : '主观已阅') : '待阅';
    sub.appendChild(el('span', 'badge ' + badgeClass, badgeText));
    if (g.files.length > 1) {
      sub.appendChild(el('span', 'badge page', `共 ${g.files.length} 页`));
    }
    const lowHits = lowConfHitsOfGroup(g);
    if (lowHits.length) {
      const confs = lowHits.map((r) => Number(r.confidence)).filter((n) => Number.isFinite(n)).sort((a, b) => a - b).slice(0, 2);
      sub.appendChild(el('span', 'badge lowconf', '低置信度 ' + lowHits.length + ' 块' + (confs.length ? ' · ' + confs.map((n) => n.toFixed(2)).join(' / ') : '')));
    }
    if (g.files.some((f) => f.dataUrl && !f.sourceFile && !f._srcInfo)) {
      sub.appendChild(el('span', 'badge missing-src', '原图缺失'));
    }
    const res = groupResult(g) || groupOmrResult(g);
    if ((st === 'done' || st === 'partial') && res && res.total != null && res.fullScore != null) {
      sub.appendChild(el('span', null, `${res.total}/${res.fullScore} 分`));
    } else {
      sub.appendChild(el('span', null, fmtSize(g.files.reduce((s, f) => s + (Number(f.size) || 0), 0))));
    }
    meta.appendChild(sub);

    const tools = el('div', 'sheet-tools');
    const prevRes = g.files.map((f) => f.result).find((r) => r && Array.isArray(r.items) && r.items.length);
    const more = el('details', 'sheet-more');
    const sum = el('summary', 'link-btn sheet-link sheet-more-btn', '⋯');
    sum.title = '重阅这份答题卡';
    sum.setAttribute('aria-label', (shownName || head.name || '') + ' 的重阅选项');
    sum.addEventListener('click', (e) => e.stopPropagation());
    sum.addEventListener('keydown', (e) => e.stopPropagation());
    more.appendChild(sum);
    const smenu = el('div', 'sheet-more-menu');
    smenu.addEventListener('click', (e) => e.stopPropagation());
    smenu.appendChild(el('div', 'sheet-more-title', '重阅这份答题卡'));
    const busy = () => (state.runStage || 'idle') !== 'idle';
    const reBtn = el('button', 'sheet-more-item sheet-regrade', '重新识别并判分');
    reBtn.type = 'button';
    reBtn.appendChild(el('small', null, '整份重跑，会重新调用模型'));
    reBtn.title = '整份重新识别并评分，覆盖旧成绩；其他答题卡不受影响（人工校正保留）';
    reBtn.disabled = busy();
    if (isLitePackage()) reBtn.title = LITE_NO_IMAGE_TIP + '，无法重新阅卷；成绩与导出不受影响';
    reBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      more.open = false;
      if (isLitePackage()) { toast(LITE_NO_IMAGE_TIP + '，无法重新阅卷；成绩与导出不受影响', 'warn'); return; }
      if (busy()) { toast('正在阅卷中，请等待结束或停止后再重阅', 'warn'); return; }
      runGrading(g.id);
    });
    smenu.appendChild(reBtn);
    // 仅补判分（2.4.0）：有上一轮抄录才出现；只重发判分，不重烧视觉 token
    if (prevRes) {
      const gb = el('button', 'sheet-more-item sheet-gradeonly', '只重新判分');
      gb.type = 'button';
      gb.appendChild(el('small', null, '沿用上一轮抄录，不重新识别'));
      gb.title = '仅重发判分：沿用上一轮抄录的作答原文，不再调用视觉识别；适合判分超时或失败的卷';
      gb.disabled = busy();
      gb.addEventListener('click', (e) => {
        e.stopPropagation();
        more.open = false;
        if (busy()) { toast('正在阅卷中，请等待结束或停止后再补判', 'warn'); return; }
        runGrading(g.id, { gradeOnly: true });
      });
      smenu.appendChild(gb);
    }
    more.appendChild(smenu);
    tools.appendChild(more);
    meta.appendChild(tools);

    item.appendChild(meta);
    // 点行选中该份；已在该份内（翻到第几页都算）保持当前页不跳回首页
    const pick = () => { if (!inSheet) setActiveFile(head.id); };
    item.addEventListener('click', pick);
    makeRowKeyboardAccessible(item, pick, shownName || head.name);
    box.appendChild(item);
  });
  renderSourceWarnings();
  renderIntakeGallery();
  renderPdfPageModeAvailability();
  syncGradeOnlyButton();
}

/** 「仅补判分」工具条按钮：阅卷空闲且有候选才出现，带份数（2.4.0）。 */
function syncGradeOnlyButton() {
  const btn = $('#btnGradeOnly');
  if (!btn) return;
  const idle = (state.runStage || 'idle') === 'idle';
  const n = idle ? gradeOnlyCandidates().length : 0;
  btn.hidden = n === 0;
  btn.disabled = !idle;
  if (n) btn.textContent = '仅补判分（' + n + ' 份）';
}

function activeFile() {
  return state.files.find((f) => f.id === state.activeFileId) || null;
}

/* ---------------- 预览区页条（2.2.3） ----------------
 * 列表按份合并后，翻页与分组调整（独立/并入）都放在看图的地方：
 * 页签复用 2.2.2 的 renderPageTabs；按钮按情境出现——
 *   非首页 → 可「独立成卷」；整份且非第一份 → 可「并入上一份」。
 * 拆并后该页成绩作废（与旧行内按钮语义一致），列表与预览即时重渲染。
 */
function renderPreviewPageBar(f) {
  const bar = $('#previewPageBar');
  if (!bar) return;
  if (!f) { bar.hidden = true; return; }
  const groups = buildAllGroups();
  const g = groups.find((x) => x.files.indexOf(f) >= 0);
  const n = g ? g.files.length : 1;
  const idx = g ? g.files.indexOf(f) + 1 : 1;
  const gi = g ? groups.indexOf(g) : -1;
  const canMerge = gi > 0 && !!g && g.files[0] === f;
  bar.hidden = n < 2 && !canMerge;
  renderPageTabs($('#previewPages'), n, idx, (p) => {
    if (g && g.files[p - 1]) setActiveFile(g.files[p - 1].id);
  }, () => (state.runStage || 'idle') !== 'idle');
  const lbl = $('#previewPageLabel');
  if (lbl) {
    lbl.hidden = n < 2;
    if (n >= 2) lbl.textContent = '第 ' + idx + ' / ' + n + ' 页';
  }
  const sp = $('#btnSplitPage');
  if (sp) sp.hidden = !(n > 1 && idx > 1);
  const mg = $('#btnMergeSheet');
  if (mg) mg.hidden = !canMerge;
}

function splitActivePageFromSheet() {
  const f = activeFile();
  if (!f || !f.continuation) return;
  f.continuation = false;
  f.result = null;
  f.status = 'pending';
  f.logs = [];
  saveSettings();
  renderSheetList();
  renderPreview();
  renderOcr();
  renderStats();
  toast('该页已独立成卷；这一页要重新阅卷才计成绩', 'ok');
}

function mergeActiveSheetIntoPrev() {
  const f = activeFile();
  if (!f) return;
  const groups = buildAllGroups();
  const g = groups.find((x) => x.files.indexOf(f) >= 0);
  if (!g || g.files[0] !== f || groups.indexOf(g) <= 0) return;
  f.continuation = true;
  f.result = null;
  f.status = 'pending';
  f.logs = [];
  saveSettings();
  renderSheetList();
  renderPreview();
  renderOcr();
  renderStats();
  toast('已并入上一份答题卡；跨页的同一道题会按一道题处理，需重新阅卷', 'ok');
}

/* ------------------------- 识别题号 → 生成题目条目 ------------------------- */

const QID_REGION_LIMIT = 12;

const qidDetectState = {
  file: null,
  // 多页支持（2.2.2）：弹窗打开时锁定「当前看的那一份」，区域内存页码，
  // 页签切页只换底图——两份卷共 12 框额度不变，跨页的小问归并照旧按框选顺序。
  sheetId: null,    // 所属答题卡（组 id＝首页文件 id）
  page: 1,          // 当前底图页
  pageCount: 1,
  regions: [],      // [{id, rect, baseHint, status, thumbStyle}]
  rect: null,       // 当前正在拖出的临时框（兼容旧逻辑）
  start: null,
  dragging: false,
  busy: false,
  subMode: 'split'  // split: 小问拆成 16（1）| merge: 合并为整题 16（1.2.2）
};

/** 合并整题模式（1.2.2）：把 16（1）/16（2）等同主号小问压成整题 16，按首次出现保留顺序。 */
function mergeSubQids(qids) {
  const seen = new Set();
  const out = [];
  (Array.isArray(qids) ? qids : []).forEach((entry) => {
    const raw = String((entry && entry.raw !== undefined ? entry.raw : entry) || '').trim();
    if (!raw) return;
    const p = parseQid(raw);
    const key = p.base || raw;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p.base ? { ...entry, raw: p.base, mergedFrom: p.sub ? raw : undefined } : entry);
  });
  return out;
}

const QID_DETECT_TITLE = '先选中一张答题卡，再框选题号区域交给视觉模型识别并生成题目条目';

/** 识别题号按钮只切 class，不改 disabled/事件，保证原有交互一律照常。 */
function syncQidDetectButtonState() {
  const btn = $('#btnQidDetect');
  if (!btn) return;
  const eligible = state.files.length > 0 && !state.qidDetectDone;
  btn.classList.toggle('btn-next', eligible);
  btn.classList.toggle('btn-quiet', !eligible && state.files.length > 0);
  btn.title = eligible
    ? '下一步：先选中一张答题卡，再框选题号区域识别并生成题目'
    : (state.qidDetectDone ? '识别题号已完成；如需补充题号仍可再次打开' : QID_DETECT_TITLE);
}

/** 统一入口：导入、识别成功、应用题目、恢复任务都走这里，避免多处手写 class。 */
function markQidDetectDone(done) {
  state.qidDetectDone = !!done;
  syncQidDetectButtonState();
}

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
function qidThumbStyle(rect, page) {
  const f = qidSheetFile(page || qidDetectState.page);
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
  const onPage = regions.filter((r) => (r.page || 1) === qidDetectState.page);
  if (!onPage.length && !qidDetectState.rect) { ov.hidden = true; return; }
  ov.hidden = false;
  // 序号仍是全局序号（识别按全局顺序），只是当前页的框画在当前底图上。
  regions.forEach((r, i) => {
    if ((r.page || 1) !== qidDetectState.page) return;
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
    thumb.style.cssText = qidThumbStyle(r.rect, r.page || 1);
    thumb.title = '区域 ' + (i + 1) + '（第 ' + (r.page || 1) + ' 页）缩略图';
    row.appendChild(thumb);
    if ((r.page || 1) > 1 || qidDetectState.pageCount > 1) {
      row.appendChild(el('span', 'qid-region-page', 'P' + (r.page || 1)));
    }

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

/** 弹窗内第 p 页对应的文件（组被删/重排时兜底回当前文件）。 */
function qidSheetFile(p) {
  const g = buildAllGroups().find((x) => x.id === qidDetectState.sheetId);
  if (!g) return qidDetectState.file;
  return g.files[Math.max(1, Number(p) || 1) - 1] || g.files[0] || qidDetectState.file;
}

function renderQidPagesBar() {
  const box = $('#qidPages');
  if (!box) return;
  renderPageTabs(box, qidDetectState.pageCount, qidDetectState.page, (p) => { qidSwitchPage(p); }, () => qidDetectState.busy);
}

/** 弹窗内切页：PDF 懒页按需解码；已框区域按页保留，不会丢。 */
async function qidSwitchPage(p) {
  const f = qidSheetFile(p);
  if (!f) return;
  qidDetectState.page = p;
  qidDetectState.file = f;
  if (!f.dataUrl) {
    const ready = await new Promise((resolve) => {
      if (!ensurePreviewData(f, () => resolve(!!f.dataUrl))) return resolve(false);
    });
    if (!ready || !f.dataUrl) qidSetNotice('第 ' + p + ' 页的图暂时没能加载，高清识别仍可用，或先在浏览区确认原图。', 'warn');
  }
  const img = $('#qidCropImg');
  if (img) img.src = f.dataUrl || '';
  renderQidPagesBar();
  renderQidRegionMarkers();
  renderQidRegionList();
  qidSetNotice('当前底图：' + f.name + '（第 ' + p + ' / ' + qidDetectState.pageCount + ' 页）。已框区域按页保留，可继续框选或点「识别全部区域」。', '');
}

async function openQidDetectModal() {
  const f = activeFile();
  if (!f) { toast('请先导入并选择一张答题卡', 'err'); return; }
  // 恢复后浏览区默认不加载图片：此处按需解码当前底图，再走原有框选/识别流程。
  // 识别用的高清裁剪仍走 cropSourceCanvas()（原始 File），行为与结果完全不变。
  if (!f.dataUrl) {
    const ready = await new Promise((resolve) => {
      if (!ensurePreviewData(f, () => resolve(!!f.dataUrl))) return resolve(false);
    });
    if (!ready || !f.dataUrl) {
      toast('这张答题卡没能读出来，暂时无法框选题号。请重新导入清晰的图片后再试。', 'err');
      return;
    }
  }
  qidDetectState.file = f;
  const g = buildAllGroups().find((x) => x.files.some((x2) => x2.id === f.id)) || null;
  qidDetectState.sheetId = g ? g.id : f.id;
  qidDetectState.pageCount = g ? g.files.length : 1;
  qidDetectState.page = g ? Math.max(1, g.files.indexOf(f) + 1) : 1;
  qidDetectState.regions = [];
  qidDetectState.rect = null;
  qidDetectState.start = null;
  qidDetectState.dragging = false;
  qidDetectState.busy = false;
  $('#qidCropImg').src = f.dataUrl;
  $('#qidCropOverlay').hidden = true;
  $('#qidDetectResults').innerHTML = '<div class="empty">先框选题号区域并点「识别全部区域」</div>';
  renderQidRegionList();
  renderQidPagesBar();
  qidSetNotice('当前底图：' + f.name + (qidDetectState.pageCount > 1 ? '（第 ' + qidDetectState.page + ' / ' + qidDetectState.pageCount + ' 页，可用上方页签切页）' : '') + '。可连续拖出多个题号区域，系统会按框选顺序识别。', '');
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
    page: qidDetectState.page,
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

/** 判断是否为「（1）」「②」这类缺少大题号的裸小问；统一走上下文模块，避免规则漂移。 */
function isBareSubQid(raw) {
  if (window.QidContext && typeof window.QidContext.isBareSubQid === 'function') {
    return window.QidContext.isBareSubQid(raw);
  }
  const s = String(raw || '').trim();
  return /^[（(]\s*\d+\s*[)）]$/.test(s) || /^[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]$/.test(s);
}

/**
 * 识别题号结果列表自动排序（优化 2②）：
 *  - 数字大题号升序在前；非数字大题号按原相对顺序放后（稳定）；
 *  - 同一大题：母题（无小问）在前，小问按数字升序；
 *  - 裸小问 / 待指定 / 空题号行留在原位，不参与重排（仅靠"待指定"提示用户）。
 */
function qidSortKey(raw) {
  const p = parseQid(raw);
  return {
    baseNum: /^\d+$/.test(p.base) ? Number(p.base) : null,
    baseStr: p.base,
    subNum: p.sub ? Number(p.sub) : null,
    hasSub: !!p.sub,
    hasBase: !!p.base
  };
}
function compareQidKeys(a, b) {
  if (a.baseNum != null && b.baseNum != null) { if (a.baseNum !== b.baseNum) return a.baseNum - b.baseNum; }
  else if (a.baseNum != null) return -1;
  else if (b.baseNum != null) return 1;
  if (!a.hasSub && b.hasSub) return -1;
  if (a.hasSub && !b.hasSub) return 1;
  if (a.hasSub && b.hasSub) return (a.subNum || 0) - (b.subNum || 0);
  return 0;
}
function sortQidResultsBox() {
  const box = $('#qidDetectResults');
  if (!box) return;
  const rows = Array.from(box.querySelectorAll('.qid-detect-row'));
  if (rows.length < 2) return;
  const info = rows.map((row, idx) => {
    const inp = row.querySelector('.qid-detect-input');
    const raw = inp ? inp.value : '';
    const k = qidSortKey(raw);
    // 裸小问（如「（1）」）parseQid 会把括号里的数字误当大题号，需用 isBareSubQid 显式钉住留原位
    return { row, idx, k, sortable: !!k.hasBase && !isBareSubQid(raw) };
  });
  const sortable = info.filter((x) => x.sortable)
    .sort((a, b) => compareQidKeys(a.k, b.k) || (a.idx - b.idx));
  let si = 0;
  const finalOrder = info.map((x) => (x.sortable ? sortable[si++].row : x.row));
  const changed = finalOrder.some((r, i) => r !== rows[i]);
  if (!changed) return;
  finalOrder.forEach((r) => box.appendChild(r));
}
const scheduleQidResort = debounce(sortQidResultsBox, 250);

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

  // 判分方式：默认 AI 智能判分，可就地改；与分值一起"软提醒可改"，不做硬门禁。
  const typeSel = document.createElement('select');
  typeSel.className = 'qid-type-input';
  typeSel.title = '该题判分方式（默认 AI 智能判分，可改）';
  ['ai', 'exact', 'numeric', 'multi', 'keyword', 'manual'].forEach((tp) => {
    const op = document.createElement('option');
    op.value = tp; op.textContent = TYPE_LABEL[tp];
    if (tp === (opts.type || 'ai')) op.selected = true;
    typeSel.appendChild(op);
  });

  const tag = el('span', 'qid-detect-tag', status || '待填写');
  const del = el('button', 'qid-detect-del', '×');
  del.title = '移除这一行';
  const originalRaw = String(raw || '');
  const specialStatus = status && (status.indexOf('已存在') >= 0 || status.indexOf('母题') >= 0
    || status.indexOf('待指定') >= 0 || status.indexOf('冲突') >= 0);

  const refresh = () => {
    const key = normalizeQid(inp.value);
    const edited = inp.value !== originalRaw;
    if (!key) tag.textContent = '待填写';
    else if (specialStatus && !edited) tag.textContent = status;
    else tag.textContent = '新题号';
    group.textContent = key && parseQid(inp.value).base ? '归 ' + parseQid(inp.value).base : '';
  };
  inp.addEventListener('input', () => { refresh(); scheduleQidResort(); });
  del.addEventListener('click', () => row.remove());
  row.append(chk, source, inp, group, scoreTag, score, typeSel, tag, del);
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
    const pending = !!(item && item.pending);
    const conflict = item && item.conflict;
    const status = pending ? '待指定大题号' : conflict ? '题号冲突，请核对'
      : exists ? '已存在，跳过' : isParent ? '母题分组，不生成' : '新题号';
    const group = []
      .concat(item && item.base ? ['归 ' + item.base] : [], item && item.baseSource ? [item.baseSource] : [])
      .join(' · ');
    const row = addQidDetectRow(raw, status, {
      source: item && item.source,
      group,
      score: item ? item.score : null,
      points: item && item.score !== null && item.score !== undefined ? item.score : 2,
      checked: !exists && !isParent && !pending,
      disabled: exists || isParent
    });
    if (row && conflict) row.title = conflict;
    if (row && pending) row.title = '裸小问前面没有明确大题号；请手动补全为完整题号后再勾选';
  });
  sortQidResultsBox();
}

/** 按区域顺序串行识别；裸小问由上下文模块按「区域顺序 + 最近明确题号」归并，最终分值留给用户在确认列决定。 */
/* ---------------- 题号区域阅读顺序（2.4.x） ----------------
 * 归并继承链按 regions 数组顺序走，而老师跨页/分栏框选时数组顺序=落笔顺序，
 * 未必=卷面顺序。排序口径：页码升序 → 页内按横向中心聚类分栏（间隙>22% 判为
 * 换栏，双栏卡左右不交错）→ 栏内按 y、再 x。仅重排数组，不动任何识别数据。
 */
function qidReadingOrder(regions) {
  const byPage = new Map();
  (regions || []).forEach((r) => {
    const p = Number(r.page) || 1;
    if (!byPage.has(p)) byPage.set(p, []);
    byPage.get(p).push(r);
  });
  const out = [];
  [...byPage.keys()].sort((a, b) => a - b).forEach((p) => {
    const list = byPage.get(p);
    const centers = list.map((r) => (r.rect.x + r.rect.w / 2)).sort((a, b) => a - b);
    const bounds = [];
    for (let i = 1; i < centers.length; i++) if (centers[i] - centers[i - 1] > 0.22) bounds.push((centers[i - 1] + centers[i]) / 2);
    const colOf = (x) => bounds.filter((b) => x > b).length;
    list.sort((a, b) => {
      const ca = colOf(a.rect.x + a.rect.w / 2);
      const cb = colOf(b.rect.x + b.rect.w / 2);
      if (ca !== cb) return ca - cb;
      return (a.rect.y - b.rect.y) || (a.rect.x - b.rect.x);
    });
    out.push(...list);
  });
  return out;
}

function qidRegionsInReadingOrder(regions) {
  const sorted = qidReadingOrder(regions);
  return sorted.every((r, i) => r === regions[i]);
}

async function runQidDetect() {
  if (qidDetectState.busy) return;
  // 归并顺序=框选顺序：乱序框选时裸小问可能接错大题号，提示先排序（不强制）
  if (qidDetectState.regions.length > 1 && !qidRegionsInReadingOrder(qidDetectState.regions)) {
    qidSetNotice('区域框选顺序与卷面阅读顺序不一致，裸小问可能接错大题号；可先点「按位置排序」再识别。已按当前顺序继续。', 'warn', 9000);
  }
  const f = qidDetectState.file;
  if (!f) { qidSetNotice('底图已失效，请重新打开识别题号', 'err'); return; }

  // 兼容旧的单个 rect 状态；新流程全部走 regions
  const regions = (qidDetectState.regions && qidDetectState.regions.length)
    ? qidDetectState.regions
    : (qidDetectState.rect ? [{ id: 'legacy', rect: qidDetectState.rect, page: qidDetectState.page || 1, baseHint: '', status: 'pending', count: 0 }] : []);
  if (!regions.length) { qidSetNotice('请先在图片上框选至少一个题号区域', 'warn'); return; }

  const btn = $('#btnQidDetectRun');
  qidDetectState.busy = true;
  btn.disabled = true;
  const oldText = btn.textContent;
  btn.textContent = '识别中…';
  renderQidPagesBar();
  setStepBadge('#qidStepBadge', 1, regions.length, '正在识别第');
  qidSetNotice('正在按顺序识别第 1 / ' + regions.length + ' 个区域…', '');
  const regionResults = [];
  const errors = [];

  try {
    for (let i = 0; i < regions.length; i++) {
      const region = regions[i];
      region.status = 'running';
      region.count = 0;
      setStepBadge('#qidStepBadge', i + 1, regions.length, '正在识别第');
      renderQidRegionList();
      try {
        // 逐区取「该区域所在页」的原文件裁高清底——多页卡一次流程覆盖整卷所有页。
        const pageFile = qidSheetFile(region.page || qidDetectState.page || 1);
        const imageDataUrl = await cropQidDataUrl(pageFile, region.rect);
        const data = await withBusy('正在识别题号（第 ' + (i + 1) + ' / ' + regions.length + ' 区）…', async () => {
          const res = await fetch('/api/qid-detect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ channel: routeModel('recognition'), imageDataUrl, subMode: qidDetectState.subMode || 'split', ignoreRedInk: !!state.image.ignoreRedInk })
          });
          return await res.json();
        });
        if (!data.ok) throw new Error((data.code ? '[' + data.code + '] ' : '') + (data.message || '题号识别失败'));
        const qids = (Array.isArray(data.qids) ? data.qids : []).map((item) => {
          const raw = typeof item === 'string' ? item
            : String((item && (item.raw !== undefined ? item.raw : (item.qid || item.text))) || '').trim();
          return {
            raw,
            score: item && typeof item === 'object' ? item.score : null
          };
        }).filter((x) => !!x.raw);
        // 合并整题模式：模型即使返回了小问，也在前端确定性归并，不依赖 prompt 听话。
        const finalQids = qidDetectState.subMode === 'merge' ? mergeSubQids(qids) : qids;
        regionResults.push({ source: i + 1, baseHint: region.baseHint || '', qids: finalQids });
        region.status = 'done';
      } catch (e) {
        logUiError('题号识别失败', e);
        region.status = 'error';
        errors.push('区域 ' + (i + 1) + '：暂时没能识别，请检查网络和模型连接后重试');
      }
      renderQidRegionList();
      qidSetNotice('正在按顺序识别第 ' + Math.min(i + 2, regions.length) + ' / ' + regions.length + ' 个区域…', '');
    }

    const resolver = window.QidContext && window.QidContext.resolveQidEntries;
    if (typeof resolver !== 'function') throw new Error('题号上下文模块未加载，请刷新页面重试');
    const entries = resolver({ regionResults });
    regionResults.forEach((result) => {
      const region = regions[result.source - 1];
      if (region) region.count = entries.filter((x) => x.source === result.source).length;
    });

    const notes = ['已按顺序识别 ' + regions.length + ' 个区域，得到 ' + entries.length + ' 个题号。'];
    const pending = entries.filter((x) => x.pending).length;
    const conflicts = entries.filter((x) => x.conflict).length;
    if (pending) notes.push(pending + ' 个裸小问前面没有明确大题号，已标为待指定，请手动补全后再勾选。');
    if (conflicts) notes.push(conflicts + ' 处区域大题号与识别题号冲突，请核对后再应用。');
    if (entries.length) notes.push('分值只是模型参考，请在确认列修改；最终以你填写的分值为准。');
    if (errors.length) notes.push('失败：' + errors.join('；'));
    if (state.channel.channel !== 'custom') notes.push('演示通道不发起外部请求，请手动补录。');
    renderQidDetectResults(entries, notes.join(' '));
    if (entries.length) markQidDetectDone(true); // 识别成功即降级；失败/取消保持原态
  } finally {
    setStepBadge('#qidStepBadge', null);
    qidDetectState.busy = false;
    btn.disabled = false;
    btn.textContent = oldText;
    renderQidRegionList();
    renderQidPagesBar();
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
    const typeEl = row.querySelector('.qid-type-input');
    const qtype = typeEl && TYPE_LABEL[typeEl.value] ? typeEl.value : 'ai';
    state.grading.questions.push({
      id: raw,
      label: '',
      type: qtype,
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
  markQidDetectDone(true);
  renderRules();
  saveSettings();
  closeQidDetectModal();
  // 1.1.5：应用题号后不再自动跳到试卷批改，留在答卷导入页由用户自己继续。
  showNextHint('applied');
  toast('已新增 ' + added.length + ' 道题：' + added.join('、') + (skipped.length ? '；跳过 ' + skipped.length + ' 项' : ''), 'ok');
  showNextHint('qidDone');
}

/** 三处视图缩放互相独立：anno=标注区 / omr=机读区 / preview=评阅区预览。 */
const ZOOM_SCOPES = ['anno', 'omr', 'preview'];
function normalizeZoomScope(scope) {
  return ZOOM_SCOPES.indexOf(scope) >= 0 ? scope : 'preview';
}
function stageZoom(scope) {
  const key = normalizeZoomScope(scope);
  const z = Number(state.zooms && state.zooms[key]);
  return Number.isFinite(z) && z > 0 ? Math.max(0.25, Math.min(8, z)) : 1;
}
/** 只改指定视图的缩放并重渲染该视图；anchor 为滚轮锚点缩放的参考点（可选）。 */
function setStageZoom(next, anchorStage, scope) {
  const key = normalizeZoomScope(scope);
  const z = Math.max(0.25, Math.min(8, Number(next) || 1));
  const old = stageZoom(key);
  if (Math.abs(z - old) < 1e-6) return;
  const apply = () => {
    if (!state.zooms) state.zooms = { anno: 1, omr: 1, preview: 1 };
    state.zooms[key] = z;
    if (key === 'anno') renderAnnoStage();
    else if (key === 'omr') renderOmrStage();
    else renderPreview();
  };
  // 锚点缩放：保持 anchor 在舞台中的相对位置不变（放大细节时不会跑偏）。
  if (anchorStage && anchorStage.isConnected && anchorStage.overflow) {
    const prevW = anchorStage.scrollWidth || 1;
    const prevH = anchorStage.scrollHeight || 1;
    apply();
    const ratio = z / old;
    anchorStage.scrollLeft = Math.max(0, (anchorStage.scrollLeft + prevW / 2) * ratio - prevW / 2);
    anchorStage.scrollTop = Math.max(0, (anchorStage.scrollTop + prevH / 2) * ratio - prevH / 2);
  } else {
    apply();
  }
}
/** 切卡 / 归档恢复时三处缩放一并复位为 100%。 */
function resetAllZooms() {
  state.zooms = { anno: 1, omr: 1, preview: 1 };
}

/**
 * 按需生成一份卡的预览像素（dataUrl/thumb/尺寸），用于：浏览区二级菜单看图、题号识别底图、
 * 阅卷按批提交。已生成则不重复；PDF 占位先物化。生成后调用 onDone 重渲染。
 * @returns {boolean} true 表示已触发异步生成（调用方应等待重渲染）
 */
function ensurePreviewData(f, onDone) {
  if (!f) return false;
  if (f.dataUrl) return false; // 已有预览
  const hasSource = !!f.sourceFile;
  const isPdfPlaceholder = !f.sourceFile && !!f._pdfRef && !f._pdfSourceDirty;
  if (!hasSource && !isPdfPlaceholder) return false; // 原图确实缺失
  if (f._previewLoading) {
    f._previewWaiters = f._previewWaiters || [];
    f._previewWaiters.push(onDone);
    return true;
  }
  f._previewLoading = true;
  f._previewWaiters = [onDone];
  const job = isPdfPlaceholder ? ensureMaterialized(f) : (async () => {
    const p = await processImage(f.sourceFile, { skipColumns: true });
    f.dataUrl = p.dataUrl;
    f.thumb = p.thumb;
    f.width = p.width;
    f.height = p.height;
    return f;
  })();
  job.then(() => {
    const ws = f._previewWaiters || [];
    f._previewLoading = false; f._previewWaiters = [];
    ws.forEach((cb) => { try { cb && cb(); } catch (e) { /* noop */ } });
  }).catch((e) => {
    logUiError('答题卡预览生成失败', e);
    f._previewLoading = false; f._previewWaiters = [];
    f.status = 'error';
    f.error = { code: isPdfPlaceholder ? 'PDF_RENDER' : 'IMAGE_DECODE',
      message: isPdfPlaceholder
        ? '这份 PDF 的页面暂时没能打开。请确认文件没有损坏，或重新导入后再试。'
        : '这张图片没能读出来。请换一张清晰的 JPG 或 PNG 图片后重试。' };
    try { onDone && onDone(); } catch (_) { /* noop */ }
  });
  return true;
}

/** Promise 版：等待一份卡预览生成完成（供阅卷按批 await）。 */
async function awaitPreviewData(f) {
  if (!f || f.dataUrl) return !!f && !!f.dataUrl;
  if (f._previewPromise) return await f._previewPromise;
  f._previewPromise = new Promise((resolve) => ensurePreviewData(f, () => resolve(!!f.dataUrl)));
  try { return await f._previewPromise; }
  finally { delete f._previewPromise; }
}

/** 抑制自动解码时，给预览/标注/机读页显示的统一空态文案。 */
function previewUnavailableText(f) {
  if (state.previewDecodeDeferred && f && (f.sourceFile || (f._pdfRef && !f._pdfSourceDirty))) {
    return '图像按需加载：请在「答卷导入 → 答题卡浏览」中再次点击该文件查看';
  }
  return (f && f.status === 'error' && f.error && f.error.message) || '该图片未能解码';
}

/** 若该页尚未有预览（PDF 占位或恢复后未解码），异步生成后调用 onDone 重渲染。
 *  恢复收尾阶段由 state.previewDecodeDeferred 抑制自动解码，避免出现隐式图片加载。 */
function materializeIfNeeded(f, onDone) {
  if (state.previewDecodeDeferred) return false;
  return ensurePreviewData(f, onDone);
}

/** 2.9.x：识别结果卡片与「原卷预览」卡片上下对齐 —— 按实际 top 差动态补占位（页条 / 标题折行都算进去）。 */
function syncOcrTopSpacer() {
  const sp = $('#ocrTopSpacer');
  const box = $('#ocrBox');
  const pv = $('#previewWrap');
  if (!sp || !box || !pv) return;
  sp.style.height = '0px';
  if (box.hidden) return;
  const rb = typeof box.getBoundingClientRect === 'function' ? box.getBoundingClientRect() : null;
  const rp = typeof pv.getBoundingClientRect === 'function' ? pv.getBoundingClientRect() : null;
  if (!rb || !rp || !(rb.top > 0) || !(rp.top > 0)) return; // 模拟 DOM / 隐藏列不量
  const h = rp.top - rb.top;
  if (h > 0.5) sp.style.height = Math.round(h) + 'px';
}

function renderPreview() {
  const wrap = $('#previewWrap');
  wrap.innerHTML = '';
  wrap.classList.remove('can-pan');
  const f = activeFile();
  const who = $('#previewWho');
  if (who) who.textContent = f ? ('正在看：' + (displayNameOfFile(f) || f.name || '')) : '';
  renderPreviewPageBar(f);
  syncOcrTopSpacer();
  if (!f) {
    // 空态不是"一块空框"：给一句状态 + 三条接下来能做的事（1.3.4 美观 A 项）
    const box = el('div', 'empty preview-empty');
    box.appendChild(el('b', null, '还没有选中的答题卡'));
    const ol = document.createElement('ol');
    ['在左边「答题卡列表」点一份卡，这里就显示原图与逐题识别结果',
      '列表是空的？先去「答卷导入」上传图片或 PDF',
      '圈好答题区之后，点上方「开始阅卷」'].forEach((t) => {
      const li = document.createElement('li');
      li.textContent = t;
      ol.appendChild(li);
    });
    box.appendChild(ol);
    wrap.appendChild(box);
    return;
  }
  if (!f.dataUrl) {
    // PDF 占位页：先物化再渲染
    if (materializeIfNeeded(f, () => { renderPreview(); renderIntakeGallery(); renderSheetList(); })) {
      wrap.appendChild(el('div', 'empty', '正在加载该页…'));
      return;
    }
    wrap.appendChild(el('div', 'empty', previewUnavailableText(f)));
    return;
  }
  const img = document.createElement('img');
  img.src = f.dataUrl;
  img.alt = f.name;
  img.draggable = false;
  img.style.userSelect = 'none';
  // 自适应容器：按可用空间等比缩放，再叠加用户缩放倍数
  const availW = Math.max(120, (wrap.clientWidth || 640) - 24);
  const availH = Math.max(160, (wrap.clientHeight || 420) - 24);
  const nw = f.width || img.naturalWidth || 1000;
  const nh = f.height || img.naturalHeight || 1400;
  const fit = Math.min(1, availW / nw, availH / nh);
  const previewZoom = stageZoom('preview');
  img.style.width = Math.max(1, Math.round(nw * fit * previewZoom)) + 'px';
  img.style.height = Math.max(1, Math.round(nh * fit * previewZoom)) + 'px';
  img.style.transform = `rotate(${state.rotation}deg)`;
  wrap.appendChild(img);
  $('#zoomLabel').textContent = Math.round(previewZoom * 100) + '%';
  // 放大后内容超出容器 → 可拖拽平移，显示 grab 光标
  wrap.classList.toggle('can-pan', wrap.scrollWidth > wrap.clientWidth + 1 || wrap.scrollHeight > wrap.clientHeight + 1);
}

function renderOcr() {
  const box = $('#ocrBox');
  const list = $('#ocrList');
  const raw = $('#rawBox');
  const f = activeFile();
  if (!f || !f.result) { box.hidden = true; syncOcrTopSpacer(); return; }
  box.hidden = false;
  list.innerHTML = '';
  syncOcrTopSpacer();

  // 题区识别概览。旧档案仍可查阅原有结果。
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

  if (res0?.columnMode === 'region') {
      const meta = el('div', 'ocr-mode');
      meta.appendChild(el('span','badge ok','按标注区域识别'));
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
    // 2.5.x：「跨页/跨栏合并 N 段」徽标已删——跨页合并是正常处理（数据标志 merged/fragments
    // 保留供统计与导出用），不再作为提示打扰；「第 N 页」位置信息保留。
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
    // 笔误 / 史实错误等陈述性备注照常计分，这里只作普通提示
    if (r.infoNotes && r.infoNotes.length) {
      item.appendChild(el('div', 'ocr-info-note', '提示：' + r.infoNotes.join('；')));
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

/**
 * 人工校正的稳定键：与答题区标注一致，用「文件名#页数」。
 * 重新上传同名答题卡后 group.id 会变，但稳定键不变，校正得以找回。
 * 旧数据以随机 group.id 为键，读取时向后兼容（不丢旧值）。
 */
function corrKeyOf(groupOrId) {
  if (groupOrId && typeof groupOrId === 'object') return annoKeyOf(groupOrId);
  const id = String(groupOrId || '');
  // 传入的是随机 group.id：尝试反查当前分组换算成稳定键
  const g = buildAllGroups().find((x) => x.id === id);
  return g ? annoKeyOf(g) : id;
}

/** 取某份答题卡的校正字典（自动换算稳定键，并把历史随机 id 键迁移过来）。 */
function recordRevision(g, kind) {
  const f = g?.files?.[0];
  if (!f) return;
  const result = groupResult(g);
  const entry = { at:Date.now(), kind, status:f.status,
    omrResult:structuredClone(groupOmrResult(g)||null),
    rosterIdentity:structuredClone(f.rosterIdentity||null),lastFailure:f.lastFailure||'',omrFailure:f.omrFailure||'',
    result:result ? structuredClone({...result, raw:'', logs:[]}) : null,
    corrections:JSON.parse(JSON.stringify(state.corrections[corrKeyOf(g)] || {})) };
  f.revisions = [...(f.revisions || []),entry].slice(-30);
}
function correctionsFor(groupOrId) {
  const key = corrKeyOf(groupOrId);
  const legacyId = (groupOrId && typeof groupOrId === 'object' && groupOrId.id) ? String(groupOrId.id) : '';
  if (legacyId && legacyId !== key && state.corrections[legacyId] && !state.corrections[key]) {
    state.corrections[key] = state.corrections[legacyId];
    delete state.corrections[legacyId];
  }
  if (!state.corrections[key]) state.corrections[key] = {};
  return state.corrections[key];
}

/**
 * 合并人工校正后的结果。
 * @param {Object} file 含识别/评分结果的文件（也兼容直接传入结果对象）
 * @param {Object|String} groupOrId 所属答题卡（对象优先，兼容旧的 group.id 字符串）
 */
function mergedResults(fileOrResult, groupOrId) {
  const res = (fileOrResult && fileOrResult.result) ? fileOrResult.result : fileOrResult;
  if (!res || !Array.isArray(res.results)) return [];
  const key = corrKeyOf(groupOrId || (fileOrResult && fileOrResult.id) || '');
  // 新稳定键无内容时，回退查旧的随机 group.id 键，兼容历史会话数据（不丢旧值）
  const legacyId = (groupOrId && typeof groupOrId === 'object' && groupOrId.id)
    ? String(groupOrId.id)
    : (groupOrId && typeof groupOrId !== 'object' ? String(groupOrId) : '');
  const corr = state.corrections[key] || (legacyId ? (state.corrections[legacyId] || {}) : {});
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
      // 人工校正过就算处理完了，导出不再重复标「未作答 / 未识别」；改分本身另有「人工校正」列可见
      zeroReason: '',
      // 老师已经亲自给过分，「有提示 / 图形题待复核」徽标与统计里的提示数一律清掉，
      // 否则人工改完统计里仍亮着待处理，提示数永远降不下来（AI 原分仍保留，可还原）。
      needsAttention: false,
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

/**
 * 判定状态的展示文案。历史等文科主观题没有简单的「正确 / 错误」，
 * 主观题统一用中性的「得分 / 未得分」；客观题（机读填涂）保留「正确 / 错误」。
 * @param {String} s 内部状态值
 * @param {Boolean} isObjective 是否客观题（机读）
 */
function statusText(s, isObjective) {
  // review 不再产生（复核机制已移除），保留文案用于展示历史归档数据
  const map = isObjective
    ? { correct: '正确', wrong: '错误', review: '待复核（历史数据）', manual: '人工校正', pending: '待人工给分', ungraded: '未判' }
    : { correct: '得分', wrong: '未得分', review: '待复核（历史数据）', manual: '人工校正', pending: '待人工给分', ungraded: '未判' };
  return map[s] || s;
}
function statusClass(s) {
  return { correct: 'st-correct', wrong: 'st-wrong', review: 'st-review', manual: 'st-manual' }[s] || '';
}

/**
 * 评分区单一真相源：只按 state.scoreStudentId 取已阅卷答卷。
 * 若选中项因清空、删除、重新阅卷而消失，自动回退到第一份并自愈，
 * 但绝不写回全局选中态 —— 评分区与「评阅情况」彻底解耦。
 */
function resolveScoreGroup() {
  const ready = doneGroups();
  let g = ready.find((x) => x.id === state.scoreStudentId)
    || ready.find((x) => x.files.some((f) => f.id === state.scoreStudentId))
    || null;
  if (!g) {
    g = ready[0] || null;
    if (state.scoreStudentId !== (g ? g.id : null)) state.editingQid = null;
    state.scoreStudentId = g ? g.id : null;
  }
  return g;
}

/** 当前评分结果页展示的答题卡（由评分区独立选中态决定）。 */
function currentScoreGroup() {
  return resolveScoreGroup();
}

function scoreGroupHasHints(group) {
  // "有提示"徽标只在真正需人工处理时亮：漏识别 / 空白 / 无法解析（needsAttention）；
  // 低把握、AI 不确定、模型例行评语仍显示在题内提示，但不再驱动徽标。
  return combinedResults(group).some((r) => !!r.needsAttention);
}

function visibleScoreGroups(readyList, applySearch = true) {
  const ready = readyList || doneGroups();
  const search = $('#scoreStudentSearch');
  const kw = applySearch && search && search.value ? search.value.trim().toLowerCase() : '';
  return ready.filter((g) => {
    if (state.scoreHintsOnly && !scoreGroupHasHints(g)) return false;
    if (!kw) return true;
    const res = groupResult(g);
    const identity = [
      displayNameOfGroup(g), g.name,
      res && res.grade, res && (res.className || res.class), res && res.studentName
    ].filter(Boolean).join(' ').toLowerCase();
    return identity.indexOf(kw) >= 0;
  });
}

function resolveVisibleScoreGroup(ready, applySearch = false) {
  if (!state.scoreHintsOnly) return resolveScoreGroup();
  const list = visibleScoreGroups(ready, applySearch);
  let g = list.find((x) => x.id === state.scoreStudentId)
    || list.find((x) => x.files.some((f) => f.id === state.scoreStudentId))
    || list[0] || null;
  if (state.scoreStudentId !== (g ? g.id : null)) state.editingQid = null;
  state.scoreStudentId = g ? g.id : null;
  return g;
}

/** 评分区内切换学生：只改评分相关视图，不触碰预览、标注、机读与列表高亮。 */
function setScoreStudent(id) {
  if (!id) return;
  const ready = doneGroups();
  const g = visibleScoreGroups(ready).find((x) => x.id === id)
    || visibleScoreGroups(ready).find((x) => x.files.some((f) => f.id === id));
  if (!g) return;
  if (state.scoreStudentId === g.id) return;
  state.scoreStudentId = g.id;
  state.editingQid = null;
  renderScores();
}

/** 评分区左侧学生身份列表；身份来自身份区识别结果，缺失时回退文件名。 */
function renderScoreStudentList(readyList) {
  const box = $('#scoreStudentList');
  if (!box) return;
  const ready = readyList || doneGroups();
  const list = visibleScoreGroups(ready);
  const search = $('#scoreStudentSearch');
  const kw = search && search.value ? search.value.trim() : '';
  const hintedCount = ready.filter(scoreGroupHasHints).length;
  const filter = $('#btnScoreHintsOnly');
  if (filter) {
    filter.textContent = state.scoreHintsOnly
      ? '显示全部学生（当前 ' + hintedCount + ' 份有提示）'
      : '仅看有提示（' + hintedCount + '）';
    filter.setAttribute('aria-pressed', state.scoreHintsOnly ? 'true' : 'false');
  }
  const count = $('#scoreStudentCount');
  if (count) count.textContent = ready.length
    ? (list.length + (kw || state.scoreHintsOnly ? ' / ' + ready.length : '') + ' 人')
    : '暂无';
  const current = list.find((g) => g.id === state.scoreStudentId)
    || list.find((g) => g.files.some((f) => f.id === state.scoreStudentId))
    || null;
  box.innerHTML = '';
  if (!list.length) {
    box.appendChild(el('div', 'empty', !ready.length ? '尚无阅卷结果，请先开始阅卷'
      : (state.scoreHintsOnly ? '没有匹配的有提示学生；点上方按钮可查看全部' : '没有匹配的学生')));
    return;
  }
  list.forEach((g) => {
    const res = groupResult(g);
    const name = displayNameOfGroup(g) || '未识别身份';
    const isActive = !!(current && g.id === current.id);
    const item = el('button', 'score-student-item' + (isActive ? ' active' : ''));
    item.type = 'button';
    item.title = name;
    item.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    if (isActive) item.setAttribute('aria-current', 'true');
    const nameRow = el('span', 'score-student-name-row');
    nameRow.appendChild(el('span', 'score-student-name', name));
    if (isActive) nameRow.appendChild(el('span', 'cur-chip', '● 正在评分'));
    item.appendChild(nameRow);
    const meta = el('span', 'score-student-meta');
    const results = combinedResults(g);
    const summary = scoreSummary(results);
    meta.appendChild(el('span', 'score-student-total', summary.total.score + ' 分'));
    if (g.files.length > 1) meta.appendChild(el('span', 'badge page', g.files.length + ' 页'));
    const alignInfo = res && res.alignment;
    if (alignInfo && alignInfo.review) {
      const tag = el('span', 'badge review', '需看一眼（对齐）');
      tag.title = '对齐相关系数低于阈值，已用对齐结果判分；请人工核对涂卡。分数照常计入。';
      meta.appendChild(tag);
    } else if (alignInfo && alignInfo.failed && !alignInfo.review) {
      const tag = el('span', 'badge warn', '原图判分');
      tag.title = '自动对齐失败，已降级用原图判分。';
      meta.appendChild(tag);
    }
    if (scoreGroupHasHints(g)) {
      const tag = el('span', 'badge review', '有提示');
      tag.title = '这份答题卡有需要人工留意的题目，分数已照常计入。';
      meta.appendChild(tag);
    }
    if (!res || !identityPartsOfResult(res).length) meta.appendChild(el('span', 'badge pending', '未识别身份'));
    item.appendChild(meta);
    item.addEventListener('click', () => setScoreStudent(g.id));
    makeRowKeyboardAccessible(item, () => setScoreStudent(g.id), displayNameOfGroup(g) || g.id);
    box.appendChild(item);
  });
}

/** 2.9.x 评分结果里的选择题：照搬「选择题批改」的 omr-cell 格子（一行 5 个），替代原来一题一行的表格行。 */
function renderScoreChoiceGrid(rows) {
  const panel = $('#scoreChoicePanel');
  const grid = $('#scoreChoiceGrid');
  const stat = $('#scoreChoiceStat');
  if (!panel || !grid) return;
  grid.innerHTML = '';
  if (!rows || !rows.length) { panel.hidden = true; return; }
  const got = rows.reduce((s, r) => s + (Number(r.score) || 0), 0);
  const full = rows.reduce((s, r) => s + (Number(r.points) || 0), 0);
  const correct = rows.filter((r) => r.status === 'correct').length;
  if (stat) stat.textContent = rows.length + ' 题 · ' + (Math.round(got * 100) / 100) + ' / ' + full + ' 分 · 对 ' + correct;
  rows.forEach((r) => {
    const ans = String(r.studentAnswer || '').trim();
    const state = !ans ? 'miss' : r.needsAttention ? 'warn' : (r.status === 'correct' ? 'ok' : 'err');
    const cell = el('div', 'omr-cell ' + state);
    cell.title = '第 ' + r.qid + ' 题：识别 ' + (ans || '未认到') + ' · 标准 ' + (String(r.standard || '').trim() || '未填')
      + ' · ' + (Number(r.score) || 0) + '/' + (Number(r.points) || 0) + ' 分' + (r.reason ? '\n' + r.reason : '');
    cell.setAttribute('aria-label', cell.title);
    cell.appendChild(el('span', 'omr-cell-no', String(r.qid) + (r.edited ? ' · 已校正' : '')));
    cell.appendChild(el('span', 'omr-cell-an', ans || '—'));
    grid.appendChild(cell);
  });
  panel.hidden = false;
}

function renderScores() {
  const sel = $('#scoreSheetSelect');
  const ready = doneGroups();
  const visible = visibleScoreGroups(ready, false);
  renderQmarkEntry(); // 阅卷态一变，入口按钮的待给分份数就得跟着刷新

  // 重建下拉选项：每一份答题卡一项（多页的会标出页数）
  sel.innerHTML = '';
  visible.forEach((g) => {
    const o = document.createElement('option');
    o.value = g.id;
    o.textContent = displayNameOfGroup(g) + (g.files.length > 1 ? `（共 ${g.files.length} 页）` : '');
    sel.appendChild(o);
  });

  // 唯一依据：评分区独立选中态。失效时由 resolveVisibleScoreGroup() 自愈回退，
  // 不在这里写回全局选中态，避免反向驱动「评阅情况」。
  const group = state.scoreHintsOnly ? resolveVisibleScoreGroup(ready) : resolveScoreGroup();
  if (group) sel.value = group.id;
  sel.disabled = !visible.length;
  renderScoreStudentList(ready);

  const cards = $('#scoreCards');
  const body = $('#scoreBody');
  const reviewPanel = $('#reviewPanel');
  cards.innerHTML = ''; body.innerHTML = ''; reviewPanel.hidden = true; reviewPanel.innerHTML = '';
  const scoreChoicePanel = $('#scoreChoicePanel');
  const scoreChoiceGrid = $('#scoreChoiceGrid');
  if (scoreChoicePanel) scoreChoicePanel.hidden = true;
  if (scoreChoiceGrid) scoreChoiceGrid.innerHTML = '';

  if (!group) {
    cards.appendChild(el('div', 'empty', !ready.length
      ? '尚无阅卷结果，请先导入答题卡并点击「开始阅卷」'
      : (state.scoreHintsOnly ? '没有匹配的有提示学生；点上方按钮可查看全部' : '没有匹配的学生')));
    return;
  }
  const results = combinedResults(group);
  const summary = scoreSummary(results);
  const total = summary.total.score;
  const fullScore = summary.total.full;
  // 2.9.x：未得分只统计选择题（客观题）。
  const countStatus = (category, status) =>
    results.filter((r) => r._category === category && r.status === status).length;
  const objWrong = countStatus('objective', 'wrong');

  const rateTxt = (s) => s.full ? Math.round((s.score / s.full) * 100) + '%' : '—';
  // 2.9.x：8 张浮卡 → 1 条单行 4 段。总分带得分率；不要重复的得分题数、主观题未得分、页数卡。
  const addKpi = (label, value, tail, cls, title) => {
    const c = el('div', 'score-kpi' + (cls ? ' ' + cls : ''));
    if (title) c.title = title;
    c.appendChild(el('span', 'k', label));
    const v = el('b', 'v', value);
    if (tail) v.appendChild(el('small', null, ' ' + tail));
    c.appendChild(v);
    cards.appendChild(c);
  };
  addKpi('总分', summary.total.score + ' / ' + fullScore, '· ' + rateTxt(summary.total), 'total');
  if (summary.objective.count) {
    addKpi('客观题', summary.objective.score + ' / ' + summary.objective.full, '· ' + rateTxt(summary.objective));
  }
  if (summary.subjective.count) {
    addKpi('主观题', summary.subjective.score + ' / ' + summary.subjective.full, '· ' + rateTxt(summary.subjective));
  }
  if (summary.objective.count) {
    addKpi('选择题未得分', String(objWrong), '题', objWrong ? 'lost' : '',
      '选择题（客观题）中没有得分的题数：' + objWrong + ' 题');
  }

  // 2.9.x：选择题不再一题一行占表格 —— 照搬「选择题批改」的 omr-cell 格子（一行 5 个）；大题表保留。
  renderScoreChoiceGrid(results.filter((r) => r._category === 'objective'));
  results.filter((r) => r._category !== 'objective').forEach((r) => {
    const tr = el('tr');
    const qidTd = el('td', 'qid-cell');
    qidTd.appendChild(el('span', null, r.qid));
    if (r._category === 'objective') qidTd.appendChild(el('span', 'badge obj', '客观'));
    else if (r._category === 'subjective' && summary.objective.count) qidTd.appendChild(el('span', 'badge subj', '主观'));
    const rpages = Array.isArray(r.pages) ? r.pages : [];
    if (rpages.length > 1) qidTd.appendChild(el('span', 'badge page', `第 ${rpages.join('、')} 页`));
    // 2.5.x：「跨页合并」徽标已删（同上，merged 数据标志保留）
    tr.appendChild(qidTd);
    tr.appendChild(el('td', null, r.ungraded ? '未判' : (TYPE_LABEL[r.type] || r.type)));
    const ansTd = el('td', 'ans');
    ansTd.textContent = (r.manual || r.ungraded) ? '—' : (String(r.studentAnswer || '').trim() || '（未作答）');
    if (r.edited) { const t = el('span', 'badge demo', ' 已校正'); t.style.marginLeft = '6px'; ansTd.appendChild(t); }
    tr.appendChild(ansTd);
    tr.appendChild(el('td', 'std', String(r.standard || '').trim() || '—'));
    const scoreTd = el('td');
    if (r.pending) {
      scoreTd.textContent = '—/' + r.points;
      const b = el('span', 'badge pending', '待给分');
      b.style.marginLeft = '4px';
      scoreTd.appendChild(b);
    } else if (r.ungraded) {
      scoreTd.textContent = '—/' + r.points;
    } else {
      scoreTd.textContent = `${r.score}/${r.points}`;
    }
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
    // 基本提示（复核机制已移除）：低把握 / 判分失败按 0 分计 / 异常备注等，只提示不拦截
    const hints = [];
    if (Array.isArray(r.infoNotes)) hints.push(...r.infoNotes);
    if (Array.isArray(r.reviewReasons)) hints.push(...r.reviewReasons); // 兼容历史归档数据
    if (hints.length) detailTd.appendChild(el('div', 'ocr-info-note', '提示：' + hints.join('；')));
    if (!detailTd.childNodes.length) detailTd.appendChild(el('span', 'muted', '—'));
    tr.appendChild(detailTd);

    // 状态列已移除：历史类主观题不存在简单的“正确/错误”二分
    tr.appendChild(el('td', null, r.confidence === null || r.confidence === undefined ? '—' : Number(r.confidence).toFixed(2)));
    const opTd = el('td');
    if (r.manual) {
      // 人工判分的题没有 AI 分可改，直接把人送进给分窗口（带裁图）。
      const go = el('button', 'btn btn-ghost btn-sm nowrap', r.pending ? '去给分' : '改给分');
      go.addEventListener('click', () => openQmark(r.qid, group.id));
      opTd.appendChild(go);
    } else {
      const btn = el('button', 'btn btn-ghost btn-sm nowrap', state.editingQid === r.qid ? '收起' : '改分');
      btn.addEventListener('click', () => {
        state.editingQid = state.editingQid === r.qid ? null : r.qid;
        renderScores();
      });
      opTd.appendChild(btn);
    }
    tr.appendChild(opTd);
    body.appendChild(tr);

    if (!r.manual && state.editingQid === r.qid) {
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
      ['correct', 'wrong', 'manual'].forEach((s) => {
        const o = document.createElement('option');
        o.value = s; o.textContent = statusText(s, r._category === 'objective');
        if (r.status === s) o.selected = true;
        iStatus.appendChild(o);
      });
      fStatus.appendChild(iStatus);
      panel.appendChild(fStatus);

      const fNote = el('div', 'field full');
      fNote.appendChild(el('span', null, '改分备注（判分依据：' + (r.reason || '') + '）'));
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
          row.appendChild(el('span', 's', b.score == null ? '待核' : `${b.score}/${b.max}`));
          const detail = [b.evidence && '引用「' + b.evidence + '」', b.note].filter(Boolean).join('　');
          if (detail) row.appendChild(el('span', 't', detail));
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
        const corr = correctionsFor(group);
        const score = Math.max(0, Math.min(Number(r.points) || 0, Number(iScore.value) || 0));
        const corrKey = r._category === 'objective' ? ('obj:' + r.qid) : r.qid;
        const hadPrev = Object.prototype.hasOwnProperty.call(corr, corrKey);
        const prevVal = hadPrev ? corr[corrKey] : null;   // U5：记下旧值，供一次撤销
        recordRevision(group, '教师校正');
        corr[corrKey] = {
          answer: iAns.value,
          score: score,
          status: iStatus.value,
          note: iNote.value
        };
        saveSettings();
        state.editingQid = null;
        renderScores();
        renderStats();
        toastWithAction(`${r.qid} 已人工校正（已自动保存）`, 'ok', UNDO_TOAST_MS, '撤销', () => {
          const c2 = correctionsFor(group);
          if (hadPrev) c2[corrKey] = prevVal; else delete c2[corrKey];
          saveSettings(); renderScores(); renderStats();
        });
      });
      const bReset = el('button', 'btn btn-ghost btn-sm', '撤销校正');
      bReset.addEventListener('click', () => {
        const ckey = r._category === 'objective' ? ('obj:' + r.qid) : r.qid;
        delete (correctionsFor(group))[ckey];
        saveSettings();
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

/* ------------------------- 人工判分（与 AI 阅卷互斥） -------------------------
 * 判分方式 = 「人工判分」的题目走互斥路线：整题不进识别与判分载荷，模型看不到，
 * 也就没有 AI 分数可对照、可还原；老师在「人工阅卷」窗口逐份给分。
 * 其余判分方式（含 AI 智能判分）走并行路线：AI 先给分，老师在评分结果里「改分」。
 * 两边共用 corrections 的同一个键：同一份卷的同一道题只存一个老师给的分，互不打架。 */

function isManualType(q) { return !!q && normalizeQuestionType(q.type) === 'manual'; }

/** 人工判的题目（按题目配置顺序）。 */
function manualQuestions() {
  return (state.grading.questions || []).filter(isManualType);
}

/** 发给模型的题目清单：人工判的题整题剔除，识别与判分都不给。 */
function aiQuestions() {
  return (state.grading.questions || []).filter((q) => q && !isManualType(q));
}

/** 题号是否属于当前设为人工判分的题目（用于把历史遗留的 AI 结果从视图里挡掉）。 */
function isManualQid(qid) {
  const k = String(qid);
  return (state.grading.questions || []).some((q) => q && String(q.id) === k && isManualType(q));
}

/** 这份卷上这道题的老师给分（没给过返回 null）——人工给分与「改分」共用同一份存储。 */
function manualScoreOf(group, qid) {
  const corr = state.corrections[corrKeyOf(group)] || {};
  const k = String(qid);
  return Object.prototype.hasOwnProperty.call(corr, k) ? corr[k] : null;
}

function questionIndexOfQid(qid) {
  const k = String(qid);
  return (state.grading.questions || []).findIndex((q) => q && String(q.id) === k);
}

/**
 * 补出 AI 结果里没有的题：人工判的题按题目配置生成一行，得分取老师给分，
 * 没给分记 pending（按 0 分计入总分）；AI 判的题若这份卷没有它的结果（当初被跳过），
 * 记 ungraded 提示需要重新阅卷。每份卷都补齐同一套题目，逐题统计才不会丢题。
 */
function synthesizedRows(group, res) {
  const out = [];
  const have = new Set(((res && res.results) || []).map((r) => String(r.qid)));
  (state.grading.questions || []).forEach((q) => {
    if (!q || !q.id) return;
    const key = String(q.id);
    const manual = isManualType(q);
    if (!manual && have.has(key)) return;
    const saved = manualScoreOf(group, key);
    const row = {
      qid: q.id,
      points: Number(q.points) || 0,
      score: saved ? (Number(saved.score) || 0) : 0,
      status: saved ? (saved.status || (manual ? 'manual' : 'correct')) : (manual ? 'pending' : 'ungraded'),
      type: normalizeQuestionType(q.type),
      standard: q.standard || '',
      studentAnswer: '',
      reason: saved ? (saved.note || '') : '',
      breakdown: [],
      deduction: null,
      confidence: null,
      infoNotes: [],
      reviewReasons: [],
      needsAttention: false,
      zeroReason: '',
      pages: [],
      edited: !!saved && !manual,
      _category: 'subjective'
    };
    if (manual) { row.manual = true; row.pending = !saved; }
    else { row.ungraded = true; }
    out.push(row);
  });
  return out;
}

/* ------------------------- 人工阅卷（逐份给分） ------------------------- */

function qmarkGroups() { return doneGroups(); }

/** 窗口里的题目条：只列人工判的题。 */
function qmarkQuestions() {
  return manualQuestions().map((q) => ({ qid: q.id, points: Number(q.points) || 0 }));
}

function qmarkRowOf(group, qid) {
  return combinedResults(group).find((r) => r.manual && String(r.qid) === String(qid)) || null;
}

/** 这道题已人工给过分的份数。 */
function qmarkSavedCount(qid) {
  return qmarkGroups().filter((g) => !!manualScoreOf(g, qid)).length;
}

/** 全部人工题加起来还有多少份没给分。 */
function qmarkPendingCount() {
  const qs = manualQuestions();
  let n = 0;
  qmarkGroups().forEach((g) => {
    qs.forEach((q) => { if (!manualScoreOf(g, q.id)) n++; });
  });
  return n;
}

/** 只输分时自动联动状态：满分记得分、零分记未得分、其余记人工校正。 */
function qmarkStatusFor(score, points) {
  if (points > 0 && score >= points) return 'correct';
  if (score <= 0) return 'wrong';
  return 'manual';
}

function qmarkSave(group, qid, score, status, note) {
  const corr = correctionsFor(group);
  recordRevision(group, '人工评分');
  corr[String(qid)] = { answer: '', score: score, status: status, note: note || '' };
  saveSettings();
  renderScores();
  renderStats();
}

/** 「人工阅卷」入口按钮：没有人工判的题就不显示，有则带待给分份数。 */
function renderQmarkEntry() {
  const b = $('#btnQmarkOpen');
  if (!b) return;
  const qs = manualQuestions();
  if (!qs.length) { b.hidden = true; return; }
  const pending = qmarkPendingCount();
  b.hidden = false;
  b.textContent = '人工阅卷 · ' + qs.length + ' 题' + (pending ? ' · 待给分 ' + pending + ' 份' : ' · 已给完');
}

/** 该题在这份卷上的作答裁图；没圈答题区时返回空数组，由调用方退回整页。page 是首块答题区所在页。 */
async function qmarkCrops(group, qid) {
  const core = annoCore();
  if (!core || !core.cropFromCanvas) return { crops: [], degraded: ['标注模块未就绪'], page: 0 };
  const all = regionsForGroup(group);
  const list = (core.questionRegions ? core.questionRegions(all) : all.filter((r) => String(r.qid) !== IDENTITY_QID))
    .filter((r) => String(r.qid) === String(qid));
  const maxDim = Math.max(400, Number(state.image.regionMaxDim) || 1600);
  const quality = Math.min(1, Math.max(0.5, Number(state.image.quality) || 0.85));
  const crops = [];
  const degraded = [];
  const firstPage = list.length ? Math.max(1, Math.round(Number(list[0].page) || 1)) : 0;
  for (const r of list) {
    const page = Math.max(1, Math.round(Number(r.page) || 1));
    const file = group.files[page - 1];
    if (!file) { degraded.push('第 ' + page + ' 页不存在'); continue; }
    const src = await cropSourceCanvas(file);
    if (!src || !src.canvas) { degraded.push((src && src.reason) || '无法读取原始图片'); continue; }
    const out = core.cropFromCanvas(src.canvas, r, { maxDim: maxDim, quality: Math.max(quality, 0.9), pad: 8 });
    if (out && out.dataUrl) crops.push({ dataUrl: out.dataUrl, page: page });
  }
  return { crops: crops, degraded: degraded, page: firstPage };
}

/** 整页兜底图：优先用已有预览，其次用原始文件现裁一张。 */
async function qmarkPageDataUrl(file) {
  if (!file) return '';
  if (file.dataUrl) return file.dataUrl;
  const src = await cropSourceCanvas(file);
  if (src && src.canvas) {
    try { return src.canvas.toDataURL('image/jpeg', 0.85); } catch (e) { return ''; }
  }
  return '';
}

/** 把窗口状态清回初始值（打开与关闭都走这里，免得漏字段）。 */
function qmarkReset() {
  state.qmark = { open: false, qid: '', idx: 0, zoom: 1, tx: 0, ty: 0, token: 0, save: null,
    panel: '', jump: 'pending', quick: false, buf: '', digit: null, back: null, fitQid: '' };
}

function qmarkTaskId() { return String((state.currentTask && state.currentTask.id) || ''); }

/** 记下看到哪一份了（内存里记，落盘由保存 / 关窗触发）。 */
function rememberQmark(group) {
  state.qmarkResume = group ? { task: qmarkTaskId(), key: corrKeyOf(group) } : null;
}

/** 重开窗口该落哪一份：先回上次那份，那份没了就给第一份未给分的，都没有则第一份。 */
function qmarkStartIdx(groups, qid) {
  const r = state.qmarkResume;
  if (r && r.key && r.task === qmarkTaskId()) {
    const at = groups.findIndex((g) => corrKeyOf(g) === r.key);
    if (at >= 0) return at;
  }
  const pend = groups.findIndex((g) => !manualScoreOf(g, qid));
  return pend >= 0 ? pend : 0;
}

/** 打开人工阅卷窗口；groupId 用于从评分结果「去给分」直接跳到那一份。 */
function openQmark(qid, groupId) {
  const groups = qmarkGroups();
  if (!groups.length) { toast('还没有阅卷结果，请先点「开始阅卷」', 'warn'); return; }
  const qs = manualQuestions();
  if (!qs.length) { toast('没有把判分方式设为「人工判分」的题目', 'warn'); return; }
  const pick = qs.find((q) => String(q.id) === String(qid)) || qs[0];
  const at = groupId ? groups.findIndex((g) => g.id === groupId) : -1;
  qmarkReset();
  const st = state.qmark;
  st.open = true;
  st.qid = String(pick.id);
  st.idx = at >= 0 ? at : qmarkStartIdx(groups, st.qid);
  const m = $('#qmarkModal'); if (m) m.hidden = false;
  renderQmark();
}

function closeQmark() {
  const need = qmarkGroups().length * manualQuestions().length;
  const pending = qmarkPendingCount();
  qmarkReset();
  const m = $('#qmarkModal'); if (m) m.hidden = true;
  saveSettings();   // 把断点续评的落点留住，下次开窗接得上
  renderScores();
  renderStats();
  if (!need) return;
  if (pending) toast('人工判分还有 ' + pending + ' 份待给分（暂按 0 分计入总分），点「人工阅卷」继续', 'warn', 6000);
  else toast('人工判分的题目已全部给分，分数已并入总分与统计', 'ok');
}

function renderQmark() {
  const st = state.qmark;
  const host = $('#qmarkBody');
  const chips = $('#qmarkQids');
  if (!host || !st.open) return;
  const groups = qmarkGroups();
  const qs = qmarkQuestions();
  host.innerHTML = '';
  if (chips) chips.innerHTML = '';
  if (!groups.length || !qs.length) { host.appendChild(el('div', 'empty', '没有可人工阅卷的答卷')); return; }
  if (!qs.some((q) => String(q.qid) === st.qid)) st.qid = String(qs[0].qid);
  if (st.idx > groups.length - 1) st.idx = groups.length - 1;
  if (st.idx < 0) st.idx = 0;
  const group = groups[st.idx];
  const row = qmarkRowOf(group, st.qid);
  const cur = qs.find((q) => String(q.qid) === st.qid);
  const points = row ? (Number(row.points) || 0) : (cur ? cur.points : 0);
  const qCfg = (state.grading.questions || []).find((q) => q && String(q.id) === st.qid) || null;
  st.buf = '';
  st.digit = null;
  st.back = null;
  rememberQmark(group);

  // 顶部题目条：每题带满分与已改份数
  if (chips) {
    qs.forEach((q) => {
      const b = el('button', 'cal-page-tab' + (String(q.qid) === st.qid ? ' active' : ''),
        q.qid + ' 题 · ' + q.points + ' 分 · ' + qmarkSavedCount(q.qid) + '/' + groups.length);
      b.type = 'button';
      b.addEventListener('click', () => {
        // 换题时缩放重置（各题裁图尺寸差得多），份号落到这道题还没给分的那一份
        st.qid = String(q.qid); st.idx = qmarkStartIdx(groups, st.qid);
        st.zoom = 1; st.tx = 0; st.ty = 0; st.panel = ''; st.fitQid = '';
        renderQmark();
      });
      chips.appendChild(b);
    });
  }

  const cols = el('div', 'cal-blind2');

  // 左：作答裁图（缩放 / 拖拽平移）+ 回评 + 看答案
  const left = el('div', 'cal-stage-col');
  // 切份只复位平移、保留放大倍率：上一份放大到 2.0 看清了，下一份不必再放一次。
  // 2.6.x：切份连平移也保留——上一份放大拖到批注处，下一份直接还在视野里。
  const go = (i) => {
    if (i < 0 || i > groups.length - 1) return;
    st.idx = i;
    renderQmark();
  };
  const nav = el('div', 'cal-stage-nav');
  const prev = el('button', 'btn btn-ghost btn-sm', '上一份'); prev.type = 'button'; prev.disabled = st.idx <= 0;
  prev.addEventListener('click', () => go(st.idx - 1));
  const next = el('button', 'btn btn-ghost btn-sm', '下一份'); next.type = 'button'; next.disabled = st.idx >= groups.length - 1;
  next.addEventListener('click', () => go(st.idx + 1));
  nav.append(prev, next);
  nav.appendChild(el('span', 'cal-stage-who',
    '第 ' + (st.idx + 1) + '/' + groups.length + ' 份 · ' + (displayNameOfGroup(group) || group.name)));

  // 两颗浮层开关：回评（跳任一份改分）与看答案（标准答案 / 细则）。同时只开一个，省地方也好认。
  const savedN = qmarkSavedCount(st.qid);
  const bJump = el('button', 'btn btn-ghost btn-sm', '回评 ' + (st.panel === 'jump' ? '▴' : '▾'));
  bJump.type = 'button';
  bJump.title = '按分数回看已给分的份，或跳到还没给分的';
  bJump.setAttribute('aria-expanded', st.panel === 'jump' ? 'true' : 'false');
  bJump.addEventListener('click', () => { st.panel = st.panel === 'jump' ? '' : 'jump'; renderQmark(); });
  const bAns = el('button', 'btn btn-ghost btn-sm', '看答案 ' + (st.panel === 'ans' ? '▴' : '▾'));
  bAns.type = 'button';
  bAns.title = '边阅边核对标准答案与评分细则，不用关窗回题目里看';
  bAns.setAttribute('aria-expanded', st.panel === 'ans' ? 'true' : 'false');
  bAns.addEventListener('click', () => { st.panel = st.panel === 'ans' ? '' : 'ans'; renderQmark(); });
  nav.append(bJump, bAns);
  left.appendChild(nav);

  if (st.panel === 'jump') {
    const box = el('div', 'qmark-jump');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', '回评：跳到任意一份');
    const fl = el('div', 'qmark-jump-filters');
    [['pending', '待给分 ' + (groups.length - savedN)], ['done', '已给分 ' + savedN], ['all', '全部 ' + groups.length]].forEach((f) => {
      const b = el('button', 'cal-page-tab' + (st.jump === f[0] ? ' active' : ''), f[1]);
      b.type = 'button';
      b.addEventListener('click', () => { st.jump = f[0]; renderQmark(); });
      fl.appendChild(b);
    });
    box.appendChild(fl);
    let items = groups.map((g, i) => ({ g, i, s: manualScoreOf(g, st.qid) }))
      .filter((x) => (st.jump === 'pending' ? !x.s : (st.jump === 'done' ? !!x.s : true)));
    // 「全部」把没给的排前面：回评时先看见活，再看见做过的
    if (st.jump === 'all') items = items.filter((x) => !x.s).concat(items.filter((x) => x.s));
    const list = el('div', 'qmark-jump-list');
    list.setAttribute('aria-live', 'polite');
    if (!items.length) list.appendChild(el('div', 'empty', st.jump === 'pending' ? '这道题已经全部给完分' : '还没有给过分的份'));
    items.forEach((x) => {
      const b = el('button', 'qmark-jump-item' + (x.i === st.idx ? ' active' : '') + (x.s ? '' : ' pending'),
        displayNameOfGroup(x.g) || x.g.name);
      b.type = 'button';
      b.appendChild(el('span', 'n', x.s ? (Number(x.s.score) || 0) + ' 分' : '待给分'));
      b.addEventListener('click', () => { st.panel = ''; go(x.i); });
      list.appendChild(b);
    });
    box.appendChild(list);
    left.appendChild(box);
  }

  const stage = el('div', 'cal-stage');
  const applyT = () => {
    const node = stage.querySelector('.qmark-crops') || stage.querySelector('.cal-stage-img');
    if (node) node.style.transform = 'translate(' + st.tx + 'px,' + st.ty + 'px) scale(' + st.zoom + ')';
  };
  const zoomCtl = el('div', 'cal-zoom-ctl');
  const mkBtn = (label, fn) => { const b = el('button', 'btn btn-ghost btn-sm', label); b.type = 'button'; b.addEventListener('click', fn); return b; };
  zoomCtl.append(
    mkBtn('－', () => { st.zoom = Math.max(0.5, st.zoom / 1.2); applyT(); }),
    mkBtn('＋', () => { st.zoom = Math.min(8, st.zoom * 1.2); applyT(); }),
    mkBtn('实际', () => { st.zoom = 1; st.tx = 0; st.ty = 0; st.fitQid = st.qid; applyT(); })
  );
  zoomCtl.appendChild(el('span', 'muted', 'Ctrl+滚轮缩放 · 按住拖拽平移'));
  left.appendChild(zoomCtl);
  stage.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    st.zoom = Math.max(0.5, Math.min(8, st.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1)));
    applyT();
  }, { passive: false });
  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, tx: st.tx, ty: st.ty };
    try { stage.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
    stage.classList.add('grabbing');
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    st.tx = drag.tx + (e.clientX - drag.x); st.ty = drag.ty + (e.clientY - drag.y);
    applyT();
  });
  const endDrag = (e) => {
    if (!drag) return;
    drag = null;
    try { stage.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
    stage.classList.remove('grabbing');
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  stage.appendChild(el('div', 'empty', '正在裁出该题作答…'));
  const stageWrap = el('div', 'qmark-stage-wrap');
  stageWrap.appendChild(stage);
  // 「看答案」浮层：贴在作答图右上角，不挤裁图区，也不用来回关窗对答案。
  if (st.panel === 'ans') {
    const card = el('div', 'qmark-ans');
    card.setAttribute('role', 'note');
    card.appendChild(el('div', 'qmark-ans-head', '第 ' + st.qid + ' 题 · 满分 ' + points + ' 分'));
    const body = el('div', 'qmark-ans-body');
    body.appendChild(el('div', 'qmark-ans-sec', '标准答案'));
    body.appendChild(el('div', 'qmark-ans-text', String((qCfg && qCfg.standard) || '').trim() || '本题没填标准答案'));
    body.appendChild(el('div', 'qmark-ans-sec', '评分细则'));
    body.appendChild(el('div', 'qmark-ans-text', rubricTextOf(qCfg).trim() || '本题没填评分细则'));
    card.appendChild(body);
    stageWrap.appendChild(card);
  }
  left.appendChild(stageWrap);
  const noteEl = el('div', 'qmark-crop-tag');
  left.appendChild(noteEl);
  cols.appendChild(left);

  // 右：给分面板（当前份）。人工判的题不进模型，所以这里没有 AI 初判，也没有「还原」。
  const right = el('div', 'cal-score-col');
  right.appendChild(el('h4', null, '第 ' + st.qid + ' 题 · 满分 ' + points + ' 分'));
  right.appendChild(el('div', 'cal-filled', '已给分 ' + qmarkSavedCount(st.qid) + ' / ' + groups.length + ' 份'));
  if (!row) {
    right.appendChild(el('div', 'empty', '这份答卷里没有这道题，换一份或回题目里确认'));
  } else {
    const saved = !row.pending;
    const tag = el('div', 'qmark-state' + (saved ? '' : ' pending'),
      saved ? '已给分 ' + row.score + ' 分' + (row.reason ? '　' + row.reason : '') : '这份还没给分，暂按 0 分计入');
    right.appendChild(tag);

    const form = el('div', 'cal-score-form');
    const sLine = el('div', 'cal-score-row');
    sLine.appendChild(el('span', 'cal-score-qid', '给分（0 ~ ' + points + '）'));
    const inp = el('input');
    inp.type = 'number'; inp.step = '0.5'; inp.min = '0'; inp.max = String(points);
    inp.placeholder = '点下面的分数，或手输';
    inp.value = saved ? String(row.score) : '';
    sLine.appendChild(inp);
    form.appendChild(sLine);

    const save = (advance, forced) => {
      const raw = forced === undefined ? inp.value.trim() : String(forced);
      // 空着不算给分：漏给和给 0 分是两件事，必须让老师明确点一下。
      if (raw === '') { toast('请先给一个分数，0 分也请点「0」', 'warn'); try { inp.focus(); } catch (e) { /* noop */ } return; }
      const score = Math.max(0, Math.min(points, Number(raw) || 0));
      // 状态跟着分数走：满分记得分、零分记未得分、其余记人工给分，不让老师再选一次。
      const moved = advance && st.idx < groups.length - 1;
      if (moved) { st.idx++; }
      st.buf = '';
      rememberQmark(groups[st.idx]);   // 续评落点先跟着走，qmarkSave 里的 saveSettings 把它存下来
      qmarkSave(group, st.qid, score, qmarkStatusFor(score, points), note.value);
      renderQmark();
    };

    // 常见分值一键点选：0 ~ 15；题分低于 15 只到满分，高于 15 另给一颗「满分」，其余手输。
    const grid = el('div', 'qmark-score-grid');
    const btnOf = new Map();
    const highlight = (v) => btnOf.forEach((b, k) => b.classList.toggle('on', k === v));
    const addScoreBtn = (v, label) => {
      const b = el('button', 'qmark-score-btn', label);
      b.type = 'button';
      b.addEventListener('click', () => {
        inp.value = String(v); highlight(v); st.buf = '';
        if (st.quick) save(true);   // 「点分数就提交」开着：这一步直接把分记上并翻下一份
      });
      btnOf.set(v, b);
      grid.appendChild(b);
    };
    for (let v = 0; v <= Math.min(points, 15); v++) addScoreBtn(v, String(v));
    if (points > 15) addScoreBtn(points, '满分');
    highlight(saved ? Number(row.score) : NaN);
    form.appendChild(grid);
    inp.addEventListener('input', () => { st.buf = ''; highlight(Number(inp.value)); });

    // 数字键直接给分：按几位由满分位数决定，够了位就提交，没够就等回车。
    const maxDigits = String(Math.max(1, Math.floor(points))).length;
    st.digit = (d) => {
      if (st.buf && Number(st.buf + d) > points) { const v0 = Number(st.buf); st.buf = ''; save(true, v0); return; }
      st.buf = (st.buf + d).slice(0, maxDigits);
      const v = Number(st.buf);
      inp.value = String(Math.min(points, v));
      highlight(v);
      if (st.buf.length >= maxDigits || v >= points) save(true, v);
    };
    st.back = () => {
      st.buf = st.buf.slice(0, -1);
      inp.value = st.buf;
      highlight(st.buf === '' ? NaN : Number(st.buf));
    };

    const quick = el('label', 'mini-check');
    const qc = document.createElement('input');
    qc.type = 'checkbox'; qc.checked = !!st.quick;
    qc.addEventListener('change', () => { st.quick = qc.checked; });
    quick.appendChild(qc);
    quick.appendChild(document.createTextNode('点分数就提交并跳下一份'));
    quick.title = '开着时点一下分值就记分并翻下一份；要先写备注就关掉它（只在这次阅卷窗口内有效）';
    form.appendChild(quick);

    const nField = el('div', 'field');
    nField.appendChild(el('span', null, '备注（可留空）'));
    const note = document.createElement('input');
    note.type = 'text';
    note.value = saved ? String(row.reason || '') : '';
    note.placeholder = '例如：步骤分按最终笔迹给';
    nField.appendChild(note);
    form.appendChild(nField);
    right.appendChild(form);

    st.save = () => save(true);

    const foot = el('div', 'cal-foot');
    const bSave = el('button', 'btn btn-next btn-sm', st.idx >= groups.length - 1 ? '保存' : '保存并下一份');
    bSave.type = 'button';
    bSave.addEventListener('click', () => save(true));
    foot.appendChild(bSave);
    right.appendChild(foot);
  }
  cols.appendChild(right);
  host.appendChild(cols);

  // 裁图异步加载：用 token 丢弃过期结果，避免切题 / 切份后串图
  const token = ++st.token;
  const notes = [];
  qmarkCrops(group, st.qid).then(async (res) => {
    if (token !== st.token || !st.open) return;
    stage.innerHTML = '';
    if (res.crops.length) {
      const wrap = el('div', 'qmark-crops' + (res.crops.length > 1 ? ' multi' : ''));
      res.crops.forEach((c, i) => {
        const img = el('img'); img.src = c.dataUrl; img.alt = ''; img.draggable = false;
        wrap.appendChild(img);
        if (res.crops.length > 1) wrap.appendChild(el('div', 'qmark-crop-tag', '第 ' + (i + 1) + ' 块，共 ' + res.crops.length + ' 块'));
      });
      stage.appendChild(wrap);
      // 2.6.x 默认视图「上下对齐界面边框」：每题首帧按舞台高度适配裁图（fit 一次），
      // 之后切份/缩放/拖拽都沿用老师当前状态；「实际」按钮与换题会重新适配。
      // offsetHeight 取的是布局高度，不受当前 transform 影响，无需先复位。
      if (st.fitQid !== st.qid) {
        st.fitQid = st.qid;
        try {
          const imgs = Array.from(wrap.querySelectorAll('img'));
          await Promise.all(imgs.map((im) => (im.decode ? im.decode().catch(() => {}) : Promise.resolve())));
          if (token !== st.token || !st.open) return;
          const contentH = wrap.offsetHeight || 1;
          const fit = stage.clientHeight > 40 ? (stage.clientHeight - 12) / contentH : 1;
          st.zoom = Math.max(0.5, Math.min(8, fit));
        } catch (e) { /* 量不到就保持默认倍率 */ }
      }
      applyT();
    } else {
      const pages = Array.isArray(row && row.pages) ? row.pages : [];
      const page = res.page || (pages.length ? Math.max(1, Math.round(Number(pages[0]) || 1)) : 1);
      const file = group.files[page - 1] || group.files[0] || null;
      const url = await qmarkPageDataUrl(file);
      if (token !== st.token || !st.open) return;
      stage.innerHTML = '';
      if (url) {
        const img = el('img', 'cal-stage-img'); img.src = url; img.alt = ''; img.draggable = false;
        stage.appendChild(img);
        notes.push('未圈定该题答题区，显示整页');
        applyT();
      } else {
        stage.appendChild(el('div', 'empty', '这份答卷的原图已不在内存，无法显示作答'));
      }
    }
    if (res.degraded.length) notes.push(res.degraded.join('；'));
    noteEl.textContent = notes.join('；');
  }).catch(() => {
    if (token !== st.token || !st.open) return;
    stage.innerHTML = '';
    stage.appendChild(el('div', 'empty', '裁图失败，可点「上一份 / 下一份」重试'));
  });

  const focusInput = right.querySelector('input[type=number]');
  if (focusInput) { try { focusInput.focus(); focusInput.select(); } catch (e) { /* noop */ } }
}

function bindQmarkKeys() {
  const m = $('#qmarkModal');
  if (!m) return;
  m.addEventListener('keydown', (e) => {
    const st = state.qmark;
    if (!st.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      // Esc 一层层收：先收答案浮层 / 回评面板，再关窗
      if (st.panel) { st.panel = ''; renderQmark(); return; }
      closeQmark();
      return;
    }
    const t = e.target || {};
    const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT';
    // 数字键直接给分：焦点不在输入框里也能敲，回车提交
    if (/^[0-9]$/.test(e.key) && !typing && st.digit) { e.preventDefault(); st.digit(e.key); return; }
    if (e.key === 'Backspace' && !typing && st.buf && st.back) { e.preventDefault(); st.back(); return; }
    if (e.key === 'Enter') {
      // 分数按钮与输入框上回车 = 保存并下一份；其余按钮（关闭 / 上下份 / 浮层开关）照常响应自己。
      if (t && t.tagName === 'BUTTON' && !t.classList.contains('qmark-score-btn')) return;
      e.preventDefault();
      if (st.save) st.save();
    }
  });
}

/* ------------------------- 统计 ------------------------- */

/* S5：逐题表排序模式（运行时，不持久化）：'rate' 按得分率，'loss' 按失分人数占比。 */
let statsQSort = 'rate';

/** S2：一份答题卡的整卷满分（用于识别缺考/异常卷）。 */
function groupFullScore(g) { return scoreSummary(combinedResults(g)).total.full; }

/**
 * S2：实考口径。把已阅卷的卷分成三堆：
 *  - active：满分 > 0 且成绩为有限数，计入所有统计；
 *  - absent：满分 ≤ 0（缺考/空白卷），只计数不进统计；
 *  - abnormal：满分 > 0 但成绩算出 NaN（异常卷），只计数不进统计。
 * 只用于统计展示，绝不改动判分与成绩。
 * 第四堆 failed 是判分失败、整卷没有结果的卡（A3）：它们进不了 doneGroups，
 * 不算进来就会「均分虚高 + 失败计数恒 0」，老师从数据上看不出有人没判上。
 */
function statsCohort() {
  const all = doneGroups();
  const active = [], absent = [], abnormal = [], partial = [];
  all.forEach((g) => {
    const rows=combinedResults(g);
    const s = scoreSummary(rows);
    if (['error','partial'].includes(groupResult(g)?.status) || groupOmrResult(g)?.status==='error' ||
        rows.some(r=>r.pending || r.ungraded || (!r.edited && (r.gradeMissing || ['missing','unparsed'].includes(r.zeroReason)))) ||
        window.WYReports?.incomplete?.(g,rows)) partial.push(g);
    else if (!(s.total.full > 0)) absent.push(g);
    else if (!Number.isFinite(s.total.score)) abnormal.push(g);
    else active.push(g);
  });
  return { all, active, absent, abnormal, partial, failed: failedGroups() };
}

/** S4：班级 × 汇总指标对比表；数据源 combinedResults + scoreSummary 按 className 分组。 */
function renderClassCompareTable(box, active) {
  const t = el('h3', null, '班级 × 汇总指标');
  t.style.marginTop = '18px';
  box.appendChild(t);
  const st = state.stats;
  const byClass = new Map();
  const keyOf = (g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const cls = cleanIdentityPart((res && (res.className || res.class)) || '');
    return cls || '未分班';
  };
  active.forEach((g) => {
    const k = keyOf(g);
    if (!byClass.has(k)) byClass.set(k, []);
    byClass.get(k).push(g);
  });
  const rowOf = (label, groups) => {
    const sums = groups.map((g) => scoreSummary(combinedResults(g)));
    const totals = sums.map((s) => s.total.score);
    const fulls = sums.map((s) => s.total.full);
    const rates = totals.map((t2, i) => fulls[i] ? t2 / fulls[i] : 0);
    const n = groups.length || 1;
    const avg = totals.reduce((a, b) => a + b, 0) / n;
    const avgRate = fulls.reduce((a, b) => a + b, 0) ? totals.reduce((a, b) => a + b, 0) / fulls.reduce((a, b) => a + b, 0) : 0;
    const pass = rates.filter((r) => r >= st.passLine).length;
    const exc = rates.filter((r) => r >= st.excellentLine).length;
    const objAvg = sums.reduce((a, s) => a + s.objective.score, 0) / n;
    const subjAvg = sums.reduce((a, s) => a + s.subjective.score, 0) / n;
    const absent = groups.filter((g) => !(scoreSummary(combinedResults(g)).total.full > 0)).length;
    return { label, n: groups.length, absent, avg, avgRate, pass, exc, objAvg, subjAvg };
  };
  const classes = Array.from(byClass.keys()).sort((a, b) => a.localeCompare(b));
  const rows = classes.map((c) => rowOf(c, byClass.get(c)));
  rows.push(rowOf('全年级', active)); // 合计行
  const wrap = el('div', 'table-wrap');
  const tbl = el('table', 'class-compare-table');
  tbl.innerHTML = '<thead><tr><th>班级</th><th>实考人数</th><th>缺考数</th><th>平均分</th><th>平均得分率</th>'
    + '<th>及格率</th><th>优秀率</th><th>客观题均分</th><th>主观题均分</th></tr></thead>';
  const tb = el('tbody');
  rows.forEach((r, i) => {
    const tr = el('tr', i === rows.length - 1 ? 'class-total-row' : '');
    tr.appendChild(el('td', null, r.label));
    tr.appendChild(el('td', null, String(r.n)));
    tr.appendChild(el('td', null, String(r.absent)));
    tr.appendChild(el('td', null, r.avg.toFixed(1)));
    tr.appendChild(el('td', null, Math.round(r.avgRate * 100) + '%'));
    tr.appendChild(el('td', null, Math.round((r.pass / (r.n || 1)) * 100) + '%'));
    tr.appendChild(el('td', null, Math.round((r.exc / (r.n || 1)) * 100) + '%'));
    tr.appendChild(el('td', null, r.objAvg.toFixed(1)));
    tr.appendChild(el('td', null, r.subjAvg.toFixed(1)));
    tb.appendChild(tr);
  });
  tbl.appendChild(tb);
  wrap.appendChild(tbl);
  box.appendChild(wrap);
}

/** S3：把当前统计阈值回填到「全局设置 → 统计口径」控件。 */
function renderStatsSettings() {
  [['cfgPassLine', 'passLine', 'cfgPassLinePct'],
    ['cfgExcellentLine', 'excellentLine', 'cfgExcellentLinePct'],
    ['cfgWeakThreshold', 'weakThreshold', 'cfgWeakThresholdPct']].forEach(([id, key, pctId]) => {
    const i = $('#' + id); if (i) i.value = state.stats[key];
    const p = $('#' + pctId); if (p) p.textContent = Math.round(state.stats[key] * 100) + '%';
  });
  const m = $('#cfgMinQuestions'); if (m) m.value = state.stats.minQuestions;
}

/** S3：统计口径控件改动即写回设置并重算统计/薄弱（只影响展示判定，不动成绩）。 */
function bindStatsSettings() {
  const bind = (id, key, pctId, ratio) => {
    const i = $('#' + id); if (!i) return;
    i.addEventListener('change', () => {
      let v = Number(i.value);
      if (ratio) v = clampRatio(v, state.stats[key]);
      else v = Math.max(1, Math.min(50, v || state.stats[key]));
      state.stats[key] = v;
      if (pctId) { const p = $('#' + pctId); if (p) p.textContent = Math.round(v * 100) + '%'; }
      saveSettings(); renderStats(); renderWeakness();
    });
  };
  bind('cfgPassLine', 'passLine', 'cfgPassLinePct', true);
  bind('cfgExcellentLine', 'excellentLine', 'cfgExcellentLinePct', true);
  bind('cfgWeakThreshold', 'weakThreshold', 'cfgWeakThresholdPct', true);
  bind('cfgMinQuestions', 'minQuestions', null, false);
}

/**
 * 逐题得分率聚合（S5 的数据层，抽出来是为了能脱开 DOM 单测）。
 *
 * 每份卷的结果先按题号建索引再查，绝不按数组下标对齐：单份重阅、漏识别补题、跨批合并
 * 都可能让两份卷的 results 顺序或条数不同，按下标取就会把 A 卷第 3 题的分数记到 B 卷
 * 第 4 题上，逐题得分率直接误导讲评取舍（v1.7.7 审计 A4）。
 * @param {Array} groups 参与统计的答题卡
 * @param {Function} resultsOf group → 判分结果数组
 * @returns {Array<{q,rate,hinted,lossRatio,disc,n}>} 以第一份卷的题序为骨架
 */
function resultKey(row) { return JSON.stringify([row._category || 'subjective',String(row.qid)]); }
function reportColumns(people, subjectiveOnly=false) {
  const columns = new Map(), names = new Map();
  for (const p of people) for (const r of p.results) {
    if (subjectiveOnly && r._category === 'objective') continue;
    const key = resultKey(r);
    if (columns.has(key)) continue;
    const num = window.Xlsx.qidToNumber(r.qid) ?? String(r.qid);
    columns.set(key,{key,num,category:r._category,id:String(r.qid)});
    names.set(String(num),(names.get(String(num)) || 0)+1);
  }
  const sorted = [...columns.values()].sort((a,b) => a.category!==b.category
    ? (a.category==='objective' ? -1 : 1) : a.id.localeCompare(b.id,'zh',{numeric:true}));
  for (const q of sorted) if (names.get(String(q.num))>1)
    q.num = (q.category==='objective'?'客观 ':'主观 ') + q.id;
  return sorted;
}
function perQuestionStats(groups, resultsOf) {
  const union = new Map();
  const byQid = groups.map((g) => {
    const m = new Map();
    (resultsOf(g) || []).forEach((r) => {
      if (r && r.qid !== undefined && r.qid !== null) { m.set(resultKey(r), r); union.set(resultKey(r), r); }
    });
    return m;
  });
  return [...union.values()].map((q) => {
    let got = 0, full = 0, hinted = 0, lowN = 0, n = 0;
    const key = resultKey(q);
    byQid.forEach((m) => {
      const rr = m.get(key);
      if (!rr) return;
      n++;
      const rscore = Number(rr.score) || 0, rpoints = Number(rr.points) || 0;
      got += rscore; full += rpoints;
      if (rpoints > 0 && rscore / rpoints < 0.4) lowN++;
      if (rr.needsAttention) hinted++;
    });
    const rate = full ? got / full : 0;
    const lossRatio = n ? lowN / n : 0;
    // 全班全对或全错的题没有区分价值，渲染时灰显
    return { q, rate, hinted, lossRatio, disc: (rate >= 0.999 || rate <= 0.001), n };
  });
}

function renderStats() {
  const box = $('#statsBody');
  box.innerHTML = '';
  const done = doneGroups();
  if (!done.length) { box.appendChild(el('div', 'empty', '完成阅卷后生成统计')); return; }

  const st = state.stats;
  const cohort = statsCohort();
  const active = cohort.active;

  // S2：顶部单独一行缺考/异常/未判分提示（学情只提示，不设门禁、不影响成绩）
  const metaRow = el('div', 'stats-cohort-note');
  metaRow.textContent = `实考 ${active.length} 人 · 部分失败 ${cohort.partial.length} 卷 · 缺考 ${cohort.absent.length} 人 · 异常 ${cohort.abnormal.length} 卷 · 未判分 ${cohort.failed.length} 卷`
    + ((cohort.absent.length + cohort.abnormal.length + cohort.failed.length)
      ? `（均分按已判分的 ${active.length} 人计；缺考、异常与未判分卷不进下方均分、最高最低、及格率、优秀率与分布）` : '');
  box.appendChild(metaRow);
  // 人工判分没给完时，明说这些卷暂时按 0 分计，避免老师把偏低的均分当成真实水平
  const pendingN = qmarkPendingCount();
  if (pendingN) metaRow.appendChild(el('div', 'stats-pending-note',
    '人工判分还有 ' + pendingN + ' 份没给分，已按 0 分计入 —— 下面的均分、及格率都会偏低，给完分自动更新'));
  if (!active.length) { box.appendChild(el('div', 'empty', '全部为缺考 / 异常 / 未判分卷，暂无可统计的实考数据')); return; }

  const sums = active.map((g) => scoreSummary(combinedResults(g)));
  const totals = sums.map((s) => s.total.score);
  const fulls = sums.map((s) => s.total.full);
  const rates = totals.map((t, i) => fulls[i] ? t / fulls[i] : 0);
  const avg = totals.reduce((a, b) => a + b, 0) / totals.length;
  const avgRate = fulls.reduce((a, b) => a + b, 0) ? totals.reduce((a, b) => a + b, 0) / fulls.reduce((a, b) => a + b, 0) : 0;
  const passN = rates.filter((r) => r >= st.passLine).length;
  const excellentN = rates.filter((r) => r >= st.excellentLine).length;
  const objAvg = sums.reduce((a, s) => a + s.objective.score, 0) / active.length;
  const subjAvg = sums.reduce((a, s) => a + s.subjective.score, 0) / active.length;

  const grid = el('div', 'stat-grid');
  const card = (k, v, sub) => {
    const c = el('div', 'score-card');
    c.appendChild(el('div', 'k', k));
    const vv = el('div', 'v'); vv.textContent = v;
    if (sub) vv.appendChild(el('small', null, ' ' + sub));
    c.appendChild(vv);
    return c;
  };
  grid.appendChild(card('实考人数', String(active.length), cohort.absent.length ? `缺考 ${cohort.absent.length}` : ''));
  grid.appendChild(card('客观题平均', objAvg.toFixed(1)));
  grid.appendChild(card('主观题平均', subjAvg.toFixed(1)));
  grid.appendChild(card('平均分', avg.toFixed(1)));
  grid.appendChild(card('平均得分率', Math.round(avgRate * 100) + '%'));
  grid.appendChild(card('最高分', String(Math.max(...totals)), '/ ' + Math.max(...fulls)));
  grid.appendChild(card('最低分', String(Math.min(...totals)), '/ ' + Math.min(...fulls)));
  grid.appendChild(card('及格率(' + Math.round(st.passLine * 100) + '%)', Math.round((passN / active.length) * 100) + '%'));
  grid.appendChild(card('优秀率(' + Math.round(st.excellentLine * 100) + '%)', Math.round((excellentN / active.length) * 100) + '%'));
  box.appendChild(grid);

  // S3：直方图按得分率分桶，x 轴百分比区间，纵轴人数 + 柱顶标注，桶数可选并持久化
  const buckets = st.histBuckets || 6;
  const counts = new Array(buckets).fill(0);
  rates.forEach((r) => { const b = Math.min(buckets - 1, Math.floor(r * buckets)); counts[b] += 1; });
  const maxC = Math.max(1, ...counts);
  const bucketCtl = el('div', 'hist-buckets');
  bucketCtl.appendChild(el('span', 'hist-buckets-label', '分桶：'));
  [5, 6, 10].forEach((n) => {
    const b = el('button', 'btn btn-ghost btn-sm' + (n === buckets ? ' active' : ''), n + ' 桶');
    b.type = 'button';
    b.addEventListener('click', () => { state.stats.histBuckets = n; saveSettings(); renderStats(); });
    bucketCtl.appendChild(b);
  });
  box.appendChild(bucketCtl);
  const hist = el('div', 'hist');
  counts.forEach((c, i) => {
    const col = el('div', 'hist-col');
    col.appendChild(el('div', 'hist-n', String(c)));
    const lo = Math.round((i / buckets) * 100), hi = Math.round(((i + 1) / buckets) * 100);
    const bar = el('div', 'hist-bar' + (lo >= Math.round(st.passLine * 100) ? ' pass' : ''));
    bar.style.height = Math.round((c / maxC) * 110) + 'px';
    col.appendChild(bar);
    col.appendChild(el('div', 'hist-x', lo + '-' + hi + '%'));
    hist.appendChild(col);
  });
  box.appendChild(hist);

  // S5：逐题得分率 + 高失分标记（得分率 < 40% 的人数占比），可排序，无区分价值灰显
  const qTitle = el('h3', null, '逐题得分率');
  qTitle.style.marginTop = '18px';
  box.appendChild(qTitle);
  const sortCtl = el('div', 'qstat-sort');
  const mkSort = (mode, label) => {
    const b = el('button', 'btn btn-ghost btn-sm' + (statsQSort === mode ? ' active' : ''), label);
    b.type = 'button';
    b.addEventListener('click', () => { statsQSort = mode; renderStats(); });
    return b;
  };
  sortCtl.appendChild(el('span', 'hist-buckets-label', '排序：'));
  sortCtl.appendChild(mkSort('rate', '按得分率'));
  sortCtl.appendChild(mkSort('loss', '按失分人数'));
  box.appendChild(sortCtl);

  // 2.8.x 密排改版：客观/主观分组，每题一小格（qid+得分率+迷你条+角标），
  // 完整信息进悬停提示；排序按钮在组内各自生效。
  const qRows = perQuestionStats(active, combinedResults);
  const sortRows = (arr) => arr.slice().sort((a, b) => (statsQSort === 'loss'
    ? (b.lossRatio - a.lossRatio || a.rate - b.rate)
    : (a.rate - b.rate)));
  [['客观题', qRows.filter((x) => x.q._category === 'objective')],
   ['主观题', qRows.filter((x) => x.q._category !== 'objective')]].forEach(([cat, rows]) => {
    if (!rows.length) return;
    box.appendChild(el('div', 'qstat-cat', cat + ' · ' + rows.length + ' 题'));
    const grid = el('div', 'qstat-grid');
    sortRows(rows).forEach((item) => {
      const { q, rate, hinted, lossRatio, disc, n } = item;
      const cell = el('div', 'qstat-cell' + (disc ? ' qstat-nodisc' : ''));
      const top = el('div', 'qstat-top');
      top.appendChild(el('span', 'qstat-qid', String(q.qid)));
      const pct = el('span', 'qstat-pct' + (rate < st.weakThreshold ? ' bad' : ''), Math.round(rate * 100) + '%');
      top.appendChild(pct);
      cell.appendChild(top);
      const barWrap = el('div', 'qstat-bar');
      const fill = el('div', 'qstat-fill');
      fill.style.width = Math.round(rate * 100) + '%';
      if (rate < st.weakThreshold) fill.style.background = 'var(--danger)';
      barWrap.appendChild(fill);
      cell.appendChild(barWrap);
      const tags = el('div', 'qstat-tags');
      if (lossRatio > 0) {
        const lossEl = el('span', 'qstat-loss', '高失分 ' + Math.round(lossRatio * 100) + '%');
        lossEl.title = '该题得分率低于 40% 的人数占比（失分人数占比，不是难题率）';
        tags.appendChild(lossEl);
      }
      if (disc) tags.appendChild(el('span', 'qstat-flat-tag', '无区分'));
      if (hinted) {
        const hintBtn = el('button', 'qstat-hint-link', '提示 ' + hinted);
        hintBtn.type = 'button';
        hintBtn.title = hinted + ' 份有提示：点击到评分结果，只显示需要人工留意的答题卡';
        hintBtn.addEventListener('click', () => {
          state.scoreHintsOnly = true;
          const search = $('#scoreStudentSearch');
          if (search) search.value = '';
          switchModule('grading', { intent: 'system' });
          applyPane('grading', 'scores', { intent: 'system' });
        });
        tags.appendChild(hintBtn);
      }
      cell.appendChild(tags);
      cell.title = '第 ' + q.qid + ' 题（' + cat + '）：得分率 ' + Math.round(rate * 100) + '% · '
        + n + ' 份参与 · 高失分人数占比 ' + Math.round(lossRatio * 100) + '%'
        + (hinted ? ' · ' + hinted + ' 份有提示' : '') + (disc ? ' · 无区分价值' : '');
      grid.appendChild(cell);
    });
    box.appendChild(grid);
  });

  // S4：班级 × 汇总指标对比表（本面板第一次真正实现"班级统计"标题）
  renderClassCompareTable(box, active);

  // 学生成绩明细（按实考人群）
  const t2 = el('h3', null, '成绩明细');
  t2.style.marginTop = '18px';
  box.appendChild(t2);
  const wrap = el('div', 'table-wrap');
  const tbl = el('table');
  tbl.innerHTML = '<thead><tr><th>文件</th><th>班级</th><th>学号</th><th>姓名</th><th>客观题</th><th>主观题</th><th>总分</th><th>满分</th><th>得分率</th><th>未得分</th><th>提示数</th></tr></thead>';
  const tb = el('tbody');
  active.forEach((g, i) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    const s = sums[i];
    const t = totals[i], fs = fulls[i];
    const tr = el('tr');
    tr.appendChild(el('td', null, displayNameOfGroup(g) + (g.files.length > 1 ? `（${g.files.length} 页）` : '')));
    tr.appendChild(el('td', null, cleanIdentityPart((res && (res.className || res.class)) || '') || '未分班'));
    tr.appendChild(el('td', null, (res && res.studentId) || '—'));
    tr.appendChild(el('td', null, (res && res.studentName) || '—'));
    tr.appendChild(el('td', null, s.objective.count ? `${s.objective.score}/${s.objective.full}` : '—'));
    tr.appendChild(el('td', null, s.subjective.count ? `${s.subjective.score}/${s.subjective.full}` : '—'));
    tr.appendChild(el('td', null, String(t)));
    tr.appendChild(el('td', null, String(fs)));
    tr.appendChild(el('td', null, fs ? Math.round((t / fs) * 100) + '%' : '—'));
    tr.appendChild(el('td', null, String(rs.filter((r) => r.status === 'wrong').length)));
    tr.appendChild(el('td', null, String(rs.filter((r) => r.needsAttention).length)));
    tb.appendChild(tr);
  });
  tbl.appendChild(tb);
  wrap.appendChild(tbl);
  box.appendChild(wrap);
}

/* ------------------------- 薄弱知识点分析（1.1.6） ------------------------- */

/** 把 combinedResults 逐题结果转成统计模块要的 {qid, score, full}。 */
function weaknessResults(group) {
  return combinedResults(group).map((r) => ({
    qid: String(r.qid ?? '').trim(),
    score: Number(r.score) || 0,
    full: Number(r.points ?? r.full) || 0
  }));
}

/** 整体薄弱表 + 个人薄弱表；纯本地计算，不调模型、不改成绩。 */
function renderWeakness() {
  const box = $('#weaknessBody');
  if (!box) return;
  box.innerHTML = '';
  const done = doneGroups();
  const questions = state.grading.questions || [];
  const hasKp = questions.some((q) => q && q.knowledgePoints && (q.knowledgePoints.primary || q.knowledgePoints.secondary));
  if (!done.length || !hasKp) {
    box.appendChild(el('div', 'empty', done.length
      ? '还没有知识点标签。请在助手里点「生成知识点标签」，或在题目编辑里手动填写。'
      : '完成阅卷并标注知识点后生成薄弱分析'));
    return;
  }
  const KS = window.KnowledgeStats;
  if (!KS) { box.appendChild(el('div', 'empty', '统计模块未载入，请刷新页面')); return; }

  // 整体表：全班逐题结果汇总（S1：只 primary 参与判定；S3：阈值取设置）
  const opts = { weakThreshold: state.stats.weakThreshold, minQuestions: state.stats.minQuestions };
  const allResults = [];
  done.forEach((g) => weaknessResults(g).forEach((r) => allResults.push(r)));
  const overallAll = KS.aggregate(questions, allResults, opts);
  const overall = overallAll.filter((r) => r.role === 'primary');
  const secondaryOnly = overallAll.filter((r) => r.role === 'secondary');
  const makeTable = (title, rows, withStudent) => {
    box.appendChild(el('h3', 'weak-table-title', title));
    if (!rows.length) { box.appendChild(el('div', 'empty', '暂无可统计的数据')); return; }
    const wrap = el('div', 'table-wrap');
    const tbl = el('table', 'weak-table');
    const head = el('tr');
    [withStudent ? '学生' : '', '知识点', '得分/满分', '题数', '得分率', '判定'].filter(Boolean)
      .forEach((h) => head.appendChild(el('th', null, h)));
    tbl.appendChild(el('thead')).appendChild(head);
    const tb = el('tbody');
    rows.forEach((r) => {
      const tr = el('tr');
      tr.tabIndex = 0; tr.setAttribute('role', 'row'); // U4：薄弱表行可 Tab 聚焦
      if (withStudent) tr.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const g = doneGroups().find((x) => displayNameOfGroup(x) === r.student);
        if (g) { setScoreStudent(g.id); switchModule('grading', { intent: 'system' }); applyPane('grading', 'scores', { intent: 'system' }); }
      });
      if (withStudent) tr.appendChild(el('td', null, r.student || ''));
      tr.appendChild(el('td', null, r.knowledge));
      tr.appendChild(el('td', null, r.got + ' / ' + r.full));
      tr.appendChild(el('td', null, String(r.count)));
      tr.appendChild(el('td', null, Math.round(r.rate * 100) + '%'));
      const verdict = !r.enough ? '样本不足' : (r.weak ? '薄弱' : '正常');
      const cell = el('td', 'weak-verdict ' + (r.weak ? 'bad' : (r.enough ? 'ok' : 'muted')));
      cell.appendChild(el('span', null, verdict));
      tr.appendChild(cell);
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    wrap.appendChild(tbl);
    box.appendChild(wrap);
  };
  makeTable('整体薄弱表（仅主知识点）', overall, false);

  // S1：次要知识点仅作关联提示，单列展示，不混进薄弱判定
  if (secondaryOnly.length) {
    box.appendChild(el('h3', 'weak-table-title', '次要知识点关联（仅提示，不判薄弱）'));
    const swrap = el('div', 'table-wrap');
    const stbl = el('table', 'weak-table weak-secondary-table');
    stbl.innerHTML = '<thead><tr><th>知识点</th><th>关联次数</th><th>关联题号</th></tr></thead>';
    const stb = el('tbody');
    secondaryOnly.forEach((r) => {
      const tr = el('tr');
      tr.appendChild(el('td', null, r.knowledge));
      tr.appendChild(el('td', null, String(r.relatedCount)));
      tr.appendChild(el('td', null, (r.relatedQuestions || []).join('、')));
      stb.appendChild(tr);
    });
    stbl.appendChild(stb);
    swrap.appendChild(stbl);
    box.appendChild(swrap);
  }

  // S6：班级 × primary 知识点三档矩阵（红/黄/绿；样本不足显示"—"不判红）
  renderClassKnowledgeMatrix(box, questions, opts);

  // 个人表：逐学生，列出得分率最低的知识点（仅 primary；单个学生样本量不够判薄弱）
  const personal = [];
  done.forEach((g) => {
    const name = displayNameOfGroup(g);
    KS.aggregate(questions, weaknessResults(g), opts)
      .filter((r) => r.role === 'primary')
      .map((r) => ({ ...r, student: name }))
      .forEach((r) => personal.push(r));
  });
  const searchEl = $('#weaknessNameSearch');
  const term = searchEl ? String(searchEl.value || '').trim().toLowerCase() : '';
  const shown = term ? personal.filter((r) => String(r.student || '').toLowerCase().indexOf(term) >= 0) : personal;
  makeTable('个人薄弱表' + (term ? '（姓名含「' + term + '」）' : ''), shown, true);
  window.__weaknessSnapshot = { overall, personal };
}

/**
 * S6：班级 × 主知识点矩阵。单元格按得分率渲染红/黄/绿三档（阈值取薄弱阈值与优秀线），
 * 悬停/点击显示精确得分率与涉及题数；样本不足最小判定题数时显示"—·样本不足"，不渲染红色。
 */
function renderClassKnowledgeMatrix(box, questions, opts) {
  const KS = window.KnowledgeStats;
  if (!KS) return;
  const done = doneGroups();
  const primaries = [];
  questions.forEach((q) => {
    const p = q && q.knowledgePoints && String(q.knowledgePoints.primary || '').trim();
    if (p && primaries.indexOf(p) < 0) primaries.push(p);
  });
  if (!primaries.length) return;
  const keyOf = (g) => {
    const res = groupResult(g) || groupOmrResult(g);
    return cleanIdentityPart((res && (res.className || res.class)) || '') || '未分班';
  };
  const classes = [];
  const byClass = new Map();
  done.forEach((g) => {
    const k = keyOf(g);
    if (!byClass.has(k)) { byClass.set(k, []); classes.push(k); }
    byClass.get(k).push(g);
  });
  classes.sort((a, b) => a.localeCompare(b));
  const weak = opts.weakThreshold, exc = state.stats.excellentLine, minQ = opts.minQuestions;
  const cellOf = (groups, kp) => {
    const res = [];
    groups.forEach((g) => weaknessResults(g).forEach((r) => {
      const q = questions.find((x) => x && String(x.id).trim() === r.qid);
      if (q && q.knowledgePoints && String(q.knowledgePoints.primary || '').trim() === kp) res.push(r);
    }));
    const agg = KS.aggregate(questions, res, opts).find((x) => x.knowledge === kp);
    if (!agg || agg.count < minQ) return { state: 'insufficient', text: '—', title: '样本不足' };
    const rate = agg.rate;
    const tier = rate < weak ? 'red' : (rate >= exc ? 'green' : 'yellow');
    return { state: tier, text: Math.round(rate * 100) + '%', title: kp + '：得分率 ' + Math.round(rate * 100) + '%，涉及 ' + agg.count + ' 题' };
  };
  box.appendChild(el('h3', 'weak-table-title', '班级 × 知识点矩阵（红<薄弱阈值 · 黄 · 绿≥优秀线 · —样本不足）'));
  const wrap = el('div', 'table-wrap kp-matrix-wrap');
  const tbl = el('table', 'kp-matrix');
  const head = el('tr');
  head.appendChild(el('th', null, '班级'));
  primaries.forEach((p) => head.appendChild(el('th', null, p)));
  tbl.appendChild(el('thead')).appendChild(head);
  const tb = el('tbody');
  classes.forEach((c) => {
    const tr = el('tr');
    tr.appendChild(el('td', null, c));
    primaries.forEach((p) => {
      const cell = cellOf(byClass.get(c), p);
      const td = el('td', 'kp-cell ' + cell.state, cell.text);
      td.title = cell.title;
      tr.appendChild(td);
    });
    tb.appendChild(tr);
  });
  tbl.appendChild(tb);
  wrap.appendChild(tbl);
  box.appendChild(wrap);
}

/** 导出薄弱表 CSV（沿用现有导出风格，零依赖）。 */
function exportWeaknessCsv() {
  const snap = window.__weaknessSnapshot;
  if (!snap || (!snap.overall.length && !snap.personal.length)) {
    toast('暂无可导出的薄弱数据', 'err'); return;
  }
  const lines = ['整体薄弱表'];
  lines.push('知识点,得分,满分,题数,得分率,判定');
  snap.overall.forEach((r) => lines.push([
    r.knowledge, r.got, r.full, r.count, Math.round(r.rate * 100) + '%',
    !r.enough ? '样本不足' : (r.weak ? '薄弱' : '正常')
  ].map(csvEscape).join(',')));
  lines.push('', '个人薄弱表');
  lines.push('学生,知识点,得分,满分,题数,得分率,判定');
  snap.personal.forEach((r) => lines.push([
    r.student, r.knowledge, r.got, r.full, r.count, Math.round(r.rate * 100) + '%',
    !r.enough ? '样本不足' : (r.weak ? '薄弱' : '正常')
  ].map(csvEscape).join(',')));
  download('薄弱知识点分析-' + (state.currentTask ? state.currentTask.examName : '未命名') + '.csv', lines.join('\n'), 'text/csv;charset=utf-8');
  toast('薄弱表已导出', 'ok');
}

/** 导出薄弱表 Excel（1.1.9）：整体表 + 个人表两个 sheet，零依赖复用 window.Xlsx.build。 */
function exportWeaknessExcel() {
  const snap = window.__weaknessSnapshot;
  if (!snap || !snap.overall.length) { toast('暂无可导出的薄弱数据', 'err'); return; }
  const X = window.Xlsx;
  if (!X || typeof X.build !== 'function') { toast('Excel 模块未加载，请刷新页面', 'err'); return; }

  // Sheet 1：整体表（与界面一致）
  const overallRows = [['知识点', '得分', '满分', '题数', '得分率', '判定']];
  snap.overall.forEach((r) => overallRows.push([
    r.knowledge, r.got, r.full, r.count, Math.round(r.rate * 100) + '%',
    !r.enough ? '样本不足' : (r.weak ? '薄弱' : '正常')
  ]));

  // Sheet 2：个人表——一行一个学生，取得分率最低的前 5 个知识点（不只看 weak，单人样本不足）
  const byStudent = new Map();
  snap.personal.forEach((r) => {
    const name = String(r.student || '').trim() || '未署名';
    if (!byStudent.has(name)) byStudent.set(name, []);
    byStudent.get(name).push(r);
  });
  const personalRows = [['姓名', '低点1', '低点2', '低点3', '低点4', '低点5']];
  byStudent.forEach((list, name) => {
    const top = list.slice().sort((a, b) => a.rate - b.rate).slice(0, 5);
    const row = [name];
    for (let i = 0; i < 5; i++) {
      const r = top[i];
      row.push(r ? r.knowledge + '（' + Math.round(r.rate * 100) + '%）' : '');
    }
    personalRows.push(row);
  });

  try {
    const bytes = X.build({
      sheets: [
        { name: '整体薄弱表', rows: overallRows, headerRows: 1, grid: true },
        { name: '个人薄弱表', rows: personalRows, headerRows: 1, grid: true }
      ]
    });
    download('薄弱知识点分析-' + (state.currentTask ? state.currentTask.examName : '未命名') + '.xlsx',
      bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    toast('薄弱分析 Excel 已导出', 'ok');
  } catch (e) {
    logUiError('Excel 导出', e);
    toast('成绩表导出失败。请关闭已打开的同名 Excel 文件，确认下载位置可写后重试。', 'err', 7000);
  }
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

/** 把一次「测试连接」的后端结果，整理成主模型 / 识别专用两行提示。 */
function describeModelTest(data) {
  const demo = data.channel === 'demo';
  const rc = data.recognition || {};
  const main = demo
    ? '主模型：演示通道正常，不发起外部请求'
    : (data.ok
        ? '主模型：连接成功，' + String(data.sample || '模型已响应')
        : '主模型：连接失败，请检查接口地址、模型名称和密钥');
  const recogTested = !demo && !!rc.configured && rc.skipped !== true;
  let recogLine;
  if (demo) recogLine = '识别专用：演示通道无需测试';
  else if (!rc.configured) recogLine = '识别专用：未单独设置，沿用主模型';
  else if (!recogTested) recogLine = '识别专用：' + String(rc.message || '本次未测试');
  else if (rc.ok) recogLine = '识别专用：连接成功，' + String(rc.sample || '模型已响应');
  else recogLine = '识别专用：连接失败，请检查识别接口的地址、模型名称和密钥';
  const kind = !demo && !data.ok ? 'err' : (recogTested && rc.ok === false ? 'warn' : 'ok');
  return { text: main + '\n' + recogLine, kind, recogLine, recog: rc, recogTested };
}

async function testModel() {
  readChannelForm();
  const btn = $('#btnTestModel');
  btn.disabled = true;
  setNotice('正在测试连接（主模型与识别专用各测一次）…', '', 'channel');
  try {
    const data = await withBusy('正在检测模型连接…', async () => {
      const res = await fetch('/api/test-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: routeModel('test') })
      });
      return await res.json();
    });
    const out = describeModelTest(data);
    state.runtime.modelTest = {
      ok: !!data.ok,
      message: data.channel === 'demo' ? '演示通道正常' : (data.ok ? '连接成功：' + String(data.sample || '正常返回') : '连接失败，请检查接口地址、模型名称和密钥'),
      time: Date.now()
    };
    state.runtime.recogModelTest = {
      configured: !!out.recog.configured,
      ok: out.recogTested ? !!out.recog.ok : null,
      message: out.recogLine,
      time: Date.now()
    };
    if (!data.ok) logUiError('模型连接', data);
    if (out.recogTested && out.recog.ok === false) logUiError('识别专用连接', out.recog);
    setNotice(out.text, out.kind, 'channel');
  } catch (e) {
    state.runtime.localServiceConnected = false;
    state.runtime.modelTest = { ok: false, message: '无法访问本地服务', time: Date.now() };
    state.runtime.recogModelTest = { configured: false, ok: null, message: '', time: Date.now() };
    setNotice('连接失败：无法访问本地服务，请确认 node server.js 仍在运行', 'err', 'channel');
  } finally {
    btn.disabled = false;
    saveSettings();
    renderAssistantModelStatus();
    renderSettingsSummaries(); // 接口页签的连接状态点跟着这次结果更新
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

/**
 * 分批提交：把 sheets 按估算体积切成多批，避免单次请求体触及服务端上限。
 * 每份答题卡的多页必须留在同一批（跨页同题要一起识别），所以切分单位是「份」。
 * @returns {{batches: Array<Array>, oversized: Array}} oversized 为单份就超限的卡片名
 */
const BATCH_TARGET_BYTES = 24 * 1024 * 1024; // 单批目标 24MB，远低于服务端 80MB，留足 JSON 开销余量
function estimateSheetBytes(sheet) {
  // 规划阶段用数值估算，避免为几百页生成同等体积的占位字符串；
  // 真正发送阶段仍按实际 dataURL 字符数估算，递归遍历所有字符串字段。
  if (sheet && Number.isFinite(sheet._estimatedBytes)) return sheet._estimatedBytes;
  let total = 0;
  const walk = (v) => {
    if (typeof v === 'string') { total += v.length; return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === 'object') Object.keys(v).forEach((k) => walk(v[k]));
  };
  walk(sheet);
  return total;
}
function splitSheetsIntoBatches(sheets) {
  const batches = [];
  const oversized = [];
  let cur = [];
  let curBytes = 0;
  sheets.forEach((s) => {
    const bytes = estimateSheetBytes(s);
    if (bytes > BATCH_TARGET_BYTES) oversized.push(s.name || s.id);
    // 当前批已有内容且加入后会超目标 → 先封批（单个超大 sheet 自己成批）
    if (cur.length && curBytes + bytes > BATCH_TARGET_BYTES) {
      batches.push(cur); cur = []; curBytes = 0;
    }
    cur.push(s); curBytes += bytes;
  });
  if (cur.length) batches.push(cur);
  return { batches, oversized };
}

/** 续跑进度：done = 已完成组数，total = plan 长度（1.1.0）。 */
function runResumeProgress() {
  const rr = state.runResume;
  if (!rr || !Array.isArray(rr.plan) || !rr.plan.length) return { done: 0, total: 0, has: false };
  const done = (rr.done || []).filter((id) => rr.plan.indexOf(id) >= 0).length;
  return { done, total: rr.plan.length, has: true };
}

/** 统一渲染阅卷按钮（1.1.0）：空闲=开始/继续，进行中=暂停，暂停中=禁用；有进度时显示「重新开始」。 */
/* renderRunButton 会被进度刷新高频调用：页条只在阅卷态真正翻转时重画一次，
 * 避免每秒重建页签丢焦点/抖动（2.4.x 修偶发切页无效的配套）。 */
let runStagePainted = '';
function renderRunButton() {
  const btn = $('#btnRun');
  if (!btn) return;
  const stage = state.runStage || 'idle';
  // 2.4.x（修偶发切页无效）：阅卷态每次翻转都同步预览页条的视觉禁用态；
  // 点击门禁本身已是实时判定，这里保证按钮外观不再停留在旧状态。
  if (stage !== runStagePainted) {
    runStagePainted = stage;
    const ppb = $('#previewPageBar');
    if (ppb && !ppb.hidden && typeof renderPreviewPageBar === 'function') renderPreviewPageBar(activeFile());
  }
  // 阅卷进行中禁用「清空列表」，防止误清正在处理的批次
  const clearBtn = $('#btnClearFiles');
  if (clearBtn) clearBtn.disabled = (stage === 'preparing' || stage === 'running' || stage === 'stopping');
  // 按题指定接入的软限制：只在「锁定/解锁」翻转时重画进阶区，避免进度刷新抢走输入框焦点。
  if (questionChannelLocked() !== qchLockedPainted) renderQuestionChannels();
  const prog = runResumeProgress();
  const view = {
    idle: prog.has
      ? { text: '继续阅卷（' + prog.done + '/' + prog.total + '）', cls: 'btn btn-primary btn-next', title: '从已完成的进度继续阅卷', busy: 'false' }
      : { text: '开始阅卷', cls: 'btn btn-primary btn-next', title: '按当前配置开始批量阅卷', busy: 'false' },
    preparing: { text: '暂停阅卷', cls: 'btn btn-danger', title: '暂停准备与阅卷，已完成的结果保留', busy: 'true' },
    running: { text: '暂停阅卷', cls: 'btn btn-danger', title: '暂停当前阅卷，已完成的结果保留', busy: 'true' },
    stopping: { text: '暂停中…', cls: 'btn btn-danger', title: '正在断开阅卷请求', busy: 'true' }
  }[stage] || { text: '开始阅卷', cls: 'btn btn-primary btn-next', title: '按当前配置开始批量阅卷', busy: 'false' };
  btn.textContent = view.text;
  btn.className = view.cls;
  btn.title = view.title;
  btn.disabled = stage === 'stopping';
  btn.setAttribute('aria-busy', view.busy);
  const restart = $('#btnRestartGrading');
  // 2.7.x 全部重新阅卷：判完时 runResume 已清、prog.has=false，按钮以前会藏——
  // 「全部完成」的 toast 却让用户去点这颗不存在的按钮。现在只要有空闲且有已判卷就显示。
  const hasDone = stage === 'idle' && buildAllGroups().some((g) => isGroupDone(g));
  if (restart) restart.hidden = (!prog.has && !hasDone) || (stage !== 'idle' && stage !== 'stopping');
}

/** 统一复位阅卷运行时状态，所有结束路径都走这里。 */
function resetRunState() {
  state.activeGroups = null;
  state.running = false;
  state.runStage = 'idle';
  state.runAbort = null;
  state.runSingle = false;
  state.runSingleName = '';
  state.runStartedAt = 0;
  state.runFatal = null;
  state.runChannel = '';
  state.questionChannelRun = null; // 本轮固化的按题指定接入（仅任务内部留痕，不进导出）
  clearPrepNotice();
  stopRunProgressTimer();
  renderRunButton();
  const testBtn = $('#btnTestModel');
  if (testBtn) testBtn.disabled = false;
}

/** 暂停阅卷（1.1.0）：断开流式请求，已收到的结果保留，进度可续跑。 */
function pauseGrading() {
  if (!state.runAbort || state.runStage === 'idle' || state.runStage === 'stopping') return;
  state.runStage = 'stopping';
  renderRunButton();
  setNotice('正在暂停阅卷，已完成的答题卡结果会保留…', 'warn', 'run');
  try { state.runAbort.abort(); } catch (e) { /* 已断开 */ }
}

/** 兼容旧调用名。 */
function stopGrading() { return pauseGrading(); }

/** 重新开始阅卷：确认后清空进度与全部成绩，从第一份从头判。 */
/* 2.8.x：不再一口 confirm——弹选择窗，「只重新判分（复用抄录）」与「重识别并判分」两条路，
   都先逐份 recordRevision 留痕，回评可还原。 */
function restartGrading() {
  if (state.runStage !== 'idle') { toast('请先暂停当前阅卷', 'warn'); return; }
  if (buildAllGroups().some(g=>g.files[0]?.locked)) {toast('任务有锁定的答卷，请先解除锁定或仅重阅其他答卷','warn');return;}
  const m = $('#restartChoiceModal');
  if (!m) return;
  const n = regradeAllCandidates().length;
  const hint = $('#restartChoiceHint');
  if (hint) hint.textContent = n
    ? ('「只重新判分」复用已抄录的文字、跳过识别，可覆盖 ' + n + ' 份已识别过的答卷；改了评分标准或想做 prompt 对比选它。')
    : '本任务还没有可复用的抄录，「只重新判分」暂不可用（需先完整阅卷一次）。';
  const bR = $('#btnRestartRegrade');
  if (bR) bR.disabled = n === 0;
  m.hidden = false;
}
function closeRestartChoice() { const m = $('#restartChoiceModal'); if (m) m.hidden = true; }
/** 只重新判分：不清结果（抄录就是数据源），逐份留痕后走复用管道重判全部题。 */
function restartGradingRegrade() {
  closeRestartChoice();
  const cands = regradeAllCandidates();
  if (!cands.length) { toast('还没有可复用的抄录结果：请先完整阅卷一次', 'warn', 6000); return; }
  // 留痕由重判管道逐份 recordRevision('重新阅卷') 完成，这里不重复记（修订列表会双份）
  setNotice('将复用抄录文字重新判分 ' + cands.length + ' 份（不重新识别），旧分自动存入修订记录，可在回评还原。', 'warn', 'run');
  runGrading(null, { regradeAll: true });
}
/** 重识别并判分：清空进度与全部成绩，从第一份从头判（原「重新开始阅卷」行为）。 */
function restartGradingFull() {
  closeRestartChoice();
  buildAllGroups().forEach(g=>{if(groupResult(g))recordRevision(g,'重新开始阅卷')});
  buildAllGroups().forEach((g) => g.files.forEach((f) => {
    f.status = 'pending'; f.result = null; f.logs = [];
  }));
  state.runResume = null;
  scheduleArchiveSave();
  setNotice('已清空成绩，将从第一份重新阅卷。', 'warn', 'run');
  renderRunButton();
  renderSheetList();
  renderScores();
  // 2.7.x：清空即开跑，不用再手点一次「开始阅卷」（旧分已 recordRevision 留痕，回评可还原）
  runGrading();
}

/** 单按钮切换（1.1.0）：空闲时开始或继续，进行中时暂停。 */
function toggleGrading() {
  if (state.runStage === 'idle') return runGrading();
  if (state.runStage === 'preparing' || state.runStage === 'running') return pauseGrading();
}

/** 手动停止后，把尚未完成的卡片标为「已停止」，避免误以为漏卷。 */
function markStoppedSheets() {
  buildAllGroups().forEach((g) => g.files.forEach((f) => {
    if (f.status === 'pending') { f.status = 'stopped'; f.result = null; }
  }));
}

/** 单份重阅卷失败/中途停止时恢复旧结果，避免原成绩丢失。
 *  onlyStatus：只恢复仍处于该状态的卡（'stopped'=停止路径，'pending'=请求级失败路径）；
 *  服务端已回传的 grading 失败结果（status=error）不恢复，按 0 分覆盖，与整批阅卷语义一致。 */
function restorePrevResults(saved, onlyStatus) {
  (saved || []).forEach((s) => {
    if (!s || !s.f || s.f.status !== onlyStatus) return;
    s.f.result = s.result;
    s.f.status = s.status;
    s.f.logs = s.logs || [];
  });
}

/** 批改前强校验：计划中的每一份卡、每一页都必须有可用像素，禁止静默少卷。 */
function assertGroupsPrepared(groups, label) {
  const bad = [];
  (groups || []).forEach((g) => (g.files || []).forEach((f) => {
    if (f && !f.dataUrl) {
      const page = f._pdfRef && f._pdfRef.pageNo ? '（PDF 第 ' + f._pdfRef.pageNo + ' 页）' : '';
      bad.push((f.name || '未命名答卷') + page);
    }
  }));
  if (!bad.length) return;
  const shown = bad.slice(0, 5).join('、') + (bad.length > 5 ? ' 等' : '');
  throw new Error(label + '有 ' + bad.length + ' 页答题卡未能加载：' + shown
    + '。请检查原图/共享 PDF 后重试，未准备好的答卷不会静默跳过。');
}

/** 物化要提交的答题卡组。targetGroupId 为空时加载整批（供按大小切批前使用）。 */
async function materializeGradingGroups(targetGroupIds, single, controller) {
  const ids = new Set(Array.isArray(targetGroupIds) ? targetGroupIds : (targetGroupIds ? [targetGroupIds] : []));
  const all = buildAllGroups();
  const selected = ids.size ? all.filter((g) => ids.has(g.id) || g.files.some((f) => ids.has(f.id))) : all;
  // 待解码包括两类：未物化的 PDF 占位页、恢复后只有原图 File 而无预览的卡。
  const pending = selected.flatMap((g) => g.files)
    .filter((f) => !f.dataUrl && ((f._pdfRef && !f.sourceFile && !f._pdfSourceDirty) || f.sourceFile));
  const token = pending.length ? beginBusy('正在渲染答题卡 0/' + pending.length) : null;
  try {
    let done = 0;
    for (const f of pending) {
      if (controller && controller.signal.aborted) break;
      try { await awaitPreviewData(f); }
      catch (e) {
        logUiError('PDF 页面读取失败', e);
        f.status = 'error';
        f.error = { code: 'PDF_RENDER', message: '这份 PDF 的页面暂时没能打开。请确认文件没有损坏，或重新导入后再试。' };
      }
      done++;
      if (token) {
        busyTasks.set(token, '正在渲染答题卡 ' + done + '/' + pending.length);
        renderBusyChip();
      }
      if (done % 5 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    if (token) { endBusy(token); renderBusyChip(); }
  }
  // 保留未就绪页，交给 assertGroupsPrepared 明确报错；旧版 buildGroups() 会把失败页静默丢掉。
  return buildAllGroups();
}

/** 规划切批用的字节数：实际 dataUrl 优先；未加载 PDF 页按 File 大小换算 base64。
 *  region 模式还要计入每块裁图与身份区图片，否则小图累计会远超单批上限。 */
function estimateRegionPayloadBytes(group) {
  const core = annoCore();
  if (!core) return 0;
  const all = regionsForGroup(group);
  if (!all.length) return 0;
  const pageCount = Math.max(1, group.files.length);
  const maxDim = Math.max(400, Number(state.image.regionMaxDim) || 1600);
  const quality = Math.min(1, Math.max(0.5, Number(state.image.quality) || 0.85));
  // 扫描件 JPEG 的经验上界：0.35 字节/像素，再算 base64 膨胀。宁可高估而多切一批，
  // 也不能让实际请求超过服务端 80MB。
  const bytesOf = (r) => {
    const page = Math.max(1, Math.min(pageCount, Math.round(Number(r.page) || 1)));
    const f = group.files[page - 1];
    const sw = Number(f && f.width) || Math.max(1200, Number(state.image.regionMaxDim) || 2600);
    const sh = Number(f && f.height) || Math.round(sw * 1.4);
    const w = Math.max(1, sw * Math.max(0.01, Math.min(1, Number(r.w) || 0)));
    const h = Math.max(1, sh * Math.max(0.01, Math.min(1, Number(r.h) || 0)));
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const ow = Math.max(1, Math.round(w * scale));
    const oh = Math.max(1, Math.round(h * scale));
    const raw = Math.max(4 * 1024, ow * oh * 0.35 * Math.max(0.8, quality));
    return Math.ceil(raw * 4 / 3) + 96;
  };
  let bytes = 0;
  const identity = core.pickIdentityRegion ? core.pickIdentityRegion(all)
    : all.find((r) => String(r.qid) === IDENTITY_QID) || null;
  const questions = core.questionRegions ? core.questionRegions(all)
    : all.filter((r) => String(r.qid) !== IDENTITY_QID);
  questions.forEach((r) => { bytes += bytesOf(r); });
  if (identity) bytes += bytesOf(identity);
  return bytes * 2; // 2.9.x：低置信度重读的增强裁图（约再加一份）也随请求发送，宁高估多切批
}
function planGradingSheet(group) {
  let bytes = 0;
  group.files.forEach((f) => {
    bytes += f.dataUrl ? f.dataUrl.length : Math.ceil((Number(f.size) || PDF_PAGE_ESTIMATE_BYTES) * 4 / 3) + 64;
    bytes += 96; // id / page / 字段名等 JSON 开销
  });
  bytes += estimateRegionPayloadBytes(group);
  // 规划阶段只保留切批所需字段；绝不生成与实际 dataURL 等大的占位字符串。
  return {
    id: group.id,
    name: group.name,
    pageCount: group.files.length,
    _estimatedBytes: Math.ceil(bytes),
    _groupId: group.id,
    _fileIds: group.files.map((f) => f.id)
  };
}

// 批改与校准只发送教师指定的题区及可选身份裁图。整页仅在本机用于预览。
function makeGradingSheet(group, regionPayloads) {
  const rp = regionPayloads.get(group.id);
  if (!rp || !rp.regions.length) throw new Error('请先为《' + group.name + '》圈定答题区域或套用标注模板');
  return {
    id: group.id, name: group.name, pageCount: group.files.length,
    columnMode: 'region', columnCount: rp.regions.length,
    regions: rp.regions, identityDataUrl: rp.identity || ''
  };
}

/** 每批发送前才裁图：后续批次的 PDF 页已物化，不会因缺裁图退回整页。 */
async function prepareRegionPayloads(groups, regionPayloads, controller, opts) {
  const diagnostics = { skipped: [], degraded: [], identityMissing: [] };
  const core = annoCore();
  for (const g of groups) {
    if (regionPayloads.has(g.id)) continue;
    if (controller && controller.signal.aborted) throw new DOMException('已停止', 'AbortError');
    setNotice('正在按标注区域裁图…（每块区域单独一张高分辨率图片）', '', 'run');
    try {
      const { crops, identity, degraded, count } = await cropGroupRegions(g);
      // 2.9.x B：给低置信度重读准备增强图（失败不影响原流程）；只重新判分 / 单次模式不走重读就不算
      if (!(opts && opts.skipEnhance)) {
        for (const c of crops) {
          if (c && c.dataUrl && !c.blank) {
            c.rereadDataUrl = await enhanceRegionForReread(c.dataUrl);
            await new Promise((r) => setTimeout(r, 0));
          }
        }
      }
      if (count && crops.length<count) diagnostics.degraded.push({name:g.name,reason:'部分题区未裁出'});
      if (degraded && degraded.length) diagnostics.degraded.push({ name: g.name, reason: degraded[0].reason });
      if (!crops.length) { diagnostics.skipped.push(g.name); continue; }
      if (!identity) diagnostics.identityMissing.push(g.name);
      regionPayloads.set(g.id, { regions: core.buildRegionPayload(crops), identity: identity || '' });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      diagnostics.skipped.push(g.name);
    }
  }
  if (diagnostics.skipped.length || diagnostics.degraded.length) throw new Error(regionWarningText(diagnostics));
  return diagnostics;
}

function regionWarningText(diags) {
  const warnings = [];
  if (diags.skipped.length) warnings.push(diags.skipped.length + ' 份答题卡没有可用标注，请先圈定答题区：'
    + diags.skipped.slice(0, 3).join('、') + (diags.skipped.length > 3 ? ' 等' : ''));
  if (diags.degraded?.length) warnings.push('部分区域缺失：'+diags.degraded.slice(0,3).map(d=>d.name+' '+d.reason).join('、'));
  if (diags.identityMissing.length) warnings.push(diags.identityMissing.length + ' 份答题卡未框选身份信息区，将以文件名展示：'
    + diags.identityMissing.slice(0, 3).join('、') + (diags.identityMissing.length > 3 ? ' 等' : ''));
  return warnings.join('；');
}

/** 评分配置指纹（1.1.0）：稳定序列化后 djb2 哈希，零依赖同步。用于检测暂停后配置是否变更。 */
function gradingConfigFingerprint() {
  const g = state.grading || {};
  const stable = (v) => JSON.stringify(v, (key, val) => (
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.keys(val).sort().reduce((acc, k) => { acc[k] = val[k]; return acc; }, {})
      : val
  ));
  const text = stable({
    questions: g.questions || [],
    materials: g.materials || {},
    confidenceThreshold: g.confidenceThreshold,
    rounding: g.rounding,
    // 学段/学科现在会改判分口径（1.2.26）：暂停期间改了它们，续跑必须重新确认，
    // 否则一份卷前后两半按不同口径打分却看不出差别。
    subject: g.subject || '',
    stage: g.stage || '',
    // 接入存档（1.3.0）：换模型=换判分口径。暂停期间套用了别的接入，续跑必须重新确认，
    // 否则一份卷前后两半由不同模型判分却看不出来。只取名字/模型/地址，不含 Key。
    access: accessTrace(),
    notes: g.notes || '',
    image: state.image, engine: state.channel.recognitionEngine, compat: state.channel.recogCompat,
    recognitionModel: state.channel.recognition?.model, recognitionUrl: state.channel.recognition?.baseUrl,
    passMode: state.channel.passMode, endpoint: state.channel.endpoint,
    temperature: state.channel.temperature, extraBody: state.channel.extraBody,
    routing: resolveQuestionChannels().rules.map(r => [r.qid, r.channel?.model, r.channel?.baseUrl]),
    policy: window.WYPolicy?.fingerprint?.(),
    // 按题指定接入（1.3.1）：暂停期间改了规则，同样属于换判分口径，必须重新确认。
    questionChannels: questionChannelTrace()
  });
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return String(h >>> 0) + '-' + text.length;
}

/** 组是否已完成：有 result 且状态为 done。 */
function isGroupDone(group) {
  return !!group && !!(group.files || []).some((f) => f && f.status === 'done' && f.result);
}

/** 自定义接口的必填项检查：返回缺失项（为空表示配置齐全）。演示通道无需检查。 */
function channelMissingFields(c) {
  const missing = [];
  if (!String(c.baseUrl || '').trim() && !String(c.endpoint || '').trim()) missing.push('接口地址');
  if (!String(c.model || '').trim()) missing.push('模型名称');
  if ((c.authType || 'bearer') !== 'none' && !String(c.apiKey || '').trim()) missing.push('API Key');
  return missing;
}

/** 跳到「全局设置 → 大模型接口接入」，并把光标放到第一个缺项上。 */
function openChannelSettings() {
  try {
    switchModule('settings', { intent: 'system' });
    // 设置区分了页签：不先切到「接口」页签，滚动定位会落在一个隐藏的面板上
    applyPane('settings', 'api');
    const panel = document.querySelector('.module[data-module="settings"] [data-settings-area="api"]');
    if (panel) panel.scrollIntoView({ block: 'start' });
  } catch (e) { /* 设置页不可达时只保留提示 */ }
  const missing = channelMissingFields(state.channel);
  const target = missing.indexOf('接口地址') >= 0 ? '#cfgBaseUrl'
    : (missing.indexOf('模型名称') >= 0 ? '#cfgModel' : (missing.indexOf('API Key') >= 0 ? '#cfgApiKey' : ''));
  const input = target ? $(target) : null;
  if (input) {
    // 目标字段可能藏在收起的组里，先展开再聚焦
    const grp = input.closest ? input.closest('.set-group') : null;
    if (grp) grp.open = true;
    try { input.focus(); input.scrollIntoView({ block: 'center' }); } catch (e) { /* noop */ }
  }
}

/**
 * 判分请求体的 grading 段——正式批改与试判校准必须同源。
 * 两处各写一份时，新增字段只会在一处生效：1.7.7 的 ignoreRedInk 就是这样漏进校准的，
 * 而校准恰恰是唯一必然存在老师红笔的场景。
 * @param {Object} [opts] questionChannels：显式指定接入规则（开跑快照用），不传则取当前设置
 */
function gradingSnapshot(opts) {
  const o = opts || {};
  return {
    // 人工判的题整题不进载荷：识别与判分都不给模型，这是「互斥」的落点。
    questions: aiQuestions(),
    notes: state.grading.notes || '',
    materials: state.grading.materials || {},
    confidenceThreshold: state.grading.confidenceThreshold,
    rounding: state.grading.rounding,
    // 学段/学科同样进快照：开跑后改设置不影响本批口径（1.2.26）
    subject: state.grading.subject || '',
    stage: state.grading.stage || '',
    ignoreRedInk: !!state.image.ignoreRedInk,
    // 2.9.x 低置信度重读阈值 / 自动重读开关（高级设置）
    rereadThreshold: rereadThresholdValue(),
    rereadAuto: state.grading.rereadAuto !== false,
    questionChannels: o.questionChannels != null ? o.questionChannels : resolveQuestionChannels().rules
  };
}

/** 仅补判分候选（2.4.0）：有上一轮抄录、且 AI 题存在没判出分的卷；锁定卷排除。 */
function gradeOnlyCandidates() {
  const qs = (state.grading.questions || []).filter((q) => normalizeQuestionType(q.type) === 'ai');
  if (!qs.length) return [];
  return buildAllGroups().filter((g) => {
    if (g.files[0] && g.files[0].locked) return false;
    const pr = (g.files || []).map((f) => f.result).find((r) => r && Array.isArray(r.items) && r.items.length);
    if (!pr) return false;
    return qs.some((q) => {
      const it = pr.items.find((i) => normalizeQid(i.qid) === normalizeQid(q.id));
      return it && !it.missing && !it.failed && (it.aiScore === null || it.aiScore === undefined);
    });
  });
}

/** 把上一轮抄录字段挂进 sheet 负载（服务端 analyzeSheet 见 reuseItems 即跳过识别段）。 */
function attachReuseFields(sheet, prevResult, regradeAll) {
  if (!prevResult) return sheet;
  const items = JSON.parse(JSON.stringify(prevResult.items || []));
  sheet.reuseItems = items;
  // 2.8.x 全部重新判分：旧分数保留在 items 里作失败回退（服务端见旗标全量重问、
  // 清上一轮复核痕迹、成功逐题覆盖）；蒋宇航卷事故：剥分后判分失败=整卷归零。
  if (regradeAll) sheet.regradeAll = true;
  sheet.reuseSheet = {
    student_id: prevResult.studentId || '', student_name: prevResult.studentName || '',
    grade: prevResult.grade || '', class_name: prevResult.className || '', quality: prevResult.quality || null
  };
  sheet.reuseRaw = String(prevResult.raw || '');
  sheet.reuseRegionResults = JSON.parse(JSON.stringify(prevResult.regionResults || []));
  sheet.reuseUnassigned = JSON.parse(JSON.stringify(prevResult.unassigned || []));
  return sheet;
}

/** 2.8.x 全部重新判分候选：未锁定且带着上一轮抄录（items）的卷；没抄录过的自然跳过。 */
function regradeAllCandidates() {
  return buildAllGroups().filter((g) => {
    if (g.files[0] && g.files[0].locked) return false;
    return (g.files || []).some((f) => f.result && Array.isArray(f.result.items) && f.result.items.length);
  });
}

async function runGrading(onlyGroupId, opts) {
  if (state.runStage !== 'idle') return;
  const regradeAll = !!(opts && opts.regradeAll);
  // 全部重新判分复用补判分管道（跳过识别、快照恢复、进度），只差候选集与剥分两处
  const gradeOnly = !!(opts && opts.gradeOnly) || regradeAll;
  readChannelForm();
  saveSettings();
  // 接口就绪检查：没配好接口时不开始阅卷，更不能把“跑完”当完成。
  const missing = channelMissingFields(state.channel);
  if (state.channel.channel === 'custom' && missing.length) {
    const msg = '阅卷未开始：接口配置不完整（缺少' + missing.join('、') + '）。请补全后点「测试连接」，成功后再阅卷。';
    toast(msg, 'err', 9000);
    setNotice(msg, 'err', 'run');
    openChannelSettings();
    return;
  }
  if (state.channel.channel !== 'custom') {
    const proceed = window.confirm('当前是「演示通道」：阅卷不会调用真实大模型，生成的是模拟分数，不能作为真实成绩。\n\n'
      + '如需正式阅卷，请先到「全局设置 → 大模型接口接入」选择「自定义接口」，填好接口地址、API Key 和模型名称，并点「测试连接」确认可用。\n\n'
      + '仍要用演示数据跑一遍流程吗？');
    if (!proceed) {
      const msg = '已取消阅卷：当前为演示通道，没有调用真实模型，也没有改动任何成绩。配置好 API 接口后再阅卷。';
      toast(msg, 'warn', 8000);
      setNotice(msg, 'warn', 'run');
      openChannelSettings();
      return;
    }
  }
  state.runChannel = state.channel.channel;
  const single = !!onlyGroupId;
  // 补判分复用快照：必须在任何清空之前抓取上一轮 result
  const prevByGroup = new Map();
  if (gradeOnly) {
    buildAllGroups().forEach((g) => {
      const pr = (g.files || []).map((f) => f.result).find((r) => r && Array.isArray(r.items) && r.items.length);
      if (pr) prevByGroup.set(g.id, pr);
    });
  }
  if (single && buildAllGroups().some(g=>g.files[0].locked && (g.id===onlyGroupId||g.files.some(f=>f.id===onlyGroupId)))) {
    toast('此卷已锁定，请先在复核与抽检中解锁','warn');return;
  }
  const controller = new AbortController();
  state.runAbort = controller;
  state.running = true;
  state.runStage = 'preparing';
  state.runStartedAt = Date.now();
  renderRunButton();
  renderSheetList(); // 同步禁用每份「重新阅卷」，不等异步物化结束才更新门禁
  $('#btnTestModel').disabled = true;
  armPrepNotice(single ? '单份重新阅卷准备中…' : '阅卷准备中…');

  let groups;
  let plannedGroups = buildAllGroups();
  let resumeDone = 0; // 已完成组数（1.1.0 续跑用）
  if (single) {
    plannedGroups = plannedGroups.filter((g) => g.id === onlyGroupId || g.files.some((f) => f.id === onlyGroupId));
    if (!plannedGroups.length) { resetRunState(); $('#btnTestModel').disabled = false; toast('该答题卡不存在或已移除', 'err'); return; }
    if (gradeOnly && !prevByGroup.has(plannedGroups[0].id)) {
      resetRunState(); $('#btnTestModel').disabled = false;
      toast('这份还没有可复用的上一轮抄录，请用「重新阅卷」整卷重跑', 'warn', 6000);
      return;
    }
  } else if (gradeOnly) {
    plannedGroups = regradeAll ? regradeAllCandidates() : gradeOnlyCandidates();
    if (!plannedGroups.length) {
      resetRunState(); $('#btnTestModel').disabled = false;
      toast(regradeAll ? '还没有可复用的抄录结果：请先完整阅卷一次' : '没有需要补判分的答卷：判分都齐，或还没有可复用的抄录', 'warn', 6000);
      return;
    }
    if (regradeAll) {
      const skippable = buildAllGroups().filter((g) => !(g.files[0] && g.files[0].locked)).length - plannedGroups.length;
      if (skippable > 0) toast(skippable + ' 份没有可复用的抄录，已跳过（这些卷请走「重新识别并判分」）', 'warn', 7000);
    }
  } else {
    // 续跑（1.1.0）：以当前 files 为准重建队列，已完成的不再重判。
    const allGroups = plannedGroups.filter(g=>!g.files[0].locked || isGroupDone(g));
    const pendingGroups = allGroups.filter((g) => !isGroupDone(g));
    resumeDone = allGroups.length - pendingGroups.length;
    const fp = gradingConfigFingerprint();
    const rr = state.runResume;
    // 旧版本（1.2.x）存的快照没有 fingerprintVersion，指纹口径不同，直接比对会
    // 让每个历史任务首次续跑都平白弹一次确认——此时只静默刷新快照，不拦人（1.3.0）。
    const fpComparable = !!(rr && rr.fingerprintVersion === FINGERPRINT_VERSION);
    if (fpComparable && rr.status === 'paused' && rr.configFingerprint && rr.configFingerprint !== fp) {
      if (!window.confirm('评分配置（题目 / 分值 / 答案 / 所用模型接入）在暂停后已修改，继续将产生新旧配置混合的成绩。\n\n建议点「取消」后使用「重新开始阅卷」从头判；如仍要按新配置续跑，点「确定」。')) {
        resetRunState(); $('#btnTestModel').disabled = false; return;
      }
    }
    // 建立或更新续跑快照：plan=当前全体组，done=已完成组 id。
    state.runResume = {
      taskId: (state.currentTask && state.currentTask.id) || '',
      fingerprintVersion: FINGERPRINT_VERSION,
      configFingerprint: fp,
      plan: allGroups.map((g) => g.id),
      done: allGroups.filter(isGroupDone).map((g) => g.id),
      status: 'running',
      updatedAt: Date.now()
    };
    plannedGroups = pendingGroups; // 后续只处理未完成的组
    if (!plannedGroups.length) {
      // 全部已完成：清掉续跑态，回到空闲，提示用户如需重判请点重新开始。
      state.runResume = null;
      resetRunState(); $('#btnTestModel').disabled = false;
      toast('本任务全部答题卡已完成阅卷，如需重判请点「重新开始阅卷」', 'ok', 5000);
      return;
    }
  }
  const totalGroupCount = (state.runResume && !single && !gradeOnly) ? state.runResume.plan.length : plannedGroups.length;
  state.runProgress = { done: resumeDone, total: single ? plannedGroups.length : totalGroupCount };
  setRunProgress(state.runProgress.done, state.runProgress.total, {
    title: gradeOnly ? (regradeAll ? '正在准备重新判分（复用抄录）' : '正在准备补判分') : (single ? '正在重新阅卷' : '正在准备阅卷'),
    detail: '已完成 ' + state.runProgress.done + ' / ' + state.runProgress.total + ' 份答题卡'
  });
  // 在任何 PDF 物化之前保留旧成绩：准备失败或取消也不能弄丢原分。
  const prevResults = (single || gradeOnly)
    ? plannedGroups.flatMap((g) => g.files.map((f) => ({ f, result: f.result, status: f.status, logs: f.logs })))
    : null;
  const stopBeforeSubmit = () => {
    if (!single && !gradeOnly && state.runResume) state.runResume.status = 'paused';
    if (single || gradeOnly) prevResults.forEach((s) => { s.f.result = s.result; s.f.status = s.status; s.f.logs = s.logs || []; });
    resetRunState();
    $('#btnTestModel').disabled = false;
    setNotice('已暂停阅卷，尚未提交模型。点「继续阅卷」接着判。', 'warn', 'run');
    renderSheetList();
  };
  if (!plannedGroups.length) { resetRunState(); $('#btnTestModel').disabled = false; toast('请先导入可解码的答题卡图片', 'err'); return; }
  if (!state.grading.questions.length) { resetRunState(); $('#btnTestModel').disabled = false; toast('请先配置评分规则与标准答案', 'err'); return; }
  if (!aiQuestions().length) {
    // 所有主观题都设成了人工判分：没有任何东西要发给模型。把待判的卷直接标成已阅卷，
    // 老师才能进「人工阅卷」逐份给分；否则会卡在没结果、窗口里一份都打不开。
    plannedGroups.forEach((g) => (g.files || []).forEach((f) => {
      if (!f) return;
      f.status = 'done';
      f.result = { results: [], category: 'subjective', ...window.WYRoster?.identity(g) };
      f.logs = f.logs || [];
    }));
    state.runResume = null;
    resetRunState();
    $('#btnTestModel').disabled = false;
    saveSettings();
    renderSheetList();
    renderScores();
    renderStats();
    const msg = '本次没有需要 AI 判分的题目（主观题全部为「人工判分」），已跳过阅卷。请点「人工阅卷」逐份给分。';
    toast(msg, 'ok', 7000);
    setNotice(msg, 'ok', 'run');
    return;
  }
  const missingRegions = plannedGroups.filter(g => !regionsForGroup(g).some(r => String(r.qid) !== IDENTITY_QID));
  if (missingRegions.length) {
    stopBeforeSubmit();
    const msg = missingRegions.length + ' 份缺少答题区，请先到「答题区标注」手动圈题或套用模板。' + missingRegions.slice(0,3).map(g=>g.name).join('、');
    setNotice(msg, 'warn', 'run'); toast(msg, 'err', 9000);
    switchModule('intake', { intent:'system' }); applyPane('intake', 'annotate',{intent:'system'});
    return;
  }
  const plannedSheets = plannedGroups.map(planGradingSheet);
  let batches = [], batchCount = 1;
  if (!single) {
    const split = splitSheetsIntoBatches(plannedSheets);
    batches = split.batches;
    batchCount = Math.max(1, batches.length);
  }
  const regionPayloads = new Map();
  const preflightWarnings = [];
  try {
  const initialIds = (single || gradeOnly) ? plannedGroups.map((g) => g.id) : (batches[0] || []).map((s) => s._groupId);
    groups = await materializeGradingGroups(initialIds, single, controller);
    if (controller.signal.aborted) { stopBeforeSubmit(); return; }
    const wanted = new Set(initialIds);
    groups = groups.filter((g) => wanted.has(g.id) || (single && g.id === plannedGroups[0].id));
    assertGroupsPrepared(groups, single ? '本次重新阅卷' : '首批阅卷');
    const diags = await prepareRegionPayloads(groups, regionPayloads, controller, { skipEnhance: !!(single || gradeOnly) });
    if (diags.degraded.length) {
      const names = diags.degraded.map((x) => x.name).slice(0, 3).join('、');
      throw new Error(diags.degraded.length + ' 份答题卡原图不可用，无法按区域高分辨率裁图：' + names
        + (diags.degraded.length > 3 ? ' 等' : '') + '。请恢复或重新上传原图');
    }
    const warning = regionWarningText(diags);
    if (warning) preflightWarnings.push(warning);
  } catch (e) {
    if (controller.signal.aborted || (e && e.name === 'AbortError')) { stopBeforeSubmit(); return; }
    if (gradeOnly && Array.isArray(groups) && groups.some((g) => regionPayloads.has(g.id))) {
      // 2.4.0：补判分容忍原图缺失——裁不出图的份跳过（复用分支不依赖重烧识别），
      // 只提交裁得出图的份；一份都裁不出才走失败路径。
      const lost = groups.filter((g) => !regionPayloads.has(g.id)).map((g) => g.name);
      groups = groups.filter((g) => regionPayloads.has(g.id));
      plannedGroups = groups;
      toast('原图缺失，本轮跳过 ' + lost.length + ' 份（其余照常补判）：' + lost.slice(0, 3).join('、')
        + (lost.length > 3 ? ' 等' : ''), 'warn', 8000);
    } else {
      if (single || gradeOnly) prevResults.forEach((s) => { s.f.result = s.result; s.f.status = s.status; s.f.logs = s.logs || []; });
      resetRunState();
      $('#btnTestModel').disabled = false;
      logUiError('答题卡准备', e);
      setNotice('答题卡准备失败。请检查原图是否完整、归档目录是否可访问，再点「继续阅卷」重试；原有成绩不会被清空。', 'err', 'run');
      toast('答题卡准备失败，原有成绩仍保留。请按上方说明检查后重试。', 'err', 7000);
      renderSheetList();
      return;
    }
  }
  if (!groups.length) { resetRunState(); $('#btnTestModel').disabled = false; toast('请先导入可解码的答题卡图片', 'err'); return; }
  // 续跑（1.1.0）：只清待判组，已完成的组及其 result 引用保持不动。
  groups.forEach((g) => {
    if (isGroupDone(g)) return;
    g.files.forEach((f) => { f.status = 'pending'; f.result = null; f.logs = []; });
  });
  renderSheetList();
  if (preflightWarnings.length) toast('阅卷前提醒：' + preflightWarnings.join('；'), 'err', 6000);

  // 按题指定接入（1.3.1）：开跑时解析一次并固化进本轮，中途改设置不影响本批口径。
  // 没能生效的题只提示、不拦分——它们仍由主通道判。
  const qchRun = resolveQuestionChannels();
  state.questionChannelRun = qchRun.rules.map((r) => ({ qid: r.qid, name: r.name }));
  if (qchRun.skipped.length) {
    const who = qchRun.skipped.map((s) => '第 ' + s.qid + ' 题（' + s.reason + '）').join('；');
    setNotice('以下题目未按指定模型判分，已回到主通道：' + who + '。不影响判分结果，可在「全局设置 → 按题号指定判分接入」里修复。', 'warn', 'run');
    toast('部分题目未按指定模型判分：' + qchRun.skipped.map((s) => s.qid).join('、'), 'warn', 7000);
  } else if (questionChannelLocked()) {
    setNotice('', 'run');
  }
  // 公共请求体不带 sheets：每批单独组装，批次结束后即可让该批 dataURL 进入 GC。
  // 开跑时对题目/分值/通道做快照：阅卷中途改题不会污染后续批次口径（暂停续跑时会重新快照）。
  const payload = JSON.parse(JSON.stringify({
    channel: routeModel('grading'),
    grading: gradingSnapshot({ questionChannels: qchRun.rules })
  }));

  state.activeGroups = buildAllGroups();
  state.runStage = 'running';
  clearPrepNotice();
  state.usageBatch = [];
  state.runFailures = [];
  state.runSingle = single;
  state.runSingleName = single ? groups[0].name : '';
  renderRunButton();
  const busyToken = beginBusy(single ? '正在重新阅卷，识别并评分中…' : '正在阅卷，识别并评分中…');
  // 续跑（1.1.0）：进度从已完成数起算，total 用完整队列数（如 12/30）。
  state.runProgress = { done: single ? 0 : resumeDone, total: single ? groups.length : totalGroupCount };
  setRunProgress(state.runProgress.done, state.runProgress.total, {
    title: single ? '正在重新阅卷' : (resumeDone ? '继续阅卷' : '正在阅卷'),
    detail: resumeDone ? '已完成 ' + resumeDone + ' / ' + totalGroupCount + ' 份，正在准备剩余答题卡…' : '正在准备答题卡…'
  });

  if (single || gradeOnly) {
    const singleSheets = groups.map((g) => makeGradingSheet(g, regionPayloads));
    if (gradeOnly) singleSheets.forEach((s) => attachReuseFields(s, prevByGroup.get(s._groupId || s.id), regradeAll));
    const split = splitSheetsIntoBatches(singleSheets);
    batches = split.batches;
    batchCount = Math.max(1, batches.length);
    if (split.oversized.length) toast('该答题卡超过 24MB，将单独提交；若仍失败请调低图片质量', 'warn', 5000);
  }

  try {
    let doneOffset = 0;
    let preparedIds = new Set(groups.map((g) => g.id));
    for (let i = 0; i < batchCount; i++) {
      if (controller.signal.aborted) break; // 上一批结束后用户已点停止
      const wantedIds = new Set((batches[i] || []).map((s) => s._groupId || s.id));
      if (!single && Array.from(wantedIds).some((id) => !preparedIds.has(id))) {
        state.runStage = 'preparing';
        renderRunButton();
        setNotice('正在准备第 ' + (i + 1) + '/' + batchCount + ' 批答题卡…', '', 'run');
        await materializeGradingGroups(Array.from(wantedIds), false, controller);
        if (controller.signal.aborted) break;
        preparedIds = new Set([...preparedIds, ...wantedIds]);
        state.runStage = 'running';
        renderRunButton();
      }
      const currentGroups = buildAllGroups().filter((g) => wantedIds.has(g.id));
      // P0 修复：首批之外，每批的 files（来自 buildAllGroups → state.files 的直接引用）
      // 仍带着上一次阅卷的 status/result/log。若不在这里清零，未重新产出结果的旧成绩会
      // 残留下来，导出时新旧混合。这里在提交本批前把本批逐份恢复为待判状态。
      // 续跑（1.1.0）：本批只含待判组，已完成的组不在此列，绝不触碰其 result。
      currentGroups.forEach((g) => {
        if (isGroupDone(g)) return;
        g.files.forEach((f) => {
          f.status = 'pending'; f.result = null; f.logs = [];
        });
      });
      assertGroupsPrepared(currentGroups, '第 ' + (i + 1) + ' 批阅卷');
      const diags = await prepareRegionPayloads(currentGroups, regionPayloads, controller, { skipEnhance: !!(single || gradeOnly) });
      if (diags.degraded.length) {
        throw new Error(diags.degraded.length + ' 份答题卡原图不可用，无法按区域高分辨率裁图：'
          + diags.degraded.map((x) => x.name).slice(0, 3).join('、'));
      }
      const warning = regionWarningText(diags);
      if (warning) toast('第 ' + (i + 1) + ' 批阅卷前提醒：' + warning, 'warn', 6000);
      if (!currentGroups.length) throw new Error('第 ' + (i + 1) + ' 批答题卡均无法加载，请检查原图后重试');
      const sheets = currentGroups.map((g) => makeGradingSheet(g, regionPayloads));
      if (gradeOnly) sheets.forEach((s) => attachReuseFields(s, prevByGroup.get(s._groupId || s.id), regradeAll));
      const batchPayload = Object.assign({}, payload, {
        sheets,
        batch: { index: i, count: batchCount, total: totalGroupCount, doneOffset }
      });
      const res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(batchPayload),
        signal: controller.signal
      });
      if (!res.ok || !res.body) {
        let msg = 'HTTP ' + res.status;
        let fatal = null;
        try {
          const j = await res.json();
          msg = (j.error && j.error.message) || msg;
          if (j.error && j.error.fatal) fatal = j.error;
        } catch (e) { /* noop */ }
        const httpErr = new Error(msg);
        if (fatal) httpErr.fatal = fatal;
        throw httpErr;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let batchDone = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (!frame.trim() || frame.startsWith(':')) continue;
          const parsed = parseSseFrame(frame);
          if (parsed.event === 'sheet-result') batchDone++;
          handleSse(parsed, { index: i, count: batchCount, last: i === batchCount - 1 });
        }
      }
      if (batchDone !== currentGroups.length) throw new Error('批次返回数量不符，请继续未完成的答卷');
      doneOffset += batchDone;
      scheduleArchiveSave();
      await flushArchiveSave();
      window.WYDesk?.checkpoint();
      // 本批已处理完：先释放裁图 dataURL（后续批次不再引用）。
      // 批间再释放本批 PDF 像素；最后一批保留给用户查看，避免刚阅完就重新加载当前页。
      // 两处都只动 currentGroups，绝不反筛 state.files 波及后续批次。
      currentGroups.forEach((g) => regionPayloads.delete(g.id));
      sheets.forEach((s) => { s.regions = []; s.identityDataUrl = ''; });
      if (!single && i < batchCount - 1) {
        releaseMaterializedPdfFiles(currentGroups.flatMap((g) => g.files));
        currentGroups.forEach((g) => preparedIds.delete(g.id));
        renderSheetList();
        renderIntakeGallery();
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  } catch (err) {
    const aborted = controller.signal.aborted || (err && err.name === 'AbortError');
    if (aborted) {
      markStoppedSheets();
      if (single) restorePrevResults(prevResults, 'stopped');
      setNotice(single
        ? '已停止重新阅卷：已完成新阅卷的份保留新结果，其余恢复原结果。'
        : '已暂停阅卷：已完成的结果已保留，未完成的答题卡点「继续阅卷」接着判。', 'warn', 'run');
      toast('已暂停阅卷', 'ok');
    } else if (err && err.fatal) {
      // 接口配置类错误：整批中止，不把失败卷当成绩，也不显示“阅卷完成”。
      if (single) restorePrevResults(prevResults, 'pending');
      logUiError('接口配置中断', err.fatal);
      const why = err.fatal.message || '接口不可用';
      setNotice((single ? '重新阅卷未完成：原成绩已恢复。' : '阅卷已中断，已完成的结果已保留。')
        + '原因：' + why + '。请到「全局设置 → 大模型接口接入」修正配置并点「测试连接」，成功后再点'
        + (single ? '「重新阅卷」。' : '「继续阅卷」。'), 'err', 'run');
      toast('阅卷中断：API 接口配置有误，请先修正接口设置', 'err', 9000);
    } else {
      if (single) restorePrevResults(prevResults, 'pending');
      logUiError('阅卷中断', err);
      setNotice(single
        ? '这次重新阅卷被中断，原来的成绩已恢复。请检查网络和模型连接后再试。'
        : '这次阅卷被中断，已完成的结果已保留。请检查网络和模型连接，点「继续阅卷」接着判。', 'err', 'run');
      toast(single ? '重新阅卷暂时中断，原成绩已恢复；请检查网络和模型连接后重试。'
        : '阅卷暂时中断，已完成的结果已保留；请检查网络和模型连接后点「继续阅卷」。', 'err', 8000);
    }
  } finally {
    regionPayloads.clear();
    endBusy(busyToken);
    const fatalInfo = state.runFatal;
    // 续跑（1.1.0）：暂停/失败时保留进度条，更新快照的 done；全部完成才清掉快照并隐藏。
    let finishedAll = false;
    if (state.runResume && !single) {
      const rr = state.runResume;
      const byId=new Map(buildAllGroups().map(g=>[g.id,g]));
      rr.done = (rr.plan || []).filter((id) => {
        const g = byId.get(id);
        return isGroupDone(g);
      });
      rr.updatedAt = Date.now();
      finishedAll = rr.done.length >= (rr.plan || []).length;
      if (finishedAll) {
        state.runResume = null;
      } else {
        rr.status = 'paused';
        const prog = runResumeProgress();
        setRunProgress(prog.done, prog.total, fatalInfo ? {
          title: '已中断',
          detail: '接口配置有误，已完成 ' + prog.done + ' / ' + prog.total + ' 份；修正配置后点「继续阅卷」'
        } : {
          title: '已暂停',
          detail: '已完成 ' + prog.done + ' / ' + prog.total + ' 份，点「继续阅卷」接着判'
        });
      }
    }
    if (finishedAll || !state.runResume || single) setRunProgress(0, 0, { hide: true });
    resetRunState();
    // 整批阅卷的续跑快照 / 单份重阅卷结果都立即落盘（1.1.0）
    scheduleArchiveSave();
    renderSheetList();
    renderPreview();
    renderOcr();
    renderScores();
    renderStats();
    renderWeakness();
    // 2.9.2：整场阅卷结束且全部答题卡已判完 → 答卷导入设置展开、阅卷助手回默认折叠。
    // 暂停 / 中断 / 失败时仍会有未判完的组，examGradingCompleteNow() 为 false；单份重判不触发。
    if (!single) applyExamGradingCompleteIfNeeded();
  }
}

/* ========================= 试判校准（可选）：AI vs 人工逐题一致率 =========================
 * 顾问式、非阻断：默认关闭、纯手动触发；只读地跑一遍现有管线拿 AI 分，绝不写 file.result /
 * state.corrections / 归档；正式阅卷时这些样张与其它卷一起重判，互不污染。
 * 只对比 AI 判分题；客观题/机读为规则判分，不参与一致率。
 */
function calibrationAiQuestions() {
  return (state.grading.questions || []).map((q, idx) => ({ q, idx })).filter((x) => x.q && x.q.type === 'ai');
}
function calibrationCandidateGroups() {
  return buildAllGroups().filter((g) => g.files.some((f) => f.dataUrl || f.sourceFile || f._pdfRef || f.result));
}
function resetCalibration() {
  state.calibration = { running: false, step: 1, selected: [], human: {}, ai: {}, aiDone: false, controller: null,
    view: { idx: 0, page: 1, zoom: 1, tx: 0, ty: 0 } };
}
function openCalibrationModal() {
  if (state.runStage !== 'idle') { toast('请等当前阅卷 / 校准结束后再试判校准', 'warn'); return; }
  if (!calibrationAiQuestions().length) { toast('还没有 AI 判分题，无法校准；请先在题目清单把主观题设为「AI 智能判分」', 'err', 7000); return; }
  if (!calibrationCandidateGroups().length) { toast('请先导入答题卡图片，再试判校准', 'err'); return; }
  resetCalibration();
  renderCalibration();
  const m = $('#calibrationModal'); if (m) m.hidden = false;
}
function closeCalibrationModal() {
  if (state.calibration.running) { try { state.calibration.controller && state.calibration.controller.abort(); } catch (e) { /* noop */ } }
  const m = $('#calibrationModal'); if (m) m.hidden = true;
  resetCalibration();
}
function renderCalibrationSteps() {
  const host = $('#calibrationSteps'); if (!host) return;
  const names = ['选样张', '老师盲评', '对比结论'];
  host.innerHTML = names.map((n, i) => {
    const st = i + 1;
    const cls = st === state.calibration.step ? 'current' : (st < state.calibration.step ? 'done' : 'todo');
    return '<span class="cstep ' + cls + '">' + (cls === 'done' ? '✓ ' : st + '. ') + n + '</span>';
  }).join('<span class="cstep-sep">›</span>');
}
function renderCalibration() {
  renderCalibrationSteps();
  const card = document.querySelector('.calibration-card');
  if (card) card.classList.toggle('calibration-card--wide', state.calibration.step === 2);
  const body = $('#calibrationBody'); if (!body) return;
  body.innerHTML = '';
  if (state.calibration.step === 1) renderCalibrationStep1(body);
  else if (state.calibration.step === 2) renderCalibrationStep2(body);
  else renderCalibrationStep3(body);
}
function renderCalibrationStep1(body) {
  body.appendChild(el('p', 'cal-intro', '勾选 3–5 份样张（建议覆盖好 / 中 / 差不同水平）。校准只对比 AI 判分题，不改动任何成绩。'));
  const cands = calibrationCandidateGroups();
  const tools = el('div', 'cal-tools');
  const rand = el('button', 'btn btn-ghost btn-sm', '随机抽 5 份'); rand.type = 'button';
  rand.addEventListener('click', () => {
    state.calibration.selected = cands.slice().sort(() => Math.random() - 0.5).slice(0, 5).map((g) => g.id);
    renderCalibration();
  });
  const clear = el('button', 'btn btn-ghost btn-sm', '清空选择'); clear.type = 'button';
  clear.addEventListener('click', () => { state.calibration.selected = []; renderCalibration(); });
  tools.append(rand, clear);
  window.WYDesk?.stratify(tools,cands);
  body.appendChild(tools);
  const list = el('div', 'cal-samples');
  const updateNext = () => { const b = document.querySelector('#calStep1Next'); if (b) b.disabled = !state.calibration.selected.length; };
  cands.forEach((g) => {
    const checked = state.calibration.selected.indexOf(g.id) >= 0;
    const label = el('label', 'cal-sample' + (checked ? ' on' : ''));
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = checked;
    cb.addEventListener('change', () => {
      const set = state.calibration.selected;
      if (cb.checked) { if (set.indexOf(g.id) < 0) set.push(g.id); }
      else { const i = set.indexOf(g.id); if (i >= 0) set.splice(i, 1); }
      label.classList.toggle('on', cb.checked);
      updateNext();
    });
    label.appendChild(cb);
    label.appendChild(el('span', 'cal-sample-name', displayNameOfGroup(g) || g.name));
    list.appendChild(label);
  });
  body.appendChild(list);
  const foot = el('div', 'cal-foot');
  const next = el('button', 'btn btn-next', '下一步：老师盲评'); next.type = 'button'; next.id = 'calStep1Next'; next.disabled = !state.calibration.selected.length;
  next.addEventListener('click', () => {
    if (!state.calibration.selected.length) return;
    state.calibration.step = 2; state.calibration.human = {}; state.calibration.ai = {}; state.calibration.aiDone = false;
    renderCalibration();
    runCalibrationAi();
  });
  foot.appendChild(next);
  body.appendChild(foot);
}
function renderCalibrationStep2(body) {
  const aiQ = calibrationAiQuestions();
  const groups = buildAllGroups().filter((g) => state.calibration.selected.indexOf(g.id) >= 0);
  if (!groups.length) { body.appendChild(el('p', 'muted', '没有可盲评的样张，请返回上一步重新选择。')); return; }
  const view = state.calibration.view || (state.calibration.view = { idx: 0, page: 1, zoom: 1, tx: 0, ty: 0 });
  if (view.idx >= groups.length) view.idx = groups.length - 1; if (view.idx < 0) view.idx = 0;
  const g = groups[view.idx];
  const pages = g.files;
  if (view.page > pages.length) view.page = pages.length; if (view.page < 1) view.page = 1;
  const curFile = pages[view.page - 1];

  // 顶部：AI 后台盲改状态
  const status = el('div', 'cal-ai-status');
  body.appendChild(status);
  const paint = () => {
    status.textContent = state.calibration.running ? 'AI 正在后台盲改（每份约 30 秒，可先填你的分）…'
      : (state.calibration.aiDone ? 'AI 盲改完成，可生成对比。' : 'AI 未开始。');
    status.className = 'cal-ai-status ' + (state.calibration.aiDone ? 'ok' : (state.calibration.running ? 'busy' : ''));
    const gen = document.querySelector('#calGenBtn'); if (gen) gen.disabled = !state.calibration.aiDone;
  };
  paint(); body._paintStatus = paint;

  function applyT() { const im = document.querySelector('.cal-stage-img'); if (im) im.style.transform = 'translate(' + view.tx + 'px,' + view.ty + 'px) scale(' + view.zoom + ')'; }

  const cols = el('div', 'cal-blind2');
  // 左：大图舞台（缩放/拖拽/页码）
  const left = el('div', 'cal-stage-col');
  const nav = el('div', 'cal-stage-nav');
  const prev = el('button', 'btn btn-ghost btn-sm', '上一份'); prev.type = 'button'; prev.disabled = view.idx <= 0;
  prev.addEventListener('click', () => { view.idx--; view.page = 1; view.zoom = 1; view.tx = 0; view.ty = 0; renderCalibration(); });
  const nxt = el('button', 'btn btn-ghost btn-sm', '下一份'); nxt.type = 'button'; nxt.disabled = view.idx >= groups.length - 1;
  nxt.addEventListener('click', () => { view.idx++; view.page = 1; view.zoom = 1; view.tx = 0; view.ty = 0; renderCalibration(); });
  nav.append(prev, nxt);
  nav.appendChild(el('span', 'cal-stage-who', '第 ' + (view.idx + 1) + '/' + groups.length + ' 份 · ' + (displayNameOfGroup(g) || g.name)));
  left.appendChild(nav);
  if (pages.length > 1) {
    const tabs = el('div', 'cal-page-tabs');
    pages.forEach((f, i) => {
      const tb = el('button', 'cal-page-tab' + ((i + 1) === view.page ? ' active' : ''), '第' + (i + 1) + '页'); tb.type = 'button';
      tb.addEventListener('click', () => { view.page = i + 1; view.zoom = 1; view.tx = 0; view.ty = 0; renderCalibration(); });
      tabs.appendChild(tb);
    });
    left.appendChild(tabs);
  }
  const zoomCtl = el('div', 'cal-zoom-ctl');
  const mkBtn = (label, fn) => { const b = el('button', 'btn btn-ghost btn-sm', label); b.type = 'button'; b.addEventListener('click', fn); return b; };
  zoomCtl.append(
    mkBtn('－', () => { view.zoom = Math.max(0.5, view.zoom / 1.2); applyT(); }),
    mkBtn('＋', () => { view.zoom = Math.min(8, view.zoom * 1.2); applyT(); }),
    mkBtn('实际', () => { view.zoom = 1; view.tx = 0; view.ty = 0; applyT(); })
  );
  zoomCtl.appendChild(el('span', 'muted', 'Ctrl+滚轮缩放 · 按住拖拽平移'));
  left.appendChild(zoomCtl);
  const stage = el('div', 'cal-stage');
  if (curFile && curFile.dataUrl) {
    const img = el('img', 'cal-stage-img');
    img.src = curFile.dataUrl; img.alt = curFile.name || ''; img.draggable = false;
    stage.appendChild(img);
    applyT();
    stage.addEventListener('wheel', (e) => { if (!e.ctrlKey) return; e.preventDefault(); view.zoom = Math.max(0.5, Math.min(8, view.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1))); applyT(); }, { passive: false });
    let drag = null;
    stage.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty }; try { stage.setPointerCapture(e.pointerId); } catch (err) {} stage.classList.add('grabbing'); });
    stage.addEventListener('pointermove', (e) => { if (!drag) return; view.tx = drag.tx + (e.clientX - drag.x); view.ty = drag.ty + (e.clientY - drag.y); applyT(); });
    const endDrag = (e) => { if (!drag) return; drag = null; try { stage.releasePointerCapture(e.pointerId); } catch (err) {} stage.classList.remove('grabbing'); };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
  } else {
    stage.appendChild(el('div', 'empty', '（该页图片未加载，可关闭后重开校准）'));
  }
  left.appendChild(stage);
  cols.appendChild(left);

  // 右：打分面板（仅当前份）
  const right = el('div', 'cal-score-col');
  right.appendChild(el('h4', null, '给分（仅 AI 判分题）'));
  const filledInfo = el('div', 'cal-filled', '');
  const updFilled = () => { const h = state.calibration.human[g.id] || {}; const n = aiQ.filter((x) => h[String(x.q.id)] != null).length; filledInfo.textContent = '本份已填 ' + n + ' / ' + aiQ.length + ' 题'; };
  const form = el('div', 'cal-score-form');
  aiQ.forEach(({ q }) => {
    const key = String(q.id);
    const line = el('div', 'cal-score-row');
    line.appendChild(el('span', 'cal-score-qid', key + '（满分 ' + (Number(q.points) || 0) + '）'));
    const inp = el('input'); inp.type = 'number'; inp.step = '0.5'; inp.min = '0'; inp.max = String(Number(q.points) || 0);
    const cur = state.calibration.human[g.id] && state.calibration.human[g.id][key];
    inp.value = cur != null ? cur : '';
    inp.addEventListener('input', () => {
      if (!state.calibration.human[g.id]) state.calibration.human[g.id] = {};
      if (inp.value === '') delete state.calibration.human[g.id][key];
      else state.calibration.human[g.id][key] = Number(inp.value);
      updFilled();
    });
    line.appendChild(inp);
    form.appendChild(line);
  });
  right.appendChild(filledInfo);
  right.appendChild(form);
  const foot = el('div', 'cal-foot');
  const back = el('button', 'btn btn-ghost', '上一步'); back.type = 'button';
  back.addEventListener('click', () => { if (state.calibration.running) { toast('AI 正在跑，稍候或点关闭取消', 'warn'); return; } state.calibration.step = 1; renderCalibration(); });
  const gen = el('button', 'btn btn-next', '生成对比结果'); gen.type = 'button'; gen.id = 'calGenBtn'; gen.disabled = !state.calibration.aiDone;
  gen.addEventListener('click', () => { state.calibration.step = 3; renderCalibration(); });
  foot.append(back, gen);
  right.appendChild(foot);
  cols.appendChild(right);
  body.appendChild(cols);
  updFilled();
}
/** 旁路判分：复用现有物化/裁图/组包，但只把 sheet-result 收进 state.calibration.ai，绝不写 file.result。 */
async function runCalibrationAi() {
  if (state.calibration.running) return;
  readChannelForm();
  const missing = channelMissingFields(state.channel);
  if (state.channel.channel === 'custom' && missing.length) {
    toast('接口未配置完整（缺少' + missing.join('、') + '），无法让 AI 盲改；请先配好接口', 'err', 8000);
    return;
  }
  if (state.channel.channel !== 'custom') toast('当前是演示通道：AI 分是模拟值，只能验证流程，一致率没有意义', 'warn', 8000);
  const controller = new AbortController();
  state.calibration.controller = controller;
  state.calibration.running = true; state.calibration.aiDone = false;
  state.runStage = 'calibrating'; renderRunButton();
  const btnRun = $('#btnRun'); if (btnRun) btnRun.disabled = true;
  const body = $('#calibrationBody'); if (body && body._paintStatus) body._paintStatus();
  const regionPayloads = new Map();
  try {
    const ids = state.calibration.selected.slice();
    state.calibration.ai = {};
    await materializeGradingGroups(ids, false, controller);
    if (controller.signal.aborted) return;
    const groups = buildAllGroups().filter((g) => ids.indexOf(g.id) >= 0);
    await prepareRegionPayloads(groups, regionPayloads, controller);
    const sheets = groups.map((g) => makeGradingSheet(g, regionPayloads));
    const payload = JSON.parse(JSON.stringify({
      channel: routeModel('grading'),
      grading: gradingSnapshot(),
      sheets, batch: { index: 0, count: 1, total: sheets.length, doneOffset: 0 }
    }));
    const res = await fetch('/api/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal });
    if (!res.ok || !res.body) { const j = await res.json().catch(() => ({})); throw new Error((j.error && j.error.message) || ('HTTP ' + res.status)); }
    const reader = res.body.getReader(); const decoder = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx); buf = buf.slice(idx + 2);
        if (!frame.trim() || frame.startsWith(':')) continue;
        const ev = parseSseFrame(frame);
        if (ev.event === 'done' && ev.data?.fatal) throw new Error(ev.data.fatal.message);
        if (ev.event === 'sheet-result' && ev.data) state.calibration.ai[String(ev.data.sheetId)] = ev.data.result;
      }
    }
    if (ids.some(id=>!state.calibration.ai[id])) throw new Error('样卷返回不完整');
    state.calibration.aiDone = true;
  } catch (e) {
    if (!(controller.signal.aborted || (e && e.name === 'AbortError'))) {
      logUiError('试判校准', e);
      toast('AI 盲改未完成：' + ((e && e.message) || '未知错误') + '。可关闭后重试。', 'err', 8000);
    }
  } finally {
    state.calibration.running = false; state.calibration.controller = null;
    state.runStage = 'idle'; renderRunButton();
    const b2 = $('#btnRun'); if (b2) b2.disabled = false;
    regionPayloads.clear();
    const body2 = $('#calibrationBody'); if (body2 && body2._paintStatus) body2._paintStatus();
  }
}
/** 一致率口径：合=|AI−老师|≤该题满分20%；≥80%稳，否则按平均偏差方向定偏松/偏紧；有效样本<2 样本不足。 */
function computeCalibrationReport() {
  const aiQ = calibrationAiQuestions();
  const sel = state.calibration.selected.slice();
  return aiQ.map(({ q, idx }) => {
    const key = String(q.id), points = Number(q.points) || 0;
    let valid = 0, agree = 0, sumDiff = 0, maxAbs = 0, exact = 0, totalAbs = 0, severe = 0;
    const excluded = {}, sampleDiffs = [];
    const exclude = why => { excluded[why] = (excluded[why] || 0)+1; };
    sel.forEach((gid) => {
      const h = state.calibration.human[gid] && state.calibration.human[gid][key];
      const ares = state.calibration.ai[gid];
      const a = ares && Array.isArray(ares.results) ? ares.results.find((r) => String(r.qid) === key) : null;
      if (h == null || !Number.isFinite(h) || h < 0 || h > points) return exclude('教师未给有效分');
      if (!ares || ares.status === 'error' || !a || a.gradeMissing || a.score == null ||
          ['missing','unparsed'].includes(a.zeroReason) || !Number.isFinite(Number(a.score))) return exclude('识别或判分失败');
      const aScore = Number(a.score);
      valid++;
      const diff = aScore - h; sumDiff += diff;
      const ad = Math.abs(diff); if (ad > maxAbs) maxAbs = ad;
      totalAbs += ad;
      if (ad < 1e-6) exact++;
      if (ad > points * 0.4) severe++;
      sampleDiffs.push({gid,h,a,diff});
      const tol = points > 0 ? points * 0.2 : 0.5;
      if (ad <= tol + 1e-9) agree++;
    });
    const rate = valid ? agree / valid : 0;
    const avgDiff = valid ? sumDiff / valid : 0;
    let verdict;
    if (valid < 2) verdict = '样本不足';
    else if (rate >= 0.8) verdict = '稳';
    else verdict = avgDiff > 0 ? '偏松(AI高)' : (avgDiff < 0 ? '偏紧(AI低)' : '不稳');
    return { q, idx, key, points, valid, rate, avgDiff, maxAbs, verdict, exact, totalAbs, severe, excluded, sampleDiffs };
  });
}
function calibrationVerdictClass(v) { return v === '稳' ? 'ok' : (v === '样本不足' ? 'muted' : 'warn'); }
function renderCalibrationStep3(body) {
  const rows = computeCalibrationReport();
  const bad = rows.filter((r) => r.verdict.indexOf('偏') === 0 || r.verdict === '不稳');
  const note = el('p', 'cal-verdict-note');
  note.textContent = bad.length
    ? ('有 ' + bad.length + ' 题 AI 与你的判分分歧较大，建议先看这些题的细则：' + bad.map((r) => r.key).join('、') + '。也可以直接开始正式阅卷。')
    : rows.some(r=>r.valid < 2) || !rows.length ? '有效样本不足，暂时无法判断一致性。' : '当前样本达到一致率阈值，请结合分差和样本量判断。';
  body.appendChild(note);
  const wrap = el('div', 'table-wrap');
  const tbl = el('table', 'cal-report');
  tbl.innerHTML = '<thead><tr><th>题号</th><th>满分</th><th>有效样本</th><th>一致率</th><th>完全一致</th><th>平均绝对误差</th><th>严重分差 &gt;40%</th><th>排除原因</th><th>平均偏差(AI−你)</th><th>最大分差</th><th>结论</th></tr></thead>';
  const tb = el('tbody');
  rows.forEach((r) => {
    const tr = el('tr', 'cal-row-' + calibrationVerdictClass(r.verdict));
    tr.appendChild(el('td', null, r.key));
    tr.appendChild(el('td', null, String(r.points)));
    tr.appendChild(el('td', null, String(r.valid)));
    tr.appendChild(el('td', null, r.valid ? Math.round(r.rate * 100) + '%' : '—'));
    for (const v of [r.exact/r.valid, r.totalAbs/r.valid, r.severe/r.valid].map((n,i)=>!r.valid?'—':i===1?n.toFixed(2):Math.round(n*100)+'%'))
      tr.appendChild(el('td',null,v));
    tr.appendChild(el('td',null,Object.entries(r.excluded).map(([k,v])=>k+v).join('、')||'—'));
    tr.appendChild(el('td', null, r.valid ? (r.avgDiff > 0 ? '+' : '') + r.avgDiff.toFixed(1) : '—'));
    tr.appendChild(el('td', null, r.valid ? r.maxAbs.toFixed(1) : '—'));
    tr.appendChild(el('td', 'cal-verdict', r.verdict));
    tb.appendChild(tr);
  });
  tbl.appendChild(tb); wrap.appendChild(tbl); body.appendChild(wrap);
  window.WYDesk?.calibrate(body,rows);
  const objCount = (state.grading.questions || []).filter((q) => q && q.type !== 'ai' && !isManualType(q)).length;
  const manualCount = manualQuestions().length;
  if (objCount || manualCount) {
    body.appendChild(el('p', 'muted', '（另有 ' + objCount + ' 道客观/机读题按规则或答案键判分，AI 与你必然一致，不参与校准。'
      + (manualCount ? '人工判分的 ' + manualCount + ' 道题不发给模型，也不参与校准。' : '') + '）'));
  }
  const foot = el('div', 'cal-foot');
  const back = el('button', 'btn btn-ghost', '上一步'); back.type = 'button';
  back.addEventListener('click', () => { state.calibration.step = 2; renderCalibration(); });
  const fix = el('button', 'btn btn-step', '按建议去调细则'); fix.type = 'button'; fix.disabled = !bad.length;
  fix.addEventListener('click', () => {
    if (!bad.length) return;
    const target = bad[0];
    closeCalibrationModal();
    switchModule('grading', { intent: 'system' }); applyPane('grading', 'cards', { intent: 'system' });
    openQuestionEditor(target.idx, true);
  });
  const go = el('button', 'btn btn-next', '知道了，开始正式阅卷'); go.type = 'button';
  go.addEventListener('click', () => { closeCalibrationModal(); const b = $('#btnRun'); if (b) b.click(); });
  foot.append(back, fix, go);
  body.appendChild(foot);
}

function handleSse({ event, data }, batchCtx) {
  if (!data) return;
  const groups = state.activeGroups || buildAllGroups();
  const groupOf = (sheetId) => groups.find((g) => g.id === sheetId)
    || groups.find((g) => g.files.some((f) => f.id === sheetId));
  const isFirst = !batchCtx || batchCtx.index === 0;
  const isLast = !batchCtx || batchCtx.last;
  if (event === 'start') {
    // 续跑（1.1.0）：进度 total 是完整队列数，不让服务端返回的本批待判数覆盖。
    if (state.runProgress && !state.runResume) state.runProgress.total = Number(data.total) || state.runProgress.total;
    const detail = batchCtx && batchCtx.count > 1
      ? `共 ${data.total} 份 · 第 ${batchCtx.index + 1}/${batchCtx.count} 批 · 并发 ${data.concurrency}`
      : '共 ' + data.total + ' 份 · 并发 ' + data.concurrency;
    setRunProgress(state.runProgress ? state.runProgress.done : 0, state.runProgress ? state.runProgress.total : (data.total || 0),
      { title: '正在阅卷', detail });
    // 分批时每批都会发 start，只在第一批提示一次，避免进度文案来回跳。
    if (isFirst) {
      setNotice(state.runSingle
        ? `重新阅卷进行中：《${state.runSingleName || ''}》${data.channel === 'demo' ? '（演示通道）' : '，模型 ' + data.model}`
        : `阅卷进行中：共 ${data.total} 份答题卡${batchCtx && batchCtx.count > 1 ? `，分 ${batchCtx.count} 批提交` : ''}，并发 ${data.concurrency}${data.channel === 'demo' ? '（演示通道）' : '，模型 ' + data.model}`, '', 'run');
    }
  } else if (event === 'log') {
    const g = groupOf(data.sheetId);
    if (g) g.files.forEach((f) => { f.logs = f.logs || []; f.logs.push(data.message); });
  } else if (event === 'sheet-result') {
    const g = groupOf(data.sheetId);
    if (g) {
      if (data.result.usage && window.WYPolicy) {
        (state.usageBatch ||= []).push(data.result.usage);
        const info=document.getElementById('usageSummary');
        if (info) info.textContent = window.WYPolicy.summary(state.usageBatch,
          Math.max(0,Number(data.total)-Number(data.done)),Date.now()-state.runStartedAt);
      }
      const previous = groupResult(g);
      const invalid = data.result.status === 'error' || data.result.results?.some(r =>
        r.gradeMissing || ['missing','unparsed'].includes(r.zeroReason));
      const keep = state.runSingle && invalid && previous && previous.status !== 'error';
      if (invalid) {
        (state.runFailures ||= []).push(g);
        g.files[0].lastFailure = data.result.error?.message || '识别或判分不完整';
      } else delete g.files[0].lastFailure;
      if (!keep && previous && previous.status !== 'error') recordRevision(g, '重新阅卷');
      if (!keep) {
        Object.assign(data.result,window.WYRoster?.identity(g)||{});
        data.result.sourceKey=window.WYDesk?.source(g);
      }
      if (!keep) data.result.rulesFingerprint = state.runResume?.configFingerprint || gradingConfigFingerprint();
      // 一份答题卡的多页共享同一次阅卷结果
      g.files.forEach((f) => {
        if (keep) return;
        f.result = data.result;
        f.status = data.result.status === 'error' ? 'error' : 'done';
      });
      if (!state.activeFileId) state.activeFileId = g.id;
      if (state.runResume && isGroupDone(g) && !state.runResume.done.includes(g.id)) state.runResume.done.push(g.id);
      if (!state.checkpointAt || Date.now() - state.checkpointAt > 4000) {
        state.checkpointAt = Date.now(); scheduleArchiveSave(); window.WYDesk?.checkpoint();
      }
      if (!state.lastSheetPaint || Date.now()-state.lastSheetPaint>250) {
        state.lastSheetPaint=Date.now();renderSheetList();
      }
    }
    if (state.runProgress) state.runProgress.done++;
    setRunProgress(state.runProgress ? state.runProgress.done : 0, state.runProgress ? state.runProgress.total : 0,
      { title: '正在阅卷', detail: state.runProgress ? ('已完成 ' + state.runProgress.done + ' / ' + state.runProgress.total + ' 份答题卡') : '' });
  } else if (event === 'done') {
    // 接口配置类错误：整批已中止，绝不能显示“阅卷完成”。
    if (data.fatal) {
      state.runFatal = data.fatal;
      const fatalErr = new Error('接口配置有误：' + (data.fatal.message || '未知错误'));
      fatalErr.fatal = data.fatal;
      throw fatalErr;
    }
    // 分批时中途批次也会发 done，只在最后一批显示整体完成提示。
    if (!isLast) return;
    const demoNote = state.runChannel === 'demo' ? '（演示通道生成的模拟成绩，不能作为真实成绩）' : '';
    if (state.runSingle) {
      const g = state.runFailures?.[0];
      setNotice((g
        ? `重新阅卷结束：《${g.name}》识别或判分不完整，已保留原有有效成绩，请核对。`
        : `重新阅卷结束：《${state.runSingleName || ''}》新成绩已覆盖旧成绩，其他答题卡不受影响。`) + demoNote,
      g ? 'warn' : 'ok', 'run');
      toast(g ? '重新阅卷完成（有失败项）' : ('重新阅卷完成' + (demoNote ? '（演示通道模拟成绩）' : '')), g ? 'err' : 'ok');
      setRunProgress(1, 1, { title: '重新阅卷完成', detail: '已处理 1 份答题卡' });
      return;
    }
    const errs = (state.runFailures || []).length;
    setNotice(
      (errs ? `阅卷结束：${data.done}/${data.total} 份，${errs} 份失败或部分未判，请核对。` :
        `阅卷结束：${data.done}/${data.total} 份，全部分数已算出；带「提示」的题请留意核对。`) + demoNote,
      errs ? 'warn' : 'ok',
      'run'
    );
    toast('阅卷完成' + (demoNote ? '（演示通道模拟成绩）' : ''), errs ? 'err' : 'ok');
    setRunProgress(data.total || 0, data.total || 0, { title: '阅卷完成', detail: '已处理 ' + data.total + ' 份答题卡' });
    showNextHint('graded');
  }
}

/* ------------------------- 导出 ------------------------- */

/* ------------------------- 按班级排序（仅导出用） -------------------------
 * 只决定导出文件里的先后顺序，不改任何判分结果、不改屏幕上的列表。
 *   ① 年级：从身份区识别的班级文字里取（初二1班 / 高三5班）。取不到按"无年级"处理，
 *      有年级的排在无年级之前，免得「5班」和「高三5班」混在一起分不清。
 *   ② 班号：按数值排（1班 < 2班 < 10班），不能按字符串。
 *   ③ 没框身份区（没有班级）的排最后，不猜。
 *   ④ 同班按姓名拼音；仍相同则保持导入顺序（稳定排序，避免每次导出顺序跳动）。
 */
const GRADE_RANK = { 初一: 1, 初二: 2, 初三: 3, 高一: 4, 高二: 5, 高三: 6 };

/** '高三5班' → 6；'初二3班' → 2；'5班' / '' / '未分班' → 0（表示没有年级信息）。 */
function gradeRankOf(text) {
  const s = String(text || '').replace(/\s+/g, '');
  const m = s.match(/初([一二三])|高([一二三])/);
  if (!m) return 0;
  const sub = { 一: 1, 二: 2, 三: 3 }[m[1] || m[2]] || 0;
  return (m[1] ? 0 : 3) + sub;
}

/** 班级文字 → 班号数字；取不到返回 ''（参与排序时排最后）。复用 Xlsx 的同一套提取规则。 */
function clsKeyOf(text) {
  const X = window.Xlsx;
  const v = X && typeof X.classNumber === 'function'
    ? X.classNumber(text)
    : (String(text || '').match(/(\d+)/) ? Number(String(text || '').match(/(\d+)/)[1]) : '');
  return v === '' || v === null || v === undefined ? '' : Number(v);
}

/** 行对象需带 clsText / cls / name / idx。 */
function compareByClass(a, b) {
  const ga = gradeRankOf(a.clsText), gb = gradeRankOf(b.clsText);
  if (ga !== gb) { if (ga && gb) return ga - gb; return ga ? -1 : 1; }
  const ca = a.cls === '' ? Infinity : Number(a.cls);
  const cb = b.cls === '' ? Infinity : Number(b.cls);
  if (ca !== cb) return ca - cb;
  const byName = String(a.name || '').localeCompare(String(b.name || ''), 'zh');
  if (byName) return byName;
  return (a.idx || 0) - (b.idx || 0);
}

/** 给学生行（已带 clsText/cls/name/total）按班级排序，返回新数组，原数组不动。 */
function sortPeopleByClass(people) {
  const rows = people.map((p, i) => Object.assign({ idx: i }, p));
  rows.sort(compareByClass);
  return rows;
}

/** 给答题卡分组按班级排序（考试分析卡导出用），返回新数组。 */
function sortGroupsByClass(groups) {
  const rows = groups.map((g, i) => {
    const res = groupResult(g) || groupOmrResult(g);
    const clsText = (res && (res.className || res.class)) || '';
    return {
      idx: i, g, clsText, cls: clsKeyOf(clsText),
      name: cleanIdentityPart(res && res.studentName) || g.name || ''
    };
  });
  rows.sort(compareByClass);
  return rows.map((r) => r.g);
}

function csvEscape(v) {
  let s = v === null || v === undefined ? '' : String(v);
  // 防 CSV 公式注入：学生姓名/作答/备注等来自模型或用户，若以 = + - @ 或
  // 空白+这些字符开头，Excel/WPS 打开时会当成公式执行。前置单引号强制按文本解析。
  // 注意不误伤纯数字得分（如 -1 分）：仅当含非数字字符时才加引号，保证分数列仍可计算。
  if (/^[\s]*[=+@]/.test(s) || /^[\s]*-/.test(s)) {
    if (!/^[\s]*-?\d+(\.\d+)?[\s]*$/.test(s)) s = "'" + s;
  }
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function rubricTextBrief(q) {
  return rubricTextOf(q).replace(/\r?\n/g, ' / ');
}

function exportCsv() {
  const done = doneGroups();
  if (!done.length && !failedGroups().length) { toast('暂无可导出的结果', 'err'); return; }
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
        (r.pending || r.ungraded || window.WYReports?.issue(r) || res?.status==='error') ? '' : r.score, r.points, window.WYReports?.issue(r) || statusText(r.status, r._category === 'objective'), r.confidence === null ? '' : r.confidence,
        String(r.reason || '').replace(/\n/g, ' '), bd,
        r.deduction ? `${r.deduction.reason} 扣${r.deduction.deduction}分` : '',
        r.manual ? '人工判分' : (r.edited ? '人工校正' : '')
      ].map(csvEscape).join(','));
    });
  });

  const summary = ['', '文件,页数,学号,姓名,客观题得分,客观题满分,主观题得分,主观题满分,总分,满分,得分率,未得分数,提示数,需留意'];
  done.forEach((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    const sc = scoreSummary(rs);
    const partial=window.WYReports?.incomplete(g,rs);
    if(partial)for(const part of [sc.total,sc.objective,sc.subjective])part.score='';
    summary.push([g.name, g.files.length, (res && res.studentId) || '', (res && res.studentName) || '',
      sc.objective.score, sc.objective.full, sc.subjective.score, sc.subjective.full,
      sc.total.score, sc.total.full,
      !partial && sc.total.full ? Math.round((sc.total.score / sc.total.full) * 100) + '%' : '',
      rs.filter((r) => r.status === 'wrong').length,
      rs.filter((r) => r.needsAttention).length,
      partial ? '未完整判分 '+attentionCellOf(rs) : attentionCellOf(rs)].map(csvEscape).join(','));
  });
  // 判分失败的卷进汇总表（A3）：分数列留空，需留意写「未判分」
  failedGroups().forEach((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    summary.push([g.name, g.files.length, (res && res.studentId) || '', (res && res.studentName) || '',
      '', '', '', '', '', '', '', '', '', '未判分'].map(csvEscape).join(','));
  });

  const rubricSection = ['', '评分细则配置,题号,评分细则'];
  state.grading.questions.forEach((q) => {
    rubricSection.push(['评分细则配置', q.id, rubricTextBrief(q)].map(csvEscape).join(','));
  });

  download('阅卷结果_' + new Date().toISOString().slice(0, 10) + '.csv',
    '\ufeff' + detail.join('\n') + '\n' + summary.join('\n') + '\n' + rubricSection.join('\n'), 'text/csv;charset=utf-8');
  toast('CSV 已导出', 'ok');
  markSessionExported();
}

function exportJson() {
  const done = doneGroups();
  if (!done.length && !failedGroups().length) { toast('暂无可导出的结果', 'err'); return; }
  const data = {
    exportedAt: new Date().toISOString(),
    tool: 'wenyan-pan',
    channel: { name: state.channel.channel, model: state.channel.model },
    grading: state.grading,
    failed: failedGroups().map(g=>({id:g.id,file:g.name,reason:groupResult(g)?.error?.message || '未判分'})),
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
  markSessionExported();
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
  if (!done.length && !failedGroups().length) { toast('暂无可导出的结果', 'err'); return; }
  const X = window.Xlsx;
  if (!X || typeof X.build !== 'function') {
    toast('Excel 模块未加载，请刷新页面', 'err'); return;
  }

  // 汇总每名学生一行所需的数据
  const people = done.map((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    const sc = scoreSummary(rs);
    const partial=window.WYReports?.incomplete(g,rs);
    if(partial)for(const part of [sc.total,sc.objective,sc.subjective])part.score='';
    return {
      cls: X.classNumber((res && res.className) || (res && res.class)),
      clsText: (res && (res.className || res.class)) || '',
      name: cleanIdentityPart(res && res.studentName) || g.name,
      objective: sc.objective,
      subjective: sc.subjective,
      total: sc.total,
      attention: partial?'未完整判分 '+attentionCellOf(rs):attentionCellOf(rs),
      results: rs
    };
  });
  // 判分失败的卷也进表（A3）：分数留空、需留意列写「未判分」，否则老师从导出里看不出谁没判上。
  failedGroups().forEach((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const blank = { score: '', full: 0 };
    people.push({
      cls: X.classNumber((res && res.className) || (res && res.class)),
      clsText: (res && (res.className || res.class)) || '',
      name: cleanIdentityPart(res && res.studentName) || g.name,
      objective: blank, subjective: blank, total: { score: '', full: 0 },
      attention: '未判分', results: [], failed: true
    });
  });

  const qCols = reportColumns(people);
  // 表头：班级 | 姓名 | 客观 | 主观 | 总分 | 各题号（2.8.x 需留意列已从成绩登记表全部移除）
  const header = ['班级', '姓名', '客观', '主观', '总分'].concat(qCols.map((q) => q.num));

  // 数据行构造（1.2.1）：两份页签共用同一套汇总逻辑，只换排序
  const rowOf = (p) => {
    const byNum = new Map();
    p.results.forEach((r) => {
      byNum.set(resultKey(r), r);
    });
    const row = [p.cls, p.name, p.objective.score, p.subjective.score, p.total.score];
    qCols.forEach((q) => {
      const r = byNum.get(q.key);
      if (!r) { row.push(p.failed ? '' : ' '); return; }
      if(window.WYReports?.issue(r)){row.push('');return;}
      if (r._category === 'objective') {
        // 答对留空格，答错/未答/复核一律 ×
        row.push(r.status === 'correct' ? ' ' : '×');
      } else {
        row.push(Number(r.score) || 0);
      }
    });
    return row;
  };
  const buildRows = (list) => [header.slice()].concat(list.map((p) => rowOf(p)));

  // 页签 1：按总分降序（原有行为）；页签 2：按文件顺序（doneGroups 原序）；
  // 页签 3：按班级排序（年级 → 班号 → 姓名，未分班的排最后）
  const byScore = people.slice().sort((a, b) => (b.total.score || 0) - (a.total.score || 0));
  const scoreRows = buildRows(byScore);
  const fileRows = buildRows(people);
  const classOrdered = sortPeopleByClass(people);

  // 列宽：身份与汇总列稍宽，题号列窄（对齐样例的紧凑打印效果；需留意列已移除）
  const columns = [
    { width: 6 }, { width: 12 }, { width: 6 }, { width: 6 }, { width: 6 }
  ].concat(qCols.map(() => ({ width: 5 })));

  /* 2.8.x 按班级排序改版（用户要求）：每个班独占一张横向 A4 页、每页自带表头；
     · 列宽按全部班级的实际内容算（最长显示宽度 + 2，钳 4~28）
     · 行高按该班人数算，压进一页可印高度（A4 横向 8.27in − 上下 0.3in 边距 = 552pt）
     · 班与班之间写手动分页符（id=上一班最后一行），保证一班一页 */
  const dispW = (s) => { let n = 0; for (const ch of String(s == null ? '' : s)) n += ch.codePointAt(0) > 0x2e7f ? 2 : 1; return n; };
  const classPlain = buildRows(classOrdered);
  const classColumns = [];
  for (let ci = 0; ci < header.length; ci++) {
    let w = 0;
    for (const r of classPlain) w = Math.max(w, dispW(r[ci]));
    let cw = Math.max(4, Math.min(28, Math.ceil(w + 2.5)));
    // 2.8.5 横向溢出修复（用户截图：18.2/19 被挤到第二页）：收缩班级/姓名与小计列、题号列封顶，
    // 让总宽 ≈1048px 直接落进 0.25in 边距的 1074px 可印宽（fitToWidth 在部分表格软件不生效）。
    if (ci === 0) cw = Math.min(cw, 4);
    else if (ci === 1) cw = Math.min(cw, 7.5);
    else if (ci <= 4) cw = Math.min(cw, 5);
    else cw = Math.min(cw, 5.5);
    classColumns.push({ width: cw });
  }

  const classGroups = [];
  const classByKey = new Map();
  classOrdered.forEach((p) => {
    const key = String(p.clsText || '').trim() || '未分班';
    if (!classByKey.has(key)) { classByKey.set(key, []); classGroups.push(key); }
    classByKey.get(key).push(p);
  });
  const PAGE_LAND = {
    orientation: 'landscape', paperSize: 9, fitToWidth: 1, fitToHeight: 0, center: true,
    margins: { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.15, footer: 0.15 }
  };
  const PAGE_PRINTABLE_H = (8.27 - 0.6) * 72;
  const CLASS_HEADER_H = 22;
  const CLASS_ROW_MAX = 22;
  const classSheetRows = [];
  const classSheetHeights = [];
  const classBreaks = [];
  classGroups.forEach((key, gi) => {
    const list = classByKey.get(key);
    classSheetRows.push(header.map((h) => ({ v: h, s: 3 })));
    classSheetHeights.push(CLASS_HEADER_H);
    const n = Math.max(1, list.length);
    const rowH = Math.max(10, Math.min(CLASS_ROW_MAX, Math.floor((PAGE_PRINTABLE_H - CLASS_HEADER_H) / n)));
    list.forEach((p) => { classSheetRows.push(rowOf(p)); classSheetHeights.push(rowH); });
    if (gi < classGroups.length - 1) classBreaks.push(classSheetRows.length);
  });

  const bytes = X.build({
    sheets: [
      { name: '按成绩排序', columns, rows: scoreRows, headerRows: 1, grid: true },
      { name: '按文件顺序', columns, rows: fileRows, headerRows: 1, grid: true },
      { name: '按班级排序', columns: classColumns, rows: classSheetRows, headerRows: 1, headerStyle: 3, grid: true,
        rowHeights: classSheetHeights, page: PAGE_LAND, rowBreaks: classBreaks }
    ]
  });

  download('成绩登记表_' + new Date().toISOString().slice(0, 10) + '.xlsx', bytes,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  toast('成绩登记表已导出', 'ok');
  markSessionExported();
}

/* ------------------------- 考试分析卡导出（学生报告卡 PDF） -------------------------
 * 只读复用现有判分结果；建议文本复用逐生教师建议管线（AI 或本地规则），科目维度已在其提示词生效。
 * 桌面版：主进程离屏窗口 printToPDF 批量每人一个 PDF；浏览器版：渲染到打印根后 window.print（存为 PDF）。
 */
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function buildCardModel(g) {
  const res = groupResult(g) || groupOmrResult(g);
  const rs = combinedResults(g);
  const sc = scoreSummary(rs);
  const qMap = {};
  (state.grading.questions || []).forEach((q) => { if (q) qMap[normalizeQid(q.id)] = q; });
  const weakT = state.stats.weakThreshold || 0.6;
  const objWrong = rs.filter((r) => r._category === 'objective' && (Number(r.score) || 0) < (Number(r.points) || 0)).map((r) => String(r.qid));
  const subjCells = rs.filter((r) => r._category !== 'objective').map((r) => {
    const full = Number(r.points) || 0, score = Number(r.score) || 0;
    return { qid: String(r.qid), score, full, low: full > 0 && score / full < weakT };
  });
  const focus = rs.filter((r) => r._category !== 'objective')
    .map((r) => {
      const full = Number(r.points) || 0, score = Number(r.score) || 0;
      const q = qMap[normalizeQid(r.qid)] || {};
      const kp = (q.knowledgePoints && (q.knowledgePoints.primary || q.knowledgePoints.secondary)) || '';
      return { qid: String(r.qid), score, full, kp, rate: full > 0 ? score / full : 1, breakdown: breakdownTextOf(r) };
    })
    .filter((x) => x.full > 0 && x.rate < 0.8)
    .sort((a, b) => a.rate - b.rate)
    .slice(0, 5)
    .map((x) => ({ qid: x.qid, got: x.score + ' / ' + x.full, kp: x.kp, breakdown: x.breakdown }));
  return {
    exam: (state.currentTask && state.currentTask.examName) || '本次考试',
    name: cleanIdentityPart(res && res.studentName) || g.name,
    cls: cleanIdentityPart((res && (res.className || res.class)) || '') || '未分班',
    sid: (res && res.studentId) || '',
    objScore: sc.objective.score, objFull: sc.objective.full,
    subjScore: sc.subjective.score, subjFull: sc.subjective.full,
    total: sc.total.score, full: sc.total.full,
    rate: sc.total.full ? Math.round(sc.total.score / sc.total.full * 100) : 0,
    objWrong, subjCells, focus
  };
}
function buildAnalysisCardHtml(m, advice) {
  const subjCellsHtml = m.subjCells.length
    ? m.subjCells.map((c) => '<div class="qc' + (c.low ? ' low' : '') + '"><b>' + escHtml(c.qid) + '</b><span>' + c.score + '/' + c.full + '</span></div>').join('')
    : '<span class="none">无主观题</span>';
  const objWrongHtml = m.objWrong.length ? m.objWrong.map((q) => '<span class="ow">' + escHtml(q) + '</span>').join('') : '<span class="none">全部正确</span>';
  // 2.8.x 方案 A：手写区(错因/提升办法)按错题条数自动均分高度——5 条时 100px，少于 5 条按 500/n 加大（钳 40–240）
  const fillH = m.focus.length ? Math.max(40, Math.min(240, Math.round(400 / m.focus.length))) : 34;
  const fillTd = '<td class="fill" style="height:' + fillH + 'px"></td>';
  const focusRows = m.focus.length
    ? m.focus.map((f) => '<tr><td>' + escHtml(f.qid) + '</td><td>' + escHtml(f.got) + '</td><td>' + escHtml(f.kp || '—') + '</td><td class="bd">' + escHtml(f.breakdown || '—') + '</td>' + fillTd + fillTd + '</tr>').join('')
    : '<tr><td colspan="6" class="none">本次没有得分率低于 80% 的题目</td></tr>';
  return '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>' + escHtml(m.exam) + ' 考试分析卡</title><style>'
    + '@page{size:A4;margin:14mm}'
    + 'body{font-family:"Microsoft YaHei","PingFang SC",sans-serif;color:#111;font-size:13.5px;margin:0;display:flex;flex-direction:column;min-height:265mm}'
    + '.head{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #000;padding-bottom:6px}'
    + '.head h1{font-size:18px;margin:0}.head .who{font-size:11px;color:#333;margin-top:3px}'
    + '.head .score{text-align:right}.head .score .big{font-size:24px;font-weight:700}.head .score .sub{font-size:11px;color:#333}'
    + 'h2{font-size:15px;margin:20px 0 7px;color:#111}'
    + '.row{display:flex;gap:4px;flex-wrap:nowrap}'
    + '.qc{flex:1 1 0;min-width:0;text-align:center;border:1px solid #000;border-radius:3px;padding:3px 1px;font-size:11.5px;line-height:1.35}'
    + '.qc.low{background:#8c8c8c}.qc.low span{color:#000}.qc.low b{color:#000}.qc span{color:#333}'
    + '.ow{display:inline-block;border:1px solid #000;background:#8c8c8c;border-radius:3px;padding:2px 8px;font-size:12.5px;margin-right:4px;color:#000}'
    + '.none{color:#666;font-size:11px}'
    + 'table{width:100%;border-collapse:collapse;margin-top:2px;table-layout:fixed}th,td{border:1px solid #000;padding:6px 6px;font-size:12.5px;text-align:left;vertical-align:top;word-break:break-word}'
    + 'th{background:#eee}td.fill{height:100px}.bd{line-height:1.55}'
    + '.advice{font-size:14px;line-height:1.9;color:#222;border-left:3px solid #8c8c8c;background:#f5f7f5;padding:7px 10px}'
    + '.foot{margin-top:auto;text-align:right;color:#777;font-size:10px}'
    + '</style></head><body>'
    + '<div class="head"><div><h1>' + escHtml(m.exam) + ' 考试分析卡</h1><div class="who">' + escHtml(m.name) + '　' + escHtml(m.cls) + (m.sid ? '　学号 ' + escHtml(m.sid) : '') + '</div></div>'
    + '<div class="score"><div class="big">' + m.total + '<span style="font-size:12px;color:#666"> / ' + m.full + '</span></div><div class="sub">客观 ' + m.objScore + '/' + m.objFull + ' · 主观 ' + m.subjScore + '/' + m.subjFull + ' · 得分率 ' + m.rate + '%</div></div></div>'
    + '<h2>逐题得分</h2><div style="font-size:10px;color:#666">客观题 · 错题题号</div><div>' + objWrongHtml + '</div>'
    + '<div style="font-size:10px;color:#666;margin-top:6px">主观题 · 得分/总分（灰底=低于阈值）</div><div class="row">' + subjCellsHtml + '</div>'
    + '<h2>重点错题</h2><div style="font-size:10px;color:#666;margin-bottom:3px">评分明细 = 本题得分点（得分/满分）</div><table><colgroup><col style="width:10%"><col style="width:11%"><col style="width:13%"><col style="width:26%"><col style="width:18%"><col style="width:22%"></colgroup><thead><tr><th>题号</th><th>得分/总分</th><th>知识点</th><th>评分明细</th><th>错因</th><th>提升办法</th></tr></thead><tbody>' + focusRows + '</tbody></table>'
    + '<h2>阅卷建议</h2><div class="advice">' + escHtml(advice || '（未生成）') + '</div>'
    + '<div class="foot">文砚判 · 本次阅卷自动生成</div>'
    + '</body></html>';
}
function exportCardScopeGroups() {
  const scope = ($('#exportCardScope') || {}).value || 'all';
  const done = doneGroups();
  if (scope === 'current') {
    const g = done.find((x) => x.id === state.activeFileId) || (state.scoreStudentId && done.find((x) => x.id === state.scoreStudentId));
    return g ? [g] : [];
  }
  return done;
}
async function doExportAnalysisCards() {
  const scoped = exportCardScopeGroups();
  // 学生顺序：默认按文件顺序（与既有行为一致）；选「按班级顺序」时按 年级 → 班号 → 姓名 重排。
  // 重排发生在生成建议之前，后面 advices 与 items 的下标依旧一一对应。
  const groups = (($('#exportCardOrder') || {}).value === 'class') ? sortGroupsByClass(scoped) : scoped;
  if (!groups.length) { toast('没有可导出的已阅卷学生', 'err'); return; }
  const useAi = !!(($('#exportCardAi') || {}).checked);
  if (useAi && state.channel.channel !== 'custom') toast('未配置正式接口，AI 建议将用本地规则生成', 'warn');
  const people = groups.map((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    return { cls: cleanIdentityPart((res && (res.className || res.class)) || '') || '未分班', name: cleanIdentityPart(res && res.studentName) || g.name, total: scoreSummary(rs).total, results: rs };
  });
  let advices = [];
  try { advices = await buildAdviceForPeople(people, useAi, { minChars: 120, maxChars: 200 }); } catch (e) { advices = people.map(() => ''); }
  const items = groups.map((g, i) => {
    const m = buildCardModel(g);
    return { fileName: (m.cls + '_' + m.name + '_' + m.exam).replace(/\s+/g, ''), html: buildAnalysisCardHtml(m, advices[i] || '') };
  });
  const desktop = !!(window.WenyanReport && window.WenyanReport.available);
  if (desktop) {
    const dir = ($('#exportCardDir') || {}).value || '';
    if (!dir) { toast('请先选择导出目录', 'err'); return; }
    setAdviceProgress(0, items.length, '正在生成 PDF');
    const r = await window.WenyanReport.exportPdf({ dir, items });
    setStepBadge('#exportCardBadge', null);
    if (r && r.ok) toast('已导出 ' + r.count + ' 份考试分析卡到所选目录', 'ok', 6000);
    else toast('导出失败：' + ((r && r.message) || '未知错误'), 'err', 8000);
  } else {
    // 浏览器版：拼成一份打印文档，交给浏览器"打印 / 另存为 PDF"
    const root = $('#reportPrintRoot');
    if (root) { root.innerHTML = items.map((it) => '<div class="report-print-page">' + it.html.replace(/^[\s\S]*<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '') + '</div>').join(''); }
    toast('浏览器版将打开打印窗口，请在其中选择"另存为 PDF"', 'warn', 5000);
    document.body.classList.add('printing-cards');
    setTimeout(() => {
      try { window.print(); } catch (e) { logUiError('导出打印', e); }
      setTimeout(() => document.body.classList.remove('printing-cards'), 500);
    }, 300);
  }
  closeExportPanel();
}
function openExportPanel() {
  if (state.runStage !== 'idle') { toast('请等阅卷 / 校准结束后再导出', 'warn'); return; }
  if (!doneGroups().length) { toast('还没有已阅卷的学生，无法导出分析卡', 'err'); return; }
  const m = $('#exportCardModal'); if (m) m.hidden = false;
  const badge = $('#exportCardBadge'); if (badge) badge.hidden = true;
}
function closeExportPanel() { const m = $('#exportCardModal'); if (m) m.hidden = true; }
async function chooseExportDir() {
  if (!(window.WenyanReport && window.WenyanReport.available)) { toast('目录选择仅桌面版可用；浏览器版用打印另存为 PDF', 'warn'); return; }
  const r = await window.WenyanReport.chooseDir();
  if (r && !r.canceled) { const inp = $('#exportCardDir'); if (inp) inp.value = r.dir; }
}

/* ------------------------- 评分明细导出（含整体教师建议） ------------------------- */

/** 把某题的得分点明细压成一行短文本，供单元格展示。 */
function breakdownTextOf(r) {
  const parts = [];
  (r && Array.isArray(r.breakdown) ? r.breakdown : []).forEach((b) => {
    if (!b) return;
    const name = String(b.name || '得分点').trim();
    const score = Number(b.score);
    const max = Number(b.max);
    parts.push(name + (Number.isFinite(score) && Number.isFinite(max) ? ' ' + score + '/' + max : ''));
  });
  if (r && r.deduction) {
    const d = r.deduction;
    parts.push('扣' + (Number(d.deduction) || 0) + (d.reason ? '（' + String(d.reason).slice(0, 20) + '）' : ''));
  }
  return parts.join('；').slice(0, 300);
}

/** 汇总一名学生的主观题数据，供本地规则 / AI 建议与明细表共用。 */
function adviceStudentOf(p) {
  const subj = (p.results || []).filter((r) => r._category !== 'objective');
  return {
    name: p.name,
    cls: p.cls,
    items: subj.map((r) => ({
      qid: r.qid,
      score: r.score,
      points: r.points,
      answer: r.studentAnswer !== undefined ? r.studentAnswer : r.answer,
      breakdown: r.breakdown,
      breakdownText: breakdownTextOf(r),
      deductionText: r.deduction
        ? ('扣' + (Number(r.deduction.deduction) || 0) + (r.deduction.reason ? '：' + r.deduction.reason : ''))
        : ''
    }))
  };
}

/** 逐生生成整体教师建议：勾选用 AI 则调后端，失败自动回落本地规则；未勾选直接用本地规则。 */
async function buildAdviceForPeople(people, useAi, len) {
  await ensureAdviceRuntime();
  const out = [];
  for (let i = 0; i < people.length; i++) {
    if (adviceRunAbort && adviceRunAbort.aborted) break;
    const p = people[i];
    const student = adviceStudentOf(p);
    let advice = '';
    if (useAi) {
      try {
        const data = await withBusy('正在生成教师建议（第 ' + (i + 1) + ' / ' + people.length + ' 人）…', async () => {
          const res = await fetch('/api/advice', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ channel: routeModel('analysis'), student, subject: state.grading.subject || '', stage: state.grading.stage || '', dims: aiDimsForSubject(state.grading.subject || ''), maxChars: len && len.maxChars, minChars: len && len.minChars }),
            signal: adviceRunAbort ? adviceRunAbort.signal : undefined
          });
          return await res.json();
        });
        if (data.ok) advice = String(data.advice || '').trim();
      } catch (e) {
        // 失败不阻断导出，交由下面的本地规则兜底；取消则立即停止
        if (adviceRunAbort && adviceRunAbort.aborted) break;
        advice = '';
      }
    }
    if (!advice) advice = buildLocalAdviceRaw(student);
    out.push(advice);
    setAdviceProgress(i + 1, people.length, p.name);
  }
  return out;
}

/** 本地规则（与后端同口径），避免离线时还要走一轮请求。 */
function buildLocalAdviceRaw(student) {
  const items = Array.isArray(student && student.items) ? student.items : [];
  const weak = [];
  items.forEach((it) => {
    const got = Number(it.score);
    const full = Number(it.points);
    if (Number.isFinite(got) && Number.isFinite(full) && full > 0 && got / full < 0.6) {
      const qid = String(it.qid || '').replace(/\s+/g, '');
      const bd = Array.isArray(it.breakdown) ? it.breakdown : [];
      const lost = bd.filter((b) => Number(b.score) < Number(b.max))
        .map((b) => String(b.name || '').trim()).filter(Boolean);
      const detail = lost.length ? lost.slice(0, 2).join('、') + '失分较多'
        : (String(it.deductionText || '').trim().slice(0, 24) || '要点覆盖不足');
      weak.push(qid ? qid + '：' + detail : detail);
    }
  });
  let lang = '';
  const answers = items.map((it) => String(it.answer || '')).join(' ');
  if (/(因此所以|然后呢|就是|大概|好像|可能吧)/.test(answers)) lang = '表达偏口语，建议改用学科术语';
  else if (!/[；;。]/.test(answers) && answers.trim()) lang = '作答未分点，建议按要点分层表述';
  const parts = [];
  parts.push(weak.length ? '主要失分在' + weak.slice(0, 2).join('；') + '。' : '各题要点覆盖较完整，继续保持。');
  if (lang) parts.push(lang + '。');
  parts.push('建议对照评分细则补牢薄弱要点，答题时分点作答、术语规范。');
  let s = parts.join('').replace(/\s+/g, ' ').trim();
  return s.length > 100 ? s.slice(0, 99) + '…' : s;
}

let adviceRunAbort = null;
function setAdviceProgress(done, total, name) {
  const btn = $('#btnExportScoreDetail');
  if (btn) btn.textContent = '生成建议 ' + done + '/' + total + '…';
  setStepBadge('#adviceStepBadge', done, total, '正在生成建议');
  const t = $('#toast');
  if (t) { t.textContent = '正在生成教师建议：' + done + '/' + total + '（' + name + '）'; t.className = 'toast'; t.hidden = false; }
}
function resetAdviceUi() {
  const btn = $('#btnExportScoreDetail');
  if (btn) btn.textContent = '导出评分明细';
  setStepBadge('#adviceStepBadge', null);
}

async function ensureAdviceRuntime() { return true; }

/**
 * 导出评分明细（2.8.x 改版）：单行表头横向表。
 * 姓名 | 班级 | 客观题 | 主观题 | 总分 | 逐题得分（列头带满分）| 得分点明细
 * 长文本列自动换行、行高按内容估算、冻结表头+姓名、自动筛选。
 * 教师建议不导出（用户拍板去掉；报告卡的手写建议不在本表；不再调用建议生成）。
 */
async function exportScoreDetail() {
  const done = doneGroups();
  if (!done.length) { toast('暂无可导出的结果', 'err'); return; }
  const X = window.Xlsx;
  if (!X || typeof X.build !== 'function') {
    toast('Excel 模块未加载，请刷新页面', 'err'); return;
  }

  const people = done.map((g) => {
    const res = groupResult(g) || groupOmrResult(g);
    const rs = combinedResults(g);
    const sc = scoreSummary(rs);
    if(window.WYReports?.incomplete(g,rs)) sc.total.score='';
    return {
      cls: X.classNumber((res && res.className) || (res && res.class)),
      clsText: (res && (res.className || res.class)) || '',
      name: cleanIdentityPart(res && res.studentName) || g.name,
      total: sc.total, obj: sc.objective, subj: sc.subjective,
      results: rs
    };
  });

  const qCols = reportColumns(people,true);

  /* 2.8.x 评分明细改版（用户验收反馈的落地）：
     · 单行表头：不再两行错位；题号列头「16（1）」+换行满分，保持文本（16.1 数值歧义修复）
     · 客观/主观小计列：总分=客观+主观可核对（此前表内只有主观题，总分对不上逐题和）
     · 每题一列得分；得分点明细合并为一列、按大题号分行（16、17、18 各一行，同一大题下小题归一行）
     · 长文本列自动换行 + 行高按内容估算；表头加粗底色；冻结表头+姓名列；自动筛选 */
  const dispLen = (s) => { let n = 0; for (const ch of String(s || '')) n += ch.codePointAt(0) > 0x2e7f ? 2 : 1; return n; };
  const linesFor = (text, width) => String(text || '').split('\n')
    .reduce((n, seg) => n + Math.max(1, Math.ceil(dispLen(seg) / width)), 0);
  const pointsOf = (key) => {
    for (const p of people) {
      const r = p.results.find((x) => resultKey(x) === key);
      if (r && r.points != null) return Number(r.points) || 0;
    }
    return '';
  };
  // 2.8.x 按大题号分行：16、17、18 各占一行；同一大题下的小题明细并到这一行里（小题号仍保留可对照）
  const majorOf = (qid) => { const m = String(qid || '').match(/^\s*(\d+)/); return m ? m[1] : String(qid || '').trim(); };
  const detailLinesOf = (p) => {
    const groups = new Map();
    p.results.filter((r) => r._category !== 'objective').forEach((r) => {
      const d = breakdownTextOf(r);
      if (!d) return;
      const base = majorOf(r.qid);
      if (!groups.has(base)) groups.set(base, []);
      const qid = String(r.qid);
      groups.get(base).push(qid === base ? d : (qid + ' ' + d));
    });
    return Array.from(groups.entries())
      .sort((a, b) => (Number(a[0]) - Number(b[0])) || String(a[0]).localeCompare(String(b[0]), 'zh', { numeric: true }))
      .map(([base, parts]) => base + '：' + parts.join('；'));
  };
  const hasDetail = people.some((p) => detailLinesOf(p).length);
  // 2.8.x 压缩版：明细列 46→60 减少折行；其余列略收，让总宽仍在可印宽内（fitToWidth 兜底）
  const DETAIL_W = 60;

  const head = ['姓名', '班级', '客观题', '主观题', '总分'];
  qCols.forEach((q) => head.push(String(q.id) + '\n' + pointsOf(q.key) + '分'));
  if (hasDetail) head.push('得分点明细');

  /* 2.8.x 打印友好布局（用户要求）：
     · A4 横向 + 按宽度缩放到一页宽（页面视图不超页边）
     · 每个学生一个「表头行 + 数据行 + 间距行」小块：裁剪后每份都带完整表头
     · 只留块间行距（10 高的空行），列之间不加空白列（用户拍板）
     · 按估算的缩放后高度在学生块之间手动分页，避免表头与数据被页界线劈开 */
  const GAP_H = 6;
  const HEADER_H = 26;
  const contentCols = [{ width: 9 }, { width: 5.5 }, { width: 7.5 }, { width: 7.5 }, { width: 6 }];
  qCols.forEach(() => contentCols.push({ width: 7.1 }));
  if (hasDetail) contentCols.push({ width: DETAIL_W });
  const columns = contentCols;

  const buildRows = (list) => {
    const rows = [];
    const heights = [];
    const blocks = [];
    list.forEach((p) => {
      const byNum = new Map();
      p.results.forEach((r) => {
        if (r._category === 'objective') return;
        byNum.set(resultKey(r), r);
      });
      const details = hasDetail ? detailLinesOf(p).join('\n') : '';
      const incomplete = p.total.score === '';
      const row = [
        { v: p.name, s: 5 },
        { v: p.cls, s: 2 },
        { v: incomplete ? '' : p.obj.score + '/' + p.obj.full, s: 2 },
        { v: incomplete ? '' : p.subj.score + '/' + p.subj.full, s: 2 },
        { v: incomplete ? '' : p.total.score, s: 2 }
      ];
      qCols.forEach((q) => {
        const r = byNum.get(q.key);
        row.push({ v: !r || incomplete || window.WYReports?.issue(r) ? '' : Number(r.score) || 0, s: 2 });
      });
      let sDetail = 4;
      const lines = Math.max(linesFor(details, DETAIL_W), 1);
      let dataH = lines * 13 + 4;
      // 超长明细：先用 9pt 小字号承接，再按 108pt 封顶，保证 4 人/页不被撑破
      if (dataH > 108) {
        sDetail = 6;
        const l2 = Math.max(linesFor(details, Math.round(DETAIL_W * 10 / 9)), 1);
        dataH = l2 * 12 + 3;
      }
      if (hasDetail) row.push({ v: details, s: sDetail });
      dataH = Math.min(108, Math.max(20, dataH));
      rows.push(head.map((h) => ({ v: h, s: 3 })));
      heights.push(HEADER_H);
      rows.push(row);
      heights.push(dataH);
      rows.push(columns.map(() => ({ v: '', s: 0 })));
      heights.push(GAP_H);
      blocks.push(dataH);
    });
    return { rows, heights, blocks };
  };

  // 页签 1：按文件顺序（原有行为）；页签 2：按总分降序；
  // 页签 3：按班级排序（年级 → 班号 → 姓名，未分班的排最后）
  const fileData = buildRows(people);
  const byScore = people.slice().sort((a, b) => (b.total.score || 0) - (a.total.score || 0));
  const scoreData = buildRows(byScore);
  const classData = buildRows(sortPeopleByClass(people));

  // A4 横向：29.7×21cm；为「每页 4 人」再压边距：四周 0.2in（页眉/页脚 0.1in）。
  // 按宽度缩放一页宽，宽度绝不溢出；可印高按同一组边距算，手动分页才不越界。
  const PAGE = {
    orientation: 'landscape', paperSize: 9, fitToWidth: 1, fitToHeight: 0, center: true,
    margins: { left: 0.2, right: 0.2, top: 0.2, bottom: 0.2, header: 0.1, footer: 0.1 }
  };
  const printableWpx = (11.69 - 0.4) * 96;   // A4 横向可印宽度（像素）＝11.29in
  const printableHpx = (8.27 - 0.4) * 96;    // A4 横向可印高度（像素）＝7.87in
  const totalWpx = columns.reduce((s, c) => s + c.width * 7 + 5, 0);
  const scale = Math.min(1, printableWpx / totalWpx);
  const PER_PAGE = 4;
  const rowBreaksOf = (d) => {
    const out2 = [];
    let used = 0, cnt = 0;
    d.blocks.forEach((dh, bi) => {
      const blockPx = (HEADER_H + dh + GAP_H) * 4 / 3 * scale;
      if (bi > 0 && (cnt >= PER_PAGE || used + blockPx > printableHpx)) { out2.push(bi * 3); used = 0; cnt = 0; }
      used += blockPx; cnt++;
    });
    return out2;
  };
  const mkSheet = (name, d) => ({
    name, columns, rows: d.rows, headerRows: 1, headerStyle: 3, grid: true,
    rowHeights: d.heights, freezeX: 1, freezeY: 1,
    page: PAGE, rowBreaks: rowBreaksOf(d)
  });
  const bytes = X.build({ sheets: [mkSheet('按文件顺序', fileData), mkSheet('按成绩排序', scoreData), mkSheet('按班级排序', classData)] });
  download('评分明细_' + new Date().toISOString().slice(0, 10) + '.xlsx', bytes,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  toast('评分明细已导出', 'ok', 4000);
  markSessionExported();
}

/* ------------------------- 说明文档 ------------------------- */


/* ------------------------- 初始化 ------------------------- */

function bindEvents() {
  // P0：点「更多 / 更多导出 / ⋯」菜单外或选中菜单项后收起（菜单外关闭；菜单内点按钮也关）
  document.addEventListener('click', (e) => {
    if (e.target && e.target.closest && e.target.closest('.tm-item, .sheet-more-item')) {
      const d = e.target.closest('details.toolbar-more, details.sheet-more');
      if (d) d.open = false;
    }
    $$('details.toolbar-more[open], details.sheet-more[open]').forEach((d) => {
      if (!d.contains(e.target)) d.open = false;
    });
  });
  const storageChip = $('#storageChip');
  if (storageChip) {
    storageChip.style.cursor = 'pointer';
    storageChip.addEventListener('click', storageHelp);
  }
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
  $$('#themeSeg .seg-btn').forEach((b) => {
    b.addEventListener('click', () => setTheme(b.dataset.theme));
  });
  $('#cfgAccentColor').addEventListener('input', (e) => setAccent(e.target.value));
  $('#btnAccentReset').addEventListener('click', () => setAccent('jade'));
  const wallPick = $('#btnWallpaperPick');
  if (wallPick) wallPick.addEventListener('click', () => { const f = $('#wallFile'); if (f) f.click(); });
  const wallFile = $('#wallFile');
  if (wallFile) wallFile.addEventListener('change', (e) => {
    const f = (e.target.files || [])[0];
    e.target.value = '';
    setWallpaperFromFile(f);
  });
  const wallRemove = $('#btnWallpaperRemove');
  if (wallRemove) wallRemove.addEventListener('click', removeWallpaper);
  const wallDim = $('#cfgWallDim');
  if (wallDim) {
    wallDim.addEventListener('input', () => {
      state.wallpaper.dim = Math.max(0, Math.min(60, Math.round(Number(wallDim.value) || 0)));
      applyWallpaper();
    });
    wallDim.addEventListener('change', () => saveWallpaper());
  }
  // 壁纸模糊（2.4.0）：拖动即时生效、松手落盘，与压暗滑条同交互
  const wallBlur = $('#cfgWallBlur');
  if (wallBlur) {
    wallBlur.addEventListener('input', () => {
      state.wallpaper.blur = Math.max(0, Math.min(40, Math.round(Number(wallBlur.value) || 0)));
      applyWallpaper();
    });
    wallBlur.addEventListener('change', () => saveWallpaper());
  }
  bindZoomControls();
  $('#btnQuickEnter').addEventListener('click', () => enterQuickFromEntry());
  const tsbCancel = $('#tsbCancel');
  if (tsbCancel) tsbCancel.addEventListener('click', () => taskBarCancel());
  $$('.tabs .tab').forEach((t) => {
    t.addEventListener('click', () => {
      // 全局设置（1.3.2）没有 .workspace 容器，页签直接挂在模块下，这里回退到模块本身
      const workspace = t.closest('.workspace') || t.closest('.module');
      if (!workspace) return;
      // 统一走 applyPane：记录页签状态（跨模块切换/重启保留）并按需渲染当前页签内容
      const mod = workspace.closest('.module') || workspace;
      const moduleName = mod && mod.dataset.module;
      if (moduleName && PANE_RENDERERS[moduleName]) { applyPane(moduleName, t.dataset.tab); return; }
      $$('.tab', workspace).forEach((x) => x.classList.toggle('active', x === t));
      $$('.tab-pane', workspace).forEach((p) => p.classList.toggle('active', p.dataset.pane === t.dataset.tab));
    });
  });

  // 导入进行中点击顶栏忙碌 chip = 取消本次导入（保留已登记的占位页）
  const busyChipEl = $('#busyChip');
  if (busyChipEl) {
    busyChipEl.addEventListener('click', () => {
      if (importProgress) { requestImportCancel(); toast('正在取消导入…', 'warn'); }
    });
  }
  $('#btnTestModel').addEventListener('click', testModel);
  // 接入存档（1.3.0）：切换即整套替换配置并自动测一次连接；删除/更新走应用内确认卡。
  const profileSelect = $('#channelProfileSelect');
  if (profileSelect) profileSelect.addEventListener('change', () => {
    if (profileSelect.value) { applyChannelProfile(profileSelect.value); return; }
    // 选「不套用存档」只解除关联，当前手填配置继续生效。
    state.channelProfileId = '';
    saveSettings();
    renderChannelProfiles();
  });
  const bindProfileBtn = (sel, fn) => { const b = $(sel); if (b) b.addEventListener('click', fn); };
  bindProfileBtn('#btnProfileSaveAs', saveAsChannelProfile);
  bindProfileBtn('#btnProfileUpdate', updateChannelProfile);
  bindProfileBtn('#btnProfileDelete', deleteChannelProfile);
  bindQuestionChannels();
  bindSettingsOverview();
  $('#btnRun').addEventListener('click', toggleGrading);
  $('#btnRestartGrading').addEventListener('click', restartGrading);
  // 2.8.x 重判方式选择窗
  const bRestartRegrade = $('#btnRestartRegrade');
  if (bRestartRegrade) bRestartRegrade.addEventListener('click', restartGradingRegrade);
  const bRestartFull = $('#btnRestartFull');
  if (bRestartFull) bRestartFull.addEventListener('click', restartGradingFull);
  const bRestartClose = $('#btnRestartChoiceClose');
  if (bRestartClose) bRestartClose.addEventListener('click', closeRestartChoice);
  const restartModal = $('#restartChoiceModal');
  if (restartModal) restartModal.addEventListener('click', (e) => { if (e.target === restartModal) closeRestartChoice(); });
  document.addEventListener('keydown', (e) => {
    const m = $('#restartChoiceModal');
    if (e.key === 'Escape' && m && !m.hidden) closeRestartChoice();
  });
  // 仅补判分（2.4.0）：批量重发判分，沿用上一轮抄录
  const btnGradeOnly = $('#btnGradeOnly');
  if (btnGradeOnly) btnGradeOnly.addEventListener('click', () => runGrading(null, { gradeOnly: true }));
  $('#btnCalibration').addEventListener('click', () => openCalibrationModal());
  $('#btnCalibrationClose').addEventListener('click', () => closeCalibrationModal());
  const bq = $('#btnQmarkOpen'); if (bq) bq.addEventListener('click', () => openQmark(''));
  const bqc = $('#btnQmarkClose'); if (bqc) bqc.addEventListener('click', () => closeQmark());
  bindQmarkKeys();
  const be = $('#btnExportCards'); if (be) be.addEventListener('click', () => openExportPanel());
  const bec = $('#btnExportCardClose'); if (bec) bec.addEventListener('click', () => closeExportPanel());
  const bed = $('#btnExportCardChooseDir'); if (bed) bed.addEventListener('click', () => chooseExportDir());
  const beg = $('#btnExportCardGo'); if (beg) beg.addEventListener('click', () => doExportAnalysisCards());
  $('#btnToggleKey').addEventListener('click', () => {
    const i = $('#cfgApiKey');
    i.type = i.type === 'password' ? 'text' : 'password';
    $('#btnToggleKey').textContent = i.type === 'password' ? '显示' : '隐藏';
  });

  $('#cfgThreshold').addEventListener('change', (e) => {
    state.grading.confidenceThreshold = Number(e.target.value);
    saveSettings();
  });
  // 2.9.x 低置信度重读阈值 / 自动重读开关（高级设置）
  if ($('#cfgRereadThreshold')) $('#cfgRereadThreshold').addEventListener('change', (e) => {
    let v = Number(e.target.value);
    if (!Number.isFinite(v) || v <= 0) v = 0.75;
    v = Math.min(1, Math.max(0.05, v));
    state.grading.rereadThreshold = v;
    e.target.value = String(v);
    saveSettings();
    renderSheetList();
  });
  if ($('#cfgRereadAuto')) $('#cfgRereadAuto').addEventListener('change', (e) => {
    state.grading.rereadAuto = !!e.target.checked;
    saveSettings();
  });
  $('#cfgSubject').addEventListener('change', (e) => {
    state.grading.subject = SUBJECTS.indexOf(String(e.target.value || '').trim()) >= 0 ? e.target.value.trim() : '';
    saveSettings();
    noticeScopeChanged();
    renderScopeLockUi();
  });
  if ($('#cfgStage')) $('#cfgStage').addEventListener('change', (e) => {
    state.grading.stage = STAGES.indexOf(String(e.target.value || '').trim()) >= 0 ? e.target.value.trim() : '';
    saveSettings();
    noticeScopeChanged();
    renderScopeLockUi();
  });
  if ($('#btnUnlockScope')) $('#btnUnlockScope').addEventListener('click', () => { unlockScopeEditing(); });
  if ($('#btnFinishScopeEdit')) $('#btnFinishScopeEdit').addEventListener('click', finishScopeEditing);
  const importScopeStage = $('#importExamStage');
  const importScopeSubject = $('#importExamSubject');
  if (importScopeSubject) {
    importScopeSubject.innerHTML = '';
    SUBJECTS.forEach((name) => {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      importScopeSubject.appendChild(option);
    });
  }
  if (importScopeStage) importScopeStage.addEventListener('change', updateImportExamConfirmState);
  if (importScopeSubject) importScopeSubject.addEventListener('change', updateImportExamConfirmState);
  $('#cfgRounding').addEventListener('change', (e) => {
    state.grading.rounding = Number(e.target.value);
    saveSettings();
  });

  // 1.0.20：总体说明改为按钮 + 二级弹窗；保存空内容需二次确认，选否则恢复原文
  let globalNotesBeforeEdit = '';
  function openGlobalNotesModal() {
    globalNotesBeforeEdit = state.grading.notes || '';
    $('#cfgGlobalNotes').value = globalNotesBeforeEdit;
    $('#globalNotesClearConfirm').hidden = true;
    $('#globalNotesModal').hidden = false;
  }
  function closeGlobalNotesModal() {
    $('#globalNotesClearConfirm').hidden = true;
    $('#globalNotesModal').hidden = true;
  }
  function commitGlobalNotes(value) {
    state.grading.notes = value;
    $('#cfgGlobalNotes').value = value;
    saveSettings();
    closeGlobalNotesModal();
    toast(value ? '已保存阅卷总体说明' : '已清空阅卷总体说明');
  }
  function bindGlobalNotesUI() {
    $('#btnOpenGlobalNotes').addEventListener('click', openGlobalNotesModal);
    $('#btnGlobalNotesClose').addEventListener('click', closeGlobalNotesModal);
    $('#btnGlobalNotesCancel').addEventListener('click', closeGlobalNotesModal);
    $('#btnGlobalNotesClearNo').addEventListener('click', () => {
      $('#cfgGlobalNotes').value = globalNotesBeforeEdit;
      $('#globalNotesClearConfirm').hidden = true;
    });
    $('#btnGlobalNotesClearYes').addEventListener('click', () => commitGlobalNotes(''));
    $('#btnGlobalNotesSave').addEventListener('click', () => {
      const value = $('#cfgGlobalNotes').value;
      if (!value.trim() && globalNotesBeforeEdit.trim()) {
        $('#globalNotesClearConfirm').hidden = false;
        return;
      }
      commitGlobalNotes(value);
    });
  }
  bindGlobalNotesUI();
  bindWorkflowFlow();
  bindInstallerUI();
  $('#cfgMaxDim').addEventListener('change', (e) => {
    state.image.maxDim = Number(e.target.value);
    saveSettings();
  });
  if ($('#cfgIgnoreRedInk')) $('#cfgIgnoreRedInk').addEventListener('change', (e) => {
    state.image.ignoreRedInk = !!e.target.checked;
    saveSettings();
    toast(state.image.ignoreRedInk
      ? '已开启：识别时会提示模型忽略老师红笔批改痕迹。若学生用红笔答题，请关掉它。'
      : '已关闭：识别时不再特别提示忽略红笔。', 'ok', 6000);
  });
  // 图像处理参数现仅在「答卷导入」页提供，设置页不再重复渲染（*_2 控件已移除）。
  $('#cfgRegionMaxDim').addEventListener('change', e => {
    state.image.regionMaxDim = Math.max(400, Math.min(4000, Number(e.target.value) || 1600));
    saveSettings();
  });
  $('#cfgQuality').addEventListener('change', (e) => {
    state.image.quality = Number(e.target.value);
    saveSettings();
  });
  $('#btnMaxDimHigh').addEventListener('click', () => {
    state.image.maxDim = state.image.regionMaxDim = 2600;
    $('#cfgRegionMaxDim').value = 2600;
    $('#cfgMaxDim').value = 2600;
    saveSettings();
    toast('已把分辨率设为 2600px，请清空并重新上传图片', 'ok');
  });
  /* ---------- 机读卡选择题 ---------- */
  $('#omrSheetSel').addEventListener('change', (e) => {
    state.omr.groupId = e.target.value;
    renderOmr();
  });
  [['#omrModeBubble', 'bubble'], ['#omrModeHand', 'hand']].forEach((pair) => {
    const b = $(pair[0]);
    if (b) b.addEventListener('click', () => setOmrMode(pair[1]));
  });
  [['#btnOmrFilterAll', 'all'], ['#btnOmrFilterWarn', 'warn']].forEach((pair) => {
    const b = $(pair[0]);
    if (b) b.addEventListener('click', () => { state.omr.filter = pair[1]; saveSettings(); renderOmrPreview(); });
  });
  $('#omrQCount').addEventListener('change', (e) => {
    state.omr.questionCount = Math.max(1, Math.min(100, Number(e.target.value) || 15));
    state.omr.scores = normalizeOmrScores(state.omr.scores, state.omr.questionCount);
    state.omr.rules = normalizeOmrRules(state.omr.rules, state.omr.questionCount, state.omr.scores);
    state.omr.locatedBoxes = null; // 题数变化，定位框维度失效
    (state.omr.regions || []).forEach((r) => { r.locatedBoxes = null; });
    // 单栏版式：每栏题数始终等于总题数
    if (state.omr.layoutPreset === 'columns1') state.omr.layout.rowsPerColumn = state.omr.questionCount;
    renderOmr(); saveSettings();
  });
  $('#omrOptCount').addEventListener('change', (e) => {
    state.omr.optionCount = Math.max(2, Math.min(8, Number(e.target.value) || 4));
    state.omr.locatedBoxes = null; // 选项数变化，定位框维度失效
    (state.omr.regions || []).forEach((r) => { r.locatedBoxes = null; });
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
  const invalidateOmrLocate = () => {
    state.omr.locatedBoxes = null;
    (state.omr.regions || []).forEach((r) => { r.locatedBoxes = null; });
  };
  onLayoutInput('#omrColumns', (v) => { state.omr.layout.columns = Math.max(1, Math.min(20, Number(v) || 1)); invalidateOmrLocate(); });
  onLayoutInput('#omrRowsPerCol', (v) => { state.omr.layout.rowsPerColumn = Math.max(1, Math.min(100, Number(v) || 1)); invalidateOmrLocate(); });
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
      logUiError('答案文件读取', err);
      toast('答案文件读取失败。请确认文件是可读的文本、Word 或 PDF，且没有被其他程序占用，然后重新选择。', 'err', 7000);
    }
    e.target.value = '';
  });
  $('#btnOmrUndoRegion').addEventListener('click', () => {
    if (!state.omr.regions || !state.omr.regions.length) { toast('还没有框选填涂区', 'warn'); return; }
    state.omr.regions.pop();
    state.omr.regions.forEach((r, i) => { r.part = i + 1; });
    state.omr.grid = state.omr.regions.length ? Object.assign({}, state.omr.regions[0]) : null;
    state.omr.locatedBoxes = state.omr.regions.length === 1 ? (state.omr.regions[0].locatedBoxes || null) : null;
    renderOmrOverlay(); saveSettings();
    toast('已删除最后框选的一块', 'ok');
  });
  $('#btnOmrClearGrid').addEventListener('click', () => {
    state.omr.regions = [];
    state.omr.grid = null;
    state.omr.locatedBoxes = null;
    renderOmrOverlay(); saveSettings();
    toast('已清除全部填涂区', 'ok');
  });
  $('#btnOmrRegionConfirm').addEventListener('click', applyOmrRegionConfirm);
  $('#btnOmrRegionCancel').addEventListener('click', () => closeOmrRegionPrompt(null));
  $('#btnOmrRun').addEventListener('click', runOmr);
  $('#btnOmrLocate').addEventListener('click', autoLocateOmr);
  $('#btnOmrClearLocate').addEventListener('click', clearOmrLocate);

  /* ---------- 自动对齐 ---------- */
  const alignEnabledEl = $('#alignEnabled');
  if (alignEnabledEl) {
    alignEnabledEl.checked = !!state.align.enabled;
    alignEnabledEl.addEventListener('change', (e) => {
      state.align.enabled = !!e.target.checked;
      // 引擎/模板不可用时不允许开启（由 refreshAlignStatus 关闭 disabled）
      if (state.align.enabled && (!state.align.available || !state.align.templateReady)) {
        state.align.enabled = false;
        e.target.checked = false;
        toast('请先上传空白模板卡，并确认对齐引擎可用', 'warn');
        return;
      }
      saveSettings();
      toast(state.align.enabled ? '已启用自动对齐，批改前会先拉正学生卡' : '已关闭自动对齐', 'ok');
    });
  }
  const alignThresholdEl = $('#alignThreshold');
  if (alignThresholdEl) {
    alignThresholdEl.value = String(state.align.minCorrelation);
    const thVal = $('#alignThresholdVal');
    if (thVal) thVal.textContent = Number(state.align.minCorrelation).toFixed(2);
    alignThresholdEl.addEventListener('input', (e) => {
      const v = Math.min(0.99, Math.max(0.5, Number(e.target.value) || 0.85));
      state.align.minCorrelation = v;
      if (thVal) thVal.textContent = v.toFixed(2);
      saveSettings();
    });
  }
  const btnAlignPick = $('#btnAlignTemplatePick');
  const alignFile = $('#alignTemplateFile');
  if (btnAlignPick && alignFile) {
    btnAlignPick.addEventListener('click', () => alignFile.click());
    alignFile.addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      const isPdf = /\.pdf$/i.test(f.name || '') || f.type === 'application/pdf';
      const isImage = /^image\//.test(f.type);
      if (!isPdf && !isImage) { toast('请选择图片或 PDF 文件', 'err'); return; }
      try {
        let dataUrl;
        let note = '';
        if (isPdf) {
          // PDF 只取第 1 页渲染成 JPG：对齐引擎只认位图模板，服务端/引擎零改动。
          const PdfJs = await ensurePdfJs();
          const bytes = new Uint8Array(await f.arrayBuffer());
          const pdf = await PdfJs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false }).promise;
          let jpgFile;
          try {
            if (pdf.numPages < 1) throw new Error('PDF 没有可渲染的页面');
            jpgFile = await renderPdfPageToJpeg(pdf, 1, '空白模板');
            if (pdf.numPages > 1) note = '（多页 PDF 已取第 1 页）';
          } finally {
            if (typeof pdf.destroy === 'function') pdf.destroy();
          }
          dataUrl = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => reject(new Error('PDF 首页渲染结果读取失败'));
            r.readAsDataURL(jpgFile);
          });
        } else {
          dataUrl = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = () => reject(new Error('图片读取失败'));
            r.readAsDataURL(f);
          });
        }
        const api = window.AlignClient;
        if (!api) { toast('对齐模块未加载，请刷新页面', 'err'); return; }
        const out = await api.saveTemplate(dataUrl);
        if (!out.ok) { logUiError('模板上传', out); toast('模板上传失败。请确认图片可正常打开、文件大小符合要求，然后重试。', 'err'); return; }
        toast('空白模板卡已保存（' + Math.round((out.size || 0) / 1024) + 'KB）' + note, 'ok');
        await refreshAlignStatus();
      } catch (err) {
        logUiError('模板上传', err);
        toast('模板上传失败。请确认图片可正常打开、文件大小符合要求，然后重试。', 'err');
      }
    });
  }
  const btnAlignClear = $('#btnAlignTemplateClear');
  if (btnAlignClear) {
    btnAlignClear.addEventListener('click', async () => {
      const api = window.AlignClient;
      if (!api) return;
      await api.deleteTemplate();
      state.align.enabled = false;
      const sw = $('#alignEnabled');
      if (sw) sw.checked = false;
      saveSettings();
      await refreshAlignStatus();
      toast('已清除空白模板卡', 'ok');
    });
  }
  refreshAlignStatus();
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
    const groups = buildAllGroups();
    if (!groups.length) { toast('请先导入答题卡', 'err'); return; }
    annoApplyTemplate(groups, { bindTask: true });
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
    const targets=missingSourceFiles();
    if(!targets.length || targets.some(f=>!f.sha256 || f._bakedStandalone || f.rotation)){
      toast('仅支持找回带有文件指纹的未旋转原图。请从完整归档恢复旧任务或 PDF。','warn');return;
    }
    const picker=document.createElement('input');
    picker.type='file';picker.multiple=true;picker.accept='image/*';
    picker.onchange=async()=>{
      try{
        const matches=new Map();
        for(const file of picker.files) matches.set(await fileDigest(file),file);
        if(state.runStage!=='idle'||!targets.every(f=>state.files.includes(f)&&matches.has(f.sha256)))
          throw new Error('图片未全部匹配或任务已变化，本次没有替换任何原图');
        targets.forEach(f=>{f.sourceFile=matches.get(f.sha256);f._srcInfo=null;});
        if(state.currentTask)state.currentTask._pendingOriginals=true;
        saveSettings(); renderAnnotate();renderSheetList();toast('原图已找回，标注和成绩保留','ok');
      }catch(e){toast(e.message,'err')}
    };
    picker.click();
  });
  $('#btnAnnoClear').addEventListener('click', () => {
    const g = annoGroup();
    if (!g) return;
    if (!confirm('确定清空这份答题卡的全部标注吗？')) return;
    state.annotate.byGroup[annoKeyOf(g)]={};g.files[0].fromTemplate=false;
    saveAnnotations();
    state.annotate.selectedId = null;
    renderAnnotate();
    toast('已清空本卡标注', 'ok');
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
   '#cfgMaxTokens', '#cfgTimeout', '#cfgRetries', '#cfgConcurrency', '#cfgPassMode', '#cfgRecognitionEngine', '#cfgRecogCompat', '#cfgRecogBaseUrl', '#cfgRecogApiKey', '#cfgRecogModel', '#cfgRememberKey',
   '#cfgThinkLevel', '#cfgThinkStyle']
    .forEach((sel) => $(sel).addEventListener('change', () => { readChannelForm(); saveSettings(); }));
  // 2.8.x 思考强度改动即时刷新说明行（识别结果风格 / 能力边界提示）
  ['#cfgThinkLevel', '#cfgThinkStyle'].forEach((sel) => {
    const node = $(sel);
    if (node) node.addEventListener('change', renderThinkHint);
  });
  // 识别专用接入改动后即时刷新摘要提示（readChannelForm 已写回 state.channel.recognition）
  ['#cfgRecogBaseUrl', '#cfgRecogApiKey', '#cfgRecogModel'].forEach((sel) =>
    $(sel).addEventListener('change', () => fillChannelForm()));
  $('#cfgRecognitionEngine').addEventListener('change', () => { refreshOcrEngineStatus(); fillChannelForm(); });
  // 判分模式决定按题指定接入是否生效（单次调用把识别与判分合并成一次请求），改完即刷新进阶区。
  $('#cfgPassMode').addEventListener('change', () => renderQuestionChannels());
  // 兼容模式勾选后即时刷新说明行（readChannelForm 已在上面的 change 里写回 state）
  $('#cfgRecogCompat').addEventListener('change', () => fillChannelForm());

  $('#btnChooseArchiveRoot').addEventListener('click', async () => {
    const api = archiveApi();
    if (!api) { toast('任务归档仅桌面版可用', 'err'); return; }
    try {
      const out = await api.chooseRoot();
      if (out && out.canceled) return;
      if (!out || !out.ok) { logUiError('选择工作目录', out); toast('工作目录没有选成功。请选择一个有写入权限的文件夹后重试。', 'err'); return; }
      state.archive.root = out.root || '';
      await refreshArchiveTasks();
      toast('任务归档目录已设置', 'ok');
    } catch (e) { logUiError('选择工作目录', e); toast('工作目录没有选成功。请选择一个有写入权限的文件夹后重试。', 'err'); }
  });
  $('#btnOpenArchiveFolder').addEventListener('click', async () => {
    const api = archiveApi();
    if (!api) { toast('任务归档仅桌面版可用', 'err'); return; }
    try { await api.openFolder(); }
    catch (e) { logUiError('打开目录', e); toast('归档目录没有打开。请确认该文件夹仍存在，且当前账号有访问权限。', 'err'); }
  });
  // 任务包：桌面版才显示导入按钮；导出按钮在任务行内（仅桌面版可点开任务列表）
  const importPkgBtn = $('#btnImportTaskPackage');
  if (importPkgBtn) {
    importPkgBtn.hidden = !archiveApi();
    importPkgBtn.addEventListener('click', inspectTaskPackage);
  }
  $('#btnTaskPackageExportClose').addEventListener('click', closeTaskPackageExport);
  $('#btnTaskPackageExportCancel').addEventListener('click', closeTaskPackageExport);
  $('#btnTaskPackageExportRun').addEventListener('click', runTaskPackageExport);
  $('#taskPackageExportModal').addEventListener('click', (e) => { if (e.target === $('#taskPackageExportModal')) closeTaskPackageExport(); });
  $('#btnTaskPackageConflictClose').addEventListener('click', () => { $('#taskPackageConflictModal').hidden = true; pendingPackageToken = ''; });
  $('#btnTaskPackageConflictCancel').addEventListener('click', () => { $('#taskPackageConflictModal').hidden = true; pendingPackageToken = ''; });
  $('#btnTaskPackageConflictNew').addEventListener('click', () => finishTaskPackageImport('new'));
  $('#btnTaskPackageConflictOverwrite').addEventListener('click', () => finishTaskPackageImport('overwrite'));

  const importChoice = $('#importExamChoice');
  const importNameInput = $('#importExamNameInput');
  if (importChoice && importNameInput) {
    importChoice.addEventListener('change', () => {
      if (importChoice.value === IMPORT_EXAM_NEW) {
        importNameInput.value = '';
        importNameInput.focus();
      } else {
        importNameInput.value = importChoice.value;
      }
      // 归入已有考试时口径改为只读回显，必填校验也随之解除（1.2.27）。
      syncImportExamScope();
    });
    importNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyImportExamConfirm(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeImportExamPrompt(null); }
    });
  }
  if ($('#btnImportExamConfirm')) $('#btnImportExamConfirm').addEventListener('click', applyImportExamConfirm);
  if ($('#btnImportExamCancel')) $('#btnImportExamCancel').addEventListener('click', () => closeImportExamPrompt(null));
  if ($('#importExamModal')) {
    $('#importExamModal').addEventListener('click', (e) => {
      if (e.target.id === 'importExamModal') closeImportExamPrompt(null);
    });
  }
  bindImportPdfPagesInput('importPdfPagesPerSheet', 'importPdfPageMode');
  bindImportPdfPagesInput('pdfImportPagesPerSheet', 'pdfImportPageMode');
  if ($('#btnPdfImportConfirm')) $('#btnPdfImportConfirm').addEventListener('click', applyPdfImportConfirm);
  if ($('#btnPdfImportCancel')) $('#btnPdfImportCancel').addEventListener('click', () => closePdfImportPrompt(null));
  if ($('#pdfImportModal')) {
    $('#pdfImportModal').addEventListener('click', (e) => {
      if (e.target.id === 'pdfImportModal') closePdfImportPrompt(null);
    });
  }
  const importPdfInputs = [
    { id: 'importPdfPagesPerSheet', confirm: applyImportExamConfirm, cancel: () => closeImportExamPrompt(null) },
    { id: 'pdfImportPagesPerSheet', confirm: applyPdfImportConfirm, cancel: () => closePdfImportPrompt(null) }
  ];
  importPdfInputs.forEach((item) => {
    const input = document.getElementById(item.id);
    if (!input) return;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); item.confirm(); }
      else if (e.key === 'Escape') { e.preventDefault(); item.cancel(); }
    });
  });
  const taskBox = $('#taskGroups');
  if (taskBox) {
    taskBox.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (btn) { e.stopPropagation(); handleArchiveTaskAction(btn); return; }
      const card = e.target.closest('.exam-card');
      if (card) openTaskGroupDetail(card.dataset.exam);
    });
    taskBox.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.exam-card');
      if (card && e.target === card) { e.preventDefault(); openTaskGroupDetail(card.dataset.exam); }
    });
  }
  const detailBody = $('#taskGroupModalBody');
  if (detailBody) {
    detailBody.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action]');
      if (btn) handleArchiveTaskAction(btn);
    });
  }
  const detailModal = $('#taskGroupModal');
  if (detailModal) {
    detailModal.addEventListener('click', (e) => { if (e.target === detailModal) closeTaskGroupModal(); });
  }
  $('#btnTaskGroupModalClose').addEventListener('click', closeTaskGroupModal);
  $('#btnTaskGroupModalDone').addEventListener('click', closeTaskGroupModal);
  const renameModal = $('#taskGroupRenameModal');
  if (renameModal) {
    renameModal.addEventListener('click', (e) => { if (e.target === renameModal) closeTaskGroupRename(); });
  }
  $('#btnTaskGroupRenameCancel').addEventListener('click', closeTaskGroupRename);
  $('#btnTaskGroupRenameConfirm').addEventListener('click', applyTaskGroupRename);
  $('#taskGroupRenameInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); applyTaskGroupRename(); }
  });
  const deleteModal = $('#taskGroupDeleteModal');
  if (deleteModal) {
    deleteModal.addEventListener('click', (e) => { if (e.target === deleteModal) closeTaskGroupDelete(); });
  }
  $('#btnTaskGroupDeleteCancel').addEventListener('click', closeTaskGroupDelete);
  $('#btnTaskGroupDeleteConfirm').addEventListener('click', applyTaskGroupDelete);
  $('#taskGroupDeleteInput').addEventListener('input', (e) => {
    const btn = $('#btnTaskGroupDeleteConfirm');
    if (btn) btn.disabled = String(e.target.value || '').trim() !== taskGroupActionName;
  });
  $('#taskGroupDeleteInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !$('#btnTaskGroupDeleteConfirm').disabled) { e.preventDefault(); applyTaskGroupDelete(); }
  });
  const moveModal = $('#taskMoveModal');
  if (moveModal) {
    moveModal.addEventListener('click', (e) => { if (e.target === moveModal) closeTaskMoveModal(); });
  }
  if ($('#btnTaskMoveCancel')) $('#btnTaskMoveCancel').addEventListener('click', closeTaskMoveModal);
  if ($('#btnTaskMoveConfirm')) $('#btnTaskMoveConfirm').addEventListener('click', applyTaskMove);
  const moveChoice = $('#taskMoveChoice');
  const moveNameInput = $('#taskMoveNameInput');
  if (moveChoice && moveNameInput) {
    moveChoice.addEventListener('change', () => {
      moveNameInput.value = moveChoice.value === IMPORT_EXAM_NEW ? '' : moveChoice.value;
    });
    moveNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyTaskMove(); }
    });
  }
  // 卸载/隐藏时跳过 900ms 防抖，立即把待写数据发出去（三重保险：
  // visibilitychange 覆盖切后台，pagehide 覆盖关闭/刷新，beforeunload 覆盖旧内核）。
  const flushOnLeave = () => {
    if (archiveTimer) { clearTimeout(archiveTimer); archiveTimer = null; }
    flushArchiveSave().catch(() => {});
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushOnLeave();
  });
  window.addEventListener('pagehide', flushOnLeave);
  window.addEventListener('beforeunload', flushOnLeave);

  $('#dropzone').addEventListener('click', () => $('#fileInput').click());
  $$('input[name="pdfPageMode"]').forEach((r) => {
    r.addEventListener('change', () => {
      if (!r.checked) return;
      state.pdfPageMode = r.value === 'chunk' ? 'chunk' : 'separate';
      saveSettings();
      toast(state.pdfPageMode === 'chunk'
        ? `已存为下次默认：多页 PDF 每 ${normalizePdfPagesPerSheet(state.pdfPagesPerSheet)} 页并入一份（本次导入前可再确认）`
        : '已存为下次默认：多页 PDF 每页各自作为一份答题卡（本次导入前可再确认）', 'ok', 4000);
    });
  });
  const pagesInput = $('#pdfPagesPerSheet');
  if (pagesInput) {
    pagesInput.addEventListener('change', () => {
      const n = normalizePdfPagesPerSheet(pagesInput.value);
      pagesInput.value = n;
      state.pdfPagesPerSheet = n;
      state.pdfPageMode = 'chunk';
      const chunkRadio = $('input[name="pdfPageMode"][value="chunk"]');
      if (chunkRadio) chunkRadio.checked = true;
      saveSettings();
      toast(`已存为下次默认：多页 PDF 每 ${n} 页并入一份（末组不足 ${n} 页独立成卷，本次导入前可再确认）`, 'ok', 4000);
    });
  }
  $('#fileInput').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => $('#dropzone').addEventListener(ev, (e) => { e.preventDefault(); $('#dropzone').classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => $('#dropzone').addEventListener(ev, (e) => { e.preventDefault(); $('#dropzone').classList.remove('drag'); }));
  $('#dropzone').addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });

  $('#btnGallerySelectAll').addEventListener('click', () => {
    state.intakeSelection = explicitSelection().length >= state.files.length && state.files.length
      ? [] : state.files.map((f) => f.id);
    renderIntakeGallery();
  });
  $('#btnGalleryRotateLeft').addEventListener('click', () => rotateSelectedFiles(-90));
  $('#btnGalleryRotateRight').addEventListener('click', () => rotateSelectedFiles(90));
  $('#btnGalleryDelete').addEventListener('click', async () => {
    const ids = intakeSelection();
    if (!ids.length) { toast('请先选中答题卡', 'err'); return; }
    const names = ids.map((id) => (state.files.find((x) => x.id === id) || {}).name).filter(Boolean);
    const label = ids.length > 1 ? `${ids.length} 份答题卡` : `《${names[0] || '该答题卡'}》`;
    // U3：不可逆动作改应用内确认卡片，写清后果 / 能否撤回 / 撤回入口
    const ok = await confirmCard({
      title: '移除' + label + '？', danger: true, okLabel: '确认移除',
      lines: [
        '会发生什么：把这' + (ids.length > 1 ? ids.length + ' 份' : ' 1 份') + '答题卡从本批中移除，其判分结果一并消失。',
        '移除后不能通过重新上传同名文件恢复成绩。',
        '请确认已导出或备份需要保留的结果。'
      ]
    });
    if (!ok) return;
    // 逐份删除（倒序按 id 定位，避免列表变动影响）
    ids.slice().forEach((id) => deleteSelectedFile(id, true));
    state.intakeSelection = [];
    // 合法删除到 0 份：显式允许空快照覆盖，避免被后端防覆盖逻辑误拦。
    if (!state.files.length) allowEmptyArchiveSave = true;
    scheduleArchiveSave();
    renderIntakeGallery();
    toast('已移除 ' + ids.length + ' 份答题卡', 'ok');
  });
  // 原图缺失时复用已有的重传流程，避免两处逻辑漂移
  $('#btnGalleryReupload').addEventListener('click', () => {
    const btn = $('#btnReloadOriginals');
    if (btn) btn.click();
  });

  $('#btnClearFiles').addEventListener('click', async () => {
    if (state.runStage === 'preparing' || state.runStage === 'running') {
      toast('阅卷进行中，请先暂停阅卷再清空列表', 'err');
      return;
    }
    if (!state.files.length) { toast('当前列表已经是空的'); return; }
    const okClear = await confirmCard({
      title: '清空本批全部 ' + state.files.length + ' 份答题卡？', danger: true, okLabel: '确认清空',
      lines: [
        '会发生什么：判分结果、人工校正与答题区标注会一并清空。',
        '能不能撤回：不能。清空后无法恢复。',
        '如果只是想重传原图：请用「重传原图」，那不会清空成绩与标注。'
      ]
    });
    if (!okClear) return;
    state.files = []; state.activeFileId = null; state.intakeSelection = []; state.corrections = {}; state.editingQid = null;
    state.annotate.groupId = null; state.annotate.page = 1; state.annotate.selectedId = null;
    state.annotate.byGroup = {};
    saveAnnotations();
    // 用户主动清空本批；即便清空到 0 份也属于合法意图。
    if (state.currentTask) allowEmptyArchiveSave = true;
    saveSettings(); // 校正已纳入持久化，清空时同步落盘，避免刷新后旧校正复活
    renderSheetList(); renderPreview(); renderOcr(); renderScores(); renderStats(); renderAnnotate(); renderOmr();
    toast('已清空本批答题卡及其人工校正');
  });

  $('#btnAddQuestion').addEventListener('click', () => {
    const n = state.grading.questions.length + 1;
    state.grading.questions.push({ id: 'Q' + n, label: '', type: 'exact', points: 2, standard: '' });
    renderRules(); saveSettings();
    openQuestionEditor(state.grading.questions.length - 1);
  });
  $('#btnClearQuestions').addEventListener('click', clearAllQuestions);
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
      logUiError('评分规则导入失败', err);
      toast('这份评分规则没能读出来。请确认它是从文砚判导出的 JSON 文件，并包含题目列表，然后再试。', 'err');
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
  $('#btnQuestionEditorClose').addEventListener('click', closeQuestionEditor);
  $('#btnQuestionEditorDone').addEventListener('click', closeQuestionEditor);
  $('#btnDraftEditorClose').addEventListener('click', closeDraftEditor);
  $('#btnDraftEditorDone').addEventListener('click', closeDraftEditor);
  $('#btnDraftPrev').addEventListener('click', () => {
    if (draftEditorIndex <= 0) return;
    draftEditorIndex--;
    renderDraftEditor();
  });
  $('#btnDraftNext').addEventListener('click', () => {
    if (draftEditorIndex >= state.assistant.drafts.length - 1) return;
    draftEditorIndex++;
    renderDraftEditor();
  });
  $('#draftEditorModal').addEventListener('click', (e) => {
    if (e.target.id === 'draftEditorModal') closeDraftEditor();
  });
  $('#btnMemorySuggestionClose').addEventListener('click', closeMemorySuggestionModal);
  $('#btnMemorySuggestionDone').addEventListener('click', closeMemorySuggestionModal);
  $('#memorySuggestionModal').addEventListener('click', (e) => {
    if (e.target.id === 'memorySuggestionModal') closeMemorySuggestionModal();
  });
  $('#btnQuestionPrev').addEventListener('click', () => {
    if (questionEditorIndex <= 0) return;
    questionEditorIndex--;
    renderQuestionEditor();
  });
  $('#btnQuestionNext').addEventListener('click', () => {
    if (questionEditorIndex >= state.grading.questions.length - 1) return;
    questionEditorIndex++;
    renderQuestionEditor();
  });
  $('#questionEditorModal').addEventListener('click', (e) => {
    if (e.target.id === 'questionEditorModal') closeQuestionEditor();
  });
  /* 参考答案图的粘贴入口：只在「编辑题目」弹窗打开时接管，且焦点落在输入框/文本域里一律放行，
     否则在题干或评分细则里 Ctrl+V 粘文字会被抢去贴图。剪贴板里没有图片时也不拦。 */
  document.addEventListener('paste', (e) => {
    if (!refImageEditorOpen()) return;
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.isContentEditable)) return;
    const f = imageFromTransfer(e.clipboardData);
    if (!f) return;
    e.preventDefault();
    applyRefImage(f, '已粘贴参考答案图');
  });
  // 截图回来（窗口重新获得焦点）后取一次剪贴板；取消截图则指纹相同，静默不动。
  // 延迟 400ms 是给系统截图一点写剪贴板的余量，取不到图只提示、不改动已挂的图。
  window.addEventListener('focus', () => { setTimeout(() => { consumeSnipImage(); }, 400); });
  window.addEventListener('scroll', closeTypePopover, true);
  window.addEventListener('resize', closeTypePopover);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeTypePopover(); }
    if (e.key !== 'Escape') return;
    if ($('#pdfImportModal') && !$('#pdfImportModal').hidden) closePdfImportPrompt(null);
    else if ($('#importExamModal') && !$('#importExamModal').hidden) closeImportExamPrompt(null);
    else if (questionEditorIndex >= 0 && !$('#questionEditorModal').hidden) closeQuestionEditor();
    else if (draftEditorIndex >= 0 && !$('#draftEditorModal').hidden) closeDraftEditor();
    else if (!$('#memorySuggestionModal').hidden) closeMemorySuggestionModal();
    else if (!$('#taskGroupDeleteModal').hidden) closeTaskGroupDelete();
    else if (!$('#taskGroupRenameModal').hidden) closeTaskGroupRename();
    else if (!$('#taskMoveModal').hidden) closeTaskMoveModal();
    else if (!$('#omrRegionModal').hidden) closeOmrRegionPrompt(null);
    else if (!$('#taskGroupModal').hidden) closeTaskGroupModal();
  });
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

  $('#btnZoomIn').addEventListener('click', () => setStageZoom(stageZoom('preview') * 1.25, null, 'preview'));
  $('#btnZoomOut').addEventListener('click', () => setStageZoom(stageZoom('preview') / 1.25, null, 'preview'));
  $('#btnResetZoom').addEventListener('click', () => setStageZoom(1, null, 'preview'));
  $('#btnRotate').addEventListener('click', () => { state.rotation = (state.rotation + 90) % 360; renderPreview(); });
  if ($('#btnFocusPreview')) $('#btnFocusPreview').addEventListener('click', togglePreviewOnly);
  if ($('#btnCollapseOcr')) $('#btnCollapseOcr').addEventListener('click', togglePreviewOnly);

  // 标注区 / 机读区的视图缩放按钮：各自只改自己的缩放值。
  $$('[data-stage-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-stage-zoom');
      const scope = btn.getAttribute('data-zoom-scope') || 'anno';
      if (mode === 'reset') return setStageZoom(1, null, scope);
      setStageZoom(stageZoom(scope) * (mode === 'in' ? 1.25 : 1 / 1.25), null, scope);
    });
  });

  // Ctrl + 滚轮以鼠标位置为锚点缩放；普通滚轮保留页面滚动；按住空格拖拽平移（不影响画框）。
  ['#annoStage', '#omrStage', '#previewWrap'].forEach((sel) => {
    const stage = $(sel);
    if (!stage) return;
    const scope = sel === '#annoStage' ? 'anno' : (sel === '#omrStage' ? 'omr' : 'preview');
    stage.addEventListener('wheel', (ev) => {
      if (!ev.ctrlKey) return;
      if (scope !== 'preview' && !stage.querySelector('.anno-img-wrap:not([hidden])')) return;
      if (scope === 'preview' && !stage.querySelector('img')) return;
      ev.preventDefault();
      setStageZoom(stageZoom(scope) * (ev.deltaY < 0 ? 1.12 : 1 / 1.12), stage, scope);
    }, { passive: false });
    let panning = null;
    stage.addEventListener('mousedown', (ev) => {
      // 原卷预览：左键直接拖拽平移（放大后内容超出容器才生效）；标注/机读区仍保留原判定，免得干扰画框。
      const previewDrag = scope === 'preview' && ev.button === 0;
      if (!(previewDrag || ev.code === 'Space' || ev.button === 1)) return;
      if (scope === 'preview' && stage.scrollWidth <= stage.clientWidth + 1 && stage.scrollHeight <= stage.clientHeight + 1) return;
      ev.preventDefault();
      panning = { x: ev.clientX, y: ev.clientY, left: stage.scrollLeft, top: stage.scrollTop };
      stage.classList.add('panning');
    });
    window.addEventListener('mousemove', (ev) => {
      if (!panning) return;
      stage.scrollLeft = panning.left - (ev.clientX - panning.x);
      stage.scrollTop = panning.top - (ev.clientY - panning.y);
    });
    window.addEventListener('mouseup', () => { if (panning) { panning = null; stage.classList.remove('panning'); } });
    stage.addEventListener('dblclick', () => setStageZoom(1, stage, scope));
  });
  $('#chkShowRaw').addEventListener('change', (e) => { state.showRaw = e.target.checked; renderOcr(); });
  // 评分区下拉与左侧学生列表共用独立选中态，不再驱动「评阅情况」
  $('#scoreSheetSelect').addEventListener('change', (e) => {
    setScoreStudent(e.target.value);
  });
  const scoreStudentSearch = $('#scoreStudentSearch');
  if (scoreStudentSearch) {
    // U2：搜索框统一 200ms 防抖，避免每次按键都重建整表
    scoreStudentSearch.addEventListener('input', debounce(() => renderScoreStudentList(), 200));
  }
  // 评阅情况姓名检索：复用 renderSheetList，按份过滤且不动任何选中态
  const sheetNameSearch = $('#sheetNameSearch');
  if (sheetNameSearch) {
    sheetNameSearch.addEventListener('input', debounce(() => renderSheetList(), 200));
  }
  // 2.9.x 低置信度答卷筛选 / 独立「重阅低置信度答卷」按钮
  if ($('#sheetFilterAll')) $('#sheetFilterAll').addEventListener('click', () => { sheetFilterMode = 'all'; renderSheetList(); });
  if ($('#sheetFilterLow')) $('#sheetFilterLow').addEventListener('click', () => { sheetFilterMode = 'low'; renderSheetList(); });
  if ($('#btnRereadLowConf')) $('#btnRereadLowConf').addEventListener('click', () => rereadLowConfidenceSheets());
  // 预览区页条（2.2.3）：拆并按钮
  const btnSplitPage = $('#btnSplitPage');
  if (btnSplitPage) btnSplitPage.addEventListener('click', splitActivePageFromSheet);
  const btnMergeSheet = $('#btnMergeSheet');
  if (btnMergeSheet) btnMergeSheet.addEventListener('click', mergeActiveSheetIntoPrev);

  $('#btnExportExcel').addEventListener('click', exportExcel);
  // 2.8.x 评分明细去掉教师建议列：导出不再逐生调用模型生成建议（无确认框、无进度提示）
  $('#btnExportScoreDetail').addEventListener('click', () => { exportScoreDetail(); });
  $('#btnExportCsv').addEventListener('click', exportCsv);
  $('#btnExportWeakness').addEventListener('click', exportWeaknessCsv);
  $('#btnExportWeaknessExcel').addEventListener('click', exportWeaknessExcel);
  $('#weaknessNameSearch').addEventListener('input', () => {
    if (state.ui.panes.grading === 'weakness') renderWeakness();
  });
  $('#btnExportJson').addEventListener('click', exportJson);
  $('#btnPrint').addEventListener('click', async () => {
    // A4.3：打印 / 导出 PDF 前把缩放拉回 1，结束后恢复，避免缩放因子影响 @media print 版式。
    const z = isDesktopZoom() ? window.WenyanZoom : null;
    if (z) { try { await z.printBegin(); } catch (e) { /* noop */ } }
    let restored = false;
    const restore = () => { if (restored || !z) return; restored = true; try { z.printEnd(); } catch (e) { /* noop */ } window.removeEventListener('afterprint', restore); };
    if (z) {
      window.addEventListener('afterprint', restore);
      setTimeout(restore, 1500); // 个别环境不触发 afterprint，兜底恢复
    }
    try { window.print(); } catch (e) { logUiError('打印', e); restore(); }
  });
  const scoreHintsOnly = $('#btnScoreHintsOnly');
  if (scoreHintsOnly) scoreHintsOnly.addEventListener('click', () => {
    state.scoreHintsOnly = !state.scoreHintsOnly;
    state.editingQid = null;
    renderScores();
  });
  const endBtn = $('#btnEndOnetimeSession');
  if (endBtn) endBtn.addEventListener('click', endOnetimeSession);

  $('#btnToggleTheme').addEventListener('click', () => {
    setTheme(document.body.classList.contains('dark') ? 'light' : 'dark');
  });

  /* ---------- 识别题号 → 生成题目条目 ---------- */
  $('#btnGalleryImageClose').addEventListener('click', closeGalleryImage);
  $('#galleryImageModal').addEventListener('click', (e) => { if (e.target.id === 'galleryImageModal') closeGalleryImage(); });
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
  // 按位置排序（2.4.x）：跨页/乱序框选后一键排成卷面阅读顺序
  const btnQidSort = $('#btnQidSortRegions');
  if (btnQidSort) btnQidSort.addEventListener('click', () => {
    if (qidDetectState.busy) return;
    const rs = qidDetectState.regions;
    if (rs.length < 2) { qidSetNotice('至少框选两个区域才需要排序。', ''); return; }
    const sorted = qidReadingOrder(rs);
    const changed = sorted.some((r, i) => r !== rs[i]);
    qidDetectState.regions = sorted;
    renderQidRegionList();
    renderQidCropRect();
    qidSetNotice(changed
      ? '已按「页码 → 分栏 → 从上到下」重排 ' + sorted.length + ' 个区域，识别将按此顺序归并裸小问。'
      : '区域已经是卷面阅读顺序，无需调整。', changed ? 'ok' : '');
  });
  $('#btnQidDetectRun').addEventListener('click', runQidDetect);
  $('#btnQidAdd').addEventListener('click', () => addQidDetectRow('', '待填写'));
  $('#qidSubMode').addEventListener('change', (e) => {
    qidDetectState.subMode = e.target.value === 'merge' ? 'merge' : 'split';
  });
  $('#btnQidApply').addEventListener('click', applyDetectedQids);

  /* ---------- 模块三：文砚阅卷助手 ---------- */
  $('#btnAssistantSplitMode').addEventListener('click', () => setAssistantSplitMode(!assistantSplitMode));
  syncAssistantSplitModeUI();
  $('#btnAssistantKnowledge').addEventListener('click', () => { generateKnowledgeTags(); });
  syncKnowledgeButton();
  $('#btnAssistantSend').addEventListener('click', () => { assistantSend(); });
  $('#btnAssistantAttach').addEventListener('click', () => {
    const fi = $('#assistantFileInput');
    if (fi) fi.click();
  });
  $('#assistantFileInput').addEventListener('change', (e) => {
    assistantAddFiles(e.target.files);
    e.target.value = ''; // 允许重复选择同一文件
  });
  // 拖拽文件到输入区同样可添加附件
  const attachZone = document.querySelector('.assistant-input');
  if (attachZone) {
    attachZone.addEventListener('dragover', (e) => { e.preventDefault(); });
    attachZone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        e.preventDefault();
        assistantAddFiles(e.dataTransfer.files);
      }
    });
  }
  $('#assistantInput').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      assistantSend();
    }
  });
  $('#btnAssistantGenerateAll').addEventListener('click', () => { generateAssistantDrafts(); });
  $('#btnAssistantAddMemory').addEventListener('click', () => addAssistantMemoryFromForm(false));
  $('#btnAssistantMemoryManage').addEventListener('click', openAssistantMemoryModal);
  $('#btnAssistantMemoryClose').addEventListener('click', closeAssistantMemoryModal);
  $('#btnAssistantMemoryCloseFoot').addEventListener('click', closeAssistantMemoryModal);
  $('#btnAssistantMemoryModalAdd').addEventListener('click', () => addAssistantMemoryFromForm(true));
  $('#assistantMemorySearch').addEventListener('input', (e) => {
    assistantMemoryUi.search = e.target.value || '';
    renderAssistantMemoryModal();
  });
  $('#assistantMemoryModal').addEventListener('click', (e) => {
    if (e.target === $('#assistantMemoryModal')) closeAssistantMemoryModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('#assistantMemoryModal') && !$('#assistantMemoryModal').hidden) {
      closeAssistantMemoryModal();
    }
  });
  $('#btnAssistantCheckModel').addEventListener('click', checkAssistantModel);
  $('#btnAssistantApplyAll').addEventListener('click', applyAllAssistantDrafts);
  $('#btnAssistantClearDrafts').addEventListener('click', async () => {
    if (!state.assistant.drafts.length) { toast('没有草稿可清空'); return; }
    const okDrafts = await confirmCard({
      title: '清空全部待应用草稿？', danger: true, okLabel: '确认清空',
      lines: [
        '会发生什么：待应用的材料 / 答案 / 细则草稿全部清除。',
        '能不能撤回：本次可撤销（清空后 toast 里点「撤销」即恢复）；关闭程序后不可恢复。',
        '已经写入题目的内容不受影响，不会被撤销。'
      ]
    });
    if (!okDrafts) return;
    const snapshot = state.assistant.drafts.slice();   // U5：浅拷贝旧值，供一次撤销
    state.assistant.drafts = [];
    saveSettings();
    renderAssistant();
    assistantSetNotice('草稿已清空', '');
    toastWithAction('已清空 ' + snapshot.length + ' 条草稿', 'ok', UNDO_TOAST_MS, '撤销', () => {
      state.assistant.drafts = snapshot; saveSettings(); renderAssistant();
    });
  });
  $('#btnAssistantClearChat').addEventListener('click', () => {
    if (!state.assistant.history.length) { toast('会话已经是空的'); return; }
    if (!window.confirm('确认清空当前助手会话吗？长期记忆和草稿会保留。')) return;
    state.assistant.history = [];
    assistantDiagnosticRaw = '';
    saveSettings();
    renderAssistant();
    assistantSetNotice('会话已清空', '');
  });
  // 诊断块的「复制原文」（1.2.28）：剪贴板不可用时退回选中原文，不静默失败。
  const diagCopyBtn = $('#assistantDiagnosticCopy');
  if (diagCopyBtn) diagCopyBtn.addEventListener('click', async () => {
    const diagBodyEl = $('#assistantDiagnosticBody');
    const text = assistantDiagnosticRaw || (diagBodyEl ? diagBodyEl.textContent : '');
    if (!text) { toast('这次没有可复制的原文'); return; }
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('clipboard-unavailable');
      await navigator.clipboard.writeText(text);
      toast('原文已复制，可直接粘给协助者定位', 'ok');
      return;
    } catch (_) {
      try {
        const range = document.createRange();
        range.selectNodeContents(diagBodyEl);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        toast('已选中原文，按 Ctrl+C 复制');
      } catch (__) {
        toast('复制失败，请手工选中下方原文再复制', 'err');
      }
    }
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

/** 启动阶段隔离：某一段崩了只记该段，后面的阶段照跑（尤其保证事件绑定不被牵连）。 */
function tryStage(label, fn) {
  try { return fn(); } catch (e) { reportUiError('启动阶段「' + label + '」', e); return null; }
}

async function init() {
  // 阶段体一律写成「() => { fn(); }」而不是直接传函数引用：contract.test.js 有按字面量
  // 查 init 调用点的断言（'loadPanes();' 那类），传引用会让那些契约凭空失效。
  tryStage('读取设置', () => { loadSettings(); });
  // 事件绑定紧跟设置：bindEvents 只认静态骨架和 state，不依赖任何渲染结果。
  // 放在最后时，前面任一阶段抛错就等于「界面画完了但每个按钮都没监听」，且零提示。
  tryStage('事件绑定', () => { bindEvents(); });
  tryStage('提示与侧栏', () => {
    initInfoTips();
    initSidebarToggles();
    window.__sidebarReady = true;
    requestAnimationFrame(() => maybeShowSidebarGuide(state.module));
  });

  // 主题：优先用设置里保存的，没有则用旧的独立键
  tryStage('主题', () => {
    let savedTheme = state.theme;
    try {
      const legacy = localStorage.getItem(THEME_KEY);
      if (legacy === 'dark' || legacy === 'light') savedTheme = legacy;
    } catch (e) { /* noop */ }
    state.theme = savedTheme || 'auto';
    applyTheme();
  });

  tryStage('恢复页签', () => { loadPanes(); });
  tryStage('会话与退出守卫', () => {
    syncOnetimeSessionUI();
    // 桌面版退出守卫：主进程 before-quit 握手，渲染进程判定是否需要拦截未导出的一次性会话。
    if (window.WenyanShell && window.WenyanShell.onExitRequest) {
      window.WenyanShell.onExitRequest(() => {
        let allowed = true;
        try { allowed = onExitRequested(); } catch (e) { allowed = true; }
        window.WenyanShell.exitDecision(!!allowed);
      });
    }
  });

  tryStage('参数回填', () => {
    fillChannelForm();
    updateChannelSummary();
    $('#cfgThreshold').value = state.grading.confidenceThreshold;
    if ($('#cfgRereadThreshold')) $('#cfgRereadThreshold').value = String(rereadThresholdValue());
    if ($('#cfgRereadAuto')) $('#cfgRereadAuto').checked = state.grading.rereadAuto !== false;
    $('#cfgRounding').value = state.grading.rounding;
    if ($('#cfgSubject')) $('#cfgSubject').value = state.grading.subject || '';
    if ($('#cfgStage')) $('#cfgStage').value = state.grading.stage || '';
    renderScopeLockUi(); // 启动时按锁定态摆好只读行与下拉：未锁定时解锁入口不该露出来
    $('#cfgGlobalNotes').value = state.grading.notes || '';
    $('#cfgMaxDim').value = state.image.maxDim;
    $('#cfgRegionMaxDim').value = state.image.regionMaxDim;
    $('#cfgQuality').value = state.image.quality;
    if ($('#cfgIgnoreRedInk')) $('#cfgIgnoreRedInk').checked = !!state.image.ignoreRedInk;
  });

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

  tryStage('首屏渲染', () => {
    renderRules();
    renderRunButton();
    renderSheetList();
    renderPreview();
    renderScores();
    renderStats();
    renderAssistant();
    renderAnnotate();
    loadAiDims();
    renderStatsSettings();
    renderAiDimsSettings();
  });
  tryStage('设置页绑定', () => {
    bindStatsSettings();
    bindAiDimsSettings();
    bindNextHint();
  });
  try {
    await initArchive();
    renderArchiveStatus();
  } catch (e) { reportUiError('启动阶段「归档」', e); }
  tryStage('进入导入页', () => {
    // 启动不再跳到上次模块，固定停在 HTML 默认 active 的「答卷导入」（流程第一步，对新手更直观）。
    // 仍执行 switchModule 的初始化副作用（页签恢复、告警刷新、便利贴解析、记录当前模块）；
    // HTML 里 intake 本就是 active，不会闪烁。
    switchModule('intake', { intent: 'system' });
    healthCheck();
    refreshOcrEngineStatus(); // 本地 OCR 引擎状态（不 await，失败不影响启动）
  });
  // 桌面版会话恢复终态：检测到上次未完成的阅卷会话时弹窗询问（仅读 manifest 摘要，不读原图）
  try { await maybeOfferResumeSession(); } catch (e) { reportUiError('启动阶段「会话恢复」', e); }
  // 任务 B：首屏双入口。零数据默认高亮「快速阅卷」，老手可一键走「完整功能」。
  tryStage('首屏入口', () => { maybeShowQuickGate(); });
}

document.addEventListener('DOMContentLoaded', () => { init().catch((e) => reportUiError('启动', e)); });

/* ============ 弹层毛玻璃：遮罩栈只糊最上层 ============ */
/* 弹层都是靠 hidden 属性开关的静态根节点，所以用 MutationObserver 统一盯属性，
   不用去改几十个开合调用点。非栈顶的层加 .is-under 退回纯压暗，避免叠两层模糊。 */
const MASK_ROOT_SEL = '.modal, .quick-gate, .quick-escape, .confirm-card-mask, .calibration-mask';
let maskRefreshing = false;

function refreshMaskStack() {
  if (maskRefreshing) return;
  maskRefreshing = true;
  try {
    const roots = Array.from(document.querySelectorAll(MASK_ROOT_SEL));
    const open = [];
    roots.forEach((el, i) => {
      if (el.hidden) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      open.push({ el, z: Number(cs.zIndex) || 0, i });
    });
    // z-index 相同（多个 .modal 都是 50）时按 DOM 顺序，越靠后越在上面
    open.sort((a, b) => (a.z - b.z) || (a.i - b.i));
    const under = new Set(open.slice(0, -1).map(x => x.el));
    roots.forEach(el => el.classList.toggle('is-under', under.has(el)));
  } catch (e) {
    console.warn('[mask-stack] 刷新遮罩栈失败，保持当前模糊状态：', e && e.message);
  } finally {
    maskRefreshing = false;
  }
}

const maskObserver = new MutationObserver(() => refreshMaskStack());

function watchMaskStack() {
  document.querySelectorAll(MASK_ROOT_SEL).forEach(el => {
    if (el.dataset.maskWatched === '1') return;
    el.dataset.maskWatched = '1';
    maskObserver.observe(el, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  });
  refreshMaskStack();
}

document.addEventListener('DOMContentLoaded', watchMaskStack);

/* ============================================================
 * 1.4.2 桌面版自绘窗口键
 * 浏览器版没有 WenyanWindow，#winControls 保持 hidden；桌面版才显示并接线。
 * ============================================================ */
function setupWindowControls() {
  const W = window.WenyanWindow;
  const box = document.getElementById('winControls');
  if (!W || !W.available || !box) return;
  const btnMin = document.getElementById('btnWinMin');
  const btnMax = document.getElementById('btnWinMax');
  const btnClose = document.getElementById('btnWinClose');
  const bar = document.querySelector('.topbar');
  if (!btnMin || !btnMax || !btnClose || !bar) return;

  const setMaximized = (on) => {
    btnMax.setAttribute('aria-label', on ? '还原' : '最大化');
    btnMax.title = on ? '还原' : '最大化';
    const use = btnMax.querySelector('use');
    if (use) use.setAttribute('href', on ? '#i-win-restore' : '#i-win-max');
  };

  box.hidden = false;
  btnMin.addEventListener('click', () => W.minimize());
  btnMax.addEventListener('click', () => W.toggleMaximize());
  btnClose.addEventListener('click', () => W.close());
  if (W.onMaxState) W.onMaxState(setMaximized);
  if (W.getState) W.getState().then((s) => setMaximized(!!(s && s.maximized))).catch(() => {});

  // 顶栏空白处双击 = 最大化 / 还原，替代原生标题栏的双击行为
  bar.addEventListener('dblclick', (e) => {
    if (e.target.closest('button, .chip, .busy-chip, .win-controls')) return;
    W.toggleMaximize();
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupWindowControls);
else setupWindowControls();
