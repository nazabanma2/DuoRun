function pickInt(...values) {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v);
  }
  return null;
}

export function normalizeUsage(raw) {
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

export function formatTokenCount(n) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return '';
  const rounded = Math.round(n);
  if (rounded >= 1000000) return (rounded / 1000000).toFixed(2).replace(/\.?0+$/, '') + 'M';
  if (rounded >= 1000) return (rounded / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(rounded);
}

export function formatUsageSummary(raw) {
  const u = normalizeUsage(raw);
  if (!u) return null;
  const parts = [];
  const details = [];
  if (u.inputTokens !== null) {
    let inputPart = '输入 ' + formatTokenCount(u.inputTokens);
    let inputDetail = '输入 ' + u.inputTokens.toLocaleString() + ' tokens';
    if (u.cachedInputTokens !== null && u.cachedInputTokens > 0) {
      inputPart += '（缓存 ' + formatTokenCount(u.cachedInputTokens) + '）';
      inputDetail += '（其中缓存命中 ' + u.cachedInputTokens.toLocaleString() + '）';
    }
    parts.push(inputPart);
    details.push(inputDetail);
  }
  if (u.outputTokens !== null) {
    parts.push('输出 ' + formatTokenCount(u.outputTokens));
    details.push('输出 ' + u.outputTokens.toLocaleString() + ' tokens');
  }
  if (!parts.length && u.totalTokens !== null) {
    parts.push('总计 ' + formatTokenCount(u.totalTokens));
    details.push('总计 ' + u.totalTokens.toLocaleString() + ' tokens');
  }
  if (!parts.length) return null;
  return { text: parts.join(' · '), detail: details.join('，') };
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  const rounded = Math.round(ms);
  if (rounded < 1000) return rounded + 'ms';
  return (rounded / 1000).toFixed(1) + 's';
}

export function formatTimingSummary(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const prepMs = pickInt(raw.prepMs);
  const launchMs = pickInt(raw.launchMs);
  const firstTokenMs = pickInt(raw.firstTokenMs);
  const totalMs = pickInt(raw.totalMs);
  const labelMs = firstTokenMs && firstTokenMs > 0 ? firstTokenMs : (totalMs && totalMs > 0 ? totalMs : null);
  if (labelMs === null) return null;
  const text = (firstTokenMs && firstTokenMs > 0 ? '首字 ' : '耗时 ') + formatDuration(labelMs);
  const details = [];
  if (prepMs !== null && prepMs > 0) details.push('准备 ' + formatDuration(prepMs));
  if (launchMs !== null && launchMs > 0) details.push('启动 ' + formatDuration(launchMs));
  if (firstTokenMs !== null && firstTokenMs > 0) details.push('首字 ' + formatDuration(firstTokenMs));
  if (totalMs !== null && totalMs > 0) details.push('共 ' + formatDuration(totalMs));
  return { text, detail: details.join(' · ') || text };
}
