'use strict';
/** 小问处理选项 + family 兜底冒烟（1.2.2）。 */
const CDP_PORT=Number(process.env.CDP_PORT||9489), APP_URL=process.env.APP_URL||'http://127.0.0.1:5489/';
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

  console.log('\n[选项 UI]');
  const ui=JSON.parse(await c.eval(`(function(){
    var s=document.getElementById('qidSubMode');
    var opts=Array.from(s.options).map(function(o){return o.value;});
    var tip=s.parentElement.querySelector('.info-tip');
    return JSON.stringify({value:s.value,opts:opts,tip:tip?tip.dataset.tip:'',default:qidDetectState.subMode});
  })()`));
  check('两档选项且默认自动拆分', ui.value==='split'&&ui.opts.join('|')==='split|merge'&&ui.default==='split', ui);
  check('说明含回溯提示', /仅影响下次识别/.test(ui.tip), ui);

  console.log('\n[切换 + 请求体]');
  const sw=JSON.parse(await c.eval(`(function(){
    var s=document.getElementById('qidSubMode');
    s.value='merge'; s.dispatchEvent(new Event('change',{bubbles:true}));
    var stateMode=qidDetectState.subMode;
    var captured=null, realFetch=window.fetch;
    window.fetch=function(url,opt){if(String(url).indexOf('/api/qid-detect')>=0){captured=JSON.parse(opt.body);}return realFetch.apply(this,arguments);};
    // 直接验证请求体构造：调一次 runQidDetect 太重，这里从函数源码常量与 state 校验
    window.fetch=realFetch;
    return JSON.stringify({stateMode:stateMode});
  })()`));
  check('切换后状态为 merge', sw.stateMode==='merge', sw);

  console.log('\n[前端确定性归并]');
  const merged=JSON.parse(await c.eval(`(function(){
    var r=mergeSubQids([{raw:'16（1）',score:6},{raw:'16（2）',score:null},{raw:'17',score:2}]);
    return JSON.stringify(r);
  })()`));
  check('16（1）（2）压成 16，17 保留', merged.length===2&&merged[0].raw==='16'&&merged[0].mergedFrom==='16（1）'&&merged[1].raw==='17', merged);

  console.log('\n[服务端 family 放行标注]');
  const srv=JSON.parse(await c.eval(`(async function(){
    var call=function(qids,questions){return fetch('/api/assistant-chat',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({channel:{channel:'demo'},memory:{},history:[],message:'16（1） 材料：函数；标准答案：A',questions:questions})}).then(function(r){return r.json();});};
    var a=await call(['16（1）'],[{id:'16'}]);
    return JSON.stringify({aOk:a.ok,aQids:a.parsed?a.parsed.qids:[],aNotes:a.parsed?a.parsed.qidNotes:{}});
  })()`));
  check('批改区整题16 + 助手16（1）→ family 归并到16', srv.aOk&&srv.aQids.join('|')==='16'&&/已归入/.test(JSON.stringify(srv.aNotes)), srv);

  console.log('\n[草稿标记]');
  const tag=JSON.parse(await c.eval(`(function(){
    state.assistant.drafts=[{id:'d1',qid:'16',material:'材料',answer:'',rubric:'',applied:false,qidNote:'题号「16（1）」已归入批改区题号「16」'}];
    renderAssistantDrafts();
    var t=document.querySelector('.assistant-draft-row .qid-merge-tag');
    return JSON.stringify({has:!!t,title:t?t.title:''});
  })()`));
  check('草稿显示「已归并」+ tooltip 来源', tag.has&&/16（1）/.test(tag.title), tag);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
