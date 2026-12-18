export function createApiClient({token}={}) {
  if (!token) {
    token = location.hash.slice(1) || sessionStorage.duokey;
    history.replaceState(null,'','/');
    if (!/^[a-f0-9]{48}$/.test(token || '')) throw Error('请通过 DuoRun 桌面图标或启动窗口重新打开页面');
    sessionStorage.duokey = token;
  }
  function request(path,opts) {
    if (!path.startsWith('/api/')) throw Error('无效请求路径');
    return fetch(path,{...opts,redirect:'error',headers:{...opts.headers,'X-DuoRun':token}});
  }
  async function json(path,method,body,headers) {
    const response = await request(path,{method,headers:headers || {'Content-Type':'application/json'},
      body:headers ? body : JSON.stringify(body)});
    const result = await response.json();
    if (!response.ok) throw Object.assign(Error(result.error || '请求失败'),{status:response.status,data:result});
    return result;
  }
  async function openStream(path,{lastEventId=0,signal,onEvent,onError,onOpen}) {
    let cursor = lastEventId, delay = 600;
    while (!signal?.aborted) {
      let reader;
      try {
        const response = await request(path,{method:'POST',signal,headers:{
          'Last-Event-Id':String(cursor),'Content-Type':'application/json'},body:'{}'});
        if (!response.ok) throw Object.assign(Error('事件流连接失败'),{status:response.status});
        onOpen?.();
        delay = 600;
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!signal?.aborted) {
          const {done,value} = await reader.read();
          if (done) break;
          const frames = (buffer + decoder.decode(value,{stream:true})).replace(/\r\n/g,'\n').split('\n\n');
          buffer = frames.pop();
          for (const frame of frames) {
            const lines = frame.split('\n');
            const data = lines.filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
            if (!data || signal?.aborted) continue;
            const seq = Number(frame.match(/^id:\s*(\d+)/m)?.[1]);
            if (seq && seq <= cursor) continue;
            const event = JSON.parse(data);
            event.type ||= frame.match(/^event:\s*(\S+)/m)?.[1];
            onEvent(event);
            if (seq) cursor = seq;
          }
        }
      } catch (e) {
        if (signal?.aborted || e.name === 'AbortError') return;
        onError?.(e);
        if ([403,404].includes(e.status)) return;
      } finally { await reader?.cancel().catch(()=>{}); }
      if (signal?.aborted) return;
      await new Promise(resolve=>setTimeout(resolve,delay));
      delay = Math.min(delay*2,10000);
    }
  }
  return {get:path=>json(path,'GET'),post:(path,body={})=>json(path,'POST',body),
    del:(path,body={})=>json(path,'DELETE',body),openStream,
    uploadAttachment:(id,file)=>json('/api/sessions/'+id+'/attachments','POST',file,
      {'Content-Type':file.type || 'application/octet-stream','X-File-Name':encodeURIComponent(file.name)})};
}
