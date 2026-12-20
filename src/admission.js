// Bound the number of booking transactions competing for the ten pool slots.
export function createGate(limit=8, capacity=256, timeout=10000) {
  let active=0;
  const queue=new Set();
  return function enter(response) {
    return new Promise((resolve,reject)=>{
      const deadline=performance.now()+timeout;
      function cancel(reason) {
        queue.delete(grant);
        clearTimeout(timer);
        response.off('close',closed);
        reject(Object.assign(new Error('Booking service busy'),{status:503,reason}));
      }
      const closed=()=>cancel('disconnected');
      let timer;
      function grant() {
        queue.delete(grant);
        clearTimeout(timer);
        response.off('close',closed);
        if(response.destroyed) return closed();
        if(performance.now()>=deadline) return cancel('expired');
        active++;
        let released=false;
        resolve(()=>{
          if(released) return;
          released=true;
          active--;
          while(active<limit && queue.size) queue.values().next().value();
        });
      }
      if(active<limit) return grant();
      if(queue.size>=capacity) return cancel('full');
      queue.add(grant);
      response.once('close',closed);
      timer=setTimeout(()=>cancel('expired'),timeout);
    });
  };
}

const enter=createGate();
export async function acquireBooking(pool,res) {
  const start=performance.now();
  let release;
  const stats=res.locals.booking={};
  try {
    if(!res.app.locals.trialControl) release=await enter(res);
    stats.queueMs=Math.round(performance.now()-start);
    stats.waiting=pool.waitingCount;
    const before=performance.now();
    let client;
    try { client=await pool.connect(); }
    catch(err) {
      stats.reason=err.message==='timeout exceeded when trying to connect'?'pool_timeout':'connect_error';
      if(res.app.locals.trialControl) throw err;
      throw Object.assign(new Error('Database temporarily unavailable'),{status:503});
    } finally { stats.poolMs=Math.round(performance.now()-before); }
    return {client,done(discard){try{client.release(discard);}finally{release?.();}}};
  } catch(err) {
    release?.();
    stats.reason ||= err.reason;
    if(err.status===503 && !res.destroyed) res.set('Retry-After','2');
    throw err;
  }
}
