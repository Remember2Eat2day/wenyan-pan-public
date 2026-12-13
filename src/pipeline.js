'use strict';

/**
 * 阅卷流水线：单张答题卡 → 识别 → 规则比对打分 → 提示（不设人工复核门禁）。
 *
 * 评分细则（评分维度/得分点/扣分条件/评分说明）的三种作用：
 *   1) type=ai 的主观题：细则作为 AI 判分的核心依据；
 *   2) 填了「扣分条件」的客观题：规则先给基础分，AI 只做减法（柔性扣分）；
 *   3) 所有题目：细则作为提示词中的统一口径，影响 AI 的判断尺度。
 */

const { callChat, extractJson, salvageResultItems, describeJsonFailure, LlmError } = require('./llm');
const { buildOcrMessages, buildSegmentOcrMessages, buildAiGradingMessages, buildDeductionMessages, buildSinglePassMessages, buildRegionOcrMessages, buildRegionPlainOcrMessages, buildIdentityPlainOcrMessages, visualModeOf } = require('./prompts');
const { gradeSheet } = require('./grader');
const { demoOcr, demoAiGrade, demoDeduction, demoSegmentOcr, demoRegionOcr } = require('./demo');
const { ensureRubric, mentionsDeduction } = require('./rubric');
const { buildQidIndex, matchQid, parseQid, normalizeQid, QID_MODE_TEXT } = require('./qid');
const { ocrDataUrl, localOcrAvailable } = require('./ocr-local');

/**
 * 题型归一化：把历史遗留 / 非法的 type 值映射到合法评分方式。
 * 背景：早期「识别题号生成题目」「助手草稿生成题目」写入过 type='essay'，
 * 该值不在合法集合内，导致：前端行内按钮文字为空（隐形按钮）、
 * 后端 gradeQuestion 落 default 记 0 分、AI 判分与扣分环节都不收它。
 * 映射策略：essay（主观问答的遗留写法）→ ai；其余未知值 → exact（与「新增题目」默认一致）。
 */
const LEGACY_TYPE_MAP = { essay: 'ai' };
const VALID_QUESTION_TYPES = ['exact', 'numeric', 'multi', 'keyword', 'regex', 'ai', 'manual', 'choice'];

function normalizeQuestionType(type) {
  const t = String(type || '').trim();
  if (!t) return 'exact';
  if (LEGACY_TYPE_MAP[t]) return LEGACY_TYPE_MAP[t];
  return VALID_QUESTION_TYPES.indexOf(t) >= 0 ? t : 'exact';
}

function clampConfidence(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** 解析模型返回的 region 序号；非法值返回 0，避免回退到第 1 块区域造成串题。 */
function parseRegionNo(rawRegion, maxRegion) {
  const n = Number(rawRegion);
  const validType = typeof rawRegion === 'number' ||
    (typeof rawRegion === 'string' && String(rawRegion).trim() !== '');
  const limit = Math.max(1, Math.round(Number(maxRegion) || 0));
  return validType && Number.isInteger(n) && n >= 1 && n <= limit ? n : 0;
}

/** 从模型返回的 sheet 元信息中读取身份字段（年级/班级/姓名/考号）。 */
function identityFromSheetMeta(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const studentId = m.student_id || m.studentId || '';
  const studentName = m.student_name || m.studentName || '';
  const klass = m.class_name || m.class || m.className || '';
  return {
    studentId: studentId ? String(studentId) : '',
    studentName: studentName ? String(studentName) : '',
    grade: m.grade ? String(m.grade) : '',
    className: klass ? String(klass) : ''
  };
}

/* ------------------------- 小问归位 ------------------------- */

/** 识别答案里的 (1)(2) 这类小问标记。 */
function splitSubparts(text) {
  const t = String(text === undefined || text === null ? '' : text);
  const marks = [];
  const re = /[（(\[]\s*(\d+)\s*[)）\]]/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    marks.push({ sub: String(Number(m[1])), start: m.index, end: m.index + m[0].length });
  }
  if (!marks.length) return [{ sub: null, text: t.trim() }];
  const segs = [];
  if (marks[0].start > 0) {
    const head = t.slice(0, marks[0].start).trim();
    if (head) segs.push({ sub: null, text: head });
  }
  marks.forEach((mk, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].start : t.length;
    segs.push({ sub: mk.sub, text: t.slice(mk.end, end).trim() });
  });
  return segs;
}

function hasSubpart(segs) {
  return segs.some((s) => s.sub !== null);
}

/**
 * 合并同一题的多段作答。
 * · 优先做「包含」判断，避免重复拼接；
 * · 两段都带小问标记时，按小问号归位（(1) 在前、(2) 在后），同小问的内容再拼接；
 * · 其余情况按顺序直接拼接。
 */
function mergeAnswers(a, b) {
  const ta = String(a || '').trim();
  const tb = String(b || '').trim();
  if (!ta) return tb;
  if (!tb) return ta;
  if (ta === tb) return ta;
  if (tb.indexOf(ta) >= 0) return tb;
  if (ta.indexOf(tb) >= 0) return ta;

  const segsA = splitSubparts(ta);
  const segsB = splitSubparts(tb);
  if (!hasSubpart(segsA) || !hasSubpart(segsB)) {
    return ta + '\n' + tb;
  }

  const map = new Map();
  const push = (s) => {
    const key = s.sub === null ? '__head__' : s.sub;
    if (!map.has(key)) map.set(key, { sub: s.sub, texts: [] });
    if (s.text) map.get(key).texts.push(s.text);
  };
  segsA.forEach(push);
  segsB.forEach(push);

  const head = map.get('__head__');
  const parts = [];
  if (head && head.texts.length) parts.push(head.texts.join('\n'));
  Array.from(map.keys())
    .filter((k) => k !== '__head__')
    .sort((x, y) => Number(x) - Number(y))
    .forEach((k) => {
      const item = map.get(k);
      parts.push(`(${k}) ${item.texts.join('\n')}`);
    });
  return parts.join('\n');
}

/** 合并两次出现的同一道题（通常是答题区跨页或跨栏被切开）。 */
function mergeDuplicateItems(items) {
  const map = new Map();
  const order = [];
  for (const it of items) {
    const prev = map.get(it.qid);
    if (!prev) {
      map.set(it.qid, it);
      order.push(it.qid);
      continue;
    }
    const a = String(prev.answer || '').trim();
    const b = String(it.answer || '').trim();
    if (b && a) prev.answer = mergeAnswers(a, b);
    else if (b) prev.answer = b;

    prev.confidence = Math.min(prev.confidence, it.confidence);
    const notes = [prev.note, it.note].filter(Boolean);
    const uniqNotes = Array.from(new Set(notes.join('；').split('；').map((s) => s.trim()).filter(Boolean)));
    prev.note = uniqNotes.join('；');
    prev.merged = true;
    prev.fragments = (prev.fragments || 1) + 1;
    // 原始题号集合：模型这一段写的是什么题号（可能是 16（2）这种小问写法）
    const prevSrc = Array.isArray(prev.sourceQids) && prev.sourceQids.length
      ? prev.sourceQids
      : (prev.rawQid ? [prev.rawQid] : []);
    prev.sourceQids = Array.from(new Set(prevSrc.concat([it.rawQid || it.qid]))).filter(Boolean);
    prev.qidModes = Array.from(new Set([...(prev.qidModes || []), it.qidMode].filter(Boolean)));
    const pages = Array.from(new Set([...(prev.pages || []), ...(it.pages || [])])).sort((a, b) => a - b);
    prev.pages = pages;
  }
  return order.map((qid) => map.get(qid));
}

/**
 * 按「归一化题号」在 items 中查找对应项。
 *
 * 背景：识别阶段 normalizeItems 已把 items[].qid 归一为配置写法（常为全角括号，如 16（1）），
 * 但判分 / 扣分阶段模型按自己习惯回题号（常为半角，如 16(1)），两者裸字符串相等会匹配失败，
 * 导致 AI 分数注入不进去 → 该题落「AI 判分未完成，需人工复核」。这里统一按 normalizeQid 匹配，
 * 复用 qid.js 的族归一逻辑，兼容全角/半角/圈码等写法漂移。
 *
 * @param {Array} items normalizeItems 产出的题目数组
 * @param {String} qid 模型返回的题号原文
 * @returns {Object|null} 命中的 item，未命中返回 null
 */
function findItemByQid(items, qid) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return null;
  // P0 修复：与识别阶段 normalizeItems / mergeRegionResults 用同一套「归一 + 族匹配」，
  // 否则模型把全角写半角、把 16 写成 16（1）、把 16（2）写成 16（3）都会精确匹配失败，
  // 分数静默丢失（界面显示「AI 判分未完成」）。先精确、再按主号族兜底。
  const index = buildQidIndex(list.map((i) => String((i && i.qid) ?? '')));
  const hit = matchQid(qid, index);
  if (!hit) return null;
  // 族匹配兜底命中规范题号后，回 items 取对应项；优先精确 qid，再归一键。
  const direct = list.find((i) => String((i && i.qid) ?? '').trim() === hit.qid);
  if (direct) return direct;
  return list.find((i) => normalizeQid((i && i.qid) ?? '') === normalizeQid(hit.qid)) || null;
}

/**
 * 注入告警：模型返回的题号在识别结果里找不到对应项时，明确记日志，
 * 杜绝「分数静默丢弃、界面只显示『AI 判分未完成』」的观测盲区。
 * @param {Array} list 模型返回的结果数组（含 qid 字段）
 * @param {Array} items 识别归一后的题目数组
 * @param {String} label 环节名称（用于日志文案）
 * @param {Function} pushLog 日志函数
 * @returns {Array<String>} 未匹配到的题号原文列表
 */
function logUnmatchedQids(list, items, label, pushLog) {
  const missed = [];
  for (const r of Array.isArray(list) ? list : []) {
    if (!r) continue;
    // 抢救解析捞回的条目可能用 id / question 作题号字段
    const raw = String((r.qid !== undefined ? r.qid : (r.id !== undefined ? r.id : r.question)) ?? '').trim();
    if (!raw) continue;
    if (!findItemByQid(items, raw)) missed.push(raw);
  }
  if (missed.length) {
    pushLog(`提示：${label}返回了无法匹配到识别结果的题号（分数未采纳，请核对题号写法）：${missed.join('、')}`);
  }
  return missed;
}

/**
 * 把模型返回的 items 规整为统一结构。
 * 题号先做「归一化 + 族匹配」，模型写法与配置不一致时归并到同一题，不直接丢弃。
 */
