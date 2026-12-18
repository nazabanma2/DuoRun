'use strict';
const { clean } = require('../shared/redact');
const MODES = Object.freeze(['research', 'dev', 'review']);
function validateEffort(value=''){
  if(value==='')return [];
  if(typeof value!=='string'||!/^[a-z][a-z0-9_-]{0,31}$/.test(value))throw Error('思考程度无效');
  return ['--config','model_reasoning_effort='+JSON.stringify(value)];
}
function validateModelId(id=''){
  if(id==='')return [];
  if(typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(id)||/^(auto|default)$/i.test(id))
    throw Error('请填写有效的固定模型 ID，或留空沿用配置');
  return ['--model',id];
}

function check(req, caps) {
  if (!MODES.includes(req.mode)) throw Error('权限模式无效');
  if (req.mode !== 'dev' && caps.supportsReadOnly === false) throw Error('当前 CLI 无法保证只读模式');
  if (req.mode === 'dev' && caps.supportsDev === false) throw Error('缺少工作区沙箱');
  if (req.allowMcp !== true && caps.supportsMcpConfig === false) throw Error('当前 CLI 无法关闭 MCP');
  if (req.threadId && !/^[a-z0-9][a-z0-9_.:-]{0,159}$/i.test(req.threadId)) throw Error('会话标识无效');
  validateModelId(req.model);
  validateEffort(req.effort);
}

function buildAgyArgs(req, caps = {}) {
  check(req, caps);
  const write = req.mode === 'dev';
  const args = [write ? '--mode=auto' : '--mode=plan', '--sandbox'];
  const deny = write ? [] : ['write_to_file','replace_file_content','multi_replace_file_content',
    'sed_file','notebook_edit','notebook_execution','delete_knowledge','command','run_command'];
  if (req.allowMcp !== true) deny.push('mcp');
  if (deny.length) args.push('--settings', JSON.stringify({ permissions: { deny } }));
  if (req.threadId) args.push('--resume', req.threadId);
  if (req.model) args.push('--model', req.model);
  if (req.effort) args.push('--effort', req.effort);
  args.push('--input-format', 'stream-json', '--output-format', 'stream-json');
  return { args, warnings: write && req.allowInstall && caps.supportsNetworkToggle === false ?
    ['当前 CLI 仅通过提示词允许安装依赖，沙箱网络权限保持原样'] : [] };
}

function buildCodexArgs(req, caps = {}) {
  check(req, caps);
  const write = req.mode === 'dev', warnings = [];
  const args = ['-a', 'never', '-s', write ? 'workspace-write' : 'read-only', '-C', req.workDir];
  if (req.allowMcp !== true) args.push('-c', 'mcp_servers={}');
  if (write && caps.supportsNetworkToggle !== false)
    args.push('-c', 'sandbox_workspace_write.network_access=' + (req.allowInstall === true));
  else if (write && req.allowInstall) warnings.push('CLI 未确认联网能力，仅通过提示词允许安装依赖');
  if (req.model) args.push('-m', req.model);
  if (req.effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(req.effort));
  args.push('exec');
  if (req.threadId) args.push('resume');
  args.push('--json', '--skip-git-repo-check');
  if (!req.threadId) args.push('--color', 'never');
  for (const a of req.attachments || []) if (a.isImage) args.push('-i', a.absPath);
  if (req.threadId) args.push(req.threadId);
  args.push('-');
  return { args, warnings };
}

function buildSystemPrompt(req) {
  const dev = req.mode === 'dev';
  const devRule = req.workspaceType === 'direct'
    ? '仅在当前绑定的项目目录内编辑、执行命令和测试。禁止越界修改其他目录及共享依赖，未经用户明确要求禁止提交。'
    : '仅在当前隔离工作区内编辑、执行命令和测试。禁止改动原项目及共享依赖，禁止提交。';
  return clean([
    dev ? devRule :
      req.mode === 'review' ? '独立只读审查，核对改动和测试结果，列出问题与建议。' : '只读调研，提供解答或方案，不修改文件。',
    dev && req.allowInstall === true ? '允许在当前工作区内按需安装依赖。' : '禁止安装依赖。',
    req.allowMcp === true ? '' : '禁止使用 MCP。',
    req.roleHint === 'planner' && '作为规划师，输出具体的实施方案、风险和验收步骤，等待用户批准。',
    req.roleHint === 'reviewer' && '给出审查依据，末行单独输出 PASS、FIX 或 BLOCKED。',
    req.roleHint === 'implementer' && '按已批准的方案实施。最后单独运行测试，报告真实结果，末行输出 TESTED 或 UNTESTED。',
    req.handoffSummary,
    req.handoffFileRel && '完整交接请读取 ' + req.handoffFileRel,
    ...(req.attachments || []).map(a => a.inlineText !== undefined
      ? '附件 ' + (a.name || a.id || '文本') + ' 内容：\n' + a.inlineText
      : '附件 ' + a.relPath),
    '用户消息', req.prompt
  ].filter(Boolean).join('\n'));
}
module.exports = { MODES, validateModelId, validateEffort, buildAgyArgs, buildCodexArgs, buildSystemPrompt };
