'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { resolveSubPath } = require('../shared/paths');
const { clean } = require('../shared/redact');
const { createSecurity } = require('./security');
const { routeMeta } = require('./routes-meta');
const { routeSessions } = require('./routes-sessions');
const { routeWorkspace } = require('./routes-workspace');

const types = { '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.ico':'image/x-icon','.png':'image/png','.svg':'image/svg+xml' };
function serveStatic(res,uiDir,pathname) {
  const rel = pathname === '/' ? 'index.html':pathname.slice(1);
  if (!/^(?:index\.html|DuoRun\.ico|styles\/[\w-]+\.css|modules\/[\w-]+\.js|vendor\/[\w-]+\.js|assets\/[\w-]+\.(?:png|svg))$/.test(rel))
    return res.writeHead(404).end();
  try {
    const data = fs.readFileSync(resolveSubPath(uiDir,rel));
    res.writeHead(200,{'Content-Type':types[path.extname(rel)]});
    res.end(data);
  } catch { res.writeHead(404).end(); }
}
function createHttpServer(options) {
  const deps = {desktop:require('../platform/desktop'),folderPicker:require('../platform/folder-picker'),
    legacyReader:require('../session/legacy-reader'),...options};
  const getHost = () => '127.0.0.1:'+server.address().port;
  const sec = createSecurity({token:options.token,getHost});
  const server = http.createServer(async (req,res) => {
    sec.applyHeaders(res);
    const reply = (value,status=200)=>sec.replyJson(res,status,value);
    try {
      const host = getHost();
      if (req.headers.host !== host || !/^\/(?!\/)/.test(req.url) || /\\|%2[eF]|%5c|\.\./i.test(req.url.split('?')[0]))
        return reply({error:'拒绝访问'},403);
      const url = new URL(req.url,'http://'+host);
      const pathname = url.pathname;
      if (!pathname.startsWith('/api/')) {
        if (req.method === 'GET') return serveStatic(res,deps.uiDir,pathname);
        return reply({error:'未找到'},404);
      }
      const access = sec.verifyApiRequest(req);
      if (!access.ok || url.searchParams.has('token')) return reply({error:'访问被拒绝'},403);
      const session = pathname.match(/^\/api\/sessions(?:\/([a-f0-9]{32})(?:\/([a-z-]+))?)?$/);
      const id = session?.[1], action = session?.[2];
      const body = req.method === 'GET' ? {} : action === 'attachments' && req.method === 'POST' ?
        await sec.readBinaryBody(req) : await sec.readJsonBody(req);
      const ctx = { ...deps,key:req.method+' '+pathname,url,req,res,body,id,action,reply };
      if (session) await routeSessions(ctx);
      else if (pathname === '/api/workspace/browse') await routeWorkspace({...ctx,action:'browse'});
      else await routeMeta(ctx);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const status = [400,403,404,409,413].includes(error.status) ? error.status : 400;
      reply({error:clean(error.message).replaceAll(options.token,'[已隐藏]').slice(0,600)},status);
    }
  });
  server.getHost = getHost;
  return server;
}
module.exports = {createHttpServer};
