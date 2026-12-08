'use strict';
/** 任务包 UI 冒烟（1.2.3）：精简包导入后成绩/统计照常、三处提示准确、按钮仅桌面版。 */
const CDP_PORT=Number(process.env.CDP_PORT||9491), APP_URL=process.env.APP_URL||'http://127.0.0.1:5491/';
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

  console.log('\n[浏览器模式按钮隐藏]');
  const hidden=JSON.parse(await c.eval(`JSON.stringify({api:!!archiveApi(),hidden:document.getElementById('btnImportTaskPackage').hidden})`));
  check('网页版无归档 API → 导入按钮隐藏', !hidden.api&&hidden.hidden, hidden);

  console.log('\n[构造精简包状态]');
  const setup=JSON.parse(await c.eval(`(function(){
    state.currentTask={id:'Tlite',examName:'精简包考试',createdAt:Date.now(),packageKind:'lite'};
    state.grading.questions=[
      {id:'1',points:5,type:'exact',standard:'A',rubric:{text:'细则1'},knowledgePoints:{primary:'函数',secondary:''}},
      {id:'2',points:5,type:'exact',standard:'B',rubric:{text:'细则2'},knowledgePoints:{primary:'导数',secondary:''}}
    ];
    var mk=function(id,name,s1,s2){return {id:id,name:name,dataUrl:null,thumb:null,status:'done',
      result:{results:[{qid:'1',score:s1,points:5,_category:'subjective',status:'wrong'},{qid:'2',score:s2,points:5,_category:'subjective',status:'wrong'}]},
      omrResult:{results:[]}};};
    state.files=[mk('a','甲',3,4),mk('b','乙',5,2)];
    return JSON.stringify({isLite:isLitePackage(),files:state.files.length});
  })()`));
  check('精简包标记识别', setup.isLite, setup);

  console.log('\n[评分结果页照常]');
  const scores=JSON.parse(await c.eval(`(function(){
    applyPane('grading','scores');
    renderScores();
    var cards=document.getElementById('scoreCards');
    var txt=cards?cards.textContent:'';
    return JSON.stringify({len:txt.length,done:doneGroups().length,hasScore:/总分|学生甲|学生乙/.test(txt),hasLiteTip:/本包不含原图/.test(txt)});
  })()`));
  check('评分结果页有逐题明细且不显示缺原图提示', scores.len>20&&scores.hasScore&&!scores.hasLiteTip, scores);

  console.log('\n[学情统计照常]');
  const weak=JSON.parse(await c.eval(`(function(){
    applyPane('grading','weakness');
    renderWeakness();
    var txt=document.getElementById('weaknessBody').textContent;
    return JSON.stringify({len:txt.length,hasTable:/得分率|知识点/.test(txt),hasEmpty:/还没有知识点/.test(txt),hasLiteTip:/本包不含原图/.test(txt)});
  })()`));
  check('薄弱分析出得来且不显示缺原图提示', weak.hasTable&&!weak.hasLiteTip, weak);

  console.log('\n[三处提示]');
  const tips=JSON.parse(await c.eval(`(function(){
    // ① 回看原图
    var g=document.getElementById('galleryImageModal');
    var gb=g.querySelector('.assistant-qid-basis')||null; // 占位，真实检查在下面
    var f=state.files[0];
    var origData=f.dataUrl; f.dataUrl='data:image/png;base64,AAAA';
    openGalleryImage(f.id);
    var tip1=!!document.querySelector('#galleryImageBody .lite-no-image-tip');
    document.getElementById('galleryImageModal').hidden=true;
    f.dataUrl=origData;
    // ② 重新阅卷（按钮 title）
    applyPane('grading','cards');
    var re=document.querySelector('.sheet-regrade');
    var tip2=!!re&&/本包不含原图/.test(re.title);
    // ③ 标注底图
    state.files.forEach(function(x){x.dataUrl=null;x._columnImagesLazy=true;});
    renderAnnoStage();
    var empty=document.getElementById('annoStageEmpty');
    var tip3=!!empty&&!empty.hidden&&/本包不含原图/.test(empty.textContent);
    return JSON.stringify({tip1:tip1,tip2:tip2,tip3:tip3});
  })()`));
  check('① 回看原图提示', tips.tip1, tips);
  check('② 重新阅卷提示', tips.tip2, tips);
  check('③ 标注底图提示', tips.tip3, tips);

  console.log('\n通过 '+pass+' 项，失败 '+fail+' 项\n');
  process.exit(fail?1:0);
})().catch(e=>{console.error(e&&e.stack||e);process.exit(1);});
