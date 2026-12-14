'use strict';
/** 两个成绩导出双页签冒烟（1.2.1）：抓 X.build 入参校验页签名与排序。 */
const CDP_PORT=Number(process.env.CDP_PORT||9488), APP_URL=process.env.APP_URL||'http://127.0.0.1:5488/';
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

  // 造 3 名学生，故意乱序：甲60 乙95 丙30；姓名第4列（成绩表是第2列）
  const setup=await c.eval(`(function(){
    state.grading.questions=[{id:'1',points:5,type:'ai',standard:'A',rubric:{text:''}}];
    var mk=function(id,name,score){return {id:id,name:name,dataUrl:'data:image/png;base64,'+id,status:'done',
      result:{results:[{qid:'1',score:score,points:5,_category:'subjective',status:'wrong'}]},
      omrResult:{results:[{qid:'1',score:score,points:5,_category:'subjective',status:'wrong'}]}};};
    state.files=[mk('a','甲',3),mk('b','乙',5),mk('c','丙',1)];
    window.__captured=null;
    var X=window.Xlsx, realBuild=X.build;
    X.build=function(o){window.__captured=o;return realBuild.apply(X,arguments);};
    return JSON.stringify({files:state.files.length});
  })()`);
  console.log('准备数据:',setup);

  console.log('\n[学生成绩 Excel]');
  const grade=JSON.parse(await c.eval(`(function(){
    window.__captured=null; exportExcel(); var s=window.__captured.sheets;
    return JSON.stringify({names:s.map(function(x){return x.name;}),
      scoreCol2:s[0].rows.slice(1).map(function(r){return r[1];}),
      fileCol2:s[1].rows.slice(1).map(function(r){return r[1];}),
      rows:s.map(function(x){return x.rows.length;})});
  })()`));
  check('三个页签：按成绩排序/按文件顺序/按班级排序', grade.names.join('|')==='按成绩排序|按文件顺序|按班级排序', grade);
  check('成绩页签按总分降序（乙甲丙）', grade.scoreCol2.join('|')==='乙|甲|丙', grade);
  check('文件页签保持原序（甲乙丙）', grade.fileCol2.join('|')==='甲|乙|丙', grade);
  check('两页签行数一致', grade.rows[0]===grade.rows[1], grade);

  console.log('\n[评分明细 Excel]');
  const detail=JSON.parse(await c.eval(`(async function(){
    window.__captured=null; await exportScoreDetail(); var s=window.__captured.sheets;
    return JSON.stringify({names:s.map(function(x){return x.name;}),
      fileCol1:s[0].rows.slice(2).map(function(r){return r[0];}),
      scoreCol1:s[1].rows.slice(2).map(function(r){return r[0];}),
      rows:s.map(function(x){return x.rows.length;}),
      headerRows:s.map(function(x){return x.headerRows;})});
  })()`));
  check('三个页签：按文件顺序/按成绩排序/按班级排序', detail.names.join('|')==='按文件顺序|按成绩排序|按班级排序', detail);
  check('文件页签保持原序（甲乙丙）', detail.fileCol1.join('|')==='甲|乙|丙', detail);
  check('成绩页签按总分降序（乙甲丙）', detail.scoreCol1.join('|')==='乙|甲|丙', detail);
  check('三页签均保留两行表头', detail.headerRows.join('|')==='2|2|2', detail);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
