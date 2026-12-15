'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Vision = require('../public/vision');
const Omr = require('../public/omr');

function sheet(width = 400, height = 200, bg = 255) {
  const calls = [];
  const pixels = new Uint8ClampedArray(width * height).fill(bg);
  function paint(x, y, w, h, v = 10) {
    for (let j = y; j < y + h; j++) pixels.fill(v, j * width + x, j * width + x + w);
  }
  function getImageData(x, y, w, h) {
    calls.push({x,y,w,h});
    const data = new Uint8ClampedArray(w * h * 4);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const k = (j * w + i) * 4;
      data[k] = data[k+1] = data[k+2] = pixels[(j+y)*width+i+x];
      data[k+3] = 255;
    }
    return { data, width:w, height:h };
  }
  return { width, height, paint, calls, getContext: () => ({ getImageData }) };
}
const box = Object.freeze({qid:'7', page:1, x:.25,y:.25,w:.5,h:.5});
const grid = {x:0,y:0,w:1,h:1};
const opt = {layout:{columns:1,rowsPerColumn:1,labelRatio:0,gapRatio:0}};

test('never infers an answer region, caches by source and box, warns on blank / dark scans', async () => {
  const cv = sheet();
  await assert.rejects(() => Vision.inspect(cv,null));
  const result = await Vision.inspect(cv,box);
  assert.ok(result.blank && result.warnings.length);
  assert.ok(!result.lowQuality);
  assert.deepEqual(await Vision.inspect(cv,box),result);
  assert.equal(cv.calls.length,1);
  assert.ok(cv.calls[0].w < cv.width && cv.calls[0].h < cv.height);
  const dark = await Vision.inspect(sheet(400,200,60),box);
  assert.ok(dark.lowQuality && !dark.blank);
});

test('local extension follows edge strokes, respects neighbors and fixed padding', async () => {
  const cv = sheet();
  cv.paint(285,84,29,8);
  const a = await Vision.inspect(cv,box,{adaptive:true});
  assert.ok(a.adjusted && a.edge && !a.blank);
  assert.ok((a.region.x+a.region.w)*400 >= 314);
  const b = await Vision.inspect(cv,box,{adaptive:false});
  assert.ok(Math.abs((b.region.x+b.region.w)*400-308)<.01);
  const c = await Vision.inspect(cv,box,{adaptive:true,neighbors:[box,{...box,x:.755,w:.2}]});
  assert.ok((c.region.x+c.region.w)*400 <= 302.001);
  assert.equal(c.region.qid,'7');
  const overlap = await Vision.inspect(cv,box,{neighbors:[box,{...box,qid:'9',x:.71,w:.22}]});
  assert.deepEqual(overlap.region,box);
  // 2.5.x：重叠不再产生任何提示（停止扩边的保护行为保留，由上一行断言）
  assert.ok(!overlap.warnings.some((w) => /重叠|贴边/.test(w)), '重叠/贴边提示已彻底移除');
  const otherPage = await Vision.inspect(cv,box,{neighbors:[box,{...box,page:2}]});
  assert.deepEqual(otherPage,a);
  assert.equal(box.w,.5);
});

test('gray 2B fully covering the center still has a visible paper margin', async () => {
  const cv = sheet();
  cv.paint(115,30,70,140,130);
  const result = await Vision.detectOmr(cv,1,4,grid,opt);
  assert.equal(result.detections[0].answer,'B');
  assert.deepEqual(result,Omr.detectFromCanvas(cv,1,4,grid,opt));
});

test('faint marks, borderline rivals and unreadable cells are not guessed', () => {
  const cv = sheet();
  cv.paint(115,30,70,140,193);
  const d = Omr.detectFromCanvas(cv,1,4,grid,opt).detections[0];
  assert.equal(d.status,'uncertain');
  assert.equal(d.answer,'');
  assert.equal(Omr.pickAnswer([.44,.40,.1,.1],4).status,'uncertain');
  assert.equal(Omr.pickAnswers([.37,.11,.08,.04],4).status,'uncertain');
  assert.equal(Omr.pickAnswers([.95,.49,.08,.04],4).status,'uncertain');
  const broken = {width:400,height:200,getContext:()=>({getImageData(){throw Error('read');}})};
  assert.equal(Omr.detectFromCanvas(broken,1,4,grid,opt).detections[0].status,'uncertain');
  assert.equal(Omr.detectFromCanvas(sheet(12,5),1,4,grid,opt).detections[0].status,'uncertain');
  const result = Omr.buildOmrResult({keyAnswers:['B'],points:[2],detections:[d]});
  assert.equal(result.results[0].needsAttention,true);
  assert.equal(result.total,0);
});

