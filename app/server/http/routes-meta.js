'use strict';
const { VERSION } = require('../shared/constants');
const { handleGlobalStream } = require('./sse');

async function routeMeta({key,req,res,reply,body,sessionManager:sm,providerRegistry:registry,desktop,folderPicker,legacyReader,offline}) {
  switch (key) {
    case 'GET /api/health': return reply({ok:true,version:VERSION,offline,activeRuns:sm.hasActiveRuns()});
    case 'GET /api/providers':
    case 'POST /api/providers/detect': {
      const force = req.method === 'POST';
      const probes = await registry.probeAll(force);
      const tools = Object.fromEntries(Object.entries(probes).map(([id,{bin,fingerprint,...info}])=>[id,info]));
      if (force) sm.notifyProviders();
      const apps = desktop.detectDesktopApps();
      const capabilities = Object.fromEntries(Object.entries(tools).map(([k,v])=>[k,v.capabilities]));
      return reply({tools,offline,capabilities,desktop:{agy:apps.agy,codex:apps.codex}});
    }
    case 'POST /api/models': return reply(await registry.listModels(body.provider,body.refresh===true));
    case 'POST /api/quota': return reply(await registry.getQuota(body.refresh===true));
    case 'POST /api/pick': return reply({path:await folderPicker.pickFolder(body.initial)});
    case 'GET /api/legacy': return reply({items:legacyReader.readLegacyHistory()});
    case 'POST /api/legacy/open': {
      const app = ['agy','codex'].includes(body.kind);
      const dir = legacyReader.resolveLegacyOpenDir(body.id,app ? 'projectDir':body.kind);
      if (app) desktop.openDesktopApp(body.kind,dir);
      else await desktop.openExplorer(dir);
      return reply({ok:true});
    }
    case 'POST /api/events/stream': return handleGlobalStream(req,res,{sessionManager:sm});
    default: return reply({error:'没有此接口'},404);
  }
}
module.exports = {routeMeta};
