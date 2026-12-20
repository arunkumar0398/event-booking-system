// Per-process fixed windows. No reliance on client-supplied forwarding headers.
export function limit(max, key) {
  const counters = new Map();
  let expires = 0;
  return (req,res,next) => {
    const now = Date.now();
    if (now >= expires) {
      counters.clear();
      expires = now + 60000;
    }
    const id = key(req);
    const count = counters.get(id) || 0;
    if (count >= max || (!count && counters.size >= 20000)) {
      res.set('Retry-After',String(Math.ceil((expires-now)/1000)));
      return res.status(429).json({error:'Too many requests'});
    }
    counters.set(id,count+1);
    return next();
  };
}