test('real worker thread reads only the selected grid and falls back on failure', async t => {
  const {Worker} = require('node:worker_threads');
  const original = global.Worker;
  const script = require.resolve('../public/vision.js');
  let thread, completed = 0, broken = false;
  t.after(async () => {
    if (original) global.Worker = original;
    else delete global.Worker;
    if (thread) await thread.terminate();
  });
  // Adapt just the browser transport so the worker entrypoint runs unchanged.
  global.Worker = class {
    constructor(url) {
      assert.equal(url,'vision.js');
      thread = new Worker(`
        const {parentPort,workerData} = require('node:worker_threads');
        global.self = global;
        global.importScripts = url => { global.OmrCore = require(require('node:path').join(require('node:path').dirname(workerData),url)); };
        global.postMessage = result => parentPort.postMessage(result);
        require(workerData);
        parentPort.on('message', data => global.onmessage({data}));
      `, {eval:true,workerData:script});
      thread.on('message',data=>{completed++;this.onmessage({data});});
      thread.on('error',err=>this.onerror(err));
    }
    postMessage(data,transfer) {
      if (broken) return this.onerror(Error('blocked'));
      thread.postMessage(data,transfer);
    }
    terminate() { thread.terminate(); }
  };
  const cv = sheet();
  cv.paint(157,67,36,65,112);
  const expected = Omr.detectFromCanvas(cv,1,4,box,opt);
  cv.calls.length = 0;
  assert.deepEqual(await Vision.detectOmr(cv,1,4,box,opt),expected);
  assert.deepEqual(cv.calls,[{x:100,y:50,w:200,h:100}]);
  assert.equal((await Vision.inspect(cv,box)).blank,false);
  assert.equal(completed,2);
  broken = true;
  assert.deepEqual(await Vision.detectOmr(cv,1,4,box,opt),expected);
  assert.equal(completed,2);
});

test('small printed grids reject thin outlines even when the sampling stride hits every line', () => {
  const cv = sheet(176,26);
  for (let x=0;x<176;x+=44) {
    for (const y of [6,12,18]) cv.paint(x+8,y,28,2,70);
    for (const dx of [10,20,30]) cv.paint(x+dx,6,2,14,70);
  }
  const read = () => Omr.detectFromCanvas(cv,1,4,grid,opt).detections[0];
  assert.equal(read().answer,'');
  cv.paint(96,5,28,17,85);
  assert.equal(read().answer,'C');
  cv.paint(52,5,28,17,85);
  assert.equal(read().answer,'');
  const multi = sheet(176,26);
  multi.paint(96,5,28,17,85);
  multi.paint(52,5,28,17,85);
  assert.deepEqual(Omr.detectFromCanvas(multi,1,4,grid,{...opt,multiFlags:[true]}).detections[0].answers,['B','C']);
});
test('optional single choice template is bounded and ignores unrelated settings', () => {
  const part = {...grid,page:1,questionCount:3,columns:1,optionCount:4};
  const data = {answerKey:'DAA',regions:[part],points:1.5,labelRatio:.2,groupId:'other'};
  const valid = Omr.singleChoiceTemplate(data);
  assert.equal(valid.questionCount,3);
  assert.deepEqual(valid.scores,[1.5,1.5,1.5]);
  assert.equal(valid.groupId,undefined);
  for(const patch of [{answerKey:'DA'},{answerKey:'DEA'},{regions:[{...part,x:0.1}]},{points:-1},{labelRatio:0.7}])
    assert.equal(Omr.singleChoiceTemplate({...data,...patch}),null);
});
