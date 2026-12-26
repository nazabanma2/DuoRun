'use strict';
const { safeDirectory } = require('../shared/paths');

async function routeWorkspace({action,req,id,url,body,reply,desktop,workspaceManager,sessionManager:sm}) {
  if (action === 'browse' && !id && req.method === 'POST')
    return reply(workspaceManager.browseSource(body.source,body.relDir));
  if (action === 'diff' && req.method === 'GET')
    return reply(await sm.getDiff(id,{file:url.searchParams.get('file') || undefined,
      previewId:url.searchParams.get('previewId') || undefined}));
  if (req.method === 'POST') {
    if (action === 'apply' || action === 'rollback') {
      if (body.confirm !== true) throw Error('请核对差异并明确确认');
      const result = await sm[action](id,body);
      return reply(result,result.ok === false ? 409:200);
    }
    if (action === 'open-desktop' || action === 'open-dir') {
      const ws = sm.workspace(id);
      workspaceManager.validate(ws);
      const target = body.target === 'source' ? 'source' : 'work';
      if (target === 'source' && !ws.sourceDir) throw Error('空白工作区没有关联的原目录');
      const dir = safeDirectory(target === 'source' ? ws.sourceDir : ws.workDir);
      if (action === 'open-dir' || body.kind === 'explorer') await desktop.openExplorer(dir);
      else desktop.openDesktopApp(body.kind,dir);
      return reply({ok:true,dir,target});
    }
  }
  return reply({error:'没有此接口'},404);
}
module.exports = {routeWorkspace};
