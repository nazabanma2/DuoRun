'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {atomicWrite} = require('../../app/server/shared/atomic-file');
const {createProviderCache} = require('../../app/server/providers/cache');

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'duorun-atomic-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  return root;
}

test('failed writes and failed renames leave the old data intact with no temporary file',t=>{
  const dir = temporary(t), file = path.join(dir,'记录.json');
  atomicWrite(file,'original');
  const write = fs.writeFileSync;
  const failed = t.mock.method(fs,'writeFileSync',(fd,data)=>{
    write(fd,data.slice(0,1));
    throw Error('disk full');
  });
  assert.throws(()=>atomicWrite(file,'next'),/disk full/);
  failed.mock.restore();
  assert.equal(fs.readFileSync(file,'utf8'),'original');
  assert.deepEqual(fs.readdirSync(dir),['记录.json']);
  const locked = t.mock.method(fs,'renameSync',()=>{ throw Error('locked'); });
  assert.throws(()=>atomicWrite(file,'next'),/locked/);
  locked.mock.restore();
  assert.equal(fs.readFileSync(file,'utf8'),'original');
  assert.deepEqual(fs.readdirSync(dir),['记录.json']);
  atomicWrite(file,'after recovery');
  assert.equal(fs.readFileSync(file,'utf8'),'after recovery');
});

test('provider cache refuses hard-linked files and redirected parent directories',t=>{
  const dir = temporary(t), target = path.join(dir,'safe');
  fs.mkdirSync(target);
  const file = path.join(target,'provider-cache.json');
  const cache = createProviderCache(file);
  cache.writeProvider('agy',{fingerprint:'valid'});
  assert.equal(cache.read().agy.fingerprint,'valid');
  const linked = path.join(dir,'linked');
  fs.symlinkSync(target,linked,'junction');
  const redirected = createProviderCache(path.join(linked,'provider-cache.json'));
  assert.deepEqual(redirected.read(),{});
  redirected.writeProvider('agy',{fingerprint:'unexpected'});
  assert.equal(cache.read().agy.fingerprint,'valid');
  const alias = path.join(dir,'alias');
  fs.linkSync(file,alias);
  assert.deepEqual(cache.read(),{});
  cache.writeProvider('agy',{fingerprint:'unexpected'});
  assert.throws(()=>atomicWrite(file,'unexpected'),/链接/);
  assert.equal(fs.statSync(file).nlink,2);
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).providers.agy.fingerprint,'valid');
});
