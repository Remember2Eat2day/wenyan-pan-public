'use strict';
/** 助手题号基准冒烟（1.2.1）：提示条、请求体题号、写回拦截。 */
const CDP_PORT=Number(process.env.CDP_PORT||9486), APP_URL=process.env.APP_URL||'http://127.0.0.1:5486/';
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

  console.log('\n[常驻提示条]');
  const basis=JSON.parse(await c.eval(`(function(){
    var b=document.querySelector('.assistant-qid-basis');
    var ta=document.getElementById('assistantInput');
    var input=document.querySelector('.assistant-input');
    return JSON.stringify({text:b?b.textContent:'',beforeTextarea:b&&ta?!!(input&&b.compareDocumentPosition(ta)&Node.DOCUMENT_POSITION_FOLLOWING):false});
  })()`));
  check('提示文案完整', /仅对应批改区现有题号/.test(basis.text)&&/补充漏题请前往「试卷批改」/.test(basis.text), basis);
  check('提示位于输入区顶部、textarea 之前', basis.beforeTextarea, basis);

  console.log('\n[请求携带题号]');
  const req=JSON.parse(await c.eval(`(function(){
    state.channel.channel='demo';
    state.grading.questions=[{id:'1',points:2,type:'exact',standard:'A'},{id:'16（1）',points:3,type:'ai',standard:'B'}];
    var captured=null, realFetch=window.fetch;
    window.fetch=function(url,opt){ if(String(url).indexOf('/api/assistant-chat')>=0){captured=JSON.parse(opt.body);} return realFetch.apply(this,arguments); };
    document.getElementById('assistantInput').value='第 1 题材料：xxx；标准答案：A';
    assistantSend();
    window.fetch=realFetch;
    return JSON.stringify({has:captured&&Array.isArray(captured.questions),ids:captured?captured.questions.map(function(q){return q.id;}):[]});
  })()`));
  check('请求体含批改区题号清单', req.has&&req.ids.indexOf('1')>=0&&req.ids.indexOf('16（1）')>=0, req);
  await new Promise(r=>setTimeout(r,900));

  console.log('\n[写回拦截]');
  const apply=JSON.parse(await c.eval(`(function(){
    state.grading.questions=[{id:'1',points:2,type:'exact',standard:'',rubric:{text:''}}];
    state.assistant.drafts=[{id:'d1',qid:'99',material:'多余题材料',answer:'X',applied:false}];
    var real=window.confirm; window.confirm=function(){throw new Error('不应弹窗新增题目');};
    var ok=applyAssistantDraft('d1');
    window.confirm=real;
    return JSON.stringify({ok:ok,questions:state.grading.questions.length,note:document.getElementById('assistantNotice').textContent});
  })()`));
  check('多余题号草稿被跳过', apply.ok===false&&apply.questions===1, apply);
  check('提示写明补充漏题去批改区', /不在试卷批改区/.test(apply.note)&&/补充漏题/.test(apply.note), apply);

  console.log('\n[服务端硬过滤 demo 通道]');
  const srv=JSON.parse(await c.eval(`(async function(){
    var r=await fetch('/api/assistant-chat',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({channel:{channel:'demo'},memory:{},history:[],message:'第 1 题材料：函数；标准答案：A',questions:[{id:'1'}]})});
    var out=await r.json();
    return JSON.stringify({ok:out.ok,dropped:out.droppedQids,qids:out.parsed?out.parsed.qids:null});
  })()`));
  check('demo 通道也按清单过滤', srv.ok&&Array.isArray(srv.dropped), srv);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
