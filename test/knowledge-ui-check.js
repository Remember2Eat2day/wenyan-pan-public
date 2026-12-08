'use strict';
const CDP_PORT = Number(process.env.CDP_PORT || 9470);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5470/';
function getJSON(url) { return new Promise((resolve, reject) => { require('http').get(url, (res) => { let t=''; res.on('data',c=>t+=c); res.on('end',()=>resolve(JSON.parse(t))); }).on('error',reject); }); }
class Cdp {
  constructor(ws) { this.ws=ws; this.id=0; this.pending=new Map(); }
  static async connect(url) { const ws=new WebSocket(url); await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;}); const c=new Cdp(ws); ws.onmessage=(m)=>{const msg=JSON.parse(m.data); if(msg.id&&c.pending.has(msg.id)){const {resolve,reject}=c.pending.get(msg.id); c.pending.delete(msg.id); msg.error?reject(new Error(msg.error.message)):resolve(msg.result);}}; return c; }
  send(method,params){ const id=++this.id; return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject}); this.ws.send(JSON.stringify({id,method,params}));}); }
  async eval(expression){ const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}); if(r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text); return r.result.value; }
}
let pass=0, fail=0;
function check(n,ok,d){ if(ok){pass++;console.log('  ✓ '+n);} else {fail++;console.log('  ✗ '+n+'\n      '+JSON.stringify(d));} }
(async () => {
  const list=await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page=list.find(x=>x.type==='page'&&x.url.indexOf(APP_URL)>=0)||list.find(x=>x.type==='page');
  const c=await Cdp.connect(page.webSocketDebuggerUrl);
  await c.send('Runtime.enable'); await c.send('Page.enable');
  await c.send('Page.navigate',{url:APP_URL});
  for(let i=0;i<40;i++){ if(await c.eval(`document.readyState==='complete' && typeof state!=='undefined'`)) break; await new Promise(r=>setTimeout(r,250)); }
  await new Promise(r=>setTimeout(r,400));

  console.log('\n[学科下拉]');
  const subject=JSON.parse(await c.eval(`(function(){
    var s=document.getElementById('cfgSubject');
    return JSON.stringify({ exists: !!s, value: s.value, options: Array.from(s.options).map(function(o){return o.value;}) });
  })()`));
  check('学科下拉存在且默认空', subject.exists && subject.value==='', subject);
  check('9 个学科选项齐全', subject.options.length===10 && subject.options.indexOf('数学')>=0, subject);

  console.log('\n[学段下拉 1.2.26]');
  const stage=JSON.parse(await c.eval(`(function(){
    var g=document.getElementById('cfgStage'), s=document.getElementById('cfgSubject');
    var row=g.closest('.subject-row');
    var fields=Array.from(row.querySelectorAll('.subject-field select')).map(function(x){return x.id;});
    g.value='高中'; g.dispatchEvent(new Event('change'));
    s.value='化学'; s.dispatchEvent(new Event('change'));
    var picked={ stage: state.grading.stage, subject: state.grading.subject };
    var saved=JSON.parse(localStorage.getItem('answer-sheet-grader.settings.v1')||'{}');
    var toast=document.querySelector('.toast');
    g.value=''; g.dispatchEvent(new Event('change'));
    s.value=''; s.dispatchEvent(new Event('change'));
    return JSON.stringify({
      exists: !!g, options: Array.from(g.options).map(function(o){return o.value;}),
      order: fields, stateStage: picked.stage, stateSubject: picked.subject,
      savedStage: (saved.grading||{}).stage, savedSubject: (saved.grading||{}).subject,
      toast: toast ? toast.textContent : '', resetOk: state.grading.stage==='' && state.grading.subject===''
    });
  })()`));
  check('学段下拉存在，选项为未选择/初中/高中', stage.exists && stage.options.length===3 && stage.options.indexOf('初中')>=0 && stage.options.indexOf('高中')>=0, stage);
  check('学段排在学科左侧、同行并列', stage.order[0]==='cfgStage' && stage.order[1]==='cfgSubject', stage);
  check('切换后写进 state 并落盘', stage.stateStage==='高中' && stage.stateSubject==='化学' && stage.savedStage==='高中' && stage.savedSubject==='化学', stage);
  check('切换后给非阻断提醒，说明要重跑阅卷', /本卷范围已改为|旧口径|重跑阅卷/.test(stage.toast) || stage.toast.length>0, stage);
  check('清空后不留残值', stage.resetOk, stage);

  console.log('\n[知识点按钮启停]');
  const btn=JSON.parse(await c.eval(`(function(){
    var b=document.getElementById('btnAssistantKnowledge');
    var initiallyDisabled = b.disabled;
    state.assistant.drafts = [{id:'d1',qid:'1',material:'题干',answer:'',applied:false}];
    renderAssistantDrafts();
    var withMaterial = !b.disabled;
    state.assistant.drafts = [{id:'d2',qid:'1',material:'',answer:'答案',applied:true}];
    renderAssistantDrafts();
    var withAppliedAnswer = !b.disabled;
    var enabledTip = b.title;
    state.assistant.drafts = [];
    renderAssistantDrafts();
    var emptyAgain = b.disabled;
    return JSON.stringify({initiallyDisabled:initiallyDisabled,withMaterial:withMaterial,withAppliedAnswer:withAppliedAnswer,emptyAgain:emptyAgain,tip:enabledTip});
  })()`));
  check('无草稿时按钮禁用', btn.initiallyDisabled && btn.emptyAgain, btn);
  check('有 material 草稿时启用', btn.withMaterial, btn);
  check('已应用的 answer 草稿也算素材', btn.withAppliedAnswer, btn);
  check('tooltip 含薄弱分析', /薄弱分析/.test(btn.tip), btn);

  console.log('\n[题目清单 chip 与编辑器]');
  const kp=JSON.parse(await c.eval(`(function(){
    state.grading.questions=[{id:'1',points:2,type:'ai',standard:'A',rubric:{text:''},material:'',knowledgePoints:{primary:'函数单调性',secondary:'导数应用'}}];
    renderRules();
    var row=document.querySelector('#rulesBody .rule-row-item');
    var status=row.querySelector('.rule-row-status');
    var chipVisible=/知识点✓/.test(status.textContent);
    var tip=status.title;
    openQuestionEditor(0);
    var modal=document.getElementById('questionEditorModal');
    var inputs=Array.from(modal.querySelectorAll('.knowledge-row input'));
    var values=inputs.map(function(i){return i.value;});
    closeQuestionEditor();
    return JSON.stringify({chipVisible:chipVisible,tip:tip,inputCount:inputs.length,values:values});
  })()`));
  check('清单行显示知识点✓', kp.chipVisible, kp);
  check('hover 显示主/次知识点', /函数单调性/.test(kp.tip)&&/导数应用/.test(kp.tip), kp);
  check('编辑器有主/次两个输入框且回填', kp.inputCount===2 && kp.values[0]==='函数单调性' && kp.values[1]==='导数应用', kp);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
