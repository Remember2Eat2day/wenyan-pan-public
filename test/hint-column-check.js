'use strict';
/** 便签短名 + 跨栏默认冒烟（1.2.4）。 */
const CDP_PORT=Number(process.env.CDP_PORT||9496), APP_URL=process.env.APP_URL||'http://127.0.0.1:5496/';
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

  console.log('\n[便签四态文案]');
  const hint=JSON.parse(await c.eval(`(function(){
    var info=NEXT_HINTS.imported;
    var T=document.getElementById('nhTarget'), A=document.getElementById('nhAction');
    function get(st,arrived){hintArrived=arrived;renderHintText(info,st);return {t:T.textContent,a:A.textContent};}
    var a=get('idle',false), b=get('near-target',true), d=get('wrong-module',false), e=get('near-nav',false);
    var applied=get('idle',false); hintArrived=false; renderHintText(NEXT_HINTS.applied,'idle');
    var ap=T.textContent;
    var graded=get('idle',false); hintArrived=false; renderHintText(NEXT_HINTS.graded,'idle');
    var gr=T.textContent;
    return JSON.stringify({a:a,b:b,d:d,e:e,ap:ap,gr:gr});
  })()`));
  check('① 未到达：下一步 → 识别题号', hint.a.t==='下一步 → 识别题号'&&/选中一张答题卡/.test(hint.a.a), hint.a);
  check('② 已到：已到 识别题号 + 自动收起说明', hint.b.t==='已到 识别题号'&&/稍后自动收起/.test(hint.b.a), hint.b);
  check('③ 走错：走错啦，去 → 识别题号', hint.d.t==='走错啦，去 → 识别题号'&&/去这里/.test(hint.d.a), hint.d);
  check('④ 导航旁：去 → 识别题号', hint.e.t==='去 → 识别题号', hint.e);
  check('applied 短名=试卷批改', hint.ap==='下一步 → 试卷批改', hint.ap);
  check('graded 短名=评分结果', hint.gr==='下一步 → 评分结果', hint.gr);

  console.log('\n[跨栏识别默认值]');
  const col=JSON.parse(await c.eval(`(function(){
    var sel=document.getElementById('cfgColumnMode');
    return JSON.stringify({state:state.columnMode,select:sel.value,options:Array.from(sel.options).map(function(o){return o.value;})});
  })()`));
  check('state 默认 region', col.state==='region', col);
  check('下拉默认选中「按标注区域识别」', col.select==='region'&&col.options.indexOf('region')>=0, col);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
