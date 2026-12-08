'use strict';
/** 更新提示去除 + 安装区块位置冒烟（1.2.5）。 */
const CDP_PORT=Number(process.env.CDP_PORT||9497), APP_URL=process.env.APP_URL||'http://127.0.0.1:5497/';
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

  // 注：confirm 拦截必须在页面加载前注入，用 Page.addScriptToEvaluateOnNewDocument
  await c.send('Page.addScriptToEvaluateOnNewDocument',{source:'window.__confirmCalls=[];window.confirm=function(m){window.__confirmCalls.push(String(m));return false;};'});
  await c.send('Page.navigate',{url:APP_URL});
  for(let i=0;i<40;i++){if(await c.eval(`document.readyState==='complete'&&typeof state!=='undefined'`))break;await new Promise(r=>setTimeout(r,250));}
  await new Promise(r=>setTimeout(r,1200)); // 等自动检查跑完

  console.log('\n[启动不弹更新提示]');
  const confirms=JSON.parse(await c.eval(`JSON.stringify(window.__confirmCalls||[])`));
  check('启动后无 confirm 弹窗', confirms.length===0, confirms);

  console.log('\n[手动检查更新也不弹]');
  const manual=JSON.parse(await c.eval(`(async function(){
    window.__confirmCalls=[];
    await checkForUpdate(false);
    return JSON.stringify({calls:window.__confirmCalls,note:document.getElementById('installerNote').textContent});
  })()`));
  check('手动点检查更新无 confirm', manual.calls.length===0, manual);
  check('note 给出下载指引', /下载最新版安装包|已是最新版本|尚未检查|连不上/.test(manual.note), manual);

  console.log('\n[区块位置]');
  const layout=JSON.parse(await c.eval(`(function(){
    var app=document.querySelector('[data-settings-area="appearance"]');
    var box=app.querySelector('.installer-subsection');
    var ids=['installerCard','installerVersion','btnDownloadInstaller','installerNote','cfgUpdateUrl','btnCheckUpdate'];
    var missing=ids.filter(function(id){return !box.querySelector('#'+id);});
    var standalone=document.querySelector('[data-settings-area="installer"]');
    return JSON.stringify({inAppearance:!!box,missing:missing,standalone:!!standalone,
      firstText:box?box.querySelector('h3').textContent.trim():''});
  })()`));
  check('安装区块位于外观与主题卡内', layout.inAppearance&&!layout.standalone, layout);
  check('六个元素完整搬移', layout.missing.length===0, layout);
  check('小标题正确', /安装包下载与更新/.test(layout.firstText), layout);

  console.log('\n[页签栅格无残留]');
  const grid=JSON.parse(await c.eval(`(function(){
    var mod=document.querySelector('.module[data-module="settings"]');
    document.querySelector('#moduleTabs .module-tab[data-module="settings"]').click();
    var gs=Array.from(mod.querySelectorAll('.settings-grid'));
    // 逐页签切过去量宽度：两列并排时卡片宽度只有栅格的一半，一眼就能看出来
    var halves=gs.map(function(g){
      var p=g.querySelector(':scope > .panel');
      if(!p) return null;
      var tab=g.closest('.tab-pane').dataset.pane;
      if(!g.closest('.tab-pane').classList.contains('active')) mod.querySelector('#settingsTabs .tab[data-tab="'+tab+'"]').click();
      var gw = g.getBoundingClientRect().width;
      return { pane: tab, w: Math.round(gw), ratio: gw > 0 ? +(p.getBoundingClientRect().width / gw).toFixed(2) : 0 };
    });
    return JSON.stringify({grids:gs.length,each:gs.map(function(g){return g.querySelectorAll(':scope > .panel').length}),
      halves:halves,standalone:!!mod.querySelector('[data-settings-area="installer"]')});
  })()`));
  check('每个页签一张卡、无独立 installer 卡', grid.grids===4&&grid.each.every(function(n){return n===1})&&!grid.standalone, grid);
  check('页签内单列通栏，不再两卡并排', grid.halves.every(function(h){ return h && h.ratio > 0.9 }), grid.halves);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