function normalizeItems(rawItems, questions) {
  const index = buildQidIndex(questions.map((q) => q.id));
  const items = [];
  const unknownQids = [];
  const unassigned = [];
  for (const it of Array.isArray(rawItems) ? rawItems : []) {
    if (!it) continue;
    const rawQid = String(it.qid ?? it.id ?? it.question ?? '').trim();
    // 兼容模型用 text / content 等字段名回填答案
    const rawAnswer = it.answer !== undefined && it.answer !== null ? it.answer
      : (it.text !== undefined && it.text !== null ? it.text
        : (it.content !== undefined && it.content !== null ? it.content : ''));
    const answer = rawAnswer === undefined || rawAnswer === null ? '' : String(rawAnswer);
    if (!rawQid) {
      // 模型没给题号：保留原文交给界面提示教师核对，绝不静默丢弃
      if (answer.trim()) {
        unassigned.push({
          qid: '（无题号）',
          answer: answer.slice(0, 500),
          note: it.note ? String(it.note).slice(0, 200) : '模型未给出题号，请人工核对',
          confidence: clampConfidence(it.confidence)
        });
      }
      continue;
    }
    const hit = matchQid(rawQid, index);
    if (!hit) {
      // 匹配不上：保留原文，交给界面提示教师人工核对，绝不静默丢弃
      unassigned.push({
        qid: rawQid,
        answer: answer.slice(0, 500),
        note: it.note ? String(it.note).slice(0, 200) : '',
        confidence: clampConfidence(it.confidence)
      });
      continue;
    }
    const pages = Array.isArray(it.pages)
      ? it.pages.map((p) => Number(p)).filter((p) => Number.isFinite(p) && p > 0)
      : [];
    items.push({
      qid: hit.qid,
      rawQid,
      qidMode: hit.mode,
      qidNote: QID_MODE_TEXT[hit.mode] || '',
      answer,
      confidence: clampConfidence(it.confidence),
      note: it.note ? String(it.note).slice(0, 300) : '',
      uncertain: !!it.uncertain,
      pages: pages.length ? Array.from(new Set(pages)).sort((a, b) => a - b) : [1],
      // 保留分栏/区域合并留下的痕迹
      merged: !!it.merged,
      fragments: it.fragments || 1,
      sourceQids: Array.isArray(it.sourceQids) && it.sourceQids.length ? it.sourceQids.slice() : [rawQid],
      qidModes: [hit.mode],
      headFrom: it.headFrom || '',
      failed: !!it.failed,
      regionCount: it.regionCount || 0,
      // 单次调用模式下模型会把分数一起返回：这里保留原文，交给 grader 统一解析。
      // 早一步 Number() 会让「3.5分」变成 NaN，最后被静默记 0 分（v1.7.7 审计 A2）。
      aiScore: it.score === undefined || it.score === null ? null
        : (typeof it.score === 'number' ? it.score : String(it.score).slice(0, 40)),
      aiReason: it.reason ? String(it.reason).slice(0, 300) : '',
      aiBreakdown: null,
      aiDeduction: null,
      aiDeductionReason: ''
    });
  }
  // 同一题号出现多次 → 合并为一道题（跨页 / 跨栏场景）
  const merged = mergeDuplicateItems(items);
  // 补齐模型漏掉的题目
  for (const q of questions) {
    const qid = String(q.id).trim();
    if (!merged.some((i) => i.qid === qid)) {
      merged.push({ qid, rawQid: qid, qidMode: 'exact', qidNote: '', answer: '', confidence: 0, note: '模型未返回该题结果', uncertain: true, pages: [1], merged: false, fragments: 1, sourceQids: [qid], qidModes: [], aiScore: null, aiReason: '', aiBreakdown: null, aiDeduction: null, aiDeductionReason: '' });
    }
  }
  return { items: merged, unknownQids, unassigned };
}

/** 规整 AI 返回的判分明细。 */
function normalizeBreakdown(raw) {
  if (!Array.isArray(raw)) return null;
  const out = raw
    .filter((b) => b && (b.name || b.note))
    .map((b) => ({
      name: String(b.name || '').trim(),
      score: Number.isFinite(Number(b.score)) ? Number(b.score) : 0,
      max: Number.isFinite(Number(b.max)) ? Number(b.max) : 0,
      note: String(b.note || '').trim()
    }));
  return out.length ? out : null;
}

/**
 * 把「逐栏识别」的结果按顺序确定性地合并。
 *
 * 这是根治跨栏漏读的核心：模型只负责回答一个**局部**问题
 * （「本栏顶部那段有没有自己的题号」），而「它属于上一栏的哪道题」
 * 这种**跨栏归属**由这里的顺序规则决定 —— 同样的输入永远得到同样的结果。
 *
 * 合并规则：
 *   1) 每一栏的 head（无题号、承接上一栏的内容）→ 归入**上一栏最后一道有题号的题**；
 *   2) 同一题号在多栏出现 → 合并作答（这正是"答题区被栏位切开"的情形）；
 *   3) 没有题号、也无处可归 → 记入 unassigned，**绝不丢弃**。
 *
 * @param {Array} segmentResults [{ segment:{page,index,count}, head:{has,text,confidence}, items:[...] }]
 * @param {Array} questions 题目清单
 */
function mergeSegmentResults(segmentResults, questions) {
  const list = Array.isArray(questions) ? questions : [];
  const index = buildQidIndex(list.map((q) => q.id));
  const items = [];
  const unassigned = [];
  const byQid = new Map();
  let lastItem = null;   // 承接目标：上一条有题号的 item

  (segmentResults || []).forEach((sr) => {
    const seg = (sr && sr.segment) || {};
    const segName = '第' + (seg.page || 1) + '页 第' + (seg.index || 1) + '栏';

    // 1) 本栏顶部的承接内容
      const head = (sr && sr.head) || {};
    if (head.has && String(head.text || '').trim()) {
      const text = String(head.text).trim();
      if (lastItem) {
        lastItem.answer = mergeAnswers(lastItem.answer, text);
        lastItem.confidence = Math.min(
          Number(lastItem.confidence) || 0,
          Number(head.confidence) || 0
        );
        lastItem.merged = true;
        lastItem.fragments = (lastItem.fragments || 1) + 1;
        lastItem.headFrom = segName;
        const pg = Number(seg.page) || 1;
        if (Array.isArray(lastItem.pages)) {
          if (lastItem.pages.indexOf(pg) < 0) lastItem.pages.push(pg);
          lastItem.pages.sort((a, b) => a - b);
        }
      } else {
        unassigned.push({
          qid: '（' + segName + '开头）',
          answer: text.slice(0, 500),
          note: '本栏开头有承接内容，但前面没有可归属的题目',
          confidence: Number(head.confidence) || 0
        });
      }
    }

    // 2) 本栏内带题号的作答
    ((sr && sr.items) || []).forEach((it) => {
      if (!it) return;
      const rawQid = String(it.qid ?? it.id ?? '').trim();
      // 兼容模型用 text / content 等字段名回填答案
      const answer = it.answer !== undefined && it.answer !== null ? it.answer
        : (it.text !== undefined && it.text !== null ? it.text
          : (it.content !== undefined && it.content !== null ? it.content : ''));
      const text = String(answer || '');

      if (!rawQid) {
        // 模型没给题号：能归上一题就归，否则记未归属（绝不静默丢弃）
        if (text.trim() && lastItem) {
          lastItem.answer = mergeAnswers(lastItem.answer, text);
          lastItem.merged = true;
        } else if (text.trim()) {
          unassigned.push({
            qid: '（' + segName + ' 无题号）',
            answer: text.slice(0, 500),
            note: '模型未给出题号，请人工核对',
            confidence: 0
          });
        }
        return;
      }

      const hit = matchQid(rawQid, index);
      const qid = hit ? hit.qid : rawQid;
      const exist = byQid.get(qid);
      if (exist) {
        // 同一题在多栏出现 → 合并作答
        exist.answer = mergeAnswers(exist.answer, text);
        exist.confidence = Math.min(
          Number(exist.confidence) || 0,
          clampConfidence(it.confidence)
        );
        exist.merged = true;
        exist.fragments = (exist.fragments || 1) + 1;
        if (exist.sourceQids.indexOf(rawQid) < 0) exist.sourceQids.push(rawQid);
        const pg2 = Number(seg.page) || 1;
        if (Array.isArray(exist.pages) && exist.pages.indexOf(pg2) < 0) {
          exist.pages.push(pg2);
          exist.pages.sort((a, b) => a - b);
        }
        if (it.note) {
          const notes = String(exist.note || '').split('；').map((x) => x.trim()).filter(Boolean);
          if (notes.indexOf(String(it.note).trim()) < 0) {
            exist.note = (notes.concat([String(it.note).trim()])).join('；').slice(0, 300);
          }
        }
        lastItem = exist;
      } else {
        const item = {
          qid,
          rawQid,
          sourceQids: [rawQid],
          qidMode: hit ? hit.mode : 'unmatched',
          qidNote: hit ? (QID_MODE_TEXT[hit.mode] || '') : '题号不在清单中',
          answer: text,
          confidence: clampConfidence(it.confidence),
          note: it.note ? String(it.note).slice(0, 300) : '',
          uncertain: false,
          pages: [Number(seg.page) || 1],
          merged: false,
          fragments: 1,
          headFrom: ''
        };
        byQid.set(qid, item);
        items.push(item);
        lastItem = item;
      }
    });
  });

  return { items, unassigned };
}

/**
 * 逐栏调用大模型识别（每栏一次独立请求，模型只做局部抄录）。
 */
/**
 * 识别专用通道：若配置了 channel.recognition（baseUrl / apiKey / model 任一非空），
 * 返回一个仅覆盖这几项的浅拷贝通道，供「文字识别 / 抄录」请求使用；判分、扣分、助手仍用主通道。
 * 三项都留空则原样返回主通道（行为不变）。
 */
function recognitionChannel(channel) {
  const rc = channel && channel.recognition;
  if (!rc || (!String(rc.baseUrl || '').trim() && !String(rc.model || '').trim() && !String(rc.apiKey || '').trim())) {
    return channel;
  }
  const merged = Object.assign({}, channel);
  if (String(rc.baseUrl || '').trim()) merged.baseUrl = rc.baseUrl.trim();
  if (String(rc.model || '').trim()) merged.model = rc.model.trim();
  if (String(rc.apiKey || '').trim()) merged.apiKey = rc.apiKey.trim();
  return merged;
}

/* ============================================================
 * 按题号指定判分接入（1.3.1）
 *
 * 规则来自全局设置里的进阶项：{ qid, name, channel }，channel 只带「连到哪儿、
 * 用什么模型、请求参数」这几类字段。判分模式、并发数、识别引擎一律跟主通道走：
 * 前两者决定整批的调用结构，按题生效会让同一份卷子的前后两半口径不同且无法解释。
 * ============================================================ */

