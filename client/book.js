const retryable = new Set([408,429,502,503,504]);
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));

function retryAfter(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value)*1000;
  const date=Date.parse(value);
  return Number.isFinite(date)?Math.max(0,date-Date.now()):0;
}

// Persist the caller's key before calling, including across page reloads.
export async function bookTickets({base, eventId, token, quantity, key},
  {send=fetch, wait=sleep, random=Math.random}={}) {
  if(typeof key!=='string'||!key.trim()||key.length>128) throw Error('Idempotency key required');
  const url=new URL('/api/events/'+encodeURIComponent(eventId)+'/bookings',base);
  const body=JSON.stringify({quantity});
  const attempts=[];
  const deadline=performance.now()+60000;
  for(let i=0;i<4;i++){
    let status,data,minimum=0;
    try {
      const response=await send(url,{
        method:'POST',redirect:'error',body,
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':key},
        signal:AbortSignal.timeout(Math.max(1,Math.min(15000,Math.floor(deadline-performance.now()))))
      });
      status=response.status;
      minimum=retryAfter(response.headers.get('Retry-After'));
      const text=await response.text();
      try { data=JSON.parse(text); } catch { data=null; }
    } catch(error) {
      if(error.name!=='TimeoutError' && !(error instanceof TypeError)) throw error;
      status=error.name==='TimeoutError'?'timeout':'network';
    }
    attempts.push(status);
    const ok=(status===200||status===201)&&Boolean(data?.id);
    const result={key,status,data,attempts,ok};
    if(ok||i===3||(!retryable.has(status)&&typeof status==='number')) return result;
    const delay=minimum+Math.floor(random()*1000*2**i);
    if(performance.now()+delay>=deadline) return result;
    await wait(delay);
    if(performance.now()>=deadline) return result;
  }
}
