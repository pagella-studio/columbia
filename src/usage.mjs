export function normalizeContextUsage(raw) {
  if (!raw || typeof raw !== "object") return null;
  const used = Number(raw.used);
  if (!Number.isFinite(used) || used < 0) return null;
  const size = Number(raw.size);
  const updatedAt = Number(raw.updatedAt);
  return {
    used: Math.round(used),
    ...(Number.isFinite(size) && size > 0 ? { size: Math.round(size) } : {}),
    ...(raw.estimated ? { estimated: true } : {}),
    ...(Number.isFinite(updatedAt) && updatedAt > 0 ? { updatedAt: Math.round(updatedAt) } : {}),
  };
}

export function deriveContextUsageFromTurn(usage, existingContextUsage) {
  if (!usage || typeof usage !== "object") return existingContextUsage || null;
  const input = Number.isFinite(usage.input) ? usage.input : 0;
  const output = Number.isFinite(usage.output) ? usage.output : 0;
  const cachedRead = Number.isFinite(usage.cachedRead) ? usage.cachedRead : 0;
  const cachedWrite = Number.isFinite(usage.cachedWrite) ? usage.cachedWrite : 0;
  const total = Number.isFinite(usage.total) && usage.total > 0 ? usage.total : 0;
  const cachedInclusive = Boolean(usage.cachedReadInclusive)
    || (cachedRead > 0 && total > 0 && input + cachedRead + output > total);
  let promptTokens = cachedInclusive ? input : input + cachedRead;
  if (cachedWrite > 0 && !cachedInclusive && (total <= 0 || promptTokens + output + cachedWrite <= total)) {
    promptTokens += cachedWrite;
  }
  const fallbackUsed = promptTokens > 0 ? promptTokens : total;
  if (fallbackUsed <= 0) return existingContextUsage || null;
  const size = Number.isFinite(existingContextUsage?.size) && existingContextUsage.size > 0
    ? existingContextUsage.size
    : undefined;
  return normalizeContextUsage({
    used: fallbackUsed,
    ...(size ? { size } : {}),
    estimated: true,
    updatedAt: Date.now(),
  });
}

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  const input = usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens;
  const output = usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens;
  const total = usage.total_tokens ?? usage.totalTokens;
  const exclusiveCachedRead = usage.cachedReadTokens ?? usage.cached_read_tokens ?? usage.cache_read_input_tokens;
  const inclusiveCachedRead = usage.cached_input_tokens
    ?? usage.prompt_tokens_details?.cached_tokens
    ?? usage.input_tokens_details?.cached_tokens
    ?? usage.prompt_cache_hit_tokens;
  const legacyCachedRead = usage.cached_tokens;
  const cachedRead = exclusiveCachedRead ?? inclusiveCachedRead ?? legacyCachedRead;
  const cachedReadInclusive = exclusiveCachedRead == null && inclusiveCachedRead != null;
  const cachedWrite = usage.cachedWriteTokens ?? usage.cached_write_tokens ?? usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens;
  const thought = usage.thoughtTokens
    ?? usage.thought_tokens
    ?? usage.reasoning_tokens
    ?? usage.reasoning_output_tokens
    ?? usage.completion_tokens_details?.reasoning_tokens;
  const result = {};
  if (Number.isFinite(input)) result.input = input;
  if (Number.isFinite(output)) result.output = output;
  if (Number.isFinite(total)) result.total = total;
  if (Number.isFinite(cachedRead)) result.cachedRead = cachedRead;
  if (cachedReadInclusive && Number.isFinite(cachedRead)) result.cachedReadInclusive = true;
  if (Number.isFinite(cachedWrite)) result.cachedWrite = cachedWrite;
  if (Number.isFinite(thought)) result.thought = thought;
  return Object.keys(result).length ? result : null;
}