/** 允许按题覆盖的通道字段（白名单，其余全部继承主通道）。 */
const QUESTION_CHANNEL_FIELDS = [
  'channel', 'baseUrl', 'apiKey', 'model', 'endpoint', 'authType',
  'extraHeaders', 'extraBody', 'temperature', 'maxTokens', 'timeoutMs', 'maxRetries'
];
const QUESTION_RULE_LIMIT = 20;
/** 一份卷子最多拆成「主通道 + 4 个指定接入」共 5 次判分请求；超出部分的规则直接丢弃。 */
const QUESTION_ACCESS_GROUP_LIMIT = 4;
/** 确定性失败（配置/鉴权/额度类）：同一批里后续答卷不再重复请求该接入，直接走主通道。
 *  CONTENT_FILTERED / CONTEXT_TOO_LONG 不在其列——那是单份卷的问题，不该让整个接入被拉黑。 */
const RULE_FATAL_CODES = new Set(['CONFIG_MISSING', 'CONFIG_INVALID', 'AUTH_FAILED', 'QUOTA_EXCEEDED', 'BAD_REQUEST', 'NOT_FOUND']);

function str(v, max) { return String(v === undefined || v === null ? '' : v).slice(0, max) }
function num(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}

/**
 * 清洗按题规则：只认白名单题号与通道字段，越界字段丢弃、取值夹到合法区间、题号去重、上限 20 条。
 * 幂等：已清洗过的规则再过一遍结果不变。
 */
function parseQuestionChannelRules(raw) {
  const arr = Array.isArray(raw) ? raw : [];
  const out = [];
  const seen = new Set();
  const sigs = [];
  for (const item of arr) {
    if (out.length >= QUESTION_RULE_LIMIT) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const qid = str(item.qid, 24).trim();
    const parsed = parseQid(qid);
    if (!parsed.base || seen.has(parsed.key)) continue;
    const src = item.channel && typeof item.channel === 'object' && !Array.isArray(item.channel) ? item.channel : null;
    if (!src) continue;
    const over = {};
    for (const k of QUESTION_CHANNEL_FIELDS) if (src[k] !== undefined) over[k] = src[k];
    if (over.channel !== undefined) over.channel = over.channel === 'demo' ? 'demo' : 'custom';
    if (over.baseUrl !== undefined) over.baseUrl = str(over.baseUrl, 500).trim();
    if (over.endpoint !== undefined) over.endpoint = str(over.endpoint, 500).trim();
    if (over.model !== undefined) over.model = str(over.model, 200).trim();
    if (over.apiKey !== undefined) over.apiKey = str(over.apiKey, 500);
    if (over.authType !== undefined) {
      over.authType = over.authType === 'none' ? 'none' : (over.authType === 'x-api-key' ? 'x-api-key' : 'bearer');
    }
    if (over.extraHeaders !== undefined) over.extraHeaders = str(over.extraHeaders, 2000);
    if (over.extraBody !== undefined) over.extraBody = str(over.extraBody, 2000);
    if (over.temperature !== undefined) over.temperature = num(over.temperature, 0, 0, 2);
    if (over.maxTokens !== undefined) over.maxTokens = num(over.maxTokens, 2048, 1, 200000);
    if (over.timeoutMs !== undefined) over.timeoutMs = num(over.timeoutMs, 60000, 1000, 600000);
    if (over.maxRetries !== undefined) over.maxRetries = num(over.maxRetries, 2, 0, 5);
    const name = str(item.name, 40).trim() || parsed.key;
    // 组数上限：多条规则指向同一接入时只算一组，仍受 4 组约束
    const sig = [over.channel, over.baseUrl, over.endpoint, over.model, over.apiKey,
      over.authType, over.extraHeaders, over.extraBody].map((v) => (v === undefined ? '' : String(v))).join('');
    if (!sigs.includes(sig) && sigs.length >= QUESTION_ACCESS_GROUP_LIMIT) continue;
    if (!sigs.includes(sig)) sigs.push(sig);
    out.push({ qid: parsed.raw || qid, parsed, name, channel: over, sig });
    seen.add(parsed.key);
  }
  return out;
}

/**
 * 建规则索引。匹配口径（与设置里的说明一致）：
 *   写「16」   → 命中题号 16 本身，以及 16(1) / 16（2） / 16③ 等同族小问；
 *   写「16（2）」→ 只命中 16(2) 这一小问，不牵连 16(3)，也不覆盖整题。
 * 因此带小问的规则不进 parents，主号族匹配只认无小问的规则。
 */
function buildQuestionChannelIndex(rules) {
  const exact = new Map();
  const parents = new Map();
  for (const rule of parseQuestionChannelRules(rules)) {
    if (!exact.has(rule.parsed.key)) exact.set(rule.parsed.key, rule);
    if (!rule.parsed.sub && !parents.has(rule.parsed.base)) parents.set(rule.parsed.base, rule);
  }
  return { exact, parents };
}

function matchQuestionChannel(index, qid) {
  if (!index) return null;
  const p = parseQid(qid);
  if (!p.base) return null;
  const hit = index.exact.get(p.key);
  if (hit) return hit;
  return p.sub ? (index.parents.get(p.base) || null) : null;
}

/** 主通道 + 规则 → 该题实际使用的通道对象（未命中规则即原样返回主通道）。 */
function questionChannel(mainChannel, rule) {
  if (!rule) return mainChannel;
  return Object.assign({}, mainChannel, rule.channel, {
    passMode: mainChannel.passMode,
    concurrency: mainChannel.concurrency,
    recognitionEngine: mainChannel.recognitionEngine,
    recogCompat: mainChannel.recogCompat,
    recognition: null
  });
}

/**
 * 把待判分的题目按「所用接入」分组：同一接入的题目合并成一次请求。
 * 返回的组按 主通道 → 各指定接入 的顺序排列；未命中任何规则时只有一组（与 1.3.0 行为一致）。
 */
function groupByQuestionChannel(mainChannel, index, targets, deadRules) {
  const main = { rule: null, rules: [], chan: mainChannel, items: [] };
  const groups = [main];
  const bySig = new Map();
  for (const t of targets || []) {
    const rule = index ? matchQuestionChannel(index, t.question && t.question.id) : null;
    if (!rule || (deadRules && deadRules.has(rule.parsed.key))) { main.items.push(t); continue; }
    let g = bySig.get(rule.sig);
    if (!g) {
      g = { rule, rules: [rule], chan: questionChannel(mainChannel, rule), items: [] };
      bySig.set(rule.sig, g);
      groups.push(g);
    } else if (!g.rules.some((x) => x.parsed.key === rule.parsed.key)) {
      g.rules.push(rule);
    }
    g.items.push(t);
  }
  return groups.filter((g) => g.items.length);
}

/** 组标签：主通道组返回空串，指定接入组返回「第 16、18 题」；无组时返回「指定接入」。 */
function groupQids(group) {
  return group && group.rules && group.rules.length
    ? '第 ' + group.rules.map((r) => r.qid).join('、') + ' 题'
    : '指定接入';
}

/** 组标签：主通道组返回空串，指定接入组返回「第 16、18 题 →「存档名 · 模型」」。 */
function questionGroupLabel(group) {
  if (!group.rule) return '';
  return groupQids(group) + ' →「' + group.rule.name + ' · ' + (group.chan.model || '未填模型名') + '」';
}

/**
 * 逐组发一次判分请求：指定接入失败时降级主通道重试一次；
 * 属确定性配置/鉴权错误则把该组全部规则记入 deadRules，本批后续答卷不再重复踩。
 * 返回 { res, err }，err 为空表示拿到结果。
 */
async function askGradingGroup({ mainChannel, group, messages, pushLog, label, signal, deadRules }) {
  const chan = group.chan;
  const call = (c, lbl) => callChat(c, messages(c), {
    timeoutMs: c.timeoutMs, maxRetries: c.maxRetries,
    logger: (m) => pushLog(m), label: lbl, signal
  });
  try {
    return { res: await call(chan, label) };
  } catch (err) {
    if (!group.rule) return { err };
    if (signal && signal.aborted) return { err };
    pushLog('提示：' + groupQids(group) + '指定的接入「' + group.rule.name + '」判分失败（'
      + (err && err.code ? err.code : 'ERROR') + '），已改用主通道重判这些题');
    if (err && RULE_FATAL_CODES.has(err.code) && deadRules) {
      for (const r of group.rules) deadRules.add(r.parsed.key);
    }
    try {
      return { res: await call(mainChannel, label) };
    } catch (err2) { return { err: err2 } }
  }
}

async function ocrSegments({ segments, channel, questions, globalNotes = '', logger = () => {}, concurrency = 2, signal = null, subject = '', stage = '', ignoreRedInk = false }) {
  const list = segments || [];
  const results = new Array(list.length).fill(null);
  const errors = [];
  let cursor = 0;
  const limit = Math.max(1, Math.min(Number(concurrency) || 2, 8));

  const workers = [];
  for (let w = 0; w < limit; w++) {
    workers.push((async () => {
      while (cursor < list.length) {
        const i = cursor++;
        const seg = list[i];
        try {
          const messages = buildSegmentOcrMessages({
            questions,
            segment: seg,
            globalNotes,
            subject,
            stage,
            ignoreRedInk,
            totalColumns: list.length
          });
          const res = await callChat(channel, messages, {
            timeoutMs: channel.timeoutMs,
            maxRetries: channel.maxRetries,
            logger: (m) => logger(m),
            label: '识别第' + (seg.page || 1) + '页第' + (seg.index || 1) + '栏',
            signal
          });
          const parsed = extractJson(res.content);
          results[i] = {
            segment: seg,
            head: (parsed && parsed.head) || { has: false, text: '', confidence: 0 },
            items: (parsed && Array.isArray(parsed.items)) ? parsed.items : [],
            raw: String(res.content).slice(0, 6000)
          };
        } catch (err) {
          errors.push({
            segment: '第' + (seg.page || 1) + '页 第' + (seg.index || 1) + '栏',
            message: err && err.message ? err.message : String(err)
          });
          results[i] = { segment: seg, head: { has: false, text: '', confidence: 0 }, items: [], raw: '', error: err && err.message ? err.message : String(err) };
        }
      }
    })());
  }
  await Promise.all(workers);
  return { results, errors };
}

/**
 * 按「答题区域」识别：把圈好的区域分批发给模型，然后按标注顺序确定性归位。
 *
 * 归位是**零推理**的：区域 i 在标注时就绑定了题号，模型返回的 region 序号
 * 直接决定它属于哪道题。同一题的多块区域按 part 顺序拼接。
 *
 * @returns {{ results:Array, errors:Array, raw:string, identity:Object|null, unassigned:Array }}
 */
