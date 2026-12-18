'use strict';

function pickInt(...values) {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v);
  }
  return null;
}

function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const inputTokens = pickInt(
    raw.inputTokens,
    raw.input_tokens,
    raw.promptTokenCount,
    raw.prompt_tokens
  );
  const cachedInputTokens = pickInt(
    raw.cachedInputTokens,
    raw.cached_input_tokens,
    raw.cachedContentTokenCount,
    raw.cacheReadInputTokens,
    raw.cache_read_input_tokens,
    raw.input_tokens_details?.cached_tokens,
    raw.prompt_tokens_details?.cached_tokens
  );
  const outputTokens = pickInt(
    raw.outputTokens,
    raw.output_tokens,
    raw.candidatesTokenCount,
    raw.completion_tokens
  );
  let totalTokens = pickInt(
    raw.totalTokens,
    raw.total_tokens,
    raw.totalTokenCount
  );
  if (totalTokens === null && (inputTokens !== null || outputTokens !== null)) {
    totalTokens = (inputTokens || 0) + (outputTokens || 0);
  }
  if (inputTokens === null && cachedInputTokens === null && outputTokens === null && totalTokens === null) {
    return null;
  }
  return { inputTokens, cachedInputTokens, outputTokens, totalTokens };
}

function addNullable(a, b) {
  if (a === null && b === null) return null;
  return (a || 0) + (b || 0);
}

function mergeUsage(acc, raw) {
  const base = normalizeUsage(acc);
  const next = normalizeUsage(raw);
  if (!base) return next;
  if (!next) return base;
  return {
    inputTokens: addNullable(base.inputTokens, next.inputTokens),
    cachedInputTokens: addNullable(base.cachedInputTokens, next.cachedInputTokens),
    outputTokens: addNullable(base.outputTokens, next.outputTokens),
    totalTokens: addNullable(base.totalTokens, next.totalTokens),
  };
}

module.exports = { normalizeUsage, mergeUsage };
