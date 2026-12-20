// Run only against an authorized test deployment and disposable event.
const {BASE_URL,EVENT_ID,TOKEN,USERS='10',REQUESTS='1'}=process.env;
if(!BASE_URL||!EVENT_ID||!TOKEN)throw new Error('Set BASE_URL, EVENT_ID and TOKEN');
const latencies=[],counts={};let cursor=0;
const start=performance.now();
await Promise.all(Array.from({length:Number(USERS)},async()=>{
 for(let i=0;i<Number(REQUESTS);i++){
  const n=cursor++,t=performance.now();
  try{
   const r=await fetch(BASE_URL+'/api/events/'+EVENT_ID+'/bookings',{method:'POST',headers:{Authorization:'Bearer '+TOKEN,'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({quantity:1}),signal:AbortSignal.timeout(15000)});
   counts[r.status]=(counts[r.status]||0)+1;
   await r.arrayBuffer();
  }catch{counts.error=(counts.error||0)+1;}
  latencies.push(performance.now()-t);
 }
}));
latencies.sort((a,b)=>a-b);
console.log(JSON.stringify({users:Number(USERS),requests:latencies.length,counts,elapsedMs:performance.now()-start,p95Ms:latencies[Math.ceil(latencies.length*.95)-1]},null,2));
