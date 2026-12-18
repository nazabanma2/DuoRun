'use strict';
const path = require('node:path');
const os = require('node:os');

const VERSION = '2.2.0';
const WIN = process.platform === 'win32';
const APP_ROOT = path.resolve(__dirname, '../../..');
const DATA_ROOT = path.resolve(process.env.DUORUN_DATA_DIR || path.join(os.homedir(), '.duorun'));
const SESSIONS_DIR = path.join(DATA_ROOT, 'sessions');
const WORKSPACES_DIR = path.join(DATA_ROOT, 'workspaces');
const LEGACY_JOBS_DIR = path.join(os.homedir(), '.duorun-jobs');
const LEGACY_PROJECTS_DIR = path.join(os.homedir(), 'DuoRun-Projects');
const LIMITS = Object.freeze({
  MAX_MESSAGE_CHARS: 50000, MAX_JSON_BYTES: 2 * 1024 * 1024,
  MAX_ATTACHMENT_BYTES: 5 * 1024 * 1024, MAX_ATTACHMENTS_PER_SESSION: 20,
  MAX_DIFF_INLINE_BYTES: 200 * 1024, MAX_COPY_FILES: 10000, MAX_COPY_BYTES: 250 * 1024 * 1024
});
module.exports = { VERSION, WIN, APP_ROOT, DATA_ROOT, SESSIONS_DIR, WORKSPACES_DIR,
  LEGACY_JOBS_DIR, LEGACY_PROJECTS_DIR, LIMITS };
