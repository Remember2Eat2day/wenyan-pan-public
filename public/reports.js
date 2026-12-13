/* 补充报表与学情摘要共用同一批只读数据，不改旧版登记表和档案。 */
(() => {
  'use strict';
  const rounded = n => Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null;
  const sum = xs => xs.reduce((a,b) => a+b, 0);
  const average = xs => xs.length ? sum(xs) / xs.length : null;
  const label = c => c === 'objective' ? '客观题' : '主观题';
  function moments(values) {
    const m = average(values);
    return {count:values.length, mean:rounded(m),
      std:m === null ? null : rounded(Math.sqrt(average(values.map(v => (v-m)**2))))};
  }
  function issue(r) {
    if (r.pending || r.status === 'pending') return '待人工给分';
    if (r.ungraded || r.status === 'ungraded') return '未判分';
    if (!r.edited && r.detail?.omr) {
      if (!r.standard) return '未设答案键';
      if (r.detail.status==='uncertain' || (!r.studentAnswer && r.detail.status!=='blank')) return '机读待核';
    }
    if (!r.edited && (r.gradeMissing || ['missing','unparsed'].includes(r.zeroReason))) return zeroReasonTag(r);
    if (r.score == null || String(r.score).trim()==='' || !Number.isFinite(+r.score) ||
        !Number.isFinite(+r.points) || !(+r.points>0) || +r.score<0 || +r.score>+r.points) return '分值异常';
    return '';
  }

  function mismatch(rows) {
    const subject=rows.filter(r=>!r.detail?.omr && r._category!=='objective');
    const expected=state.grading.questions||[];
    return expected.some(q=>Number(q.points)>0 && !subject.some(r=>String(r.qid)===String(q.id)&&+r.points===+q.points)) ||
      (expected.length>0 && subject.some(r=>!expected.some(q=>String(q.id)===String(r.qid)))) ||
      rows.some(r=>r.detail?.omr && state.omr?.scores?.[+r.qid-1]!=null && +state.omr.scores[+r.qid-1]!==+r.points);
  }
  function collect() {
    const cohorts = statsCohort();
    const status = new Map();
    for (const [key,reason] of [['active',''],['failed','判分失败'],['partial','部分判分'],['absent','无有效满分'],['abnormal','分值异常']]) {
      for (const g of cohorts[key]) status.set(g.id,reason);
    }
    const groups = buildAllGroups();
    const omrIds = new Set();
    for (const g of groups) for (const r of groupOmrResult(g)?.results || []) omrIds.add(String(r.qid));
    const files = groups.map((g,index) => {
      const res = groupResult(g), omr = groupOmrResult(g);
      const results = combinedResults(g);
      const byKey = new Map(results.map(r=>[resultKey(r),r]));
      const bad = results.filter(issue).map(r=>r.qid+' '+issue(r));
      let reason = status.get(g.id) ?? '尚未阅卷';
      if (!reason && ((!res && state.grading.questions.length) || omr?.status==='error' ||
          (omr?.results?.length || 0)<omrIds.size || res?.status==='partial')) reason = '部分判分';
      if (mismatch(results)) reason='题号或满分与当前设置不一致，请重阅';
      if (!reason && byKey.size!==results.length) reason = '题号重复';
      if (!reason && bad.length) reason = bad.join('、');
      const info = res || omr || {};
      const {objective, subjective, total} = scoreSummary(results);
      return {g,index:index+1,results,byKey,reason, valid:!reason,
        className:info.className || info.class || omr?.className || '未分班',
        name:info.studentName || omr?.studentName || '', id:String(info.studentId || omr?.studentId || ''),
        attention:attentionCellOf(results) || (results.some(r=>r.needsAttention) ? '待复核' : ''),
        objective:rounded(objective.score), subjective:rounded(subjective.score),
        score:rounded(total.score), full:rounded(total.full), fingerprint:res?.rulesFingerprint || ''};
    });
    const absent = (window.WYRoster?.absent?.() || []).map(p=>({
      name:p.studentName,id:String(p.studentId),className:p.className || '未分班',absent:true,reason:'名册未匹配答卷'
    }));
    const ranked = files.filter(p=>p.valid).sort((a,b)=>b.score-a.score);
    ranked.forEach((p,i)=>{ p.rank = i && p.score===ranked[i-1].score ? ranked[i-1].rank : i+1; });
    return {files, ranked, absent};
  }

  function classStats(className, people) {
    const valid = people.filter(p=>p.valid), scores = valid.map(p=>p.score);
    const absent = people.filter(p=>p.absent).length;
    const rate = limit => rounded(average(valid.map(p=>Number(p.score/p.full>=limit))));
    return {className, ...moments(scores), absent, excluded:people.length-valid.length-absent,
      high:scores.length ? Math.max(...scores) : null, low:scores.length ? Math.min(...scores) : null,
      rate:rounded(sum(scores)/sum(valid.map(p=>p.full))),
      passRate:rate(state.stats.passLine), excellentRate:rate(state.stats.excellentLine),
      objective:rounded(average(valid.map(p=>p.objective))), subjective:rounded(average(valid.map(p=>p.subjective)))};
  }
  function analyze({files, ranked, absent}) {
    const classes = new Map(), questions = new Map();
    for (const p of files.concat(absent)) {
      if (!classes.has(p.className)) classes.set(p.className,[]);
      classes.get(p.className).push(p);
    }
    // 按整卷总分排序后逐题取上下组。相同总分跨过两组时不报告区分度。
    for (const p of ranked) for (const [key,r] of p.byKey) {
      if (!questions.has(key)) questions.set(key,{qid:String(r.qid),category:r._category, samples:[]});
      questions.get(key).samples.push({total:p.score, score:+r.score, full:+r.points});
    }
    const rows = [...questions.values()].map(({qid,category,samples})=>{
      const distribution = {};
      for (const r of samples) distribution[r.score] = (distribution[r.score] || 0)+1;
      const n = Math.max(1,Math.round(samples.length*0.27));
      const rate = group => sum(group.map(r=>r.score))/sum(group.map(r=>r.full));
      const discrimination = samples[n-1].total>samples[samples.length-n].total
        ? rounded(rate(samples.slice(0,n))-rate(samples.slice(-n))) : null;
      return {qid, category, ...moments(samples.map(r=>r.score)), difficulty:rounded(rate(samples)),
        discrimination, distribution, got:sum(samples.map(r=>r.score)), full:sum(samples.map(r=>r.full))};
    }).sort((a,b)=>a.category.localeCompare(b.category) || a.qid.localeCompare(b.qid,'zh',{numeric:true}));
    // 先按题汇总，最少题数不随班级人数膨胀。机读卡题号不得串入同号主观题。
    const knowledge = window.KnowledgeStats?.aggregate(state.grading.questions,
      rows.filter(q=>q.category!=='objective').map(q=>({qid:q.qid,score:q.got,full:q.full})),state.stats) || [];
    return {...moments(ranked.map(p=>p.score)), excluded:files.length-ranked.length, absent:absent.length,
      questions:rows, knowledge, classes:[...classes].map(([name,group])=>classStats(name,group))};
  }

  const identity = p => [p.className,p.id,p.name,p.g?.name || ''];
  function pointRows(files) {
    const points = [], rates = new Map();
    for (const p of files) for (const r of p.results) {
      for (const b of (Array.isArray(r.breakdown) ? r.breakdown : [])) {
        const key = JSON.stringify([resultKey(r),b.name,!!b.penalty]);
        if (!rates.has(key)) rates.set(key,{hits:0,count:0});
        const stat = rates.get(key);
        if (p.valid && b.score!=null && Number.isFinite(+b.score)) {
          stat.count++;
          if (+b.score>0) stat.hits++;
        }
        points.push({p,r,b,stat});
      }
    }
    return points.map(({p,r,b,stat})=>[...identity(p), label(r._category),r.qid,b.name,b.penalty?'扣分':'给分',
      b.score,b.max,b.counted===false?'否':'是', b.evidence || b.note || '', stat.hits,stat.count,
      rounded(stat.hits/stat.count),p.reason || (r.edited?'题分已校正，分项保留原判':'有效')]);
  }

  function revisionRows(p) {
    const history = p.g.files[0].revisions || [];
    const current = state.corrections[corrKeyOf(p.g)] || state.corrections[p.g.id] || {};
    const rows = [];
    // 快照是操作前的状态，下一快照或当前值是可追溯的操作后状态。
    const emit = (before,after,at,kind,res) => {
      const keys = new Set([...Object.keys(before),...Object.keys(after)]);
      for (const key of keys) {
        const a = before[key], b = after[key];
        if (a?.score===b?.score && a?.note===b?.note) continue;
        const obj = key.startsWith('obj:'), qid = obj ? key.slice(4) : key;
        const base = (obj ? groupOmrResult(p.g) : res)?.results?.find(r=>String(r.qid)===qid);
        rows.push([...identity(p), at ? new Date(at).toISOString() : '', kind,
          obj?'客观题':'主观题',qid,a?.score ?? base?.score ?? '', b?.score ?? base?.score ?? '',b?.note || '']);
      }
    };
    if (!history.length) emit({},current,null,'现存校正',groupResult(p.g));
    history.forEach((rev,i)=>{
      if (rev.kind==='重新阅卷') return;
      emit(rev.corrections || {},history[i+1]?.corrections || current,rev.at,rev.kind,rev.result);
    });
    return rows;
  }

  function parameters(s) {
    const c = routeModel('grading'), g = state.grading;
    const version = document.getElementById('healthChip')?.textContent?.match(/v[\d.]+/)?.[0];
    // 白名单：禁止串行化 channel、请求、错误、原始响应及存档。
    return [['考试',state.currentTask?.examName],['导出时间（UTC）',new Date().toISOString()],
      ['服务版本',version || '未知'],['指纹版本',FINGERPRINT_VERSION],['当前配置指纹',gradingConfigFingerprint()],
      ['学段',g.stage],['学科',g.subject],['当前判分模型',c.channel==='demo'?'演示':c.model],
      ['识别引擎',c.recognitionEngine],['识别模型',routeModel('recognition').model],
      ['复评模式',c.reviewMode],['复评模型',c.reviewer?.model],['仲裁模型',c.arbiter?.model],
      ['温度',c.temperature],['分值步长',g.rounding],['识别置信阈值',g.confidenceThreshold],
      ['及格线',state.stats.passLine],['优秀线',state.stats.excellentLine],['薄弱阈值',state.stats.weakThreshold],
      ['有效答卷',s.count],['排除答卷',s.excluded],['名册未匹配',s.absent],
      ['统计范围','仅含完整判分的有效答卷。未作答按零分计，未识别、未判分、待人工给分除外。'],
      ['难度','总得分除以总满分，数值越高越容易。标准差采用总体标准差。'],
      ['区分度','按总分排序，前后各 27%（四舍五入，至少一人）得分率之差。两组分数重叠时留空。'],
      ['命中率','有效卷中该项得分大于零的比例。扣分项为触发率，分项保留原判。'],
      ['教师改分记录','按最近保存的修改前快照及当前校正值推算，撤销、历史缺失可能影响记录。']];
  }
  function sheet(name,header,rows) {
    const clean = v => typeof v==='string' ? v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').slice(0,32767) : v ?? '';
    return {name, columns:header.map(title=>({width:/证据|说明|参数值|分布|作答|提示|备注/.test(title)?56:18})),
      rows:[header,...rows.map(row=>row.map(clean))]};
  }

  function sheets() {
    const data = collect(), s = analyze(data);
    const {files,ranked,absent} = data;
    const person = ['班级','学号','姓名','文件名'];
    const scoreHeader = ['排名',...person,'原始序号','客观分','主观分','总分','满分','得分率','状态','提示','阅卷配置指纹'];
    const scoreLine = p=>[p.rank,...identity(p),p.index,p.valid?p.objective:'',p.valid?p.subjective:'',
      p.valid?p.score:'',p.valid?p.full:'',p.valid?rounded(p.score/p.full):'',p.reason || '有效',p.attention,p.fingerprint];
    return [
      sheet('成绩排名',scoreHeader,ranked.map(scoreLine)),
      sheet('原始文件顺序',scoreHeader,files.map(scoreLine)),
      sheet('各题得分',[...person,'题类','题号','得分','满分','作答','判分说明','评分来源','统计状态'],
        files.flatMap(p=>p.results.map(r=>[...identity(p),label(r._category),r.qid,issue(r)?'':r.score,r.points,
          r.studentAnswer,r.reason,r.manual?'人工判分':r.edited?'教师校正':'自动',p.reason || '有效']))),
      sheet('评分点明细',[...person,'题类','题号','评分点','类型','分值','上限','计入原判','证据','命中数','样本数','命中率','说明'],pointRows(files)),
      sheet('班级统计',['班级','有效人数','排除答卷','名册未匹配','平均分','标准差','最高分','最低分','得分率','及格率','优秀率','客观均分','主观均分'],
        s.classes.map(c=>[c.className,c.count,c.excluded,c.absent,c.mean,c.std,c.high,c.low,c.rate,c.passRate,c.excellentRate,c.objective,c.subjective])),
      sheet('题目分析',['题类','题号','人数','平均分','难度','区分度','标准差','分布（分数→人数）'],
        s.questions.map(q=>[label(q.category),q.qid,q.count,q.mean,q.difficulty,q.discrimination,q.std,
          Object.entries(q.distribution).sort(([a],[b])=>a-b).map(([v,n])=>v+'→'+n).join('，')])),
      sheet('知识点分析',['知识点','主知识点题数','关联题号','总得分','总满分','得分率','判定'],
        s.knowledge.map(k=>[k.knowledge,k.count,k.relatedQuestions.join('、'),k.got,k.full,k.full?k.rate:'',
          k.role==='secondary'?'仅关联':!k.enough?'样本不足':k.weak?'薄弱':'正常'])),
      sheet('异常答卷',[...person,'统计状态','提示'],files.concat(absent).filter(p=>!p.valid || p.attention)
        .map(p=>[...identity(p),p.valid?'计入':'排除',[p.reason,p.attention].filter(Boolean).join('，')])),
      sheet('教师改分记录',[...person,'时间（UTC）','操作','题类','题号','原分','新分','备注'],files.flatMap(revisionRows)),
      sheet('阅卷参数与版本',['参数','参数值'],parameters(s))
    ];
  }
  function exportXlsx() {
    if (!window.Xlsx?.build) return toast('Excel 模块未加载','err');
    try {
      const book = sheets();
      if (book[1].rows.length===1 && book[7].rows.length===1) return toast('暂无答卷或名册记录','err');
      download('阅卷综合分析_'+new Date().toISOString().slice(0,10)+'.xlsx',
        window.Xlsx.build({sheets:book}),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      markSessionExported();
      toast('综合分析表已导出','ok');
    } catch (e) {
      toast('综合分析导出失败，请检查答卷数据与可用内存','err');
    }
  }
  window.WYReports = {issue,incomplete:(g,rows)=>['error','partial'].includes(groupResult(g)?.status)||groupOmrResult(g)?.status==='error'||mismatch(rows)||rows.some(issue),summary:()=>analyze(collect()),sheets,exportXlsx};
})();
