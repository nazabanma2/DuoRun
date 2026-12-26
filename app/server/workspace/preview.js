'use strict';
const { randomUUID } = require('node:crypto');
const { compareForApply, summarize } = require('./git');
const { signature } = require('./apply-engine');

function expired() {
  throw Object.assign(Error('原项目、工作区或预览已变化，请重新查看差异并确认'),{status:409});
}
function fingerprints(ws,name) {
  return {before:signature(ws.sourceDir,name),after:signature(ws.workDir,name)};
}
function matches(expected,current) {
  return expected && expected.before === current.before && expected.after === current.after;
}

function createPreviewStore() {
  const records = new Map();

  // Reserve the generation before Git yields. A late response cannot restore a
  // preview discarded by a refresh, cleanup, apply or rollback.
  async function review(ws,opts,loadNames) {
    const key = ws.sessionId, previous = records.get(key);
    if (opts.previewId && opts.previewId !== previous?.id) expired();
    const expand = !!(opts.file && previous);
    if (expand && !previous.ready) expired();
    const record = expand ? previous : {
      id:randomUUID(),items:new Map(),reviewed:new Set(),requiresId:!!previous,ready:false
    };
    records.set(key,record);
    const diff = await loadNames();
    if (expand && !diff.files.length) expired();
    const files = [];
    for (const {path:name} of diff.files) {
      if (records.get(key) !== record) expired();
      const hashes = fingerprints(ws,name);
      if (expand && !matches(record.items.get(name),hashes)) expired();
      if (hashes.before === hashes.after) continue;
      const file = await compareForApply(ws,name,hashes,opts);
      if (!matches(hashes,fingerprints(ws,name))) expired();
      files.push(file);
      if (!expand) record.items.set(name,hashes);
      if (!file.tooLarge || opts.file) record.reviewed.add(name);
    }
    if (records.get(key) !== record) expired();
    record.ready = true;
    return {...summarize(files),previewId:record.id};
  }

  function verify(id,previewId,items) {
    const record = records.get(id);
    // Older clients omit the ID. Accept only an unambiguous first preview.
    if (!record?.ready || ((previewId || record.requiresId) && previewId !== record.id)) expired();
    for (const item of items) {
      if (!record.reviewed.has(item.path) || !matches(record.items.get(item.path),item)) expired();
    }
  }
  return {review,verify,discard:id=>records.delete(id)};
}
module.exports = { createPreviewStore };
