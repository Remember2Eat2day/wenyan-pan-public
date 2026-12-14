'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {loadApp} = require('./app-sandbox');

function setup() {
  const {app} = loadApp();
  app.structuredClone = structuredClone;
  const state = vm.runInContext('state', app);
  app.window.Xlsx = require('../public/xlsx');
  app.window.KnowledgeStats = require('../public/knowledge-stats');
  vm.runInContext(fs.readFileSync(require.resolve('../public/reports'), 'utf8'), app);
  state.grading.questions = [{id:'1', points:4, knowledgePoints:{primary:'史料'}}];
  function add(id, score, row={}) {
    const file = {id, name:id+'.png', status:'done', result:{
      studentId:id, className:'一班', studentName:'同学'+id,
      results:[{qid:'1', points:4, score, ...row}]
    }};
    state.files.push(file);
    return file;
  }
  return {app, state, add, reports:app.window.WYReports};
}

function rows(sheets, name) {
  const [header, ...data] = sheets.find(s=>s.name===name).rows;
  return data.map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]])));
}

test('真实零分计入均分，失败、部分判分、漏题、待人工给分与名册缺考分别列明',()=>{
  const {app, state, add, reports} = setup();
  state.grading.questions.push({id:'2', type:'manual', points:2});
  add('001',0);
  add('002',4);
  const failed = add('003',4);
  failed.status = failed.result.status = 'error';
  add('004',4).result.status = 'error';
  add('005',4,{gradeMissing:true});
  add('006',4).result.results = [];
  app.window.WYRoster = {absent:()=>[{studentId:'007',studentName:'缺考',className:'一班'}]};
  for (const g of app.buildAllGroups()) {
    if (g.id!=='002') app.correctionsFor(g)['2'] = {score:0};
  }
  const s = reports.summary();
  assert.equal(s.count,1);
  assert.equal(s.mean,0);
  assert.equal(s.excluded,5);
  assert.equal(s.absent,1);
  const book = reports.sheets();
  assert.equal(rows(book,'异常答卷').length,6);
  assert.equal(rows(book,'成绩排名').length,1);
  assert.equal(rows(book,'原始文件顺序')[1].总分,'');
  assert.equal(rows(book,'班级统计')[0].平均分,0);
  assert.equal(rows(book,'知识点分析')[0].得分率,0);
});

test('排名并列，客主观同号分开，难度、区分度、标准差、分布与评分点命中率按有效样本计算',()=>{
  const {add, reports} = setup();
  for (const [i,n] of [0,4,4,2].entries()) {
    const f = add('00'+i,n,{breakdown:[{name:'论据', score:n, max:4, note:'学生原文'+i}]});
    f.omrResult = {source:'omr',results:[{qid:'1',score:1,points:1}]};
  }
  const s = reports.summary();
  assert.equal(s.questions.length,2);
  assert.equal(s.knowledge[0].rate,0.625);
  const q = s.questions.find(q=>q.mean===2.5);
  assert.equal(q.difficulty,0.625);
  assert.equal(q.discrimination,1);
  assert.ok(Math.abs(q.std-Math.sqrt(2.75))<0.001);
  assert.deepEqual({...q.distribution},{0:1,2:1,4:2});
  const book = reports.sheets();
  assert.equal(rows(book,'成绩排名').map(p=>p.排名).join(','),'1,1,3,4');
  assert.equal(rows(book,'原始文件顺序')[0].学号,'000');
  const points = rows(book,'评分点明细');
  assert.equal(points[0].命中率,0.75);
  assert.equal(points[0].证据,'学生原文0');
});

test('按快照还原教师多次改分，下载真实十表 xlsx，不写入原响应、密钥或请求头',()=>{
  const {app,state,add,reports} = setup();
  Object.assign(state.channel,{apiKey:'SECRET1',extraHeaders:'SECRET2',baseUrl:'https://SECRET3',extraBody:'SECRET4'});
  add('001',1).result.raw = 'SECRET5';
  const g = app.buildAllGroups()[0];
  const corr = app.correctionsFor(g);
  for (const score of [2,3]) {
    app.recordRevision(g,'教师校正');
    corr['1'] = {score,note:'复核'+score};
  }
  const book = reports.sheets();
  assert.equal(book.map(s=>s.name).join('/'),'成绩排名/原始文件顺序/各题得分/评分点明细/班级统计/题目分析/知识点分析/异常答卷/教师改分记录/阅卷参数与版本');
  const log = rows(book,'教师改分记录');
  assert.equal(log.map(r=>r.原分+'→'+r.新分).join(','),'1→2,2→3');
  let file;
  app.download = (name,bytes)=>{file=Buffer.from(bytes)};
  app.markSessionExported = ()=>{};
  reports.exportXlsx();
  assert.equal(file.subarray(0,2).toString(),'PK');
  assert.match(file.toString(),/复核3/);
  assert.doesNotMatch(file.toString(),/SECRET/);
});

test('机读卡无法识别或漏题不作零分，明确空白仍记零，人工校正后重新计入',()=>{
  const {app,state,add,reports} = setup();
  state.grading.questions=[];
  const files = ['blank','uncertain','error','missing'].map(id=>{
    const f = add(id,0);
    delete f.result;
    f.omrResult={source:'omr',results:[{qid:'1',score:0,points:3,standard:'A',
      detail:{omr:true,status:id==='error'?'':id},studentAnswer:''}]};
    if (id!=='missing') f.omrResult.results.push({qid:'2',score:2,points:2});
    return f;
  });
  const s = reports.summary();
  assert.equal(s.count,1);
  assert.equal(s.mean,2);
  assert.equal(s.questions[0].discrimination,null);
  app.correctionsFor(app.buildAllGroups()[1])['obj:1']={score:3};
  assert.equal(reports.summary().mean,3.5);
  assert.equal(files[1].omrResult.results[0].score,0);
});

test('修改满分后，旧结果留在异常清单且不与当前口径混排',()=>{
  const {add,reports}=setup();
  add('001',10,{points:10});
  add('002',4);
  const a=reports.summary();
  assert.equal(a.count,1);
  assert.equal(a.mean,4);
  assert.equal(a.excluded,1);
  assert.equal(reports.sheets()[0].rows.length,2);
});
