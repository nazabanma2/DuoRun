'use strict';

// One resource, one current request. A warm value is for display only.
// Forcing a refresh switches existing waiters to the new request and
// invalidates even a previous request still waiting for disk metadata.
function createRefreshSlot({initial,ttl,load,save,onChange}) {
  let value = initial, warm = initial !== undefined, at = 0, pending;

  async function refresh(job) {
    if (job !== pending) return;
    const previous = value;
    const current = () => pending === job;
    try {
      const next = await load(job.force,job.background ? previous : undefined);
      if (!current()) return;
      value = next;
      at = Date.now();
      await save?.(next,current);
      if (current() && job.background && onChange && JSON.stringify(next) !== JSON.stringify(previous)) {
        onChange();
      }
      return next;
    } finally {
      if (current()) pending = undefined;
    }
  }

  function read({force=false,verified=false}={}) {
    if (pending && (!force || pending.force)) {
      return pending.background && !verified ? Promise.resolve(value) : pending.promise;
    }
    if (!force && !warm && at && Date.now()-at < ttl) return Promise.resolve(value);
    const old = pending;
    const job = {force,background:warm && !force};
    warm = false;
    pending = job;
    job.promise = new Promise((resolve,reject)=>{ job.resolve = resolve; job.reject = reject; });
    // Resolve the old promise with its successor now. Merely racing the
    // two leaves a gap when the discarded operation finishes first.
    old?.resolve(job.promise);
    Promise.resolve().then(()=>refresh(job)).then(job.resolve,job.reject);
    if (!job.background || verified) return job.promise;
    job.promise.catch(()=>{});
    return Promise.resolve(value);
  }
  return {read,peek:()=>value,verified:()=>!!at && !pending};
}

// Cancelling a turn stops just that wait, not the shared probe.
async function waitForRefresh(promise,signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  let cancel;
  const cancelled = new Promise((_,reject)=>{ cancel=()=>reject(signal.reason); });
  signal.addEventListener('abort',cancel,{once:true});
  try { return await Promise.race([promise,cancelled]); }
  finally { signal.removeEventListener('abort',cancel); }
}
module.exports = { createRefreshSlot, waitForRefresh };