async function ocrRegions({ regions, channel, questions, globalNotes = '', logger = () => {}, concurrency = 2, batchSize = 8, identityDataUrl = '', signal = null, subject = '', stage = '', ignoreRedInk = false }) {
  const list = (regions || []).filter((r) => r && r.dataUrl);
  const results = [];
  const errors = [];
  const unassigned = [];
  const rawParts = [];
  let identity = null;

  if (!list.length) return { results, errors, raw: '', identity: null, unassigned };

  // 分批：一次请求最多带 batchSize 张区域图，避免单次请求图片过多
  const batches = [];
  for (let i = 0; i < list.length; i += batchSize) {
    batches.push(list.slice(i, i + batchSize));
  }

  let cursor = 0;
  const limit = Math.max(1, Math.min(Number(concurrency) || 2, 8));
  const workers = [];
  for (let w = 0; w < limit; w++) {
    workers.push((async () => {
      while (cursor < batches.length) {
        const bi = cursor++;
        const batch = batches[bi];
        // 每批内的区域重新编号 1..N，输出时用 region 字段回传
        const numbered = batch.map((r, i) => ({
          index: i + 1,
          qid: r.qid,
          part: r.part,
          partCount: r.partCount,
          page: r.page,
          dataUrl: r.dataUrl
        }));
        try {
          const messages = buildRegionOcrMessages({
            questions,
            regions: numbered,
            globalNotes,
            subject,
            stage,
            ignoreRedInk,
            identityDataUrl: bi === 0 ? identityDataUrl : ''
          });
          const res = await callChat(channel, messages, {
            timeoutMs: channel.timeoutMs,
            maxRetries: channel.maxRetries,
            logger: (m) => logger(m),
            label: '区域识别第' + (bi + 1) + '批',
            signal
          });
          const parsed = extractJson(res.content);
          const batchRaw = String(res.content === undefined || res.content === null ? '' : res.content).slice(0, 6000);
          if (bi === 0 && parsed && parsed.sheet) identity = identityFromSheetMeta(parsed.sheet);
          const arr = parsed && Array.isArray(parsed.results) ? parsed.results : [];
          const parseFailed = !parsed || typeof parsed !== 'object';
          if (parseFailed) {
            const diag = describeJsonFailure(res.content);
            logger('[区域识别第' + (bi + 1) + '批] 返回内容无法解析为 JSON：花括号 ' +
              diag.openBraces + '/' + diag.closeBraces + (diag.looksTruncated ? '（疑似截断）' : ''));
            errors.push({
              batch: bi + 1,
              message: '返回内容无法解析为 JSON' + (
                diag.looksTruncated ? '（疑似输出被截断，请调大最大 Token）' :
                diag.noJsonObject ? '（模型未返回 JSON 对象，而是纯文本/说明文字）' : ''
              ),
              details: diag,
              regions: numbered.map((x) => x.index)
            });
          }
          const seenIdx = new Set();
          arr.forEach((r) => {
            if (!r || typeof r !== 'object') return;
            const rawRegion = r.region;
            const regionNo = parseRegionNo(rawRegion, numbered.length);
            const answer = r.answer !== undefined && r.answer !== null ? String(r.answer)
              : (r.text !== undefined && r.text !== null ? String(r.text) : '');
            if (!regionNo) {
              // 非法序号绝不能回退到第 1 块区域：那会把 A 题作答塞进 B 题。
              // 保留原文到 unassigned / errors，交人工核对。
              const shown = rawRegion === undefined || rawRegion === null || String(rawRegion).trim() === ''
                ? '（未提供）' : String(rawRegion).slice(0, 40);
              errors.push({
                batch: bi + 1,
                message: '模型返回了无法识别的区域序号 ' + shown + '，该条作答未自动归位，请人工核对',
                region: shown,
                answer: answer.slice(0, 200)
              });
              unassigned.push({
                qid: '（第' + (bi + 1) + '批 区域 ' + shown + '）',
                answer: answer.slice(0, 500),
                note: '模型返回的 region 序号不在本批 1..' + numbered.length + ' 范围内，未自动归位',
                confidence: clampConfidence(r.confidence)
              });
              return;
            }
            const src = numbered.find((x) => x.index === regionNo);
            if (!src) return;
            seenIdx.add(src.index);
            const globalIndex = bi * batchSize + src.index;
            // 回写区域序号：归位时按"标注"而不是模型返回值来定题号
            const origin = batch[src.index - 1];
            if (origin && typeof origin === 'object') origin.regionIndex = globalIndex;
            results.push({
              regionIndex: globalIndex,
              qid: src.qid,
              part: src.part,
              partCount: src.partCount,
              page: src.page,
              answer,
              confidence: clampConfidence(r.confidence),
              note: r.note ? String(r.note).slice(0, 300) : '',
              raw: batchRaw
            });
          });
          // 模型没回的块 → 明确标记为空，绝不静默丢弃
          numbered.forEach((x) => {
            if (seenIdx.has(x.index)) return;
            const globalIndex = bi * batchSize + x.index;
            const origin = batch[x.index - 1];
            if (origin && typeof origin === 'object') origin.regionIndex = globalIndex;
            results.push({
              regionIndex: globalIndex,
              qid: x.qid,
              part: x.part,
              partCount: x.partCount,
              page: x.page,
              answer: '',
              confidence: 0,
              note: parseFailed ? '该批返回内容无法解析为 JSON' : '模型未返回该区域的内容',
              failed: true,
              raw: batchRaw
            });
          });
          rawParts.push('--- 第' + (bi + 1) + '批区域 ---\n' + String(res.content).slice(0, 5000));
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          errors.push({
            batch: bi + 1,
            message: msg,
            regions: numbered.map((x) => x.index)
          });
          // ★ 批次失败也要为每块区域生成显式结果。
          // 否则 mergeRegionResults 会以为"这些题根本没圈"，误报「未圈定答题区域」。
          // 带 failed 标记，界面可明确显示"识别失败"，而不是错误的"未圈定"。
          numbered.forEach((x) => {
            const globalIndex = bi * batchSize + x.index;
            const origin = batch[x.index - 1];
            if (origin && typeof origin === 'object') origin.regionIndex = globalIndex;
            results.push({
              regionIndex: globalIndex,
              qid: x.qid,
              part: x.part,
              partCount: x.partCount,
              page: x.page,
              answer: '',
              confidence: 0,
              note: '该批区域识别失败（' + msg.slice(0, 120) + '）',
              failed: true,
              raw: ''
            });
          });
          rawParts.push('--- 第' + (bi + 1) + '批区域 ---\n(识别失败：' + msg.slice(0, 200) + ')');
        }
      }
    })());
  }
  await Promise.all(workers);

  results.sort((a, b) => a.regionIndex - b.regionIndex);
  return { results, errors, raw: rawParts.join('\n\n'), identity, unassigned };
}

/**
 * 本地 OCR 引擎识别「答题区域」（PaddleOCR 系 · RapidOCR-json sidecar）。
 *
 * 与 ocrRegions（云端视觉模型）产出**完全相同的 results 形状**，
 * 下游 mergeRegionResults / gradeSheet 零改动。归属依据仍是人工标注的
 * regionIndex → qid，本地引擎只负责"把这块图里的字抄出来"，职责与
 * 云端识别一致（题号与像素位置的对应关系由老师圈定，引擎零推理）。
 *
 * 识别文本整理规则：
 *   - 逐框按「行聚类 + 行内从左到右」排序（box 左上角坐标），还原自然阅读顺序；
 *   - 行间用换行连接；置信度取全部框 score 的均值（空白区域记 0）；
 *   - 单框识别失败（如图片损坏）标记 failed，按现有语义以 0 分计并附提示。
 *
 * @param {Object} params { regions, logger, signal }
 * @returns {Promise<{results, errors, raw, identity, unassigned}>}
 */
async function ocrRegionsLocal({ regions, logger = () => {}, signal = null }) {
  const list = (regions || []).filter((r) => r && r.dataUrl);
  const results = [];
  const errors = [];
  const rawParts = [];

  if (!list.length) return { results, errors, raw: '', identity: null, unassigned: [] };

  for (let i = 0; i < list.length; i++) {
    if (signal && signal.aborted) throw new Error('用户停止阅卷');
    const r = list[i];
    const regionIndex = i + 1;
    r.regionIndex = regionIndex;
    const t0 = Date.now();
    const out = await ocrDataUrl(r.dataUrl);
    const elapsed = Date.now() - t0;

    if (!out.ok) {
      // 识别失败（图片损坏 / 引擎异常）：显式生成失败结果，绝不静默丢弃
      errors.push({
        batch: 'local',
        message: '区域 ' + regionIndex + '（第 ' + r.qid + ' 题）本地识别失败：' + String(out.message || ('code=' + out.code)).slice(0, 120),
        regions: [regionIndex]
      });
      results.push({
        regionIndex,
        qid: r.qid,
        part: Number(r.part) || 1,
        partCount: Number(r.partCount) || 1,
        page: Number(r.page) || 0,
        answer: '',
        confidence: 0,
        note: '本地识别失败（' + String(out.message || ('code=' + out.code)).slice(0, 80) + '）',
        failed: true,
        raw: ''
      });
      logger(`本地识别 区域${regionIndex}（第${r.qid}题）失败：${String(out.message || '').slice(0, 60)}`);
      continue;
    }

    // 阅读顺序还原：按行聚类（y 中心相近视为同一行），行内按 x 排序
    const items = out.items.map((it) => {
      const box = Array.isArray(it.box) && it.box.length >= 4 ? it.box : null;
      let cx = 0; let cy = 0;
      if (box) {
        const xs = box.map((p) => Number(p && p[0]) || 0);
        const ys = box.map((p) => Number(p && p[1]) || 0);
        cx = (Math.min(...xs) + Math.max(...xs)) / 2;
        cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      }
      return { text: it.text, score: it.score, cx, cy };
    });
    const lineH = 18; // 行聚类容差（像素）：区域裁剪图字号通常 ≥20px
    items.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
    const lines = [];
    items.forEach((it) => {
      const last = lines[lines.length - 1];
      if (last && Math.abs(it.cy - last.cy) <= lineH) {
        last.texts.push(it);
        last.cy = (last.cy * (last.texts.length - 1) + it.cy) / last.texts.length;
      } else {
        lines.push({ cy: it.cy, texts: [it] });
      }
    });
    const answer = lines
      .map((ln) => ln.texts.sort((a, b) => a.cx - b.cx).map((t) => t.text).join(''))
      .filter((s) => s.trim())
      .join('\n');
    const scores = items.map((it) => it.score);
    const confidence = scores.length
      ? Number((scores.reduce((s, v) => s + v, 0) / scores.length).toFixed(3))
      : 0;

    results.push({
      regionIndex,
      qid: r.qid,
      part: Number(r.part) || 1,
      partCount: Number(r.partCount) || 1,
      page: Number(r.page) || 0,
      answer,
      confidence: answer.trim() ? confidence : 0,
      note: '',
      failed: false,
      engine: 'local',
      raw: '（本地识别）' + answer
    });
    rawParts.push('--- 区域 ' + regionIndex + '（本地识别，' + elapsed + 'ms）---\n' + (answer || '(空白)'));
    logger(`本地识别 区域${regionIndex}（第${r.qid}题）完成：${items.length} 个文本块，置信度 ${confidence.toFixed(2)}，${elapsed}ms`);
  }

  results.sort((a, b) => a.regionIndex - b.regionIndex);
  return { results, errors, raw: rawParts.join('\n\n'), identity: null, unassigned: [] };
}

