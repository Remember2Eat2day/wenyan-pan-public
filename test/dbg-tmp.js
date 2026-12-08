const CDP_PORT = 9355, APP_URL = 'http://127.0.0.1:5218/';
function getJSON(url){return new Promise((res,rej)=>{require('http').get(url,r=>{let t='';r.on('data',c=>t+=c);r.on('end',()=>res(JSON.parse(t)));}).on('error',rej);});}
class Cdp{constructor(ws){this.ws=ws;this.id=0;this.pending=new Map();}
static async connect(url){const ws=new WebSocket(url);await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});const c=new Cdp(ws);ws.onmessage=m=>{const msg=JSON.parse(m.data);if(msg.id&&c.pending.has(msg.id)){const{resolve,reject}=c.pending.get(msg.id);c.pending.delete(msg.id);msg.error?reject(new Error(msg.error.message)):resolve(msg.result);}};return c;}
send(method,params){const id=++this.id;return new Promise((res,rej)=>{this.pending.set(id,{resolve:res,reject:rej});this.ws.send(JSON.stringify({id,method,params}));});}
async eval(e){const r=await this.send('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});if(r.exceptionDetails){const d=r.exceptionDetails;throw new Error((d.exception&&(d.exception.description||d.exception.value)||d.text));}return r.result.value;}}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  const list=await getJSON('http://127.0.0.1:9355/json');
  const page=list.find(x=>x.type==='page'&&x.url.indexOf(APP_URL)>=0)||list.find(x=>x.type==='page');
  const cdp=await Cdp.connect(page.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  console.log(await cdp.eval(`JSON.stringify({
    files: state.files.map(f=>({name:f.name,status:f.status,hasResult:!!f.result,resultKeys:f.result?Object.keys(f.result).slice(0,8):null})),
    stage: state.runStage,
    notice: (document.querySelector('#runNotice')||{}).textContent||'',
    channel: state.channel.channel,
    qcount: state.grading.questions.length
  })`));
})().catch(e=>{console.error('ERR',e.message);process.exit(1);});
