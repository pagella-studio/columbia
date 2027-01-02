import { agyRuntimeArgs, codexArgs, deepseekArgs, dshCredentialOverlayPath } from "./acp.mjs";
import { PROVIDERS } from "./constants.mjs";
import { providerLabel } from "./settings.mjs";
import { runtimeStore } from "./state.mjs";
import { errorMessage, stripAnsi } from "./utils.mjs";
import { findProviderExecutable, resolveProviderExecutable, resolveWorkspaceContext, scopeOf } from "./workspace.mjs";

export async function spawnCli(api, options) {
  return api.process.spawn({
    file: options.file,
    args: options.args || [],
    cwd: options.cwd || undefined,
    env: options.env,
    onEvent: options.onEvent,
  });
}

async function probeCli(api, file, args = ["--version"]) {
  return new Promise((resolve) => {
    let output = [];
    let settled = false;
    let handle = null;
    const finish = (ok, text) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, output: text.slice(0, 500) });
    };
    const timer = setTimeout(() => {
      if (handle) void handle.kill().catch(() => {});
      finish(false, output.join("\n") || "检测超时");
    }, 8000);
    spawnCli(api, {
      file: (file || "").trim(),
      args,
      onEvent: (event) => {
        if (event.type === "stdout" || event.type === "stderr") {
          if (event.line) output.push(stripAnsi(event.line));
        } else if (event.type === "error") {
          finish(false, event.message || "检测失败");
        } else if (event.type === "exit") {
          const text = output.filter(Boolean).join("\n");
          finish(event.code === 0, text || `退出码 ${event.code}`);
        }
      },
    }).then((proc) => {
      handle = proc;
      if (settled) void proc.kill().catch(() => {});
    }).catch((error) => finish(false, errorMessage(error)));
  });
}

export async function probeProvider(api, provider, configured) {
  const found = await findProviderExecutable(api, provider, configured);
  if (!found) {
    return { ok: false, output: PROVIDERS[provider].missingHint };
  }
  const result = await probeCli(api, found);
  if (result.ok && provider === "antigravity") {
    const check = await probeCli(api, found, ["acp", "--help"]);
    if (!check.ok) return { ok: false, path: found, output: "当前 Antigravity CLI 不支持 acp --stdio：" + check.output };
  }
  if (result.ok && provider === "codex") {
    const check = await probeCli(api, found, ["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", "--help"]);
    if (!check.ok) return { ok: false, path: found, output: "当前 Codex 不支持所需的只读参数：" + check.output };
  }
  return { ...result, path: found };
}

export async function runOneShotTask(api, provider, cwd, prompt, onDelta, registerCancel) {
  const cfg = runtimeStore.latestSettings.providers[provider];
  return new Promise((resolve, reject) => {
    let handle = null;
    let finished = false;
    let text = "";
    const cancel = () => done(null, "已停止生成");
    const scope = scopeOf(resolveWorkspaceContext(api));
    const cancelIfChanged = () => {
      if (scope !== scopeOf(resolveWorkspaceContext(api))) cancel();
    };
    const unsubscribe = api.on?.("workspace:change", cancelIfChanged);
    runtimeStore.pendingOneShot.add(cancel);
    const cleanup = () => {
      if (runtimeStore.pendingOneShot.delete(cancel)) unsubscribe?.();
      if (handle) {
        const target = handle;
        handle = null;
        void target.kill().catch(() => {});
      }
    };
    const done = (value, error) => {
      if (finished) return;
      finished = true;
      cleanup();
      if (registerCancel) registerCancel(null);
      if (error) reject(new Error(error)); else resolve(value);
    };
    if (registerCancel) registerCancel(cancel);
    let stderr = [];
    let settled = false;
    const finishOk = (finalText) => {
      if (settled) return;
      settled = true;
      done(String(finalText || text || ""), null);
    };
    const finishError = (message) => {
      if (settled) return;
      settled = true;
      done(null, message);
    };
    const onEvent = (event) => {
      if (finished) return;
      if (event.type === "stderr") {
        if (event.line) { stderr.push(stripAnsi(event.line)); if (stderr.length > 10) stderr.shift(); }
        return;
      }
      if (event.type === "error") { finishError(event.message || "进程错误"); return; }
      if (event.type === "exit") {
        if (!settled) finishError(stderr.slice(-4).join("\n") || `CLI 已退出（${event.code}）`);
        return;
      }
      if (event.type !== "stdout") return;
      let data;
      try { data = JSON.parse(event.line || ""); } catch { return; }
      if (provider === "antigravity") {
        if (data.event === "step_update") {
          const step = data.step_update || {};
          if (step.step_type === "agent_response" && typeof step.text_delta === "string" && step.text_delta) {
            text += step.text_delta;
            onDelta && onDelta(step.text_delta);
          }
        } else if (data.event === "result") {
          const res = data.result || {};
          if (res.status !== "SUCCESS") finishError(res.error || `Antigravity 返回 ${res.status || "ERROR"}`);
          else finishOk(res.response || text);
        }
        return;
      }
      if (provider === "codex") {
        if (data.type === "item.completed" && data.item && data.item.type === "agent_message") {
          // Inline edits and titles must not include intermediate commentary.
          text = data.item.text || "";
          onDelta && onDelta(data.item.text || "");
        } else if (data.type === "turn.completed") finishOk(text);
        else if (data.type === "turn.failed") finishError(data.error && data.error.message || "Codex 运行失败");
        else if (data.type === "error") finishError(data.message || "Codex 错误");
        return;
      }
      if (data.type === "text" && typeof data.text === "string") {
        text += data.text;
        onDelta && onDelta(data.text);
      } else if (data.type === "final") {
        const reason = data.reason;
        if (reason && reason.kind === "error") finishError(reason.error && reason.error.message || "DeepSeek Harness 运行失败");
        else finishOk(data.text || text);
      } else if (data.type === "error") finishError(data.message || "DeepSeek Harness 错误");
    };
    (async () => {
      try {
        const file = await resolveProviderExecutable(api, provider, cfg.executable);
        cancelIfChanged();
        if (finished) return;
        if (provider === "antigravity") {
          handle = await spawnCli(api, { file, args: agyRuntimeArgs(cfg, true), cwd, onEvent });
        } else if (provider === "codex") {
          handle = await spawnCli(api, { file, args: codexArgs(cfg, cwd, "", true), cwd, onEvent });
        } else {
          handle = await spawnCli(api, { file, args: deepseekArgs(cfg, "", true, dshCredentialOverlayPath(api)), cwd, onEvent });
        }
        cancelIfChanged();
        if (finished) { cleanup(); return; }
        if (provider === "antigravity") {
          await handle.writeLine(JSON.stringify({ event: "user", message: { content: prompt } }));
        } else {
          await handle.write(prompt);
          await handle.closeStdin();
        }
      } catch (error) {
        finishError(`无法启动 ${providerLabel(provider)}：${errorMessage(error)}。${PROVIDERS[provider].startupHint}`);
      }
    })();
  });
}
