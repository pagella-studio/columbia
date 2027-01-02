export function uid(prefix) {
  try {
    return `${prefix}-${crypto.randomUUID()}`;
  } catch {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }
}

export function errorMessage(error) {
  if (!error) return "未知错误";
  if (typeof error === "string") return error;
  return error.message || String(error);
}

export function stripAnsi(text) {
  return String(text || "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

export function summarize(value, max = 150) {
  let text = "";
  if (typeof value === "string") text = value;
  else {
    try { text = JSON.stringify(value); } catch { text = String(value); }
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function dirnameOf(filePath) {
  const normalized = String(filePath || "").replaceAll("/", "\\");
  const index = normalized.lastIndexOf("\\");
  return index > 0 ? normalized.slice(0, index) : "";
}

export function basenameOf(filePath) {
  return String(filePath || "").split(/[\\/]/).pop() || String(filePath || "");
}

export function normalizedPath(value) {
  return String(value || "").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

export function isPathInside(filePath, folder) {
  const file = normalizedPath(filePath);
  const root = normalizedPath(folder);
  return Boolean(root) && (file === root || file.startsWith(`${root}/`));
}

export function formatTime(timestamp) {
  try {
    return new Date(timestamp).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function formatRelativeTime(timestamp) {
  const time = Number(timestamp);
  if (!Number.isFinite(time) || time <= 0) return "";
  const diff = Math.max(0, Date.now() - time);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
  try {
    return new Date(time).toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    return "";
  }
}

export function formatAbsoluteTime(timestamp) {
  try {
    return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return "";
  }
}

export function formatByteSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function fileExtLabel(nameOrPath) {
  const base = basenameOf(nameOrPath || "");
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot >= base.length - 1) return "FILE";
  return base.slice(dot + 1).toUpperCase().slice(0, 6);
}

export function escapeRegExp(text) {
  return String(text || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function clipText(text, limit) {
  const value = String(text || "");
  return value.length > limit ? `${value.slice(0, limit)}\n…（已截断，共 ${value.length} 字符）` : value;
}

export function hashTextFingerprint(text) {
  const s = String(text || "");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((h2 << 5) + (h2 >>> 2));
  }
  return `${s.length.toString(36)}-${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function skillMentions(value) {
  // A closing math delimiter must touch the formula, so "$one $two" keeps both skills.
  const plain = value.replace(/\$\$[\s\S]*?\$\$|\$[^$\n]+(?<!\s)\$/g, " ");
  return [...plain.matchAll(/(?:^|\s)\$([\p{L}][\p{L}\p{N}_.-]*)(?=\s|$)/gu)].map(m => m[1]);
}
