'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { LEGACY_JOBS_DIR, LEGACY_PROJECTS_DIR } = require('../shared/constants');
const { clean } = require('../shared/redact');
const { safeDirectory, resolveSubPath } = require('../shared/paths');

function entries(root) {
  try { return fs.readdirSync(safeDirectory(root)); } catch { return []; }
}
function read(root,name) {
  const file = resolveSubPath(root,name);
  if (!fs.existsSync(file) || fs.statSync(file).size > 16*1024*1024) return null;
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function readLegacyHistory({jobsDir=LEGACY_JOBS_DIR,projectsDir=LEGACY_PROJECTS_DIR}={}) {
  const map = new Map();
  for (const name of entries(jobsDir)) {
    if (!/^[0-9a-f]{32}(?:\.recycled)?\.json$/.test(name)) continue;
    try {
      const job = read(jobsDir,name);
      if (!job || job.id !== name.slice(0,32)) continue;
      map.set(job.id,{id:job.id,title:clean(job.input?.task || job.id).slice(0,120),
        phase:clean(job.view?.phase),archived:name.includes('.recycled.'),updatedAt:job.updated || job.created,
        dir:'',projectDir:'',changesTotal:Number(job.view?.changes?.total || 0),source:'v1'});
    } catch { /* Damaged or linked v1 records are never repaired in place. */ }
  }
  for (const name of entries(projectsDir)) {
    try {
      const dir = safeDirectory(resolveSubPath(projectsDir,name));
      const projectDir = safeDirectory(resolveSubPath(dir,'project'));
      const data = read(dir,'任务元数据.json') || {};
      const id = data.jobId || name.match(/^duorun-([a-f0-9]{32})$/)?.[1] ||
        createHash('sha256').update(name).digest('hex').slice(0,32);
      if (!/^[a-f0-9]{32}$/.test(id)) continue;
      map.set(id,{id,title:clean(data.taskSummary || name),phase:clean(data.phase),updatedAt:fs.statSync(dir).mtimeMs,
        changesTotal:Number(data.changesTotal || 0),source:'v1',...map.get(id),dir,projectDir});
    } catch { /* Do not follow redirects. */ }
  }
  return [...map.values()].sort((a,b)=>b.updatedAt-a.updatedAt);
}
function resolveLegacyOpenDir(id,kind,opts) {
  if (!['dir','projectDir'].includes(kind)) throw Error('无效目录类型');
  const dir = readLegacyHistory(opts).find(x => x.id === id)?.[kind];
  if (!dir) throw Error('未找到旧版项目');
  return safeDirectory(dir);
}
module.exports = { readLegacyHistory, resolveLegacyOpenDir };
