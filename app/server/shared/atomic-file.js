'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ensureDirectory, resolveSubPath } = require('./paths');

// A sibling temporary file keeps replacement on one volume. Only remove a
// temporary file we created ourselves, including after a partial write.
function atomicWrite(file,data,{mode}={}) {
  const parent = ensureDirectory(path.dirname(file));
  const target = resolveSubPath(parent,path.basename(file));
  if (data === null) return fs.unlinkSync(target);
  const tmp = path.join(parent,'.duorun-' + randomUUID() + '.tmp');
  const permissions = mode ?? fs.statSync(target,{throwIfNoEntry:false})?.mode ?? 0o600;
  const fd = fs.openSync(tmp,'wx',permissions);
  try {
    try { fs.writeFileSync(fd,data); }
    finally { fs.closeSync(fd); }
    fs.renameSync(tmp,target);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch {}
    throw error;
  }
}
module.exports = { atomicWrite };
