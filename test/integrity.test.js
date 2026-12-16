'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('vm');
const {loadApp}=require('./app-sandbox');
const {app}=loadApp();
const state=vm.runInContext('state',app);
const llm=require('../src/llm');
let calls=[], responses=[];
llm.callChat=async(c,m,o)=>{
  calls.push({label:o.label,text:JSON.stringify(m)});
  return {content:JSON.stringify(responses.shift())};
};
const {analyzeSheet}=require('../src/pipeline');
const q={id:'17',type:'ai',points:6,standard:'甲'};
const ans={qid:'17',answer:'甲',confidence:1};
const img='data:image/png;base64,AA==';
const row=(qid,score,points)=>({qid,score,points,status:score===points?'correct':'wrong'});
function file(id,name,score){
  return {id,name,status:'done',dataUrl:img,result:{status:'done',results:[row('17',score,6)]}};
}
async function check(mode,pass,questions,outs,status='done'){
  calls=[];responses=outs;
  const sheet={id:'s',name:'s',columnMode:'region',regions:questions.map(({id})=>({qid:id,page:1,part:1,dataUrl:img}))};
  const items=outs[0].items||[];
  responses=[{results:items.map((it,i)=>({...it,region:i+1}))},outs[1]];
  const res=await analyzeSheet({sheet,channel:{channel:'custom',model:'fake',passMode:pass,concurrency:1},
    grading:{questions:structuredClone(questions),notes:'只写结论最多一半分'}});
  assert.equal(res.status,status,JSON.stringify(res.error));
  return res.results;
}
for(const mode of ['page','segment','auto','region']){
  test('no whole-page fallback: '+mode,async()=>{
    calls=[];
    const result=await analyzeSheet({sheet:{id:'s',columnMode:mode,pages:[img],segments:[{dataUrl:img}]},
      channel:{channel:'custom'},grading:{questions:[{...q}]}});
    assert.equal(result.error.code,'REGIONS_REQUIRED');
    assert.equal(calls.length,0);
  });
}
test('region grading includes only corresponding student figure',async()=>{
  for (const pass of ['single','two-pass']) {
    const [r]=await check('region',pass,[{...q,visual:'figure'}],[{items:[ans]},{results:[{qid:'17',score:5}]}]);
    assert.match(calls.at(-1).text,/image_url/);
    assert.equal(r.score,5);
    assert.match(calls.at(-1).text,/只写结论最多一半分/);
  }
});
test('client never sends page or columns and refuses missing region',()=>{
  const g={id:'s',name:'s',files:[{}],pages:['PRIVATE'],segments:[{dataUrl:'PRIVATE'}]};
  assert.throws(()=>app.makeGradingSheet(g,new Map()),/标注|圈定/);
  const out=app.makeGradingSheet(g,new Map([['s',{regions:[{qid:'17',dataUrl:img}]}]]));
  assert.doesNotMatch(JSON.stringify(out),/PRIVATE/);
});
test('overall rubric, red ink & mode are significant',()=>{
  state.grading.notes='整卷规则';
  assert.equal(app.gradingSnapshot().notes,'整卷规则');
  const before=app.gradingConfigFingerprint();
  state.image.ignoreRedInk=true;
  const next=app.gradingConfigFingerprint();
  assert.notEqual(before,next);
  state.channel.passMode='single';
  assert.notEqual(app.gradingConfigFingerprint(),next);
});
test('distinguish missing OCR, missing grade and blank',async()=>{
  for(const [items,tag] of [[[],'未识别'],[[ans],'未判'],[[{...ans,answer:''}],'未作答']]){
    const rows=await check('region','two-pass',[q],[{items},{results:[]}],tag==='未作答'?'done':'error');
    assert.match(app.attentionCellOf(rows),new RegExp(tag));
  }
});
test('earned score vs maximum',async()=>{
  for(const score of ['满分6分，实得2分','得2分，满分6分','2/6']){
    const [r]=await check('region','two-pass',[q],[{items:[ans]},{results:[{qid:'17',score}]}]);
    assert.equal(r.score,2);
  }
});
test('contradictory breakdown is visible',async()=>{
  const [r]=await check('region','two-pass',[q],[{items:[ans]},{results:[{qid:'17',score:5,breakdown:[{name:'甲',max:6,score:1}]}]}]);
  assert.equal(r.needsAttention,true);
});
test('ambiguous parent cannot overwrite child',async()=>{
  const ids=['16(1)','16(2)'];
  const rs=await check('region','two-pass',ids.map(id=>({...q,id})),[{items:ids.map(qid=>({...ans,qid}))},
    {results:[{qid:'16(1)',score:5},{qid:'16(2)',score:4},{qid:'16',score:1}]}]);
  assert.deepEqual(rs.map(r=>r.score),[5,4]);
});
test('same basename separate corrections',()=>{
  state.files=[file('x','001.jpg',2),file('y','001.png',4)]; state.grading.questions=[q];
  const [x,y]=app.doneGroups(); app.correctionsFor(x)['17']={score:6};
  assert.equal(app.combinedResults(y)[0].score,4);
  assert.equal(app.combinedResults(x)[0].score,6);
});
const bad={status:'error',results:[{...row('17',0,6),needsAttention:true,zeroReason:'blank'}]};
test('failed attempts and empty calibration cannot claim reliable',()=>{
  state.grading.questions=[q];
  Object.assign(state.calibration,{selected:['x','y'],ai:{x:bad,y:bad},human:{x:{17:0},y:{17:0}}});
  assert.equal(app.computeCalibrationReport()[0].valid,0);
  const body=app.document.createElement('div');body.appendChild=n=>body.children.push(n);
  app.renderCalibrationStep3(body);assert.doesNotMatch(body.children[0].textContent,/放心/);
});
test('failed regrade keeps old score and warns',()=>{
  state.files=[file('z','002.jpg',5)]; state.runSingle=true; state.runSingleName='002.jpg';
  let kind;
  app.renderSheetList=()=>{};app.setRunProgress=()=>{};app.setNotice=(msg,k)=>{kind=k};
  app.handleSse({event:'sheet-result',data:{sheetId:'z',result:bad}});
  app.handleSse({event:'done',data:{total:1,done:1}});
  assert.equal(state.files[0].result.results[0].score,5);
  assert.equal(kind,'warn');
});
test('class rates and export use lossless distinct question ids',()=>{
  state.files=[file('v','003.jpg',0)];
  state.grading.questions=['16(1)','16(10)'].map(id=>({...q,id}));
  state.files[0].result.results=[row('16(1)',2,6),row('16(10)',5,6)];
  app.download=()=>{};app.markSessionExported=()=>{};
  let sheets;app.window.Xlsx={...require('../public/xlsx'),build(opts){sheets=opts.sheets}};
  app.exportExcel();
  // 2.8.x 需留意列已从成绩登记表移除，题号从第 6 列（0-based 5）起
  assert.deepEqual(Array.from(sheets[0].rows[1].slice(5)),[2,5]);
  state.grading.questions=[{...q,id:'1'}];
  state.files[0].result.results=[row('1',0,6)];
  state.files[0].omrResult={source:'omr',results:[row('1',2,2)]};
  assert.deepEqual(Array.from(app.perQuestionStats(app.doneGroups(),app.combinedResults),r=>r.rate),[1,0]);
});