/**
 * 本地 OCR 尝试从身份信息区图片提取年级/班级/姓名（尽力而为）。
 * 只认「字段名：值」的印刷/手写格式，提取不到一律留空——宁缺毋滥，
 * 身份信息错了比缺了更糟。失败不影响阅卷主流程。
 */
async function identityFromLocalOcr(identityDataUrl) {
  if (!identityDataUrl) return null;
  try {
    const out = await ocrDataUrl(identityDataUrl);
    if (!out.ok || !out.items.length) return null;
    return identityFromText(out.items.map((it) => it.text).join(' '));
  } catch (_) {
    return null;
  }
}

/** 从一段抄录文本里正则提取年级/班级/姓名/考号；提取不到一律留空。 */
function identityFromText(text) {
  const t = String(text || '');
  const pick = (re) => { const m = re.exec(t); return m ? String(m[1] || '').trim().slice(0, 30) : ''; };
  const identity = {
    studentId: pick(/考号[:：]?\s*([A-Za-z0-9]+)/),
    studentName: pick(/姓名[:：]?\s*([\u4e00-\u9fa5·]{2,6})/),
    grade: pick(/年级[:：]?\s*([\u4e00-\u9fa5A-Za-z0-9]{1,10})/),
    className: pick(/班级[:：]?\s*([\u4e00-\u9fa5A-Za-z0-9()（）]{1,12})/)
  };
  if (!identity.studentId && !identity.studentName && !identity.grade && !identity.className) return null;
  return identity;
}

/**
 * 「自建模型兼容模式」：逐区域单图请求，只要求模型输出纯文本抄录。
 *
 * 面向指令跟随能力较弱的自建 / 小参数视觉模型。这类模型单图抄字没问题，
 * 但守不住「一次 8 张图 → 8 个 region 序号」的对应关系（实际表现为只回
 * region 1、2，且 2 重复多次），导致其余区域被当成「模型未返回」按 0 分计。
 * 每块单独一次请求、只发 1 张图、且不要 JSON，序号对应问题从根上消失：
 * 返回内容天然属于这一块区域，因此本函数**不产生 unassigned**。
 *
 * 产出与 ocrRegions / ocrRegionsLocal 完全相同的 results 形状，
 * 下游 mergeRegionResults / gradeSheet 零改动。
 *
 * @param {Object} params { regions, channel, globalNotes, logger, concurrency, identityDataUrl, signal }
 */
async function ocrRegionsPlain({ regions, channel, globalNotes = '', logger = () => {}, concurrency = 2, identityDataUrl = '', signal = null, subject = '', stage = '', ignoreRedInk = false }) {
  const list = (regions || []).filter((r) => r && r.dataUrl);
  const results = new Array(list.length).fill(null);
  const rawParts = new Array(list.length).fill('');
  const errors = [];

  if (!list.length) return { results: [], errors, raw: '', identity: null, unassigned: [] };

  let cursor = 0;
  const limit = Math.max(1, Math.min(Number(concurrency) || 2, 8));
  const workers = [];
  for (let w = 0; w < limit; w++) {
    workers.push((async () => {
      while (cursor < list.length) {
        const i = cursor++;
        const r = list[i];
        const regionIndex = i + 1;
        r.regionIndex = regionIndex;
        const base = {
          regionIndex,
          qid: r.qid,
          part: Number(r.part) || 1,
          partCount: Number(r.partCount) || 1,
          page: Number(r.page) || 0
        };
        const t0 = Date.now();
        try {
          const res = await callChat(channel, buildRegionPlainOcrMessages({
            region: { qid: r.qid, part: base.part, partCount: base.partCount, dataUrl: r.dataUrl },
            globalNotes,
            subject,
            stage,
            ignoreRedInk
          }), {
            timeoutMs: channel.timeoutMs,
            maxRetries: channel.maxRetries,
            logger: (m) => logger(m),
            label: '单图抄录 区域' + regionIndex,
            signal
          });
          const answer = normalizePlainTranscript(res.content);
          const blank = !answer;
          results[i] = Object.assign({}, base, {
            // 纯文本抄录没有模型自评置信度：给中性值，避免整卷误报「把握较低」
            answer,
            confidence: blank ? 0 : 0.9,
            note: blank ? '该区域未见手写内容，按未作答处理' : '',
            failed: false,
            engine: 'plain',
            raw: '（单图抄录）' + (answer || '(空白)')
          });
          rawParts[i] = '--- 区域 ' + regionIndex + '（单图抄录，' + (Date.now() - t0) + 'ms）---\n' + (answer || '(空白)');
          logger(`单图抄录 区域${regionIndex}（第${r.qid}题）完成：${answer.length} 字，${Date.now() - t0}ms`);
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          errors.push({ batch: 'plain', message: '区域 ' + regionIndex + '（第 ' + r.qid + ' 题）识别失败：' + msg.slice(0, 120), regions: [regionIndex] });
          results[i] = Object.assign({}, base, {
            answer: '', confidence: 0, note: '该区域识别失败（' + msg.slice(0, 120) + '）',
            failed: true, engine: 'plain', raw: ''
          });
          rawParts[i] = '--- 区域 ' + regionIndex + '（单图抄录失败）---\n' + msg.slice(0, 200);
          logger(`单图抄录 区域${regionIndex}（第${r.qid}题）失败：${msg.slice(0, 60)}`);
        }
      }
    })());
  }
  await Promise.all(workers);

  let identity = null;
  if (identityDataUrl) {
    try {
      const res = await callChat(channel, buildIdentityPlainOcrMessages(identityDataUrl, ignoreRedInk), {
        timeoutMs: channel.timeoutMs,
        maxRetries: 0,
        logger: (m) => logger(m),
        label: '单图抄录 身份信息',
        signal
      });
      identity = identityFromText(normalizePlainTranscript(res.content));
    } catch (_) {
      /* 身份信息取不到不影响判分，留空即可 */
    }
  }

  const filled = results.filter((x) => x && String(x.answer || '').trim()).length;
  return {
    results: results.filter(Boolean),
    errors,
    raw: rawParts.filter(Boolean).join('\n\n') + (filled === 0 ? '\n\n（全部区域都抄到空白：请确认模型支持图片输入，或关掉兼容模式改用常规识别）' : ''),
    identity,
    unassigned: []
  };
}

/**
 * 清理单图抄录返回：去掉代码块标记、外层引号和「学生作答：」这类前缀，
 * 识别 NO_ANSWER 与模型拒答式的空内容。
 */
