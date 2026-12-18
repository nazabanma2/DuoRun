'use strict';
const { handleSessionStream } = require('./sse');
const { routeWorkspace } = require('./routes-workspace');

const turns = new Map([['messages','sendDirectTurn'],['relay','startRelay'],
  ['approve-plan','approvePlan'],['resolve-decision','resolveDecision']]);

async function routeSessions(ctx) {
  const {req,res,id,action,body,reply,sessionManager:sm} = ctx;
  if (!action) {
    if (req.method === 'GET') return reply(id ? sm.getSession(id) : {sessions:sm.listSessions()});
    if (!id && req.method === 'POST') return reply({meta:await sm.createSession(body)},201);
    if (id && req.method === 'DELETE') {
      if (body.cleanupWorkspace === 'delete' && body.confirm !== true) throw Error('请明确确认清理工作区');
      return reply(await sm.deleteSession(id,body));
    }
  }
  if (req.method === 'POST' && id) {
    if (turns.has(action)) {
      // Dispatch validates synchronously. Runtime errors are persisted and sent over SSE.
      sm.dispatch(id,turns.get(action),body).catch(()=>{});
      return action === 'messages' || action === 'relay' ? reply({started:true},202) : reply({ok:true});
    }
    if (action === 'stream') return handleSessionStream(req,res,{sessionManager:sm,sessionId:id});
    if (action === 'cancel') { sm.cancelSession(id); return reply({ok:true}); }
    if (action === 'attachments') {
      const filename = decodeURIComponent(req.headers['x-file-name'] || 'file');
      const attachment = sm.saveAttachment(id,{filename,mime:req.headers['content-type'],buffer:body});
      return reply({attachment},201);
    }
  }
  return routeWorkspace(ctx);
}
module.exports = {routeSessions};
