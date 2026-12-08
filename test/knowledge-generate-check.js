'use strict';
/** 知识点生成端到端（1.1.6）：草稿 → 按钮 → demo 模型 → 写回题目清单。 */
const CDP_PORT = Number(process.env.CDP_PORT || 9472);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5472/';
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

  console.log('\n[生成知识点端到端]');
  const before=JSON.parse(await c.eval(`(function(){
    state.channel.channel='demo';
    state.grading.subject='数学';
    state.grading.questions=[{id:'16',points:2,type:'ai',standard:'A',rubric:{text:''}},{id:'17',points:2,type:'ai',standard:'B',rubric:{text:''}}];
    state.assistant.drafts=[{id:'d1',qid:'16',material:'函数题干',answer:'A',applied:false},{id:'d2',qid:'17',material:'导数题干',answer:'B',applied:false}];
    renderAssistantDrafts(); renderRules();
    return JSON.stringify({disabled:document.getElementById('btnAssistantKnowledge').disabled});
  })()`));
  check('草稿就绪后按钮可用', before.disabled===false, before);

  await c.eval(`generateKnowledgeTags(); true`);
  await new Promise(r=>setTimeout(r,1200));
  const after=JSON.parse(await c.eval(`(function(){
    var q=state.grading.questions;
    return JSON.stringify({
      kp:q.map(function(x){return x.knowledgePoints||null;}),
      note:document.getElementById('assistantNotice').textContent,
      chip:Array.from(document.querySelectorAll('#rulesBody .rule-row-status')).map(function(s){return s.textContent;})
    });
  })()`));
  check('16/17 两题写入知识点', after.kp[0]&&after.kp[0].primary&&after.kp[1]&&after.kp[1].primary, after);
  check('清单显示知识点✓', after.chip.every(x=>/知识点✓/.test(x)), after);
  check('提示含生成数量', /已生成 2 题/.test(after.note), after);

  console.log('\n[失败降级]');
  const degraded=JSON.parse(await c.eval(`(async function(){
    state.assistant.drafts=[]; // 无素材
    var r=await fetch('/api/knowledge/tags',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({channel:{channel:'demo'},subject:'数学',entries:[],questions:[{id:'1'}]})});
    var out=await r.json();
    return JSON.stringify({ok:out.ok,code:out.code,msg:out.message});
  })()`));
  check('无素材时服务端报错而非崩溃', degraded.ok===false&&degraded.code==='NO_SOURCE', degraded);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