function normalizePlainTranscript(content) {
  let s = String(content === undefined || content === null ? '' : content);
  s = s.replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '').trim();
  // 有的模型会无视"只要纯文本"仍然回 JSON：捞出其中的作答字段，
  // 绝不能把整段 {"results":[...]} 当成学生写的答案送进判分。
  // 必须放在剥引号之前——输出被截断时结尾引号本就不存在。
  if (/^[{[]/.test(s)) {
    const extracted = extractAnswerFields(s);
    if (extracted) s = extracted;
  }
  s = s.replace(/^[\s"'“”‘’]+/, '').replace(/[\s"'“”‘’]+$/, '');
  s = s.replace(/^(学生作答|作答|答案|内容|文本)[:：]\s*/i, '');
  s = s.replace(/\r\n/g, '\n');
  // 逐行去掉空白行，保留内部换行结构
  s = s.split('\n').map((line) => line.replace(/[ \t]+$/, '')).filter((line, idx, arr) => line.trim() || (idx > 0 && arr[idx - 1].trim())).join('\n').trim();
  if (/^(NO_ANSWER|NONE|无|空白|未作答|没有作答|无作答内容)[。.\s]*$/i.test(s)) return '';
  // 模型把「无内容」说成一句完整的话时同样按未作答处理
  if (/^(这块|这张|该|图中|图片中)?(区域|图片)?(没有|未见|无)(任何)?(手写的?|学生)?(内容|作答|文字)/.test(s) && s.length <= 30) return '';
  // 明显是在复述指令或自我解释，而不是抄录内容
  if (/^(我无法|抱歉|对不住|作为|我是一个)/.test(s) && s.length <= 60) return '';
  return s.slice(0, 8000);
}

/**
 * 从模型返回的 JSON 里递归捞出 answer / text 字段（兼容模式下的兜底）。
 * 解析失败时退化为正则提取 "answer": "..."，能捞一条是一条。
 */
function extractAnswerFields(blobText) {
  const raw = String(blobText || '');
  const out = [];
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch (_) { parsed = null; }
  if (parsed && typeof parsed === 'object') {
    const walk = (node, depth) => {
      if (depth > 5 || !node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
      Object.keys(node).forEach((k) => {
        const v = node[k];
        if ((k === 'answer' || k === 'text') && typeof v === 'string' && v.trim()) out.push(v.trim());
        else if (k !== 'sheet' && k !== 'confidence' && k !== 'region') walk(v, depth + 1);
      });
    };
    walk(parsed, 0);
  }
  if (!out.length) {
    const re = /"(?:answer|text)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const v = String(m[1] || '').replace(/\\"/g, '"').trim();
      if (v) out.push(v);
    }
  }
  return out.join('\n').slice(0, 8000);
}

/**
 * 把「按区域识别」的结果按题号归位。
 * 同一题的多块区域按 part 顺序拼接；标注了但模型没返回的块会被标出来。
 */
function mergeRegionResults(regionResults, regions, questions) {
  const list = Array.isArray(questions) ? questions : [];
  const qIndex = buildQidIndex(list.map((q) => String(q.id).trim()));
  const byQid = new Map();
  const order = [];
  const unassigned = [];
  // 标注用的是"主号"（如 16，无小问）时，视为覆盖整个题号族（16（1）/16（2））。
  const coveredBases = new Set();

  // ★ 归位的唯一依据是「人工标注」：区域序号 → 标注信息（题号 / 第几块 / 第几页）。
  // 模型返回的 qid 一律不采信 —— 它只负责把字抄出来。
  const regList = (regions || []).filter((r) => r);
  const byRegion = new Map();
  regList.forEach((reg, i) => {
    const key = Number(reg.regionIndex) || (i + 1);
    byRegion.set(key, reg);
    const rp = parseQid(reg.qid);
    if (rp.base && !rp.sub) coveredBases.add(rp.base);
  });

  (regionResults || []).forEach((r) => {
    const key = Number(r.regionIndex);
    const reg = byRegion.get(key);
    // 优先用标注的题号；标注缺失时才退回模型给的题号
    const rawQid = String((reg && reg.qid) || r.qid || '').trim();
    const hit = matchQid(rawQid, qIndex);
    // 匹配到题清单里的规范题号；匹配不上则保留原写法（内容不丢，交给上层提示）
    const qid = hit ? hit.qid : rawQid;
    const part = (reg && Number(reg.part)) || Number(r.part) || 1;
    const partCount = (reg && Number(reg.partCount)) || Number(r.partCount) || 1;
    const page = (reg && Number(reg.page)) || Number(r.page) || 0;

    if (!qid) {
      unassigned.push({
        qid: '（区域 ' + r.regionIndex + ' 无题号）',
        answer: String(r.answer || '').slice(0, 500),
        note: '该区域没有绑定题号',
        confidence: r.confidence
      });
      return;
    }
    if (!byQid.has(qid)) {
      byQid.set(qid, {
        qid, parts: [], confidence: 1, note: '',
        failed: false, qidMode: hit ? hit.mode : 'exact', sourceQids: []
      });
      order.push(qid);
    }
    const bucket = byQid.get(qid);
    if (bucket.sourceQids.indexOf(rawQid) < 0) bucket.sourceQids.push(rawQid);
    bucket.parts.push({
      part: part,
      answer: String(r.answer || ''),
      confidence: r.confidence,
      page: page
    });
    bucket.confidence = Math.min(bucket.confidence, r.confidence);
    if (r.failed) bucket.failed = true;
    if (r.note) bucket.note = bucket.note ? (bucket.note + '；' + r.note).slice(0, 300) : String(r.note).slice(0, 300);
  });

  // 已标注、但模型完全没回这块区域 → 提醒人工核对（按区域序号判定，不用题号）
  regList.forEach((reg, i) => {
    const qid = String(reg.qid || '').trim();
    if (!qid) return;
    const key = Number(reg.regionIndex) || (i + 1);
    if (!byRegion.has(key)) return;
    if (!(regionResults || []).some((r) => Number(r.regionIndex) === key)) {
      unassigned.push({
        qid: qid,
        answer: '',
        note: '已标注该题区域，但模型没有返回内容，请人工核对',
        confidence: 0
      });
    }
  });

  const items = order.map((qid) => {
    const b = byQid.get(qid);
    b.parts.sort((x, y) => (x.part || 1) - (y.part || 1));
    const answer = b.parts.map((p) => p.answer).filter((s) => String(s).trim()).join('\n');
    const pages = Array.from(new Set(b.parts.map((p) => p.page).filter((p) => Number(p) > 0))).sort((a, b2) => a - b2);
    return {
      qid,
      rawQid: b.sourceQids[0] || qid,
      sourceQids: b.sourceQids.length ? b.sourceQids : [qid],
      qidMode: b.qidMode,
      qidNote: QID_MODE_TEXT[b.qidMode] || '',
      answer,
      confidence: b.confidence,
      note: b.note,
      uncertain: !!b.failed,
      failed: !!b.failed,
      pages: pages.length ? pages : [1],
      merged: b.parts.length > 1,
      fragments: b.parts.length,
      headFrom: '',
      regionCount: b.parts.length
    };
  });

  // 题清单里但没有标注区域的题：补一条空结果，按 0 分计并附提示。
  // 若该题所属题号族已被"主号标注"覆盖（16 覆盖 16（1）/16（2）），不再误报未圈定。
  list.forEach((q) => {
    const qid = String(q.id).trim();
    if (byQid.has(qid)) return;
    const pq = parseQid(qid);
    if (pq.base && coveredBases.has(pq.base)) return;
    items.push({
      qid,
      rawQid: qid,
      sourceQids: [qid],
      qidMode: 'exact',
      qidNote: '',
      answer: '',
      confidence: 0,
      note: '未圈定答题区域',
      uncertain: true,
      pages: [1],
      merged: false,
      fragments: 0,
      headFrom: '',
      regionCount: 0
    });
  });

  return { items, unassigned };
}

/**
 * 分析单张答题卡。
 * @param {Object} params { sheet:{id,name,dataUrl,segments,regions}, channel, grading:{questions,...}, logger }
 */
/**
 * 收集图形作答题的判分附图。
 *
 * 学生图：region 模式把该题圈定的**全部**裁图按标注顺序取回（一块都不能少——
 * 只发第一块会让"左边写方程式、右边画装置"这类题的另一半静默不判）；
 * 没有裁图时退回整页图（页模式下一份卡通常 1~2 页，全发，不做截断）。
 * 参考图：老师在题编辑器上传的 `q.refImage`（dataURL，随 snapshot.grading 一起归档）。
 * 一张图都取不到的题不进列表——提示词因此不会附图形题规则，非图形卷逐字不变。
 *
 * @returns {Array<{qid: string, urls: string[], refUrl: string}>}
 */
function collectVisualImages(questions, sheet) {
  const list = Array.isArray(questions) ? questions.filter((q) => q && q.visual) : [];
  if (!list.length) return [];
  const byQid = new Map();
  (Array.isArray(sheet && sheet.regions) ? sheet.regions : []).forEach((r) => {
    const key = String((r && r.qid) || '').trim();
    if (!key || !r.dataUrl) return;
    if (!byQid.has(key)) byQid.set(key, []);
    byQid.get(key).push(r.dataUrl);
  });
  const pageUrls = (Array.isArray(sheet && sheet.pages) ? sheet.pages : []).filter(Boolean);
  return list.map((q) => {
    const urls = byQid.get(String(q.id).trim()) || pageUrls;
    if (!urls.length) return null;
    const refUrl = typeof q.refImage === 'string' && /^data:image\//.test(q.refImage) ? q.refImage : '';
    return { qid: String(q.id), urls, refUrl };
  }).filter(Boolean);
}

async function analyzeSheet(params) {
  const { sheet, channel, grading, logger = () => {}, signal = null } = params;
  const questions = (Array.isArray(grading.questions) ? grading.questions : []).map((q) => {
    ensureRubric(q);
    // 服务端兜底归一化：即使前端传来遗留值（如 essay），判分链路也按合法类型执行
    q.type = normalizeQuestionType(q.type);
    // 图形作答档位同样归一：历史快照里的布尔 true 归到 'figure'，非法值归到 ''
    if (q) q.visual = visualModeOf(q);
    return q;
  });
  const materials = grading.materials && typeof grading.materials === 'object' ? grading.materials : {};
  const rubric = {
    confidenceThreshold: grading.confidenceThreshold ?? 0.75,
    rounding: grading.rounding ?? 0.5
  };
  const globalNotes = String(grading.notes || '');
  // 学科 / 学段语境（1.2.26）：识别、判分、扣分、单次模式都带上。
  // 任一为空则提示词里整行不出现，未填卷子的行为与旧版本一致。
  const subject = String(grading.subject || '');
  const stage = String(grading.stage || '');
  /* 忽略老师红笔批改（1.7.7）：由「答卷导入 → 忽略红笔批改」开关控制，默认关闭 */
  const ignoreRedInk = !!grading.ignoreRedInk;
  /* 图形作答题（理科结构式 / 受力图 / 函数图像 / 系谱图）：识别阶段只登记画没画，
   * 判分阶段必须把学生原图交给模型，否则图在中间一步就被压成乱码文字。 */
  const visualImages = collectVisualImages(questions, sheet);
  // 按题指定接入（1.3.1）：qchState 由服务端按「一批」传入，记下本批已确认连不通的
  // 指定接入，后续答卷不再逐份重复失败请求。单次调用模式下识别与判分已合并为一次
  // 请求，没有独立判分请求可换模型，规则在该模式下不生效。
  const qchDead = (params.qchState && params.qchState.dead) || new Set();
  const qchIndex = channel.channel === 'demo' || channel.passMode === 'single'
    ? null : buildQuestionChannelIndex(grading.questionChannels);
  const startedAt = Date.now();

  // 一份答题卡可能有多页（续页），pages 顺序即页序
  const pages = Array.isArray(sheet.pages) && sheet.pages.length ? sheet.pages.filter(Boolean) : (sheet.dataUrl ? [sheet.dataUrl] : []);

  // 分栏片段：前端已按「栏」裁好并排好序（第1页第1栏 → 第1页第2栏 → … → 第2页第1栏）
  const segments = Array.isArray(sheet.segments) ? sheet.segments.filter((s) => s && s.dataUrl) : [];
  const useSegments = sheet.columnMode === 'segment' && segments.length > 0;

  // 答题区域（人工圈定）：每块区域已绑定题号，模型只负责抄写，归属零推理
  const regions = Array.isArray(sheet.regions) ? sheet.regions.filter((r) => r && r.dataUrl) : [];
  const useRegions = sheet.columnMode === 'region' && regions.length > 0;

  const base = {
    sheetId: sheet.id,
    name: sheet.name,
    pageCount: Number(sheet.pageCount) || pages.length,
    columnCount: useRegions ? regions.length : (useSegments ? segments.length : 1),
    columnMode: useRegions ? 'region' : (useSegments ? 'segment' : 'page'),
    status: 'pending',
    error: null,
    studentId: '',
    studentName: '',
    grade: '',
    className: '',
    quality: null,
    items: [],
    raw: '',
    logs: [],
    elapsedMs: 0
  };

  const pushLog = (msg) => {
    base.logs.push(msg);
    logger(`${sheet.name} · ${msg}`);
  };

  try {
    let parsed = null;
    let rawText = '';
    let segUnassigned = [];

    // 本地 OCR 引擎（实验性）目前只覆盖「答题区域」模式：题目区域由老师圈定、
    // 归属零推理，本地引擎只负责抄字。整页/分栏模式需要版面推理，仍走云端视觉模型。
    if (channel.recognitionEngine === 'local' && channel.channel !== 'demo' && !useRegions) {
      pushLog('已选择本地 OCR 引擎，但当前为' + (useSegments ? '分栏' : '整页') + '识别模式（本地引擎暂只支持答题区域模式），本次仍使用云端视觉模型识别');
      base.recognitionEngine = 'cloud';
    }

    if (useRegions) {
      /* ================= 按答题区域识别模式（人工圈定，零推理归位） ================= */
      const qCount = regions.length;
      const qidCount = new Set(regions.map((r) => String(r.qid || '').trim())).size;
      pushLog(`采用答题区域识别：共圈定 ${qCount} 块区域、覆盖 ${qidCount} 道题，逐块抄录后按标注归位`);

      let regResults = [];
      let identity = null;
      const wantLocal = channel.recognitionEngine === 'local';
      const localOk = wantLocal ? localOcrAvailable() : { available: false, reason: '' };
      if (channel.channel === 'demo') {
        pushLog('演示通道：使用内置离线模拟数据，不发起任何外部请求');
        regResults = demoRegionOcr({ sheetName: sheet.name, questions, regions });
        identity = identityFromSheetMeta(demoOcr({ sheetName: sheet.name, questions, pages: [] }).sheet);
      } else if (wantLocal && localOk.available) {
        pushLog('采用本地 OCR 引擎识别（RapidOCR-json / PP-OCRv4）：逐块抄录，原图不出本机');
        const out = await ocrRegionsLocal({ regions, logger: (m) => pushLog(m), signal });
        regResults = out.results;
        identity = await identityFromLocalOcr(sheet.identityDataUrl || '');
        segUnassigned = segUnassigned.concat(out.unassigned || []);
        if (out.errors.length) {
          pushLog(`注意：${out.errors.length} 块区域本地识别失败，相关内容已按 0 分计并附提示，待人工核对`);
          base.regionErrors = out.errors;
        }
        base.recognitionEngine = 'local';
      } else {
        if (wantLocal && !localOk.available) {
          pushLog(`本地 OCR 引擎不可用（${localOk.reason || '未知原因'}），已回退云端视觉模型识别`);
        }
        // 自建模型兼容模式：逐区域单图、只要纯文本抄录，绕开小模型的多图序号与 JSON 短板
        const useCompat = channel.recogCompat === true;
        const recogChan = recognitionChannel(channel);
        if (useCompat) {
          pushLog('已开启自建模型兼容模式：每块区域单独识别（一次只发 1 张图、只抄纯文本，不要求 JSON）' +
            (channel.concurrency > 1 ? `，并发 ${channel.concurrency}` : ''));
        }
        const out = useCompat
          ? await ocrRegionsPlain({
              regions,
              channel: recogChan,
              globalNotes,
              subject,
              stage,
              ignoreRedInk,
              logger: (m) => pushLog(m),
              concurrency: channel.concurrency,
              identityDataUrl: sheet.identityDataUrl || '',
              signal
            })
          : await ocrRegions({
              regions,
              channel: recogChan,
              questions,
              globalNotes,
              subject,
              stage,
              ignoreRedInk,
              logger: (m) => pushLog(m),
              concurrency: channel.concurrency,
              identityDataUrl: sheet.identityDataUrl || '',
              signal
            });
        regResults = out.results;
        identity = out.identity;
        segUnassigned = segUnassigned.concat(out.unassigned || []);
        if (out.errors.length) {
          pushLog(useCompat
            ? `注意：${out.errors.length} 块区域单图识别失败，相关内容已按 0 分计并附提示，待人工核对`
            : `注意：${out.errors.length} 处区域识别异常（含批次失败或区域序号非法），相关内容已保留待人工核对`);
          base.regionErrors = out.errors;
        }
        base.recognitionEngine = useCompat ? 'cloud-compat' : 'cloud';
      }
      if (identity) {
        base.studentId = identity.studentId;
        base.studentName = identity.studentName;
        base.grade = identity.grade;
        base.className = identity.className;
      }

      const merged = mergeRegionResults(regResults, regions, questions);
      parsed = { sheet: identity || {}, items: merged.items };
      segUnassigned = merged.unassigned;
      rawText = regResults
        .map((r) => '--- 区域 ' + r.regionIndex + '（第 ' + r.qid + ' 题，第 ' + r.part + ' 块）---\n' + (r.raw || '(无返回)'))
        .join('\n\n');
      base.regionResults = regResults.map((r) => ({
        regionIndex: r.regionIndex,
        qid: r.qid,
        part: r.part,
        partCount: r.partCount,
        confidence: r.confidence,
        answerLen: String(r.answer || '').length,
        note: r.note || '',
        failed: !!r.failed,
        error: r.error || ''
      }));
      const filled = regResults.filter((r) => String(r.answer || '').trim()).length;
      const failedCount = regResults.filter((r) => r.failed).length;
      pushLog(`区域识别完成：${qidCount} 道题、${qCount} 块区域，其中 ${filled} 块抄录到内容` +
        (failedCount ? `；⚠ ${failedCount} 块识别失败（已按 0 分计并附提示，未误判为未圈定）` : ''));
    } else if (useSegments) {
      /* ================= 分栏识别模式（确定性合并） ================= */
      pushLog(`采用分栏识别：共 ${segments.length} 栏（${segments.map((s) => (s.page || 1) + '页第' + (s.index || 1) + '栏').join('、')}），逐栏识别后按顺序合并`);

      let segResults = [];
      if (channel.channel === 'demo') {
        pushLog('演示通道：使用内置离线模拟数据，不发起任何外部请求');
        segResults = demoSegmentOcr({ sheetName: sheet.name, questions, segments });
      } else {
        const out = await ocrSegments({
          segments,
          channel: recognitionChannel(channel),
          questions,
          globalNotes,
          subject,
          stage,
          ignoreRedInk,
          logger: (m) => pushLog(m),
          concurrency: channel.concurrency,
          signal
        });
        segResults = out.results;
        if (out.errors.length) {
          pushLog(`注意：${out.errors.length} 栏识别失败（${out.errors.map((e) => e.segment).join('、')}），这些栏的内容未能识别，请人工核对`);
          base.segmentErrors = out.errors;
        }
      }

      const merged = mergeSegmentResults(segResults, questions);
      parsed = { sheet: {}, items: merged.items };
      segUnassigned = merged.unassigned;
      rawText = segResults
        .map((r) => '--- 第' + (r.segment.page || 1) + '页 第' + (r.segment.index || 1) + '栏 ---\n' + (r.raw || '(无返回)'))
        .join('\n\n');
      base.columnResults = segResults.map((r) => ({
        page: r.segment.page || 1,
        index: r.segment.index || 1,
        count: r.segment.count || 0,
        itemCount: (r.items || []).length,
        hasHead: !!(r.head && r.head.has),
        headLen: String((r.head && r.head.text) || '').length,
        error: r.error || ''
      }));
      const totalSegItems = segResults.reduce((s, r) => s + (r.items || []).length, 0);
      pushLog(`分栏识别完成：${totalSegItems} 条作答，合并为 ${merged.items.length} 道题`);
    } else if (channel.channel === 'demo') {
      pushLog('演示通道：使用内置离线模拟数据，不发起任何外部请求');
      const demo = demoOcr({ sheetName: sheet.name, questions, pages });
      parsed = { sheet: demo.sheet, items: demo.items };
      rawText = demo.raw;
    } else {
      const messages =
        channel.passMode === 'single'
          ? buildSinglePassMessages({ questions, pages, globalNotes, materials, subject, stage, ignoreRedInk })
          : buildOcrMessages({ questions, pages, globalNotes, subject, stage, ignoreRedInk });
      pushLog(
        pages.length > 1
          ? `调用大模型：第 1 步 文字识别（共 ${pages.length} 页，跨页题目需合并）`
          : '调用大模型：第 1 步 文字识别'
      );
      // 整页识别：两段模式下这一步是纯文字识别，可用识别专用通道；单次调用模式识别与判分合一，仍用主通道。
      const recogChan = channel.passMode === 'single' ? channel : recognitionChannel(channel);
      const res = await callChat(recogChan, messages, {
        timeoutMs: channel.timeoutMs,
        maxRetries: channel.maxRetries,
        logger: (m) => pushLog(m),
        label: '识别',
        signal
      });
      rawText = res.content;
      parsed = extractJson(res.content);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items)) {
        // L3 逐项抢救：整份非法或解析降级只捞到内层小对象（无 items 数组）时，
        // 从原文里逐个平衡片段解析含题号的单题条目，能捞多少是多少，
        // 捞不到的题会走「模型未返回该题结果」按 0 分计并附提示，而非全卷报废。
        const salvagedItems = salvageResultItems(res.content);
        if (salvagedItems.length) {
          parsed = Object.assign({}, (parsed && typeof parsed === 'object' ? parsed : {}), { items: salvagedItems });
          pushLog(`识别返回 JSON 结构不完整，已启用逐项抢救：捞回 ${salvagedItems.length} 条作答（未捞回的题按 0 分计并附提示）`);
        }
      }
      if (!parsed || typeof parsed !== 'object') {
        const diag = describeJsonFailure(res.content);
        let hint = '';
        if (diag.looksTruncated) {
          hint = '；看起来输出被截断了（花括号 ' + diag.openBraces + ' 开 / ' + diag.closeBraces + ' 闭），请把「最大 Token」调大到 4096 以上';
        } else if (diag.noJsonObject) {
          hint = '；模型没有返回 JSON 对象，而是纯文本/说明文字（花括号 ' + diag.openBraces + ' 开 / ' + diag.closeBraces + ' 闭）。请查看下方「模型原始返回」，并确认模型支持图片输入、已要求只输出 JSON；推理模型可先把「最大 Token」调到 4096 以上再试';
          if (diag.reasoningLike) {
            hint += '；这看起来是模型把思考过程写进了返回内容，建议关闭“思考/推理”模式或换用能稳定输出 JSON 的模型';
          }
        } else if (diag.hasFence) {
          hint = '；返回内容含代码块标记但仍无法提取，请检查代码块内是否是合法 JSON';
        }
        const err = new LlmError('BAD_RESPONSE', '模型返回内容无法解析为 JSON，本卷按 0 分计' + hint);
        err.details = Object.assign({ source: '整页识别' }, diag);
        throw err;
      }
    }

    const sheetMeta = parsed.sheet || {};
    const identity = identityFromSheetMeta(sheetMeta);
    base.studentId = identity.studentId;
    base.studentName = identity.studentName;
    base.grade = identity.grade;
    base.className = identity.className;
    base.quality = sheetMeta.quality || null;
    base.raw = String(rawText).slice(0, 20000);

    const norm = normalizeItems(parsed.items, questions);
    const items = norm.items;
    const unknownQids = norm.unknownQids;
    // 分栏模式下，未归属内容来自「确定性合并」阶段，也要一并保留
    const unassigned = segUnassigned.concat(norm.unassigned || []);
    if (unknownQids.length) {
      pushLog(`提示：模型返回了无法解析的题号（已忽略）：${unknownQids.join('、')}`);
    }
    if (unassigned.length) {
      base.unassigned = unassigned;
      pushLog(`提示：有 ${unassigned.length} 段作答没能归到任何题目，已保留待人工核对：${unassigned.map((u) => u.qid).join('、')}`);
    }
    base.items = items;

    /* ---------- 第 2 步：主观题按评分细则判分 ---------- */
    const aiQuestions = questions.filter((q) => q.type === 'ai');
    if (aiQuestions.length) {
      if (channel.channel === 'demo') {
        pushLog('演示通道：模拟主观题按细则判分');
        const aiResults = demoAiGrade({ sheetName: sheet.name, questions: aiQuestions, items });
        for (const r of aiResults) {
          const it = findItemByQid(items, r.qid);
          if (it) {
            it.aiScore = r.score;
            it.aiReason = r.reason;
            it.uncertain = !!r.uncertain;
            it.aiBreakdown = r.breakdown || null;
          }
        }
      } else if (channel.passMode === 'single') {
        const aiResults = Array.isArray(parsed.ai) ? parsed.ai : [];
        for (const r of aiResults) {
          const it = findItemByQid(items, r.qid);
          if (it && r.score !== undefined) {
            it.aiScore = r.score; // 原样交给 grader：「3.5分」这类文本在这里 Number() 会变成 NaN
            it.aiReason = r.reason ? String(r.reason) : '';
            it.uncertain = !!r.uncertain;
            it.aiCertainty = Number.isFinite(Number(r.certainty)) ? Number(r.certainty) : null;
          }
        }
        logUnmatchedQids(aiResults, items, '主观题判分', pushLog);
        pushLog('主观题分数来自单次调用返回');
        if (parseQuestionChannelRules(grading.questionChannels).length) {
          pushLog('提示：「调用模式」为单次调用时，识别与判分合并为一次请求，按题指定接入不生效，本卷仍由主模型判分');
        }
      } else {
        pushLog('调用大模型：第 2 步 主观题按评分细则判分');
        const aiTargets = aiQuestions
          .map((q) => {
            const it = findItemByQid(items, q.id);
            return it ? { question: q, answer: it.answer, confidence: it.confidence } : null;
          })
          .filter(Boolean);
        if (aiTargets.length) {
          const groups = groupByQuestionChannel(channel, qchIndex, aiTargets, qchDead);
          if (groups.length > 1) {
            pushLog('按题指定接入生效：' + groups.map((g) => (g.rule
              ? questionGroupLabel(g)
              : `其余 ${g.items.length} 题 → 主通道`)).join('；'));
          }
          for (const group of groups) {
            if (signal && signal.aborted) break;
            const items2 = group.items;
            const { res: res2, err } = await askGradingGroup({
              mainChannel: channel,
              group,
              messages: () => buildAiGradingMessages({ items: items2, globalNotes, materials, subject, stage, images: visualImages }),
              pushLog,
              label: group.rule ? ('判分·第' + group.rules.map((r) => r.qid).join('、') + '题') : '判分',
              signal,
              deadRules: qchDead
            });
            if (err) {
              pushLog(`主观题判分失败（${err.code || 'ERROR'}：${err.message}），相关题按 0 分计并附提示`);
              continue;
            }
            const parsed2 = extractJson(res2.content);
            // 兜底：模型只回单个 {qid,score,...} 对象（未包 results 数组）时也采纳
            let list = parsed2 && Array.isArray(parsed2.results) ? parsed2.results
              : (parsed2 && parsed2.qid !== undefined ? [parsed2] : []);
            if (!(parsed2 && Array.isArray(parsed2.results))) {
              // L3 逐项抢救解析：整份 JSON 非法（裸引号/截断等）时，extractJson 往往
              // 只捞到第一个内层小对象（单对象兜底会把它当成唯一结果，其余题全部丢失）。
              // 只要没拿到完整 results 数组就尝试抢救：逐个括号平衡的片段单独解析，
              // 捞回条数更多时采用——从「一处坏、全卷 0 分」降级为「一处坏、只坏那一题」。
              const salvaged = salvageResultItems(res2.content);
              if (salvaged.length > list.length) {
                list = salvaged;
                pushLog(`主观题判分 JSON 无法整体解析，已启用逐项抢救：捞回 ${salvaged.length} 条结果（未能捞回的题按 0 分计并附提示）`);
              }
            }
            if (!list.length) {
              // 带上解析结果摘要，便于区分「模型真没给分」与「JSON 解析降级只捞到内层对象」
              const diag = describeJsonFailure(res2.content);
              const parsedKeys = parsed2 && typeof parsed2 === 'object' ? Object.keys(parsed2).join('、') : '（无）';
              pushLog(`主观题判分返回为空，相关题按 0 分计并附提示（解析出的顶层字段：${parsedKeys}；原文预览：${String(diag.preview || '').slice(0, 200)}）`);
            }
            for (const r of list) {
              // 抢救解析捞回的条目可能用 id / question 作题号字段，与 normalizeItems 一致兼容
              const rqid = r.qid !== undefined ? r.qid : (r.id !== undefined ? r.id : r.question);
              const it = findItemByQid(items, rqid);
              if (it && r.score !== undefined) {
                it.aiScore = r.score; // 同上：保留原文，由 grader 统一解析并标注不可解析
                it.aiReason = r.reason ? String(r.reason) : '';
                it.uncertain = !!r.uncertain;
                it.aiCertainty = Number.isFinite(Number(r.certainty)) ? Number(r.certainty) : null;
                it.aiBreakdown = normalizeBreakdown(r.breakdown);
              }
            }
            logUnmatchedQids(list, items, '主观题判分', pushLog);
            base.raw += '\n\n--- 主观题判分原文' + (group.rule ? '（' + groupQids(group) + ' · ' + group.rule.name + '）' : '') + ' ---\n' + String(res2.content).slice(0, 8000);
          }
        }
      }
    }

    /* ---------- 第 3 步：规则打分（先算基础分） ---------- */
    let graded = gradeSheet(questions, items, rubric);

    /* ---------- 第 4 步：客观题柔性扣分（仅细则中写有扣分要求的题） ---------- */
    const dedQuestions = questions.filter(
      (q) => q.type !== 'ai' && q.type !== 'manual' && mentionsDeduction(q.rubric)
    );
    if (dedQuestions.length) {
      const targets = dedQuestions
        .map((q) => {
          const it = findItemByQid(items, q.id);
          const r = graded.results.find((x) => x.qid === String(q.id).trim());
          if (!it || !r) return null;
          return { question: q, answer: it.answer, confidence: it.confidence, baseScore: r.score };
        })
        .filter(Boolean);
      if (targets.length) {
        try {
          if (channel.channel === 'demo') {
            pushLog('演示通道：模拟客观题扣分判定');
            const demoRes = demoDeduction({ sheetName: sheet.name, items: targets });
            for (const d of demoRes) {
              const it = findItemByQid(items, d.qid);
              if (it) {
                it.aiDeduction = Number(d.deduction) || 0;
                it.aiDeductionReason = d.reason || '';
              }
            }
          } else {
            pushLog('调用大模型：第 3 步 依据扣分条件判定扣分');
            const dedGroups = groupByQuestionChannel(channel, qchIndex, targets, qchDead);
            if (dedGroups.length > 1) {
              pushLog('扣分判定按题指定接入生效：' + dedGroups.map((g) => (g.rule
                ? questionGroupLabel(g)
                : `其余 ${g.items.length} 题 → 主通道`)).join('；'));
            }
            for (const group of dedGroups) {
              if (signal && signal.aborted) break;
              const items3 = group.items;
              const { res: res3, err } = await askGradingGroup({
                mainChannel: channel,
                group,
                messages: () => buildDeductionMessages({ items: items3, globalNotes, materials, subject, stage }),
                pushLog,
                label: group.rule ? ('扣分·' + groupQids(group)) : '扣分',
                signal,
                deadRules: qchDead
              });
              if (err) {
                pushLog(`扣分判定失败（${err.code || 'ERROR'}：${err.message}），相关题目按基础分计`);
                continue;
              }
              const parsed3 = extractJson(res3.content);
              // 兜底：模型只回单个 {qid,deduction,...} 对象（未包 results 数组）时也采纳
              let list3 = parsed3 && Array.isArray(parsed3.results) ? parsed3.results
                : (parsed3 && parsed3.qid !== undefined ? [parsed3] : []);
              if (!(parsed3 && Array.isArray(parsed3.results))) {
                // L3 逐项抢救解析（同判分环节）：坏一题不拖垮全部扣分判定
                const salvaged3 = salvageResultItems(res3.content);
                if (salvaged3.length > list3.length) {
                  list3 = salvaged3;
                  pushLog(`扣分判定 JSON 无法整体解析，已启用逐项抢救：捞回 ${salvaged3.length} 条结果`);
                }
              }
              for (const r of list3) {
                const it = findItemByQid(items, r.qid);
                if (it && r.deduction !== undefined) {
                  it.aiDeduction = Math.max(0, Number(r.deduction) || 0);
                  it.aiDeductionReason = r.reason ? String(r.reason) : '';
                  if (r.uncertain) it.uncertain = true;
                }
              }
              logUnmatchedQids(list3, items, '扣分判定', pushLog);
              base.raw += '\n\n--- 扣分判定原文' + (group.rule ? '（' + groupQids(group) + ' · ' + group.rule.name + '）' : '') + ' ---\n' + String(res3.content).slice(0, 6000);
            }
          }
        } catch (e) {
          pushLog(`扣分判定失败（${e.code || 'ERROR'}：${e.message}），相关题目按基础分计`);
        }
        // 合并扣分后重新计算总分
        graded = gradeSheet(questions, items, rubric);
      }
    }

  base.status = 'done';
  base.results = graded.results;
  base.total = graded.total;
  base.fullScore = graded.fullScore;
  base.counts = graded.counts;
  base.wrong = graded.wrong.map((r) => r.qid);
  base.review = []; // 复核机制已移除，恒为空
  base.elapsedMs = Date.now() - startedAt;
  pushLog(
    `完成：得分 ${graded.total}/${graded.fullScore}，错题 ${graded.counts.wrong} 题`
  );
  return base;
} catch (err) {
  const code = err instanceof LlmError ? err.code : (err.code || 'INTERNAL');
  const message = err && err.message ? err.message : String(err);
  base.status = 'error';
  base.error = { code, message, details: err && err.details ? err.details : null };
  base.elapsedMs = Date.now() - startedAt;
  // 复核机制已移除（用户要求）：识别失败时全卷按 0 分计，逐题附醒目提示，不再拦截
  const fallback = gradeSheet(
    questions,
    questions.map((q) => ({
      qid: q.id,
      answer: '',
      confidence: 0,
      note: `识别失败：${message}，全卷按 0 分计，请核对后重跑或手工改分`,
      uncertain: true
    })),
    { ...rubric, confidenceThreshold: 2 }
  );
  base.results = fallback.results.map((r) => ({
    ...r,
    infoNotes: [`接口异常：${message}，本卷按 0 分计`].concat(r.infoNotes || []),
    needsAttention: true
  }));
  base.total = 0;
  base.fullScore = fallback.fullScore;
  base.counts = {
    total: fallback.results.length,
    correct: 0,
    wrong: fallback.results.length,
    review: 0
  };
  base.wrong = fallback.results.map((r) => r.qid);
  base.review = [];
  pushLog(`失败：${code} - ${message}（全卷按 0 分计，已附提示）`);
  return base;
}
}

module.exports = {
  analyzeSheet,
  collectVisualImages,
  recognitionChannel,
  parseQuestionChannelRules,
  buildQuestionChannelIndex,
  matchQuestionChannel,
  questionChannel,
  groupByQuestionChannel,
  questionGroupLabel,
  groupQids,
  QUESTION_CHANNEL_FIELDS,
  QUESTION_RULE_LIMIT,
  QUESTION_ACCESS_GROUP_LIMIT,
  normalizeQuestionType,
  findItemByQid,
  logUnmatchedQids,
  parseRegionNo,
  normalizeItems,
  normalizeBreakdown,
  mergeDuplicateItems,
  mergeAnswers,
  splitSubparts,
  mergeSegmentResults,
  ocrSegments,
  ocrRegions,
  ocrRegionsLocal,
  ocrRegionsPlain,
  normalizePlainTranscript,
  extractAnswerFields,
  identityFromText,
  mergeRegionResults
};
