const test=require('node:test');
const assert=require('node:assert/strict');
const {compute,assess}=require('../src/second-read');
const q={id:'16',points:6,pointPlan:[{name:'甲',max:4,required:true},{name:'乙',max:4},{name:'错',max:1,penalty:true}],pickLimit:1,requiredCap:2};
const points=[{name:'甲',score:4},{name:'乙',score:3},{name:'错',score:1}];
test('按最佳一项再扣分，必答缺失封顶，重复评分点不采信',()=>{
  assert.equal(compute(q,points).score,3);
  assert.equal(compute(q,[{...points[0],score:0},points[1],{...points[2],score:0}]).score,2);
  assert.equal(compute(q,[...points,points[0]]).error.length>0,true);
  assert.ok(compute(q,points.slice(0,1)).error);
});
test('严格独立复判、大分差交仲裁，保留三次得分',async()=>{
 const it={aiScore:1,answer:'abc'}, replies=[5,4];
 await assess({points:6},it,{reviewMode:'strict',reviewGap:2,arbiter:{}},async()=>({score:replies.shift()}));
 assert.deepEqual(it.assessments.map(a=>a.score),[1,5,4]);
 assert.equal(it.aiScore,4);
});
test('均衡只复核风险项，失败保留初评且标明',async()=>{
 const it={aiScore:3,answer:'abc',confidence:.99},mode={reviewMode:'balanced'};
 let called=0;
 const ask=async()=>{called++;throw new Error('offline')};
 await assess({points:6},it,mode,ask);
 assert.equal(called,0);
 it.uncertain=true;
 await assess({points:6},it,mode,ask);
 assert.equal(called,1);
 assert.ok(it.reviewIssue);
 assert.equal(it.aiScore,3);
});

test('低置信或声明不确定的作答要进入待核清单',()=>{
 const {gradeSheet}=require('../src/grader');
 for(const flags of [{confidence:.2},{confidence:1,uncertain:true}]){
  const r=gradeSheet([{id:'1',type:'ai',points:2}],[{qid:'1',answer:'甲',aiScore:2,...flags}]).results[0];
  assert.ok(r.needsAttention);
 }
});
test('缺失评分点分数不能被转换成真实零分',()=>{
 const bd=require('../src/pipeline').normalizeBreakdown(points.map((p,i)=>i?p:{name:'甲'}));
 assert.ok(compute(q,bd).error);
});
test('评分点原文不匹配或总分被重算时提醒核对',async()=>{
 const question={id:'1',points:2,pointPlan:[{name:'甲',max:2}]};
 for (const [score,evidence] of [[2,'乙'],[1,'甲']]){
  const it={answer:'甲',aiScore:score,aiBreakdown:[{name:'甲',score:2,evidence}]};
  await assess(question,it,{},null);
  assert.equal(it.aiScore,2);assert.ok(it.reviewIssue);
 }
});
test('判分结果带未转义引文仍能找回完整题号和分数',()=>{
 const raw='{"results":[{"qid":"1","score":2,"reason":"写了"朝聘"一词"}]}';
 const parse=require('../src/pipeline').parseGradingJson;
 assert.deepEqual(parse(raw).results[0],{qid:'1',score:2,reason:'写了"朝聘"一词',uncertain:true,repaired:true});
 assert.equal(parse('{"results":[{"qid":"1","score":0}]}').results[0].repaired,undefined);
});

test('允许带引号的多段真实证据，拒绝夹带不存在的原文',async()=>{
 for(const evidence of ['「甲」及「乙」','“甲”','「甲」及「丙」','编造「甲」']){
  const it={answer:'甲与乙',aiScore:2,aiBreakdown:[{name:'点',score:2,evidence}]};
  await assess({points:2,pointPlan:[{name:'点',max:2}]},it,{},null);
  assert.equal(!!it.reviewIssue,/丙|编造/.test(evidence));
 }
});
