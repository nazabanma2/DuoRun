'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { resolveSubPath } = require('../shared/paths');
const { atomicWrite } = require('../shared/atomic-file');
const { clean } = require('../shared/redact');

const SCHEMA_VERSION = 1;

function sanitizeCapabilities(caps) {
  if (!caps || typeof caps !== 'object') return null;
  return {
    supportsReadOnly: caps.supportsReadOnly === true,
    supportsDev: caps.supportsDev === true,
    supportsMcpConfig: caps.supportsMcpConfig === true,
    supportsNetworkToggle: caps.supportsNetworkToggle === true,
    supportsResume: caps.supportsResume === true,
    reasons: Array.isArray(caps.reasons) ? caps.reasons.slice(0, 12).map(r => clean(String(r)).slice(0, 200)) : [],
  };
}

function sanitizeProbe(probe) {
  if (!probe || typeof probe !== 'object' || probe.ok !== true) return null;
  const capabilities = sanitizeCapabilities(probe.capabilities);
  if (!capabilities) return null;
  return {
    ok: true,
    version: clean(String(probe.version || '')).trim().slice(0, 80),
    auth: clean(String(probe.auth || '')).trim().slice(0, 32),
    authLabel: clean(String(probe.authLabel || '')).trim().slice(0, 64),
    text: clean(String(probe.text || '')).trim().slice(0, 200),
    capabilities,
  };
}

function sanitizeModelItem(item) {
  if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) return null;
  const id = clean(item.id).trim().slice(0, 120);
  if (!id || id !== item.id) return null;
  const out = {
    id,
    name: typeof item.name === 'string' ? clean(item.name).trim().slice(0, 120) || id : id,
  };
  if (Array.isArray(item.efforts) && item.efforts.length) {
    const efforts = item.efforts.filter(x => typeof x === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(x));
    if (efforts.length) out.efforts = [...new Set(efforts)];
  }
  if (item.family && typeof item.family === 'object' && typeof item.family.stem === 'string') {
    out.family = {
      stem: clean(item.family.stem).slice(0, 120),
      name: clean(String(item.family.name || '')).slice(0, 120),
      level: clean(String(item.family.level || '')).slice(0, 32),
    };
  }
  return out;
}

function sanitizeModels(models) {
  if (!models || typeof models !== 'object' || !Array.isArray(models.items) || !models.items.length) return null;
  const items = models.items.slice(0, 1000).map(sanitizeModelItem).filter(Boolean);
  if (!items.length) return null;
  return {
    items,
    at: Number.isFinite(models.at) ? Math.round(models.at) : Date.now(),
  };
}

function sanitizeBin(bin) {
  if (!Array.isArray(bin) || !bin.length || bin.length > 4) return null;
  if (!bin.every(x => typeof x === 'string' && x.length > 0 && x.length < 1024)) return null;
  return [...bin];
}

function createProviderCache(cacheFile = '') {
  function read() {
    if (!cacheFile) return {};
    try {
      const target = resolveSubPath(path.dirname(cacheFile),path.basename(cacheFile));
      const parsed = JSON.parse(fs.readFileSync(target,'utf8'));
      if (!parsed || parsed.schemaVersion !== SCHEMA_VERSION || !parsed.providers || typeof parsed.providers !== 'object') {
        return {};
      }
      const out = {};
      for (const id of ['agy', 'codex']) {
        const raw = parsed.providers[id];
        if (!raw || typeof raw !== 'object') continue;
        const fp = typeof raw.fingerprint === 'string' && raw.fingerprint.length <= 128 ? raw.fingerprint : '';
        if (!fp) continue;
        const entry = { fingerprint: fp };
        const bin = sanitizeBin(raw.bin);
        if (bin) entry.bin = bin;
        const probe = sanitizeProbe(raw.probe);
        if (probe) {
          entry.probe = probe;
          entry.probeAt = Number.isFinite(raw.probeAt) ? Math.round(raw.probeAt) : 0;
        }
        const models = sanitizeModels(raw.models);
        if (models) entry.models = models;
        out[id] = entry;
      }
      return out;
    } catch {
      return {};
    }
  }

  function writeProvider(id, patch) {
    if (!cacheFile || !['agy', 'codex'].includes(id) || !patch || typeof patch !== 'object') return;
    const fp = typeof patch.fingerprint === 'string' && patch.fingerprint.length <= 128 ? patch.fingerprint : '';
    if (!fp) return;
    const current = read();
    const prev = current[id] && current[id].fingerprint === fp ? current[id] : {};
    const next = { ...prev, fingerprint: fp };
    const bin = sanitizeBin(patch.bin);
    if (bin) next.bin = bin;
    if (patch.probe === null) {
      delete next.probe;
      delete next.probeAt;
    } else if (patch.probe) {
      const probe = sanitizeProbe(patch.probe);
      if (probe) {
        next.probe = probe;
        next.probeAt = Number.isFinite(patch.probeAt) ? Math.round(patch.probeAt) : Date.now();
      }
    }
    if (patch.models === null) delete next.models;
    else if (patch.models) {
      const models = sanitizeModels(patch.models);
      if (models) next.models = models;
    }
    current[id] = next;
    const payload = JSON.stringify({ schemaVersion: SCHEMA_VERSION, providers: current }, null, 2);
    try { atomicWrite(cacheFile,payload,{mode:0o600}); }
    catch { /* An unavailable cache must not block a live probe. */ }
  }

  return { read, writeProvider };
}

module.exports = { createProviderCache };
