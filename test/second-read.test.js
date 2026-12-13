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
