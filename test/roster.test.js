'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {loadApp} = require('./app-sandbox');

function setup() {
  const {app, store} = loadApp();
  app.structuredClone = structuredClone;
  app.TextDecoder = TextDecoder;
  vm.runInContext(fs.readFileSync(require.resolve('../public/roster'), 'utf8'), app);
  const state = vm.runInContext('state', app);
  const api = app.window.WYRoster;
  const groups = () => app.buildAllGroups();
  return {app, store, api, state, groups};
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

/* ---------------- 2.3.0 模糊匹配 ---------------- */
test('姓名归一化：空白/分隔号/全角/异体字', () => {
  const {api} = setup();
  assert.equal(api.normName(' 王· 芳 '), '王芳');
  assert.equal(api.normName('ＡＢ'), 'AB');
  assert.equal(api.normName('张〇'), '张零');
  assert.equal(api.normName('李峯'), '李峰');
});

test('nameScore：全等=3；形近单字差=2；普通两字名一字差不给建议', () => {
  const {api} = setup();
  assert.equal(api.nameScore('张三','张三'), 3);
  assert.equal(api.nameScore('张 三','张三'), 3);
  assert.equal(api.nameScore('张曰','张日'), 2);        // 形近字对
  assert.equal(api.nameScore('王芳','王芬'), 0);        // 2 字名非形近差 → 很可能是两个人
  assert.equal(api.nameScore('刘一伟','刘一峰'), 2);     // 3 字名距离 1
  assert.equal(api.nameScore('欧阳静文','欧阳静斌'), 2); // 4 字名距离 1，同位≥2/3
  assert.equal(api.nameScore('王小明','李大华'), 0);
});

test('idRescue：等长仅 1 位形近数字差才救', () => {
  const {api} = setup();
  assert.equal(api.idRescue('1027','1021'), true);   // 7↔1
  assert.equal(api.idRescue('1027','1028'), false);  // 7↔8 不在形近表
  assert.equal(api.idRescue('1027','9999'), false);  // 差多位
  assert.equal(api.idRescue('12','13'), false);      // 太短不救
});

test('suggestFor：同名多候选标需核对；班级能收窄到唯一才给建议', () => {
  const {api} = setup();
  const roster = [
    {studentId:'2001',studentName:'刘洋',className:'3班'},
    {studentId:'2002',studentName:'刘洋',className:'5班'}
  ];
  const noCls = api.suggestFor({studentId:'',studentName:'刘洋',className:''}, roster);
  assert.equal(noCls.ambiguous, 2);
  const withCls = api.suggestFor({studentId:'',studentName:'刘洋',className:'5班'}, roster);
  assert.equal(withCls.studentId, '2002');
  assert.equal(withCls.kind, '姓名');
});

test('preview 疑似：默认不预填只给建议；autoAdopt 开才预填；学号精确命中不走模糊', () => {
  const {api,state,groups} = setup();
  const roster = api.parseCsv('学号,姓名,班级\n3001,王芳,3班\n3002,李四,3班\n');
  state.files = [
    {id:'x1',name:'缺号.png',result:{studentName:'王芳',className:'3班'}},
    {id:'x2',name:'形近号.png',result:{studentId:'3081'}},
    {id:'x3',name:'准号.png',result:{studentId:'3001'}}
  ];
  const off = api.preview(roster, groups());
  assert.equal(off.rows[0].status, '疑似·姓名命中');
  assert.equal(off.rows[0].suggested, '');
  assert.equal(off.rows[0].suggest.studentId, '3001');
  assert.equal(off.rows[1].status, '疑似·学号形近');
  assert.equal(off.suspect, 2);
  const on = api.preview(roster, groups(), true);
  assert.equal(on.rows[0].suggested, '3001');
  assert.equal(on.rows[2].status, '学号匹配');   // 精确命中优先，不算疑似
  assert.equal(on.rows[2].suggest, null);
});

test('autoAdopt 去重：两行疑似同一学号，只预填第一行', () => {
  const {api,state,groups} = setup();
  const roster = api.parseCsv('学号,姓名,班级\n3001,王芳,3班\n');
  state.files = [
    {id:'y1',name:'甲.png',result:{studentName:'王芳'}},
    {id:'y2',name:'乙.png',result:{studentId:'3081'}}
  ];
  const on = api.preview(roster, groups(), true);
  assert.equal(on.rows[0].suggested, '3001');
  assert.equal(on.rows[1].suggested, '', '同一学号不重复预填，保存时才不会撞车');
  assert.equal(on.rows[1].status, '疑似·学号形近', '状态仍是疑似，采纳按钮照常可用（此时会被 apply 拒）');
});

/* ---------------- 2.3.0 名册库 ---------------- */
test('名册库：上传入库即留痕，切换/改名/删除联动 state.roster 与存储键', () => {
  const {app,state,store} = setup();
  const students = [{studentId:'1',studentName:'甲',className:'2班'}];
  state.rosterLib = []; state.rosterActiveId = ''; state.roster = [];
  const e1 = app.rosterAddEntry(students, '二年一班名册.csv');
  assert.ok(e1 && e1.id, '入库返回条目');
  assert.equal(state.roster.length, 1, 'state.roster 指向生效名册');
  assert.equal(state.rosterActiveId, e1.id);
  assert.ok(store['answer-sheet-grader.roster-lib.v1'], '独立存储键已写');
  const e2 = app.rosterAddEntry([{studentId:'2',studentName:'乙',className:''}], 'x.csv');
  app.rosterSetActive(e1.id);
  assert.equal(state.roster[0].studentId, '1');
  assert.equal(app.rosterRenameEntry(e1.id, '  一班名  '), true);
  assert.equal(app.rosterActiveEntry().name, '一班名');
  assert.equal(app.rosterRemoveEntry(e2.id), true);
  assert.equal(state.rosterActiveId, e1.id, '删非生效条目不改 active');
  assert.equal(app.rosterRemoveEntry(e1.id), true);
  assert.equal(state.roster.length, 0, '删光生效条目后 roster 清空');
});

test('旧任务快照名册迁入库：同批人不复制，空数组不建条目', () => {
  const {app,state} = setup();
  state.rosterLib = []; state.rosterActiveId = ''; state.roster = [];
  app.rosterAdoptTaskCopy([{studentId:'9',studentName:'己',className:'1班'}], '任务名册');
  assert.equal(state.rosterLib.length, 1);
  assert.equal(state.rosterActiveId, state.rosterLib[0].id);
  app.rosterAdoptTaskCopy([{studentId:'9',studentName:'己',className:'1班'}], '又一份');
  assert.equal(state.rosterLib.length, 1, '同批人签名去重');
  app.rosterAdoptTaskCopy([], '空');
  app.rosterAdoptTaskCopy([{studentId:'',studentName:'缺号'}], '脏');
  assert.equal(state.rosterLib.length, 1);
});
