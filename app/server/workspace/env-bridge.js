'use strict';
const path = require('node:path');
const { safeDirectory, resolveSubPath } = require('../shared/paths');

function buildInjectedEnv(source, env = process.env) {
  const result = { ...env };
  if (!source) return result;
  const pathKey = Object.keys(result).find(k => /^path$/i.test(k)) || 'PATH';
  function append(key, value) {
    result[key] = [result[key], value].filter(Boolean).join(path.delimiter);
  }
  function directory(name) {
    try { return safeDirectory(resolveSubPath(source,name)); } catch { return null; }
  }
  const modules = directory('node_modules'), bin = directory('node_modules/.bin');
  if (modules) append('NODE_PATH',modules);
  if (bin) append(pathKey,bin);
  for (const name of ['.venv/Scripts','venv/Scripts','.venv/bin','venv/bin']) {
    const scripts = directory(name);
    if (!scripts) continue;
    append(pathKey,scripts);
    result.VIRTUAL_ENV = path.dirname(scripts);
    break;
  }
  return result;
}
module.exports = { buildInjectedEnv };
