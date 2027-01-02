import { EXECUTABLE_CANDIDATES, PROVIDERS } from "./constants.mjs";
import { basenameOf, dirnameOf, isPathInside, normalizedPath } from "./utils.mjs";

export async function findProviderExecutable(api, provider, configured) {
  const value = String(configured || "").trim();
  const defaultName = (PROVIDERS[provider] && PROVIDERS[provider].defaultExecutable) || "";
  if (!api.process || typeof api.process.resolveExecutable !== "function") {
    return value || defaultName || null;
  }
  try {
    if (value && value !== defaultName) return (await api.process.resolveExecutable([value])) || null;
    const candidates = [defaultName, ...(EXECUTABLE_CANDIDATES[provider] || [])].filter(Boolean);
    return (await api.process.resolveExecutable(candidates)) || null;
  } catch {
    return null;
  }
}

export async function resolveProviderExecutable(api, provider, configured) {
  const value = String(configured || "").trim();
  const defaultName = (PROVIDERS[provider] && PROVIDERS[provider].defaultExecutable) || "";
  const found = await findProviderExecutable(api, provider, value || defaultName);
  if (!found) throw new Error(PROVIDERS[provider].missingHint);
  return found;
}

export function resolveWorkspaceContext(api) {
  const folders = (api.workspace.getFolders() || []).filter(Boolean);
  let snapshot = null;
  try { snapshot = api.editor.getSnapshot(); } catch {}
  let doc = null;
  try { doc = api.getActiveDoc(); } catch {}
  const docPath = snapshot?.isVirtual ? "" : (snapshot?.path || doc?.path || "");
  let cwd = "";
  let label = "";
  if (docPath) {
    const containing = folders.filter(folder => isPathInside(docPath, folder)).sort((a,b) => b.length - a.length)[0];
    if (containing) { cwd = containing; label = basenameOf(containing); }
  }
  if (!cwd && folders.length) { cwd = folders[0]; label = basenameOf(cwd); }
  if (!cwd && docPath) { cwd = dirnameOf(docPath); label = basenameOf(cwd) || "文档目录"; }
  return { cwd, label, folders, snapshot, doc, docPath };
}

export function scopeOf(ctx) {
  return JSON.stringify([normalizedPath(ctx.cwd), ...ctx.folders.map(normalizedPath).sort()]);
}

export function writable(provider, cfg) {
  return provider === "antigravity" ? cfg.mode !== "plan" : cfg.permission !== "read-only";
}
