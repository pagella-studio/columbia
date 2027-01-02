import { checkpointStorageKey } from "./constants.mjs";
import { renderDiff } from "./diff.mjs";
import { escapeHtml } from "./dom.mjs";
import { providerLabel } from "./settings.mjs";
import { errorMessage, isPathInside, normalizedPath } from "./utils.mjs";
import { resolveWorkspaceContext, scopeOf } from "./workspace.mjs";

// Track file tools only. A command string, a directory listing or a new tab is not evidence.
export function trackFile(run, path) {
  if (typeof path !== "string" || !/\.(md|markdown)$/i.test(path)) return;
  const file = path.replaceAll("\\", "/").replace(/^(\.\/)+/, "");
  if (file.split("/").includes("..")) return;
  const absolute = /^(?:[a-z]:\/|\/)/i.test(file) ? file : run.cwd + "/" + file;
  if (isPathInside(absolute, run.cwd)) run.edited.add(normalizedPath(absolute));
}

export function trackTool(run, name, input) {
  if (!/^(edit|write|delete|create|replace_file_content|multi_replace_file_content|write_to_file|edit_file|write_file|delete_file|create_file)$/i.test(name)) return;
  if (typeof input === "string") {
    try { input = JSON.parse(input); } catch { return; }
  }
  trackFile(run, input?.file_path || input?.path || input?.Path || input?.TargetFile || input?.target_file);
}

export async function readSnapshot(api, root) {
  const result = await api.workspace.snapshotMarkdown(root);
  if (!result || !result.files || result.skippedCount !== 0) {
    throw new Error("扫描不完整，跳过 " + (result?.skippedCount || 0) + " 项");
  }
  const files = new Map();
  for (const [path, content] of Object.entries(result.files)) {
    const key = normalizedPath(path);
    if (!isPathInside(path, root) || typeof content !== "string" || files.has(key)) throw new Error("文稿路径或内容不明确");
    files.set(key, { path, content });
  }
  return files;
}

export async function sealCheckpoint(api, run) {
  const { message, baseline, cwd, scope, edited } = run;
  if (!message || !baseline) return;
  run.baseline = null;
  const post = await readSnapshot(api, cwd);
  // A native question is another execution phase of the same user turn.
  // Retain earlier changes instead of replacing their checkpoint with this phase.
  const changesByPath = new Map((run.previousCheckpointChanges || []).map(change => [normalizedPath(change.path), change]));
  for (const [key, earlier] of changesByPath) {
    const baselineText = baseline.get(key)?.content ?? null;
    const finalText = post.get(key)?.content ?? null;
    if (earlier.after !== baselineText || (!edited.has(key) && earlier.after !== finalText)) {
      throw new Error("两次执行之间文稿已有其他修改，无法安全合并检查点");
    }
  }
  for (const key of new Set([...baseline.keys(), ...post.keys()])) {
    const old = baseline.get(key), next = post.get(key);
    const before = old?.content ?? null, after = next?.content ?? null;
    if (before === after) continue;
    if (!edited.has(key)) {
      run.message.untracked = true;
      continue;
    }
    const earlier = changesByPath.get(key);
    changesByPath.set(key, { path: (next || old).path, before: earlier ? earlier.before : before, after });
  }
  const changes = [...changesByPath.values()].filter(change => change.before !== change.after);
  if (changes.length) {
    await api.storage.set(checkpointStorageKey(run.session.id, message.id), {
      version: 2, scope, root: cwd, sessionId: run.session.id, messageId: message.id, changes,
    });
  }
  if (!changes.length && run.previousCheckpointChanges?.length) {
    await api.storage.delete(checkpointStorageKey(run.session.id, message.id));
  }
  message.checkpoint = changes.length ? "ready" : "empty";
  if (message.untracked) api.notify("发现没有文件工具记录的变化，撤回不会触碰这些文件");
}

export async function clearCheckpoints(api, sessionId, messages) {
  for (const msg of messages) {
    if (msg.role !== "user" || msg.checkpoint !== "ready") continue;
    try { await api.storage.delete(checkpointStorageKey(sessionId, msg.id)); }
    catch (error) { api.notify("未能清理检查点：" + errorMessage(error)); break; }
  }
}

export async function planRewind(api, session, removed) {
  const ctx = resolveWorkspaceContext(api);
  const scope = scopeOf(ctx);
  const files = new Map();
  let untracked = false;
  for (const msg of [...removed].reverse()) {
    if (msg.role !== "user") continue;
    if (msg.scope !== scope) return { reason: "工作区已切换或旧记录缺少工作区标识" };
    if (msg.untracked) untracked = true;
    if (msg.checkpoint === "empty") continue;
    if (msg.checkpoint !== "ready") return { reason: "检查点已过期、未完成或不可用" };
    const cp = await api.storage.get(checkpointStorageKey(session.id, msg.id));
    if (!cp || cp.version !== 2 || cp.scope !== scope || normalizedPath(cp.root) !== normalizedPath(ctx.cwd)
      || cp.sessionId !== session.id || cp.messageId !== msg.id || !Array.isArray(cp.changes) || !cp.changes.length) {
      throw new Error("检查点缺失或不匹配，已保留原记录");
    }
    for (const item of cp.changes) {
      const { path, before, after } = item;
      if (!isPathInside(path, ctx.cwd) || ![before, after].every(v => v === null || typeof v === "string")) throw new Error("检查点内容无效");
      const key = normalizedPath(path);
      const later = files.get(key);
      if (later && later.before !== after) return { reason: "两次提问之间有其他修改，无法安全合并" };
      files.set(key, { path, before, after: later ? later.after : after });
    }
  }
  const changes = [...files.values()].filter(c => c.before !== c.after);
  if (!changes.length) return { reason: untracked ? "没有可确认归属的文件改动" : "没有需要恢复的文件" };
  const live = await readSnapshot(api, ctx.cwd);
  const tabs = api.workspace.getOpenTabs();
  for (const change of changes) {
    const key = normalizedPath(change.path);
    if ((live.get(key)?.content ?? null) !== change.after ||
      tabs.some(t => normalizedPath(t.path) === key && (t.dirty || t.loading))) {
      return { reason: "文件已有其他变化或未保存修改：" + change.path };
    }
  }
  return { root: ctx.cwd, scope, changes, untracked };
}

