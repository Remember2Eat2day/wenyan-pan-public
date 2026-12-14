// 名册仅在本机解析。选择文件、查看匹配建议都不会写入任务。
// 2.3.0：名册升级为「本机名册库」（下拉切换 / 上传即入库留痕 / 改名 / 删除），
// 核对表增加「疑似建议」——学号形近位、姓名编辑距离/形近字、同名用班级缩歧义。
// 红线：疑似永不静默改名；apply() 的签名与语义与旧版完全一致（roster, groups, choices[]）。
(() => {
  'use strict';
  const trim = x => String(x ?? '').trim();
  function normalize(rows) {
    const [header = [], ...body] = rows.filter(row => row.some(x => trim(x)));
    const columns = header.map(x => trim(x).toLowerCase().replace(/[\s_]/g,''));
    const id = columns.findIndex(x => ['学号','考号','准考证号','studentid','id'].includes(x));
    const name = columns.findIndex(x => ['姓名','学生姓名','studentname','name'].includes(x));
    const cls = columns.findIndex(x => ['班级','班级名称','class','classname'].includes(x));
    if (id < 0 || name < 0) throw Error('首行需要“学号”和“姓名”两列，班级可选。');
    if (!body.length) throw Error('名册没有学生记录。');
    const seen = new Set();
    return body.map((row,i) => {
      const studentId = trim(row[id]), studentName = trim(row[name]);
      if (!studentId || !studentName) throw Error('第 '+(i+1)+' 条记录缺少学号或姓名。');
      if (seen.has(studentId)) throw Error('名册学号重复，请修正后导入：'+studentId);
      seen.add(studentId);
      return {studentId, studentName, className:trim(row[cls])};
    });
  }

  function parseCsv(text) {
    const src = text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
    const sep = src.split('\n',1)[0].includes('\t') ? '\t' : ',';
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i=0; i<src.length; i++) {
      const c = src[i];
      if (quoted && c==='"' && src[i+1]==='"') { field+='"'; i++; }
      else if (c==='"' && (quoted || !field)) quoted = !quoted;
      else if (!quoted && (c===sep || c==='\n')) {
        row.push(field);
        field = '';
        if (c==='\n') { rows.push(row); row=[]; }
      } else field += c;
    }
    if (quoted) throw Error('CSV 引号未闭合。');
    rows.push([...row,field]);
    return normalize(rows);
  }

  async function xlsx(bytes) {
    const all = (node,key) => node ? Array.from(node.getElementsByTagNameNS('*',key)) : [];
    async function xml(path) {
      const data = await window.DocExtract.zipReadByName(bytes,'xl/'+path);
      if (!data) return null;
      const text = new TextDecoder().decode(data);
      if (data.length > 16*1024*1024 || /<!DOCTYPE/i.test(text)) throw Error('请简化工作表或另存为 CSV。');
      const doc = new DOMParser().parseFromString(text,'application/xml');
      if (all(doc,'parsererror').length) throw Error('工作簿 XML 无法解析。');
      return doc;
    }
    const first = all(await xml('workbook.xml'),'sheet')[0];
    const rel = all(await xml('_rels/workbook.xml.rels'),'Relationship')
      .find(r => r.getAttribute('Id')===first?.getAttribute('r:id'));
    const path = rel?.getAttribute('Target')?.replace(/^\/?xl\//,'') || 'worksheets/sheet1.xml';
    const sheet = await xml(path);
    if (!sheet) throw Error('无法读取第一张工作表，请另存为 CSV。');
    const rich = item => all(item,'t').filter(t => t.parentNode.localName!=='rPh').map(t => t.textContent).join('');
    const shared = all(await xml('sharedStrings.xml'),'si').map(rich);
    const styles = await xml('styles.xml');
    const formats = new Map(all(styles,'numFmt').map(fmt => [fmt.getAttribute('numFmtId'),fmt.getAttribute('formatCode')]));
    const masks = all(all(styles,'cellXfs')[0],'xf').map(x => formats.get(x.getAttribute('numFmtId')));
    const rows = all(sheet,'row').map(row => {
      const values = [];
      for (const c of all(row,'c')) {
        const col = c.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0];
        const index = col ? Array.from(col).reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1 : values.length;
        const type = c.getAttribute('t');
        const raw = all(c,'v')[0]?.textContent || '';
        const mask = masks[c.getAttribute('s')];
        if (type==='s') values[index] = shared[Number(raw)];
        else if (type==='inlineStr') values[index] = rich(c);
        else if (/^[\d.]+$/.test(raw) && /0\s*[";]?\s*0/.test(mask||'')) {
          const digits = (mask.match(/0/g) || []).length, numeric = Number(raw);
          values[index] = Number.isFinite(numeric) ? String(Math.round(numeric)).padStart(digits,'0') : raw;
        } else values[index] = raw;
      }
      return values;
    });
    return normalize(rows);
  }

  async function read(file) {
    if (!file || file.size > 10*1024*1024) throw Error('名册超过 10 MB，请仅保留学生信息列。');
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (file.name.toLowerCase().endsWith('.xlsx') || (bytes[0]===0x50 && bytes[1]===0x4b)) return xlsx(bytes);
    const head = bytes.subarray(0,4);
    if (head[0]===0x50 && head[1]===0x4b) return xlsx(bytes);
    if (head[0]===0xd0 && head[1]===0xcf) throw Error('不支持旧版 .xls，请另存为 .xlsx 或 CSV。');
    try { return parseCsv(new TextDecoder('utf-8',{fatal:true}).decode(buffer)); }
    catch (e) { return parseCsv(new TextDecoder('gb18030').decode(buffer)); }
  }

  /* ---------------- 模糊匹配（2.3.0，纯函数，宁漏报不误报） ----------------
   * 姓名：归一化后全等=3；2 字名只认「形近字单字差」（一字之差很可能是两个人）；
   *       3 字名认编辑距离 1；4 字以上认距离≤2 且同位命中≥2/3。
   * 学号：等长、仅 1 位不同、且该位是手写/OCR 形近数字对。
   * 同名多候选：用识别班级收窄到唯一；收窄不了就整行标「需核对」，不给建议。
   */
  const toHalf = s => String(s || '').replace(/[\uFF01-\uFF5E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, '');
  const NAME_VARIANTS = { '峯': '峰', '〇': '零', '尓': '尔' };
  function normName(s) {
    return toHalf(s).replace(/[\s·・．.、\-–—]/g, '').split('').map(c => NAME_VARIANTS[c] || c).join('');
  }
  const CONFUSE = new Set();
  ['曰日','己已','已巳','己巳','未末','分份','玉王','士土','干于','甲由','申电','木术','太犬','人八','白自','月用','刀力','又叉','天夫','史吏','口回','尔尓']
    .forEach(p => { CONFUSE.add(p[0] + p[1]); CONFUSE.add(p[1] + p[0]); });
  const CONFUSE_DIGITS = new Set();
  [['0','8'],['0','6'],['3','5'],['5','6'],['5','8'],['6','8'],['1','7'],['2','7'],['3','9'],['7','9']]
    .forEach(([a,b]) => { CONFUSE_DIGITS.add(a + b); CONFUSE_DIGITS.add(b + a); });

  function editDistance(a, b, cap) {
    cap = cap || 2;
    if (Math.abs(a.length - b.length) > cap) return cap + 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let min = i;
      for (let j = 1; j <= b.length; j++) {
        const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        cur.push(v);
        if (v < min) min = v;
      }
      if (min > cap) return cap + 1;
      prev = cur;
    }
    return prev[b.length];
  }

  function isConfuseDiff(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0, x = '', y = '';
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { diff++; x = a[i]; y = b[i]; if (diff > 1) return false; }
    return diff === 1 && CONFUSE.has(x + y);
  }

  /** 姓名匹配分：3 确定 / 2 高置信 / 0 不建议。入参为原始姓名，内部归一。 */
  function nameScore(rec, p) {
    const a = normName(rec), b = normName(p);
    if (!a || !b) return 0;
    if (a === b) return 3;
    const d = editDistance(a, b, 2);
    if (d > 2) return 0;
    const len = Math.max(a.length, b.length);
    if (len <= 2) return isConfuseDiff(a, b) ? 2 : 0;
    if (len === 3) return d === 1 ? 2 : 0;
    return d <= 2 && (len - d) / len >= 2 / 3 ? 2 : 0;
  }

  /** 学号形近位救回：等长、仅 1 位、形近数字对。 */
  function idRescue(recId, pId) {
    recId = trim(recId); pId = trim(pId);
    if (!recId || !pId || recId.length !== pId.length || recId.length < 4) return false;
    let diff = 0, x = '', y = '';
    for (let i = 0; i < recId.length; i++) if (recId[i] !== pId[i]) { diff++; x = recId[i]; y = pId[i]; if (diff > 1) return false; }
    return diff === 1 && CONFUSE_DIGITS.has(x + y);
  }

  /** 给一份卡找疑似候选：唯一高置信才给建议；多候选先按班级缩歧义，缩不掉返回 {ambiguous:n}。 */
  function suggestFor(card, roster) {
    const recId = trim(card.studentId), recCls = normName(card.className);
    const cands = [];
    for (const p of roster) {
      if (recId && p.studentId === recId) continue;
      if (recId && idRescue(recId, p.studentId)) cands.push({ p, kind: '学号', score: 2 });
      const ns = nameScore(card.studentName, p.studentName);
      if (ns) cands.push({ p, kind: '姓名', score: ns });
    }
    if (!cands.length) return null;
    const top = Math.max(...cands.map(c => c.score));
    let uniq = [];
    const seen = new Set();
    for (const c of cands) if (c.score === top && !seen.has(c.p.studentId)) { seen.add(c.p.studentId); uniq.push(c); }
    if (uniq.length > 1 && recCls) {
      const same = uniq.filter(c => normName(c.p.className) && normName(c.p.className) === recCls);
      if (same.length === 1) uniq = same;
    }
    if (uniq.length > 1) return { ambiguous: uniq.length };
    const c = uniq[0];
    return { studentId: c.p.studentId, studentName: c.p.studentName, kind: c.kind };
  }

  function identity(group) {
    const p = group?.files[0]?.rosterIdentity;
    return p ? {studentId:trim(p.studentId),studentName:trim(p.studentName),className:trim(p.className)} : {};
  }
  function current(g) {
    const p = identity(g), res = groupResult(g) || {}, omr = groupOmrResult(g) || {};
    return {
      studentId:trim(p.studentId ?? res.studentId) || trim(omr.studentId),
      studentName:trim(p.studentName || res.studentName || omr.studentName),
      className:trim(p.className || res.className || res.class || omr.className)
    };
  }
  function preview(roster, groups, autoAdopt) {
    const byId = new Map(roster.map(p=>[p.studentId,p]));
    const cards = groups.map(current), counts = new Map();
    for (const c of cards) counts.set(c.studentId,(counts.get(c.studentId)||0)+1);
    let suspect = 0, ambiguous = 0;
    // 一行占一个学号：精确匹配与自动采纳的疑似都先登记，后来的行不再重复预填
    // （两行都预填同一学号会在「确认保存」时才报重复，白填一遍）。
    const claimed = new Set();
    const claim = (id) => { if (!id || claimed.has(id)) return false; claimed.add(id); return true; };
    const rows = cards.map((c,i) => {
      const p = byId.get(c.studentId);
      const conflict = p && ((c.studentName && c.studentName!==p.studentName) ||
        (c.className && p.className && c.className!==p.className));
      let status = !c.studentId ? '缺少学号' : counts.get(c.studentId)>1 ? '答卷学号重复'
        : !p ? '未匹配' : conflict ? '姓名或班级不符'
        : identity(groups[i]).studentId ? '已关联' : '学号匹配';
      let suggested = status==='学号匹配' ? c.studentId : '';
      if (suggested || status==='已关联') claim(suggested || c.studentId);
      let suggest = null;
      // 2.3.0：仅当学号没有精确命中（未匹配/缺少学号）才试模糊——学号始终是第一主键。
      if (!p && (status==='未匹配' || status==='缺少学号')) {
        const s = suggestFor(c, roster);
        if (s && s.ambiguous) { status = '需核对·候选 ' + s.ambiguous + ' 人'; ambiguous++; }
        else if (s) {
          suggest = s; suspect++;
          status = s.kind === '学号' ? '疑似·学号形近' : '疑似·姓名命中';
          if (autoAdopt && claim(s.studentId)) suggested = s.studentId;
        }
      }
      return {card:c, status, suggested, suggest};
    });
    return {rows, byId, absent:roster.filter(p=>!counts.has(p.studentId)), suspect, ambiguous};
  }
  function absent() {
    return state.roster?.length ? preview(state.roster,buildAllGroups()).absent : [];
  }
  function apply(roster,groups,choices) {
    const byId = new Map(roster.map(p=>[p.studentId,p]));
    const taken = new Set();
    // 先验证全部选择；允许暂存未解决的重复答卷，但不得把新关联写到已占用的学号。
    groups.forEach((g,i) => { if (!choices[i]) taken.add(current(g).studentId); });
    const changes = groups.map((g,i) => {
      const id = choices[i];
      if (!id) return null;
      const p = byId.get(id);
      if (!p) throw Error('名册中找不到学号 '+id);
      if (taken.has(id)) throw Error('关联学号重复，请核对答卷：'+id);
      taken.add(id);
      return {studentId:id, studentName:trim(p.studentName), className:trim(p.className) || current(g).className};
    });
    changes.forEach((p,i) => {
      if (!p) return;
      const g = groups[i];
      recordRevision(g,'名册关联');
      g.files[0].rosterIdentity = p;
      for (const file of g.files) {
        if (file.result) Object.assign(file.result,p);
        if (file.omrResult) Object.assign(file.omrResult,p);
      }
    });
    state.roster = roster;
  }

  const describe = p => [p.studentId,p.studentName,p.className].filter(Boolean).join(' · ');
  function open() {
    const {dialog,button} = window.WYDesk;
    const d = dialog('学生名册与答卷核对');
    const bar = el('div','wy-roster-bar');
    const sel = el('select');
    sel.setAttribute('aria-label','当前名册');
    const file = el('input');
    file.type='file';
    file.accept='.csv,.xlsx';
    file.setAttribute('aria-label','选择学生名册');
    file.hidden=true;
    const btnUpload = button('＋ 上传新名册', () => file.click());
    const btnRename = button('改名', () => {
      const e = rosterActiveEntry();
      if (!e) { error.textContent = '还没有可改名的名册。'; return; }
      const inp = el('input');
      inp.value = e.name; inp.maxLength = 40;
      info.textContent = '';
      info.append(el('label','','名册名 '), inp, button('保存名称', () => { rosterRenameEntry(e.id, inp.value); drawAll(); }));
    });
    let delArmed = 0;
    const btnDel = button('删除', () => {
      const e = rosterActiveEntry();
      if (!e) { error.textContent = '还没有可删除的名册。'; return; }
      if (Date.now() - delArmed > 4000) { delArmed = Date.now(); btnDel.textContent = '再点一次确认删除'; return; }
      delArmed = 0; btnDel.textContent = '删除';
      const nm = e.name;
      rosterRemoveEntry(e.id);
      error.textContent = '';
      drawAll();
      toast('已删除名册「' + nm + '」；已写入的学号关联保持不变', 'ok', 6000);
    });
    bar.append(el('label','','当前名册'), sel, btnUpload, btnRename, btnDel);
    const info = el('p','wy-roster-info');
    const error = el('p');
    error.setAttribute('role','alert');
    const body = el('div');
    d.append(el('p','','首行填写学号、姓名和班级（可选）。支持 CSV 和 XLSX 第一张工作表。请将学号列设为文本，保留前导零。'),
      bar,file,info,error,body);

    function drawAll() {
      sel.innerHTML = '';
      sel.append(new Option('（无）',''));
      for (const e of (state.rosterLib || [])) sel.append(new Option(e.name + ' · ' + e.count + ' 人', e.id));
      sel.value = state.rosterActiveId || '';
      const e = rosterActiveEntry();
      if (e) {
        const when = e.createdAt ? new Date(e.createdAt).toLocaleString('zh-CN', { hour12: false }).slice(0, 16) : '—';
        info.textContent = e.name + ' · ' + e.count + ' 人 · 导入于 ' + when
          + (e.fileName ? ' · 来源：' + e.fileName : '')
          + '　　名册存本机、跨考试共用；「确认保存」只把学号关联写入当前任务。';
      } else {
        info.textContent = '还没有名册：点「＋ 上传新名册」导入。上传即入库留痕，不需要先点确认。';
      }
      drawTable();
      syncRosterBadges();
    }
    function drawTable() {
      body.replaceChildren();
      const entry = rosterActiveEntry();
      if (!entry || !entry.students.length) {
        body.append(el('p','','上传名册后，这里显示每份答卷的核对结果。'));
        return;
      }
      const roster = entry.students;
      const groups = buildAllGroups();
      const auto = !!state.rosterAutoAdopt;
      const {rows, byId, absent:missing, suspect, ambiguous} = preview(roster,groups,auto);
      const sum = el('p','wy-roster-sum');
      sum.textContent = '名册 ' + roster.length + ' 人 · 答卷 ' + groups.length + ' 份 · 已预填 '
        + rows.filter(r=>r.suggested).length + ' 份 · 疑似 ' + suspect + ' 份 · 需核对 ' + ambiguous
        + ' 份 · 未收卷 ' + missing.length + ' 人';
      const chk = el('input');
      chk.type='checkbox';
      chk.checked=auto;
      chk.onchange=()=>{ state.rosterAutoAdopt=chk.checked; saveSettings(); drawTable(); };
      const switchRow = el('label','mini-check');
      switchRow.append(chk, '自动采纳高置信疑似（默认关；开启后疑似行直接预填，仍可逐行清空撤销）');
      const options = el('datalist');
      options.id='wy-roster-'+Date.now();
      for (const p of roster) options.append(new Option(describe(p),p.studentId));
      const details = el('details');
      details.append(el('summary','','未收卷 '+missing.length+' 人（名册有、答卷无）'),el('p','',missing.map(describe).join('；')));
      const table = el('table'), head = el('tr'), wrap = el('div');
      wrap.style.cssText='max-height:43vh;overflow:auto';
      wrap.append(table);
      for (const label of ['答卷','现有身份','核对结果','关联学号','名册姓名 / 班级']) head.append(el('th','',label));
      table.append(head);
      const inputs = rows.map((row,i) => {
        const tr = el('tr'), input = el('input'), cell = el('td'), infoCell = el('td');
        input.setAttribute('list',options.id);
        input.setAttribute('aria-label',groups[i].name+' 关联学号');
        input.style.width='9em';
        input.placeholder='留空不改';
        input.value=row.suggested;
        input.oninput=()=>{
          const id=trim(input.value) || row.card.studentId, p=byId.get(id);
          infoCell.textContent=p ? [p.studentName,p.className].filter(Boolean).join(' / ') : id ? '无此学号' : '—';
        };
        input.oninput();
        const statusCell = el('td','',row.status);
        if (row.suggest) statusCell.className = 'wy-suspect';
        if (row.status.indexOf('需核对') === 0) statusCell.className = 'wy-danger-text';
        if (row.suggest && !auto) input.classList.add('wy-suspect-input');
        cell.append(input);
        if (row.suggest && !auto) {
          // 未开自动采纳：疑似行不预填，给「采纳」按钮，点一下才写入输入框（确认保存前不落库）
          cell.append(el('br'), button('采纳 ' + row.suggest.studentId + ' · ' + row.suggest.studentName, (b) => {
            input.value = row.suggest.studentId;
            input.oninput();
            input.classList.remove('wy-suspect-input');
            b.remove();
          }));
        }
        tr.append(el('td','',groups[i].name),el('td','',describe(row.card)||'—'),statusCell,cell,infoCell);
        table.append(tr);
        return input;
      });
      const save = button('确认保存名册与关联',()=>{
        try {
          const latest=buildAllGroups();
          if (groups.length!==latest.length || groups.some((g,i)=>g.id!==latest[i].id ||
              JSON.stringify(current(latest[i]))!==JSON.stringify(rows[i].card))) throw Error('答卷已变化，请重新打开核对。');
          apply(roster,latest,inputs.map(input=>trim(input.value)));
        } catch(e) { error.textContent=e.message; return; }
        saveSettings();
        d.close();
        renderScores();
        renderStats();
        toast('已保存名册 '+roster.length+' 人');
      });
      body.append(sum, switchRow,
        el('p','','输入学号可手动关联，留空保留现有身份。名册库切换不会自动改写已确认的关联。'),
        options,details,wrap,save);
    }
    sel.onchange = () => { rosterSetActive(sel.value); error.textContent=''; drawAll(); };
    file.onchange = async () => {
      const chosen=file.files[0];
      if (!chosen) return;
      file.disabled=true;
      error.textContent='正在读取…';
      try {
        const students = await read(chosen);
        const entry = rosterAddEntry(students, chosen.name);
        if (!entry) { error.textContent='名册库已达本机上限，请先删除旧名册。'; return; }
        error.textContent='';
        drawAll();
        toast('名册已入库：' + entry.name + '（' + entry.count + ' 人）', 'ok');
      }
      catch(e) { error.textContent=e.message; }
      finally { file.disabled=false; file.value=''; }
    };
    drawAll();
  }
  window.WYRoster = {open, absent, identity, parseCsv, read, preview, apply, current,
    normName, nameScore, idRescue, suggestFor, editDistance};
})();
