'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {loadApp} = require('./app-sandbox');

function setup() {
  const {app} = loadApp();
  app.structuredClone = structuredClone;
  app.TextDecoder = TextDecoder;
  vm.runInContext(fs.readFileSync(require.resolve('../public/roster'), 'utf8'), app);
  const state = vm.runInContext('state', app);
  const api = app.window.WYRoster;
  const groups = () => app.buildAllGroups();
  return {api, state, groups};
}

const csv = '\ufeff班级,学号,姓名\r\n"高一,一班",0001,"王""明"\r\n二班,01,张三\n三班,1,李四\n';
test('本机读取 CSV，保留前导零、引号、逗号，容许不同列顺序', async () => {
  const {api} = setup();
  const rows = await api.read({name:'名单.CSV',arrayBuffer:async()=>new TextEncoder().encode(csv).buffer});
  assert.equal(rows[0].studentId,'0001');
  assert.equal(rows[0].studentName,'王"明');
  assert.equal(rows[0].className,'高一,一班');
  assert.equal(rows.length,3);
  assert.throws(()=>api.parseCsv('学号,姓名\n01,A\n01,B'), /重复.*01/);
  assert.throws(()=>api.parseCsv('学号,姓名\n,A'), /学号/);
  assert.throws(()=>api.parseCsv('学号,姓名\n01,"A'), /引号/);
  assert.throws(()=>api.parseCsv('姓名\n王明'), /学号/);
});

test('预填只建议唯一且无矛盾的学号，重复答卷、未知、缺交和冲突分开', () => {
  const {api,state,groups} = setup();
  state.roster = api.parseCsv(csv);
  state.files = ['0001','01','01','9',''].map((studentId,id)=>({id:String(id),name:id+'.png',result:{studentId}}));
  const preview = api.preview(state.roster,groups());
  assert.equal(preview.rows[0].suggested, '0001');
  assert.match(preview.rows[1].status,/重复/);
  assert.equal(preview.rows[2].suggested,'');
  assert.match(preview.rows[3].status,/未匹配/);
  assert.match(preview.rows[4].status,/缺少/);
  assert.equal(api.absent().length,1);
  assert.equal(api.absent()[0].studentId,'1');
  assert.equal(state.files[0].result.studentName,undefined);
  state.files[0].result.studentName='其他';
  const mismatch = api.preview(state.roster,groups()).rows[0];
  assert.match(mismatch.status,/不符/);
  assert.equal(mismatch.suggested,'');
});

test('确认时先验重，人工关联同步多页、机读和未阅卷身份，不创建假成绩', () => {
  const {api,state,groups} = setup();
  const roster = api.parseCsv(csv);
  state.files = [
    {id:'a',name:'A',result:{studentId:'01',results:[{score:3}]},omrResult:{studentId:'01'}},
    {id:'b',name:'B',result:{studentId:'01'},continuation:true},
    {id:'c',name:'C',dataUrl:'data:'}
  ];
  assert.throws(()=>api.apply(roster,groups(),['1','1']), /重复/);
  assert.throws(()=>api.apply(roster,groups(),['','01']), /重复/);
  assert.throws(()=>api.apply(roster,groups(),['','x']), /名册/);
  assert.equal(state.files[0].revisions,undefined);
  api.apply(roster,groups(),['0001','1']);
  assert.equal(state.files[0].result.results[0].score,3);
  assert.equal(state.files[0].omrResult.studentId,'0001');
  assert.equal(state.files[1].result.studentId,'0001');
  assert.equal(state.files[0].revisions[0].result.studentId,'01');
  assert.equal(state.files[2].result,undefined);
  assert.equal(api.identity(groups()[1]).studentName,'李四');
  assert.equal(api.absent()[0].studentId,'01');
});
