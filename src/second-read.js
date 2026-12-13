'use strict';
const {earnedScore}=require('./grader');

function compute(q,rows) {
  const plan=q.pointPlan;
  if (!Array.isArray(plan)||!plan.length) return null;
  const error='评分点缺失、重名或分值异常，须人工核对';
  const values=new Map((rows||[]).map(b=>[b.name,b]));
  if (values.size!==plan.length || values.size!==rows.length ||
      new Set(plan.map(p=>p.name)).size!==plan.length) return {error};
  const breakdown=[];
  let penalty=0, missing=false;
  for (const p of plan) {
    const b=values.get(p.name), score=earnedScore(b?.score);
    if (!p.name || !(p.max>0) || score===null || score<0 || score>p.max) return {error};
    breakdown.push({...b,score,max:p.max,penalty:!!p.penalty});
    if (p.penalty) penalty+=score;
    if (p.required && !score) missing=true;
  }
  const picked=breakdown.filter(b=>!b.penalty).sort((a,b)=>b.score-a.score).slice(0,q.pickLimit||plan.length);
  for (const b of breakdown) b.counted=b.penalty||picked.includes(b);
  const sum=picked.reduce((n,b)=>n+b.score,0)-penalty;
  const cap=missing && Number.isFinite(q.requiredCap)?q.requiredCap:q.points;
  return {score:Math.max(0,Math.min(sum,cap,q.points)),breakdown};
}

async function assess(q,it,channel,ask) {
  const normalize=r=>{
    const calc=compute(q,r.breakdown);
    const score=calc?.score??earnedScore(r.score);
    return {score,reason:String(r.reason||''),breakdown:calc?.breakdown||r.breakdown,
      certainty:r.certainty,issue:calc?.error||((score===null||score<0||score>q.points)?'判分缺失或越界':'')};
  };
  const initial=normalize({score:it.aiScore,reason:it.aiReason,breakdown:it.aiBreakdown,certainty:it.aiCertainty});
  const apply=r=>{
    it.aiScore=r.score;it.aiReason=r.reason;it.aiBreakdown=r.breakdown;it.aiCertainty=r.certainty;
  };
  if (q.pointPlan?.length && !initial.issue) apply(initial);
  if (initial.issue) it.reviewIssue=initial.issue;
  const risk=it.uncertain || initial.issue || it.scoreConflict || it.confidence<0.75 ||
    (initial.certainty!=null && initial.certainty<.75) || (initial.score===0 && String(it.answer||'').length>10);
  if (channel.reviewMode!=='strict' && !(channel.reviewMode==='balanced' && risk)) return;
  it.assessments=[{...initial,role:'初评'}];
  const read=async(c,role)=>{
    const next={...normalize(await ask(c,role)),role};
    it.assessments.push(next);
    if (next.issue) throw new Error(next.issue);
    return next;
  };
  try {
    const second=await read(channel.reviewer||channel,'复评');
    if (initial.issue) {
      apply(second);it.reviewIssue='初评异常，暂取复评，请核对';return;
    }
    const gap=Math.abs(initial.score-second.score);
    if (gap>(channel.reviewGap??2)) {
      if (channel.arbiter) apply(await read(channel.arbiter,'仲裁'));
      else it.reviewIssue='两评差异超过阈值，保留初评，等待教师裁决';
    }
  } catch(e) {
    if (e.name==='AbortError') throw e;
    it.reviewIssue='复评或仲裁未完成，保留初评，请人工核对';
  }
}
module.exports={compute,assess};
