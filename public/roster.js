// 名册仅在本机解析。选择文件、查看匹配建议都不会写入任务。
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
        if (type==='s') values[index] = shared[raw];
        else if (type==='inlineStr') values[index] = rich(c);
        else if ((!type || type==='n') && /^\d+(\.0+)?$/.test(raw)) {
          const digits = raw.split('.')[0];
          values[index] = /^0+$/.test(mask) ? digits.padStart(mask.length,'0') : digits;
        } else values[index] = raw;
      }
      return values;
    });
    return normalize(rows);
  }

  async function read(file) {
    if (file.size > 10*1024*1024) throw Error('名册超过 10 MB，请仅保留学生信息列。');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.xlsx$/i.test(file.name)) return xlsx(bytes);
    if (!/\.csv$/i.test(file.name)) throw Error('请选择 CSV 或 XLSX。');
    let text;
    try { text = new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { text = new TextDecoder('gb18030').decode(bytes); }
    return parseCsv(text);
  }

  function identity(g) {
    const p = g.files[0]?.rosterIdentity;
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
  function preview(roster, groups) {
    const byId = new Map(roster.map(p=>[p.studentId,p]));
    const cards = groups.map(current), counts = new Map();
    for (const c of cards) counts.set(c.studentId,(counts.get(c.studentId)||0)+1);
    const rows = cards.map((c,i) => {
      const p = byId.get(c.studentId);
      const conflict = p && ((c.studentName && c.studentName!==p.studentName) ||
        (c.className && p.className && c.className!==p.className));
      const status = !c.studentId ? '缺少学号' : counts.get(c.studentId)>1 ? '答卷学号重复'
        : !p ? '未匹配' : conflict ? '姓名或班级不符'
        : identity(groups[i]).studentId ? '已关联' : '学号匹配';
      return {card:c, status, suggested:status==='学号匹配' ? c.studentId : ''};
    });
    return {rows, byId, absent:roster.filter(p=>!counts.has(p.studentId))};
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
    const file = el('input'), body = el('div'), error = el('p');
    file.type='file';
    file.accept='.csv,.xlsx';
    file.setAttribute('aria-label','选择学生名册');
    error.setAttribute('role','alert');
    d.append(el('p','','首行填写学号、姓名和班级（可选）。支持 CSV 和 XLSX 第一张工作表。请将学号列设为文本，保留前导零。'),
      file,error,body);
    function draw(roster) {
      body.replaceChildren();
      if (!roster.length) return;
      const groups = buildAllGroups();
      const {rows, byId, absent:missing} = preview(roster,groups);
      const options = el('datalist');
      options.id='wy-roster-'+Date.now();
      for (const p of roster) options.append(new Option(describe(p),p.studentId));
      const details = el('details');
      details.append(el('summary','','未匹配答卷 '+missing.length+' 人（可能缺交）'),el('p','',missing.map(describe).join('；')));
      const table = el('table'), head = el('tr'), wrap = el('div');
      wrap.style.cssText='max-height:43vh;overflow:auto';
      wrap.append(table);
      for (const label of ['答卷','现有身份','核对结果','关联学号','名册姓名 / 班级']) head.append(el('th','',label));
      table.append(head);
      const inputs = rows.map((row,i) => {
        const tr = el('tr'), input = el('input'), cell = el('td'), info = el('td');
        input.setAttribute('list',options.id);
        input.setAttribute('aria-label',groups[i].name+' 关联学号');
        input.style.width='9em';
        input.placeholder='留空不改';
        input.value=row.suggested;
        input.oninput=()=>{
          const id=trim(input.value) || row.card.studentId, p=byId.get(id);
          info.textContent=p ? [p.studentName,p.className].filter(Boolean).join(' / ') : id ? '无此学号' : '—';
        };
        input.oninput();
        cell.append(input);
        tr.append(el('td','',groups[i].name),el('td','',describe(row.card)||'—'),el('td','',row.status),cell,info);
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
      body.append(el('p','','名册 '+roster.length+' 人 · 答卷 '+groups.length+' 份 · 已预填 '+rows.filter(r=>r.suggested).length+' 份。输入学号可手动关联，留空保留现有身份。确认后替换当前名册。'),
        options,details,wrap,save);
    }
    file.onchange = async () => {
      const chosen=file.files[0];
      if (!chosen) return;
      file.disabled=true;
      body.replaceChildren();
      error.textContent='正在读取…';
      try { draw(await read(chosen)); error.textContent=''; }
      catch(e) { error.textContent=e.message; }
      finally { file.disabled=false; }
    };
    draw(state.roster||[]);
  }
  window.WYRoster = {open, absent, identity, parseCsv, read, preview, apply};
})();