export function summarizeSessionUsage(messages) {
  if (!Array.isArray(messages) || !messages.length) return null;
  let total = 0;
  let promptTotal = 0;
  let cachedRead = 0;
  let turns = 0;
  for (const msg of messages) {
    if (!msg || msg.role !== "assistant" || !msg.usage) continue;
    const u = msg.usage;
    const input = Number.isFinite(u.input) ? u.input : 0;
    const output = Number.isFinite(u.output) ? u.output : 0;
    const cRead = Number.isFinite(u.cachedRead) ? u.cachedRead : 0;
    const cWrite = Number.isFinite(u.cachedWrite) ? u.cachedWrite : 0;
    const cachedInclusive = Boolean(u.cachedReadInclusive)
      || (cRead > 0 && Number.isFinite(u.total) && u.total > 0 && input + cRead + output > u.total);
    const turnPrompt = input + (cachedInclusive ? 0 : cRead + cWrite);
    const turnTotal = Number.isFinite(u.total) && u.total > 0
      ? u.total
      : turnPrompt + output;
    if (turnTotal <= 0) continue;
    total += turnTotal;
    promptTotal += turnPrompt;
    cachedRead += cRead;
    turns++;
  }
  if (total <= 0) return null;
  const hitRate = cachedRead > 0 && promptTotal > 0
    ? Math.min(100, Math.round((cachedRead / promptTotal) * 100))
    : null;
  return {
    total: Math.round(total),
    cachedRead: Math.round(cachedRead),
    turns,
    ...(hitRate !== null ? { hitRate } : {}),
  };
}

export function contextRingColor(ratio) {
  if (!Number.isFinite(ratio) || ratio <= 0.5) return "";
  const lerp = (a, b, t) => Math.round(a + (b - a) * t);
  const rgb = (c1, c2, t) =>
    `rgb(${lerp(c1[0], c2[0], t)}, ${lerp(c1[1], c2[1], t)}, ${lerp(c1[2], c2[2], t)})`;
  const neutral = [161, 161, 170]; // zinc-400
  const amber = [234, 179, 8];     // yellow-500
  const red = [239, 68, 68];       // red-500
  if (ratio <= 0.8) {
    return rgb(neutral, amber, Math.min(1, Math.max(0, (ratio - 0.5) / 0.3)));
  }
  return rgb(amber, red, Math.min(1, Math.max(0, (ratio - 0.8) / 0.2)));
}

export function formatUsageCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  if (n >= 1000000) {
    const m = n % 1048576 === 0 ? n / 1048576 : n / 1000000;
    return `${Number.isInteger(m) || m >= 10 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1000) {
    const k = n / 1000;
    return `${Number.isInteger(k) || k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(Math.round(n));
}

export function formatUsage(usage) {
  if (!usage) return "";
  const parts = [];
  if (usage.cachedRead > 0) {
    if (usage.input != null) {
      const freshInput = usage.cachedReadInclusive ? Math.max(0, usage.input - usage.cachedRead) : usage.input;
      parts.push(`新增 ${formatUsageCount(freshInput)}`);
    }
    const totalPrompt = usage.input != null
      ? (usage.cachedReadInclusive ? usage.input : usage.input + usage.cachedRead)
      : 0;
    const hitRate = totalPrompt > 0 ? Math.min(100, Math.round((usage.cachedRead / totalPrompt) * 100)) : null;
    parts.push(
      hitRate !== null
        ? `缓存 ${formatUsageCount(usage.cachedRead)} (${hitRate}%)`
        : `缓存 ${formatUsageCount(usage.cachedRead)}`
    );
    if (usage.cachedWrite > 0) parts.push(`写入 ${formatUsageCount(usage.cachedWrite)}`);
    if (usage.thought > 0) parts.push(`思考 ${formatUsageCount(usage.thought)}`);
    if (usage.output != null) parts.push(`输出 ${formatUsageCount(usage.output)}`);
    if (usage.total != null) parts.push(`总计 ${formatUsageCount(usage.total)}`);
  } else if (usage.input != null || usage.output != null) {
    if (usage.input != null) parts.push(`输入 ${formatUsageCount(usage.input)}`);
    if (usage.cachedWrite > 0) parts.push(`写入 ${formatUsageCount(usage.cachedWrite)}`);
    if (usage.thought > 0) parts.push(`思考 ${formatUsageCount(usage.thought)}`);
    if (usage.output != null) parts.push(`输出 ${formatUsageCount(usage.output)}`);
    if (usage.total != null) parts.push(`总计 ${formatUsageCount(usage.total)}`);
  } else if (usage.total != null) {
    parts.push(`总计 ${formatUsageCount(usage.total)} tokens`);
  }
  return parts.join(" · ");
}
