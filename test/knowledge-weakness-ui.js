'use strict';
/** 薄弱分析页签 UI 冒烟（1.1.6）。 */
const CDP_PORT = Number(process.env.CDP_PORT || 9473);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5473/';
function getJSON(url){return new Promise((resolve,reject)=>{require('http').get(url,(res)=>{let t='';res.on('data',c=>t+=c);res.on('end',()=>resolve(JSON.parse(t)));}).on('error',reject);});}
class Cdp{
  constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();}
  static async connect(url){const ws=new WebSocket(url);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});const c=new Cdp(ws);ws.onmessage=(m)=>{const msg=JSON.parse(m.data);if(msg.id&&c.pending.has(msg.id)){const {resolve,reject}=c.pending.get(msg.id);c.pending.delete(msg.id);msg.error?reject(new Error(msg.error.message)):resolve(msg.result);}};return c;}
  send(method,params){const id=++this.id;return new Promise((resolve,reject)=>{this.pending.set(id,{resolve,reject});this.ws.send(JSON.stringify({id,method,params}));});}
  async eval(expression){const r=await this.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
}
let pass=0,fail=0;
function check(n,ok,d){if(ok){pass++;console.log('  ✓ '+n);}else{fail++;console.log('  ✗ '+n+'\n      '+JSON.stringify(d));}}
(async()=>{
  const list=await getJSON(`http://127.0.0.1:${CDP_PORT}/json`);
  const page=list.find(x=>x.type==='page'&&x.url.indexOf(APP_URL)>=0)||list.find(x=>x.type==='page');
  const c=await Cdp.connect(page.webSocketDebuggerUrl);
  await c.send('Runtime.enable');await c.send('Page.enable');
  await c.send('Page.navigate',{url:APP_URL});
  for(let i=0;i<40;i++){if(await c.eval(`document.readyState==='complete'&&typeof state!=='undefined'`))break;await new Promise(r=>setTimeout(r,250));}
  await new Promise(r=>setTimeout(r,400));

  console.log('\n[薄弱分析页签]');
  const tab=JSON.parse(await c.eval(`(function(){
    var t=document.querySelector('#gradingTabs .tab[data-tab="weakness"]');
    var p=document.querySelector('[data-pane="weakness"]');
    return JSON.stringify({tab:!!t,pane:!!p,renderer:typeof PANE_RENDERERS.grading.weakness==='function'});
  })()`));
  check('页签与渲染器就位', tab.tab&&tab.pane&&tab.renderer, tab);

  const result=JSON.parse(await c.eval(`(function(){
    state.grading.questions=[
      {id:'1',points:5,type:'ai',standard:'A',rubric:{text:''},knowledgePoints:{primary:'函数单调性',secondary:'导数应用'}},
      {id:'2',points:5,type:'ai',standard:'B',rubric:{text:''},knowledgePoints:{primary:'函数单调性',secondary:''}}
    ];
    state.files=[
      {id:'f1',name:'甲.png',dataUrl:'data:image/png;base64,AAAA',status:'done',result:{results:[{qid:'1',score:1,points:5},{qid:'2',score:2,points:5}]}},
      {id:'f2',name:'乙.png',dataUrl:'data:image/png;base64,BBBB',status:'done',result:{results:[{qid:'1',score:2,points:5},{qid:'2',score:4,points:5}]}}
    ];
    applyPane('grading','weakness');
    var snap=window.__weaknessSnapshot;
    var body=document.getElementById('weaknessBody').textContent;
    return JSON.stringify({
      overall:snap?snap.overall:null, personal:snap?snap.personal.length:-1,
      body:body.slice(0,300), done:doneGroups().length, hasKp:state.grading.questions.some(function(q){return q.knowledgePoints&&q.knowledgePoints.primary;})
    });
  })()`));
  check('整体表按分值加权：函数单调性 9/20=45% 判薄弱',
    !!result.overall && result.overall.some(x=>x.knowledge==='函数单调性'&&x.rate===0.45&&x.weak), result);
  check('次知识点只作关联提示、不进整体薄弱判定（S1）',
    !!result.overall && !result.overall.some(x=>x.knowledge==='导数应用')
      && /次要知识点关联/.test(result.body) && /导数应用/.test(result.body), result);
  check('个人表已生成且含样本不足判定', result.personal===2 && /样本不足/.test(result.body), result);
  check('页面显示两张表', /整体薄弱表/.test(result.body)&&/个人薄弱表/.test(result.body), result);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