test('single request returns region transcripts and grades, strict records two reads',async()=>{
  for (const strict of [false,true]) {
    const sheet={id:'s',regions:[{qid:q.id,dataUrl:img}]};
    calls=[];responses=[{results:[{region:1,...ans}],grades:[{qid:q.id,score:4}]},{results:[{qid:q.id,score:3}]}];
    const res=await analyzeSheet({sheet,channel:{channel:'custom',passMode:'single',reviewMode:strict?'strict':'fast'},grading:{questions:[{...q}]}});
    assert.equal(res.total,4,JSON.stringify(res.error));
    assert.equal(calls.length,strict?2:1);
    if(strict)assert.deepEqual(res.results[0].assessments.map(a=>a.score),[4,3]);
  }
});

test('500 archived corrections remain distinct, including the last sheet',()=>{
  const src=Object.fromEntries(Array.from({length:500},(_,i)=>['sheet:'+i+':1',{'16':{score:i/100,note:'教师'}}]));
  const saved=app.normalizeCorrections(src);
  assert.equal(Object.keys(saved).length,500);
  assert.equal(saved['sheet:499:1']['16'].score,4.99);
});
test('selected template and explicitly cleared group never implicitly supply answer boxes',()=>{
  app.window.AnnotatorCore=require('../public/annotator');
  const old=state.annotate;
  try {
    const g={id:'isolated',files:[{id:'isolated',name:'other.jpg'}]};
    state.templates=[{id:'t',regions:[{qid:'17',page:1,x:.1,y:.1,w:.5,h:.3}]}];
    state.annotate={byGroup:{},templateId:'t',templateBinding:null,templateBindings:{}};
    assert.equal(app.regionsForGroup(g).length,0);
    state.annotate.templateBinding=state.templates[0];
    assert.equal(app.regionsForGroup(g).length,1);
    state.annotate.byGroup[app.annoKeyOf(g)]={};
    assert.equal(app.regionsForGroup(g).length,0);
  } finally {state.annotate=old}
});
test('cached regrade: no OCR and no previous score reused',async()=>{
 calls=[];responses=[{results:[{qid:q.id,score:2}]}];
 const sheet={id:'s',regions:[{qid:q.id,dataUrl:img}],cachedItems:[{...ans,aiScore:6}]};
 const r=await analyzeSheet({sheet,channel:{channel:'custom'},grading:{questions:[{...q}]}});
 assert.equal(r.total,2);
 assert.equal(calls.length,1);assert.equal(r.recognitionEngine,'cached');
});
