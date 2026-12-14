'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const baseline = require('./ui-baseline.json');
const {loadApp} = require('./app-sandbox');
const {analyzeSheet} = require('../src/pipeline');
const pub = file => path.join(__dirname,'..','public',file);

test('Retain all upstream controls except explicitly retired mode and column controls',()=>{
  const html = fs.readFileSync(pub('index.html'),'utf8');
  const current = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));
  assert.deepEqual(baseline.ids.filter(id=>!current.has(id)),baseline.retired.slice().sort());
  assert.equal(fs.existsSync(pub('columns.js')),false);
  for(const name of ['desk','roster','reports','vision','recovery','policy']){
    assert.ok(html.includes('src="/'+name+'.js"'));
    new vm.Script(fs.readFileSync(pub(name+'.js'),'utf8'));
  }
});

for(const count of [1,50,150,500])test('Offline teacher regions to class analysis and workbook · '+count,async()=>{
  const {app}=loadApp();
  const state=vm.runInContext('state',app);
  vm.runInContext(fs.readFileSync(pub('reports.js'),'utf8'),app);
  const xlsx=app.window.Xlsx=require('../public/xlsx');
  const reports=app.window.WYReports;
  state.grading.questions=[{type:'ai',id:'16（1）',points:4,standard:'材料甲',rubric:{text:'说出材料甲'}}];
  for(let i=0;i<count;i++){
    const id=String(i).padStart(4,'0'), name='相同文件名.png';
    const sheet={id,name,columnMode:'region',regions:[1,2].map(part=>({
      qid:'16（1）',part,partCount:2,page:part,dataUrl:'data:image/png;base64,AA=='
    }))};
    const result=await analyzeSheet({sheet,channel:{channel:'demo'},grading:structuredClone(state.grading)});
    assert.equal(result.status,'done',JSON.stringify(result.error));
    assert.equal(result.regionResults.length,2);
    result.studentId=id;
    state.files.push({id,sheetId:id,name,status:'done',result});
  }
  const groups=app.buildAllGroups();
  assert.equal(new Set(groups.map(g=>app.corrKeyOf(g))).size,count);
  assert.equal(reports.summary().count,count);
  const sheets=reports.sheets();
  assert.equal(sheets.length,10);
  assert.equal(sheets[0].rows.length,count+1);
  const bytes=xlsx.build({sheets});
  assert.equal(bytes[0],80);
  assert.equal(bytes[1],75);
  console.log('SYNTHETIC',count,'workbook bytes',bytes.length);
});
