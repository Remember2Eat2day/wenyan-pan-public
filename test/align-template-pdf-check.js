'use strict';
/** 空白模板卡支持 PDF（1.1.7）：真实 PDF 上传 → 首页渲染 → 模板就绪。 */
const fs = require('fs');
const path = require('path');
const CDP_PORT = Number(process.env.CDP_PORT || 9482);
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:5482/';
const PDF_PATH = path.join(__dirname, '.pdf-fixture-4p.pdf');
// 模板目录必须由外层指定：src/align.js 在缺省时回落到 ~/.wenyan-pan/templates，
// 那是用户的真实模板位置。没有这个变量就立刻退出，别等到浏览器跑完才发现测的是空气
// （2026-12-11 首跑：断言读的是 <cwd>/standard-template.jpg，永远不存在，一直假红）。
const TPL_DIR = process.env.WENYAN_TEMPLATE_DIR || '';
if (!TPL_DIR) {
  console.error('缺少 WENYAN_TEMPLATE_DIR：请用 node test/run-all.js align-template 跑，'
    + 'run-all 会把模板目录指到本轮临时目录；直接跑本文件会往用户真实模板目录里写测试图。');
  process.exit(2);
}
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

  console.log('\n[accept 属性]');
  const accept=await c.eval(`document.getElementById('alignTemplateFile').accept`);
  check('文件输入框接受 PDF', /pdf/i.test(accept), accept);

  console.log('\n[PDF 上传链路]');
  const tplPath = path.join(TPL_DIR, 'standard-template.jpg');
  if (tplPath && fs.existsSync(tplPath)) fs.unlinkSync(tplPath); // 先清空，避免初始就就绪误判
  const b64=(await c.send('Page.printToPDF',{printBackground:true})).data;
  const setup=await c.eval(`(function(){
    var b64=${JSON.stringify(b64)};
    var bin=atob(b64), arr=new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++) arr[i]=bin.charCodeAt(i);
    var f=new File([arr],'空白模板.pdf',{type:'application/pdf'});
    var input=document.getElementById('alignTemplateFile');
    var dt=new DataTransfer(); dt.items.add(f); input.files=dt.files;
    return JSON.stringify({fileCount:input.files.length,name:input.files[0].name,size:input.files[0].size});
  })()`);
  const s=JSON.parse(setup);
  check('测试 PDF 已注入 input', s.fileCount===1 && /\.pdf$/i.test(s.name), s);

  // 触发 change 事件，等异步上传完成
  await c.eval(`(function(){ document.getElementById('alignTemplateFile').dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
  let status=null;
  for(let i=0;i<40;i++){
    await new Promise(r=>setTimeout(r,250));
    status=JSON.parse(await c.eval(`(function(){
      var n=document.getElementById('alignStatus');
      var t=document.getElementById('assistantNotice');
      var toasts=Array.from(document.querySelectorAll('.toast')).map(function(x){return x.textContent;});
      return JSON.stringify({align:n?n.textContent:'',toasts:toasts});
    })()`));
    if(/已保存|模板就绪|就绪/.test(status.align+status.toasts.join(''))) break;
  }
  const ready=await c.eval(`window.AlignClient ? true : false`);
  check('对齐模块已加载', ready===true, {ready});
  check('PDF 上传后模板就绪', /就绪|已保存/.test(status.align+status.toasts.join('')), status);
  // 落盘校验：必须是 JPG，且是 PDF 首页渲染出的真实位图（远大于 40×40 测试图）
  let fileOk=false, fileSize=0, isJpg=false;
  for(let i=0;i<20;i++){
    await new Promise(r=>setTimeout(r,200));
    if(tplPath && fs.existsSync(tplPath)){
      const buf=fs.readFileSync(tplPath);
      fileSize=buf.length;
      isJpg=buf[0]===0xFF && buf[1]===0xD8;
      if(fileSize>2000) { fileOk=true; break; }
    }
  }
  check('PDF 首页已渲染为 JPG 模板落盘', fileOk && isJpg, {fileOk,fileSize,isJpg,tplPath});

  console.log('\n[图片上传仍正常]');
  const imgSetup=await c.eval(`(function(){
    var cvs=document.createElement('canvas'); cvs.width=cvs.height=40;
    var x=cvs.getContext('2d'); x.fillStyle='#fff'; x.fillRect(0,0,40,40);
    var data=cvs.toDataURL('image/png');
    var bin=atob(data.split(',')[1]), arr=new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++) arr[i]=bin.charCodeAt(i);
    var f=new File([arr],'模板.png',{type:'image/png'});
    var input=document.getElementById('alignTemplateFile');
    var dt=new DataTransfer(); dt.items.add(f); input.files=dt.files;
    document.getElementById('alignTemplateFile').dispatchEvent(new Event('change',{bubbles:true}));
    return true;
  })()`);
  await new Promise(r=>setTimeout(r,900));
  const after=JSON.parse(await c.eval(`(function(){
    var n=document.getElementById('alignStatus');
    var toasts=Array.from(document.querySelectorAll('.toast')).map(function(x){return x.textContent;});
    return JSON.stringify({align:n?n.textContent:'',toasts:toasts});
  })()`));
  check('图片上传仍正常完成', /就绪|已保存/.test(after.align+after.toasts.join('')), after);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