export function chooseProviderSwitch(api, provider, sameScope) {
  return new Promise((resolve) => {
    let settled = false;
    let activeContainer = null;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      resolve(choice);
    };
    const label = providerLabel(provider);
    api.ui.openModal({
      title: `切换至 ${label}`,
      render(container, close) {
        activeContainer = container;
        container.innerHTML = `<div class="columbia-restore">
          <p>${sameScope
            ? `当前会话已有对话记录。你可以把当前历史带到 ${escapeHtml(label)} 继续，或保留原记录并新开独立会话。`
            : `当前会话属于其他工作区，无法携带历史切换。是否使用 ${escapeHtml(label)} 新开独立会话？`}</p>
          <div class="columbia-inline-buttons">
            <button type="button" class="columbia-btn" data-switch="cancel">取消</button>
            <button type="button" class="columbia-btn${sameScope ? "" : " columbia-primary-btn"}" data-switch="new">新开独立会话</button>
            ${sameScope ? `<button type="button" class="columbia-btn columbia-primary-btn" data-switch="carry">保留历史并切换</button>` : ""}
          </div>
        </div>`;
        for (const btn of container.querySelectorAll("[data-switch]")) {
          btn.onclick = () => { finish(btn.dataset.switch); close(); };
        }
        // Defer cancel so React StrictMode's immediate unmount/remount does not settle the promise before user interaction.
        return () => {
          if (activeContainer === container) activeContainer = null;
          queueMicrotask(() => {
            if (!activeContainer) finish("cancel");
          });
        };
      },
    });
  });
}

export function confirmModal(api, { title, message, confirmLabel = "继续", cancelLabel = "取消" }) {
  return new Promise((resolve) => {
    let settled = false;
    let activeContainer = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    api.ui.openModal({
      title,
      render(container, close) {
        activeContainer = container;
        container.innerHTML = `<div class="columbia-restore">
          <p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>
          <div class="columbia-inline-buttons">
            <button type="button" class="columbia-btn" data-confirm="cancel">${escapeHtml(cancelLabel)}</button>
            <button type="button" class="columbia-btn columbia-primary-btn" data-confirm="ok">${escapeHtml(confirmLabel)}</button>
          </div>
        </div>`;
        container.querySelector('[data-confirm="cancel"]').onclick = () => { finish(false); close(); };
        container.querySelector('[data-confirm="ok"]').onclick = () => { finish(true); close(); };
        return () => {
          if (activeContainer === container) activeContainer = null;
          queueMicrotask(() => {
            if (!activeContainer) finish(false);
          });
        };
      },
    });
  });
}

export function chooseRewind(api, plan, count) {
  return new Promise(resolve => {
    let activeContainer = null;
    api.ui.openModal({
      title: "撤回 " + count + " 轮对话", width: "wide",
      render(container, close) {
        activeContainer = container;
        const rows = (plan.changes || []).map(c => {
          const action = c.before === null ? "移除本轮新建文件" : c.after === null ? "恢复已删除文稿" : "恢复原文";
          return '<details><summary>' + action + ' · ' + escapeHtml(c.path) + '</summary></details>';
        }).join("");
        container.innerHTML = '<div class="columbia-restore"><p>' +
          escapeHtml(plan.reason || "请逐项核对。展开文件可查看回退差异，恢复前会在本机保留备份。") +
          (plan.untracked ? " 未确认归属的文件将保留。" : "") +
          '</p>' + rows + '<div class="columbia-inline-buttons"><button class="columbia-btn" data-rewind="cancel">取消</button>' +
          '<button class="columbia-btn" data-rewind="chat">仅撤回对话</button>' +
          (rows ? '<button class="columbia-btn columbia-primary-btn" data-rewind="both">恢复以上文件并撤回对话</button>' : "") +
          '</div></div>';
        container.querySelectorAll("details").forEach((el, i) => {
          el.ontoggle = () => {
            if (!el.open || el.childElementCount > 1) return;
            const c = plan.changes[i], diff = document.createElement("div");
            diff.className = "columbia-diff";
            diff.innerHTML = renderDiff(c.after || "", c.before || "");
            el.appendChild(diff);
          };
        });
        for (const btn of container.querySelectorAll("[data-rewind]")) {
          btn.onclick = () => { resolve(btn.dataset.rewind); close(); };
        }
        return () => {
          if (activeContainer === container) activeContainer = null;
          queueMicrotask(() => { if (!activeContainer) resolve("cancel"); });
        };
      },
    });
  });
}
