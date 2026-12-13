'use strict';
/** 小优化冒烟（1.1.9）：清空题目确认 / 顶部对齐 / 薄弱检索 / Excel 导出。 */
const fs=require('fs'), path=require('path');
const CDP_PORT=Number(process.env.CDP_PORT||9485), APP_URL=process.env.APP_URL||'http://127.0.0.1:5485/';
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

  console.log('\n[清空题目二次确认]');
  const clear=JSON.parse(await c.eval(`(function(){
    var real=window.confirm, asked=0, answer=false;
    window.confirm=function(msg){asked++; window.__confirmMsg=msg; return answer;};
    state.grading.questions=[{id:'1',points:2,type:'ai',standard:'A',rubric:{text:''}},{id:'2',points:2,type:'ai',standard:'B',rubric:{text:''}}];
    state.grading.materials={'1':'材料'};
    renderRules();
    clearAllQuestions(); // 取消
    var afterCancel=state.grading.questions.length;
    answer=true; clearAllQuestions(); // 确认
    var afterOk=state.grading.questions.length, mats=Object.keys(state.grading.materials).length;
    window.confirm=real;
    return JSON.stringify({asked:asked,afterCancel:afterCancel,afterOk:afterOk,materials:mats,msg:window.__confirmMsg});
  })()`));
  check('取消不清空', clear.asked===2&&clear.afterCancel===2, clear);
  check('确认后清空题目与材料', clear.afterOk===0&&clear.materials===0, clear);
  check('确认文案写明范围', /不会删除/.test(clear.msg)&&/待应用草稿/.test(clear.msg), clear);

  console.log('\n[顶部对齐]');
  const align=JSON.parse(await c.eval(`(function(){
    var btn=document.getElementById('btnOpenGlobalNotes');
    var sel=document.getElementById('cfgSubject');
    var cs=getComputedStyle(btn);
    return JSON.stringify({minHeight:cs.minHeight,alignSelf:cs.alignSelf,hasField:!!sel});
  })()`));
  /* 1.7.2 把阅卷口径条的按钮与下拉统一成 36px（原先按钮 34.0、下拉 35.3，顶边差 1.3px 看着高低不齐），
     期望值跟着走；底边对齐靠 align-self:end。 */
  check('按钮 min-height 36px 且底边对齐', align.minHeight==='36px'&&align.alignSelf==='end', align);

  console.log('\n[薄弱检索 + Excel]');
  const weak=JSON.parse(await c.eval(`(function(){
    state.grading.questions=[
      {id:'1',points:5,type:'ai',standard:'A',rubric:{text:''},knowledgePoints:{primary:'函数单调性',secondary:''}},
      {id:'2',points:5,type:'ai',standard:'B',rubric:{text:''},knowledgePoints:{primary:'导数应用',secondary:''}}
    ];
    state.files=[
      {id:'a',name:'甲.png',dataUrl:'data:image/png;base64,AAAA',status:'done',result:{results:[{qid:'1',score:1,points:5},{qid:'2',score:3,points:5}]}},
      {id:'b',name:'乙.png',dataUrl:'data:image/png;base64,BBBB',status:'done',result:{results:[{qid:'1',score:2,points:5},{qid:'2',score:4,points:5}]}}
    ];
    applyPane('grading','weakness');
    var all=window.__weaknessSnapshot.personal.map(function(r){return r.student;});
    var input=document.getElementById('weaknessNameSearch');
    input.value='甲'; input.dispatchEvent(new Event('input',{bubbles:true}));
    var body=document.getElementById('weaknessBody').textContent;
    var filtered=/姓名含「甲」/.test(body)&&!/乙/.test(body);
    input.value=''; input.dispatchEvent(new Event('input',{bubbles:true}));
    // 抓 Excel 字节
    var captured=null;
    var realDownload=window.download;
    window.download=function(name,content,mime){captured={name:name,bytes:content,mime:mime};};
    exportWeaknessExcel();
    window.download=realDownload;
    var X=window.Xlsx;
    return JSON.stringify({all:all,filtered:filtered,excelName:captured&&captured.name,excelSize:captured&&captured.bytes.length,
      zipHeader:captured&&captured.bytes[0]===0x50&&captured.bytes[1]===0x4B,
      hasXlsx:!!X});
  })()`));
  check('个人表含两名学生', weak.all.length>=2, weak);
  check('姓名检索过滤生效', weak.filtered, weak);
  check('Excel 生成有效 zip(xlsx)', weak.excelSize>1000&&weak.zipHeader&&/\.xlsx$/.test(weak.excelName), weak);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
