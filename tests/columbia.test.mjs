import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

// Exercise the shipped IIFE without adding a debug API to the desktop plugin.
const src = readFileSync(new URL("../main.js", import.meta.url), "utf8");
const target = {};
new Function("exports", src.replace("exports.activate = ", [
  "exports.test = { normalizeSettings, scopeOf, readSnapshot, sealCheckpoint, planRewind, chooseRewind,",
  "trackFile, trackTool, codexArgs, isMissingCodexThread, agyRuntimeArgs, agyAcpArgs, dshAcpArgs, flattenAcpSelectOptions, resolveAcpModelSelection, normalizeAcpCommands, extractAcpQuestions, stripAcpQuestionEcho, createAcpClient, deepseekArgs, buildChatPrompt, buildChatContextAttachment,",
  "normalizeUsage, formatUsage, formatUsageCount, contextRingColor, normalizeContextUsage, deriveContextUsageFromTurn, summarizeSessionUsage,",
  "buildChatPromptWithMeta, hashTextFingerprint, RULES_UNCHANGED_NOTE, renderMarkdown, parseMarkdownLinkTarget,",
  "normalizeChatContexts, buildHistoryReplay, buildLineDiffOps, runOneShotTask, normalizeSessions, probeProvider, skillMentions, extractColumbiaQuestions, renderQuestionCardsHtml, extractColumbiaApplyRequests, findTextRangeInDoc, expandSpanToFullLines, extractLineHints, splitMarkdownBlocksForMatch, autoLocateExampleTarget, computeCombinedEditSpan, resolveExampleApplyTarget, toolEventsHtml, addOrUpdateTool, appendWorkflowThought, normalizeWorkflowSteps, normalizeWorkflowPlan, groupWorkflowSteps, renderWorkflowHtml, formatWorkflowDuration, getOwnerDoc, getOwnerWin, openFloatingDropdown, closeFloatingDropdown, insertPlainTextInto, appendTimelineThought, appendTimelineWaitingThought, appendTimelineTool, appendTimelineText, appendTimelineQuestion, sealTimelineOpenBlocks, normalizeTimelineBlocks, groupTimelineBlocks, renderTimelineBlocksHtml, findAutoApproveAcpPermissionOption, findAutoRejectAcpPermissionOutcome };",
  "exports.activate = ",
].join("\n")))(target);
const plugin = target.test;
const defaults = plugin.normalizeSettings(null).providers;

test("workflow summary counts distinct edited files and preserves tool states and order", () => {
  const toolEvents = [
    { kind: "edit", status: "done", paths: ["notes.md"], detail: "notes.md" },
    { kind: "edit", status: "done", paths: ["notes.md", "draft.md"] },
    { name: "执行命令", status: "done", summary: "git status <example>" },
    { kind: "execute", status: "error", detail: "failed sample" },
    { kind: "execute", status: "running", detail: "current sample" },
  ];
  const running = plugin.toolEventsHtml({ status: "running", toolEvents });
  assert.match(running, /data-workflow="tools" open/);
  assert.match(running, /正在执行 1 项 · 已编辑 2 个文件 · 已运行 1 条命令 · 1 项失败/);
  assert.match(running, /已编辑[\s\S]*已运行[\s\S]*运行失败[\s\S]*正在运行/);
  assert.ok(running.includes("git status &lt;example&gt;"));
  const closed = plugin.toolEventsHtml({ status: "running", toolEvents }, "closed");
  assert.ok(closed.includes('data-workflow-choice="closed"><summary>'));
  const done = plugin.toolEventsHtml({ status: "canceled", toolEvents });
  assert.match(done, /data-workflow="tools"><summary>/);
  assert.match(done, /运行未完成/);
});

test("unified workflow timeline preserves interleaved thought and tool order", () => {
  const assistant = { id: "a1", status: "running", toolEvents: [], workflowSteps: [] };
  plugin.appendWorkflowThought(assistant, "先检查配置。", "g1");
  plugin.addOrUpdateTool(assistant, "t1", {
    kind: "read", name: "read_file", status: "done", paths: ["C:/repo/a.md"], detail: "C:/repo/a.md",
  });
  plugin.appendWorkflowThought(assistant, "再修改目标段落。", "g2");
  plugin.addOrUpdateTool(assistant, "t2", {
    kind: "edit", name: "edit_file", status: "done", paths: ["C:/repo/a.md"], detail: "C:/repo/a.md",
    inputSummary: "old -> new", outputSummary: "ok",
  });
  const html = plugin.renderWorkflowHtml(assistant, {
    hasAnswer: false,
    renderThoughtMarkdown: (raw) => `<p>${raw}</p>`,
  });
  assert.match(html, /data-workflow="timeline" open/);
  const idxT1 = html.indexOf("先检查配置。");
  const idxRead = html.indexOf("已读取");
  const idxT2 = html.indexOf("再修改目标段落。");
  const idxEdit = html.indexOf("已编辑");
  assert.ok(idxT1 > 0 && idxT1 < idxRead && idxRead < idxT2 && idxT2 < idxEdit, "expected chronological order");
  assert.match(html, /data-open-path="C:\/repo\/a\.md"/);
  assert.match(html, /old -&gt; new/);
});

test("adjacent read and search tools auto-group and break on edit or error", () => {
  const steps = [
    { id: "1", type: "tool", kind: "read", status: "done", paths: ["a.md"], durationMs: 120 },
    { id: "2", type: "tool", kind: "read", status: "done", paths: ["b.md"], durationMs: 180 },
    { id: "3", type: "tool", kind: "read", status: "error", paths: ["c.md"] },
    { id: "4", type: "tool", kind: "search", status: "done", detail: "q1" },
    { id: "5", type: "tool", kind: "search", status: "done", detail: "q2" },
    { id: "6", type: "tool", kind: "edit", status: "done", paths: ["a.md"] },
    { id: "7", type: "tool", kind: "read", status: "done", paths: ["d.md"] },
  ];
  const grouped = plugin.groupWorkflowSteps(steps);
  assert.equal(grouped.length, 5);
  assert.equal(grouped[0].type, "tool_group");
  assert.equal(grouped[0].items.length, 2);
  assert.equal(grouped[0].durationMs, 300);
  assert.equal(grouped[1].status, "error");
  assert.equal(grouped[2].type, "tool_group");
  assert.equal(grouped[2].kind, "search");
  assert.equal(grouped[3].kind, "edit");
  assert.equal(grouped[4].type, "tool");
});

test("unified workflow renders ACP plan, error badge, legacy fallback, and caps tool events at 120", () => {
  const plan = plugin.normalizeWorkflowPlan({
    entries: [
      { content: "读取上下文", status: "completed" },
      { content: "修改文稿", status: "in_progress" },
      { content: "运行检查", status: "pending" },
    ],
  });
  const legacy = {
    id: "legacy1",
    status: "done",
    thought: "旧会话思考",
    thoughtDurationMs: 1500,
    workflowPlan: plan,
    toolEvents: [{ kind: "execute", status: "error", detail: "boom", error: "exit 1" }],
  };
  const html = plugin.renderWorkflowHtml(legacy, { hasAnswer: true });
  assert.match(html, /data-workflow="timeline">/); // auto-open when error exists
  assert.match(html, /columbia-wf-plan-count">1\/3/);
  assert.match(html, /columbia-wf-badge is-error">1 项失败/);
  assert.match(html, /旧会话思考/);
  assert.match(html, /exit 1/);

  const quietDone = plugin.renderWorkflowHtml({
    id: "ok1",
    status: "done",
    workflowDurationMs: 4200,
    workflowSteps: [{ id: "s1", type: "tool", kind: "read", status: "done", paths: ["x.md"] }],
  }, { hasAnswer: true });
  assert.match(quietDone, /data-workflow="timeline">/);
  assert.match(quietDone, /已处理 4\.2 秒/);

  const capMsg = { id: "cap", status: "running", toolEvents: [], workflowSteps: [] };
  const longText = "x".repeat(1200);
  for (let i = 0; i < 130; i++) {
    plugin.addOrUpdateTool(capMsg, `k-${i}`, { kind: "read", status: "done", inputSummary: longText });
  }
  assert.equal(capMsg.toolEvents.length, 120);
  assert.equal(capMsg.workflowSteps.at(-1).inputSummary.length, 800);
  assert.ok(capMsg.workflowSteps.at(-1).inputSummary.endsWith("…"));
});

function fixture() {
  const state = { root: "C:/A", files: { "C:/A/sample.md": "before" }, tabs: [], db: new Map(), skippedCount: 0 };
  const api = {
    editor: { getSnapshot: () => null },
    workspace: {
      getFolders: () => [state.root], getOpenTabs: () => state.tabs,
      snapshotMarkdown: async () => ({ files: state.files, skippedCount: state.skippedCount }),
    },
    storage: { get: async k => state.db.get(k), set: async (k,v) => state.db.set(k, v) },
    notify: () => {},
  };
  const scope = plugin.scopeOf({ cwd: state.root, folders: [state.root] });
  const session = { id: "s", messages: [] };
  const begin = async () => {
    const message = { id: "m" + session.messages.length, role: "user", scope };
    session.messages.push(message);
    return {
      edited: new Set(), scope, message, session, cwd: state.root,
      baseline: await plugin.readSnapshot(api, state.root),
    };
  };
  const plan = () => plugin.planRewind(api, session, session.messages);
  const edit = async (text) => {
    const run = await begin();
    plugin.trackTool(run, "edit", { file_path: "sample.md" });
    state.files["C:/A/sample.md"] = text;
    await plugin.sealCheckpoint(api, run);
  };
  return { api, state, begin, plan, edit, session };
}

test("only confirmed file tools are reversible, never unrelated tabs or files", async () => {
  const { api, state, begin, plan } = fixture();
  const run = await begin();
  state.files["C:/A/manual.md"] = "unrelated";
  state.files["C:/A/generated.md"] = "created";
  delete state.files["C:/A/sample.md"];
  state.tabs = [{ path: "C:/B/notes.md" }];
  plugin.trackTool(run, "write", { file_path: "generated.md" });
  plugin.trackTool(run, "delete", { path: "C:\\A\\sample.md" });
  plugin.trackTool(run, "read", { path: "manual.md" });
  plugin.trackFile(run, "../B/notes.md");
  await plugin.sealCheckpoint(api, run);
  assert.deepEqual((await plan()).changes, [
    { path: "C:/A/sample.md", before: "before", after: null },
    { path: "C:/A/generated.md", before: null, after: "created" },
  ]);
  assert.equal((await plan()).untracked,true);
  assert.equal(run.baseline,null);
});

test("a different workspace, manual disk edits and unsaved tabs all block file restoration", async () => {
  const { state, edit, plan } = fixture();
  await edit("after");
  state.root = "C:/B";
  assert.equal((await plan()).changes,undefined);
  state.root = "C:/A";
  state.tabs.push({path:"C:\\A\\sample.md",dirty:true});
  assert.equal((await plan()).changes,undefined);
  state.tabs = [];
  state.files["C:/A/sample.md"] = "manual";
  assert.equal((await plan()).changes,undefined);
});

test("multi-turn rewind verifies the entire version chain", async () => {
  const f = fixture();
  await f.edit("one"); await f.edit("two");
  assert.deepEqual((await f.plan()).changes,[{path:"C:/A/sample.md",before:"before",after:"two"}]);
  f.state.files["C:/A/sample.md"] = "manual";
  await f.edit("three");
  assert.equal((await f.plan()).changes,undefined);
});

test("incomplete scans, missing storage and damaged checkpoints fail closed", async () => {
  const { state, edit, plan, api } = fixture();
  await edit("updated");
  state.skippedCount = 1;
  await assert.rejects(plan,/扫描不完整/);
  state.skippedCount = 0;
  const record = [...state.db.values()][0];
  record.messageId = "unrelated";
  await assert.rejects(plan,/检查点/);
  state.db.clear();
  await assert.rejects(plan,/检查点/);
  api.storage.get = async () => { throw Error("I/O"); };
  await assert.rejects(plan,/I\/O/);
});

test("untraceable edits and legacy snapshots cannot trigger deletion", async () => {
  const { state, begin, api, plan, session } = fixture();
  const run = await begin();
  state.files["C:/A/new.md"] = "manual";
  await plugin.sealCheckpoint(api,run);
  assert.equal(state.db.size,0);
  assert.equal((await plan()).changes,undefined);
  delete session.messages[0].scope;
  assert.equal((await plan()).changes,undefined);
});

test("explicit sandbox on initial, resumed, one-shot and naming calls", () => {
  for (const permission of ["read-only", "workspace-write", "danger-full-access"]) {
    for (const id of ["", "thread"]) {
      for (const inline of [true,false]) {
        const args = plugin.codexArgs({permission}, "D:/单位 文稿", id, inline);
        assert.equal(args[args.indexOf("--sandbox")+1],inline?"read-only":permission);
        assert.ok(!args.includes("--full-auto"));
        assert.equal(args.at(-1),"-");
        assert.equal(args.includes("resume"),Boolean(id));
      }
    }
  }
  assert.ok(plugin.deepseekArgs(defaults.deepseek,"",true,"").includes("read-only"));
  assert.ok(plugin.agyRuntimeArgs(defaults.antigravity,true).includes("plan"));
  assert.equal(plugin.normalizeSettings({providers:{codex:{permission:"invalid"}}}).providers.codex.permission,"read-only");
});

test("provider probe detects an incompatible Codex command even after --version succeeds", async () => {
  const api = {process:{spawn:async ({args,onEvent}) => {
    onEvent({type:"exit",code:args.includes("--version") ? 0 : 2});
    return {kill:async()=>{}};
  }}};
  assert.equal((await plugin.probeProvider(api,"codex","codex")).ok,false);
});

test("prompt excludes other tabs and preserves explicitly replayed long history", () => {
  const { state, api } = fixture();
  state.tabs = [{id:"x",path:"D:/private.md",dirty:true,content:"PRIVATE_SENTINEL"}];
  const messages = [{role:"user",content:"甲".repeat(20000)+"TAIL"}, {role:"assistant",content:"先前答复"},{role:"user",content:"current"}];
  const prompt = plugin.buildChatPrompt(api,{replayHistory:true,messages},"current");
  assert.ok(prompt.includes("TAIL") && prompt.includes("先前答复"));
  assert.ok(!prompt.includes("PRIVATE_SENTINEL"));
  assert.equal(prompt.split("current").length,2);
  assert.ok(!plugin.buildChatPrompt(api,{replayHistory:false,messages},"current").includes("TAIL"));
});

test("one-shot task preserves Markdown whitespace and excludes Codex progress", async () => {
  const { api } = fixture();
  const text = "    example()\n\n";
  api.process = {spawn:async ({onEvent})=>({kill:async()=>{},write:async()=>{},closeStdin:async()=>{
    for (const message of ["progress",text]) onEvent({type:"stdout",line:JSON.stringify({type:"item.completed",item:{type:"agent_message",text:message}})});
    onEvent({type:"stdout",line:JSON.stringify({type:"turn.completed"})});
  }})};
  assert.equal(await plugin.runOneShotTask(api,"codex","C:/A","mock"),text);
});

test("diff skips identical lines for long and mixed-newline documents", () => {
  const lines = Array.from({length:1000},(_,i)=>String(i));
  const original=lines.join("\r\n");
  assert.ok(plugin.buildLineDiffOps(original,lines.join("\n")).every(op=>op.type==="same"));
  lines[401]="modified";
  const ops=plugin.buildLineDiffOps(original,lines.join("\n"));
  assert.equal(ops.filter(op=>op.type!=="same").length,2);
  assert.equal(ops.find(op=>op.type==="ins").newNo,402);
});

test("normalization reserves the built-in slot and preserves recovery metadata", () => {
  const agentDocs=Array.from({length:20},(_,i)=>({id:"a"+i,name:"a"+i,content:"x".repeat(30001)}));
  const result=plugin.normalizeSettings({agentDocs});
  assert.equal(result.agentDocs.length,20);
  assert.equal(result.agentDocs[0].builtin,true);
  assert.ok(result.agentDocs.every(d=>d.content.length<=30000));
  const session=plugin.normalizeSessions([{id:"one",scope:"A",messages:[
    {id:"m",role:"user",scope:"A",checkpoint:"ready",content:"hello"},
    {id:"r",role:"assistant",content:"",status:"running"},
  ]}])[0];
  assert.equal(session.messages[0].checkpoint,"ready");
  assert.equal(session.messages[1].status,"error");
});

test("skill references support multiple names and skip Markdown math", () => {
  assert.deepEqual(plugin.skillMentions("$one $two-2 与 $x + y$ 以及 $中文"), ["one","two-2","中文"]);
  assert.deepEqual(plugin.skillMentions("$$\n$x + y\n$$ $5 $foo$"), []);
});

test("Antigravity uses one source of reasoning effort for chat and one-shot tasks", () => {
  for (const inline of [false, true]) {
    const model = "gemini-helium-low";
    const explicit = plugin.agyRuntimeArgs({ ...defaults.antigravity, model, effort: "high" }, inline);
    assert.equal(explicit[explicit.indexOf("--model") + 1], model);
    assert.ok(!explicit.includes("--effort"));

    const adjustable = plugin.agyRuntimeArgs({ ...defaults.antigravity, model: "gemini-helium", effort: "high" }, inline);
    assert.equal(adjustable[adjustable.indexOf("--effort") + 1], "high");
  }
});

test("added selections keep file line ranges and enter the chat prompt once", () => {
  const { api } = fixture();
  const markdown = "# 标题\n\n第一行\n需要解释的选区\n最后一行\n";
  const selected = "需要解释的选区";
  const from = markdown.indexOf(selected);
  const snapshot = {
    docId: "doc-1", path: "C:/A/notes.md", name: "notes.md", markdown,
    selection: { from, to: from + selected.length, text: selected },
    cursorLine: 4, dirty: false, isVirtual: false,
  };
  api.editor.getSnapshot = () => snapshot;
  const context = plugin.buildChatContextAttachment(snapshot);
  assert.equal(context.name, "notes.md");
  assert.equal(context.startLine, 4);
  assert.equal(context.endLine, 4);
  assert.equal(context.chars, selected.length);
  const prompt = plugin.buildChatPrompt(api, { messages: [] }, "请解释这段", "", [context]);
  assert.ok(prompt.includes("COLUMBIA_ATTACHED_CONTEXT"));
  assert.ok(prompt.includes("C:/A/notes.md（第 4 行）"));
  assert.equal(prompt.split(selected).length - 1, 1);
  assert.ok(prompt.includes("【用户请求】\n请解释这段"));

  const long = "甲".repeat(13000);
  const clipped = plugin.buildChatContextAttachment({ ...snapshot, selection: { from: 0, to: 13000, text: long } });
  assert.equal(clipped.text.length, 12000);
  assert.equal(clipped.chars, 13000);
  assert.equal(clipped.truncated, true);
  assert.equal(plugin.normalizeChatContexts(Array.from({ length: 12 }, () => context)).length, 8);
});

test("session normalization preserves sent selection contexts", () => {
  const [session] = plugin.normalizeSessions([{
    id: "s", messages: [{
      id: "m", role: "user", content: "解释", contexts: [{
        id: "ctx1", docId: "d", path: "C:/A/a.md", name: "a.md", from: 2, to: 6,
        startLine: 3, endLine: 4, text: "选区文字", chars: 4, dirty: true, isVirtual: false,
      }],
    }],
  }]);
  assert.equal(session.messages[0].contexts.length, 1);
  assert.equal(session.messages[0].contexts[0].text, "选区文字");
  assert.equal(session.messages[0].contexts[0].endLine, 4);
});

test("Columbia registers Add to Chat instead of the removed inline edit command", async () => {
  const activated = {};
  new Function("exports", src)(activated);
  const commands = [];
  const menuItems = [];
  const notices = [];
  const opened = [];
  let snapshot = {
    docId: "doc-1", path: "C:/A/notes.md", name: "notes.md",
    markdown: "第一段\n需要添加到对话的文字\n",
    selection: { from: 4, to: 15, text: "需要添加到对话的文字" },
    cursorLine: 2, dirty: false, isVirtual: false,
  };
  activated.activate({
    storage: { get: async () => null, set: async () => {} },
    notify: (message) => notices.push(message),
    registerWorkspaceTab: () => {},
    registerSettingsPage: () => {},
    registerEditorCommand: (command) => commands.push(command),
    registerContextMenuItem: (item) => menuItems.push(item),
    onUnload: () => {},
    on: () => () => {},
    getActiveDoc: () => null,
    getRules: () => ({}),
    getSettings: () => ({}),
    editor: { getSnapshot: () => snapshot },
    workspace: { getFolders: () => ["C:/A"] },
    ui: { openWorkspaceTab: (id) => opened.push(id) },
  });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].id, "add-to-chat");
  assert.equal(commands[0].label, "Ask Columbia");
  assert.equal(commands[0].shortcut, "Ctrl+L");
  assert.equal(menuItems.length, 1);
  assert.equal(menuItems[0].label, "Ask Columbia");
  assert.equal(menuItems[0].target, "file-tree");
  await commands[0].run();
  assert.deepEqual(opened, ["assistant"]);
  await menuItems[0].onClick({ path: "C:/A/chapters", name: "chapters", isDir: true });
  assert.deepEqual(opened, ["assistant", "assistant"]);
  snapshot = { ...snapshot, selection: { from: 2, to: 2, text: "" }, cursorLine: 2 };
  await commands[0].run();
  assert.equal(opened.length, 3);
  const lineCtx = plugin.buildChatContextAttachment(snapshot);
  assert.equal(lineCtx.startLine, 2);
  assert.equal(lineCtx.text, "需要添加到对话的文字");

  snapshot = { ...snapshot, markdown: "", path: "", isVirtual: true, selection: { from: 0, to: 0, text: "" }, cursorLine: 1 };
  await commands[0].run();
  assert.equal(opened.length, 3);
  assert.ok(notices.some((message) => message.includes("需要引用的内容行")));
});

test("file and folder contexts normalize and enter chat prompts without empty-text rejection", () => {
  const { api } = fixture();
  const normalized = plugin.normalizeChatContexts([
    { kind: "file", path: "C:/A/notes.md", name: "notes.md" },
    { kind: "folder", path: "C:/A/chapters", name: "chapters" },
  ]);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].kind, "file");
  assert.equal(normalized[1].kind, "folder");
  const prompt = plugin.buildChatPrompt(api, { messages: [] }, "帮我总结", "", normalized);
  assert.ok(prompt.includes("上下文 1（文件）：C:/A/notes.md"));
  assert.ok(prompt.includes("上下文 2（文件夹）：C:/A/chapters"));
});

test("extractColumbiaQuestions parses valid blocks, strips them from prose, and tolerates streaming/invalid JSON", () => {
  const sample = '先确认一下：\n\n```columbia-question\n{"question":"目标读者？","multi":false,"options":["(推荐) 科研论文","技术博客"]}\n```\n';
  const parsed = plugin.extractColumbiaQuestions(sample);
  assert.equal(parsed.content, "先确认一下：");
  assert.equal(parsed.pending, false);
  assert.deepEqual(parsed.questions, [{
    question: "目标读者？",
    multi: false,
    options: ["(推荐) 科研论文", "技术博客"],
  }]);

  const partial = '思考中\n```columbia-question\n{"question":"未完成';
  const streaming = plugin.extractColumbiaQuestions(partial);
  assert.equal(streaming.content, "思考中");
  assert.equal(streaming.pending, true);
  assert.equal(streaming.questions.length, 0);

  const invalid = '```columbia-question\n{bad json}\n```';
  const fallback = plugin.extractColumbiaQuestions(invalid);
  assert.equal(fallback.questions.length, 0);
  assert.equal(fallback.content, invalid);
});

test("agy ACP helpers map args, models, thought levels, modes, commands, and native ask_question payloads", () => {
  assert.deepEqual(plugin.agyAcpArgs({ sandbox: true }), ["acp", "--stdio", "--sandbox"]);
  assert.deepEqual(plugin.agyAcpArgs({ sandbox: false }), ["acp", "--stdio"]);

  const sessionResult = {
    configOptions: [
      { id: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon" }, { value: "gemini-helium" }] },
      { id: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "medium" }, { value: "high" }, { value: "xhigh" }] },
      { id: "mode", currentValue: "default", options: [{ value: "default" }, { value: "accept-edits" }, { value: "plan" }] },
    ],
  };

  // Combined model slug overrides separate effort and maps auto -> accept-edits.
  const combined = plugin.resolveAcpModelSelection(
    { model: "gemini-helium-low", effort: "high", mode: "auto" },
    sessionResult,
  );
  assert.deepEqual(combined.updates, [
    { configId: "model", value: "gemini-helium" },
    { configId: "thought_level", value: "low" },
    { configId: "mode", value: "accept-edits" },
  ]);

  // Base model + max effort falls back to xhigh when max is unavailable.
  const fallbackMax = plugin.resolveAcpModelSelection(
    { model: "gemini-4-neon", effort: "max", mode: "default" },
    sessionResult,
  );
  assert.deepEqual(fallbackMax.updates, [
    { configId: "thought_level", value: "xhigh" },
  ]);

  // Live ACP commands classify builtins as command and others as skill with dedup.
  const cmds = plugin.normalizeAcpCommands([
    { name: "grill-me", description: "Interview me" },
    { name: "grill-me", description: "Duplicate" },
    { name: "cad-mcad", description: "3D CAD" },
    { name: "usage", description: "Usage" },
  ]);
  assert.deepEqual(cmds, [
    { name: "grill-me", description: "Interview me", source: "Antigravity ACP", kind: "command" },
    { name: "cad-mcad", description: "3D CAD", source: "Antigravity 技能", kind: "skill" },
    { name: "usage", description: "Usage", source: "Antigravity ACP", kind: "command" },
  ]);

  // Native ask_question tool_call rawInput uses is_multi_select.
  const qs = plugin.extractAcpQuestions({
    name: "ask_question",
    rawInput: {
      questions: [{ is_multi_select: true, options: ["(Recommended) 黑色", "白色"], question: "喜欢哪个颜色？" }],
    },
  });
  assert.deepEqual(qs, [{
    question: "喜欢哪个颜色？",
    multi: true,
    options: ["(Recommended) 黑色", "白色"],
  }]);

  // Plain-text fallback echoed after ask_question is stripped while preserving real prose.
  const stripped = plugin.stripAcpQuestionEcho(
    "先确认一下：\n喜欢哪个颜色？\n- [1] (Recommended) 黑色\n- [2] 白色\n",
    qs,
  );
  assert.equal(stripped, "先确认一下：");
});

test("createAcpClient correlates JSON-RPC responses, routes server requests/notifications, and rejects on exit", async () => {
  const sent = [];
  const notifications = [];
  const requests = [];
  let killed = false;
  const client = plugin.createAcpClient({
    handle: {
      writeLine: async (line) => { sent.push(JSON.parse(line)); },
      kill: async () => { killed = true; },
    },
    onNotification: (msg) => notifications.push(msg),
    onRequest: (msg) => requests.push(msg),
  });

  const initPromise = client.request("initialize", { protocolVersion: 1 });
  assert.equal(sent[0].method, "initialize");
  assert.equal(sent[0].id, 1);
  client.handleEvent({ type: "stdout", line: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } }) });
  assert.deepEqual(await initPromise, { protocolVersion: 1 });

  client.handleEvent({ type: "stdout", line: JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk" } } }) });
  assert.equal(notifications.length, 1);

  client.handleEvent({ type: "stdout", line: JSON.stringify({ jsonrpc: "2.0", id: 77, method: "session/request_permission", params: { options: [] } }) });
  assert.equal(requests.length, 1);
  await client.respond(77, { outcome: { outcome: "cancelled" } });
  assert.deepEqual(sent.at(-1), { jsonrpc: "2.0", id: 77, result: { outcome: { outcome: "cancelled" } } });

  const pendingPromise = client.request("session/prompt", {});
  client.handleEvent({ type: "exit", code: 1 });
  await assert.rejects(pendingPromise, /已退出/);
  client.dispose();
  assert.equal(killed, false); // Already closed on exit.
});

test("trackTool accepts capital-P Path from ACP write_file and buildChatPrompt omits columbia-question for Antigravity", () => {
  const run = { cwd: "C:/A", edited: new Set() };
  plugin.trackTool(run, "write_file", { Path: "C:\\A\\draft.md", Content: "hi" });
  assert.ok(run.edited.has("c:/a/draft.md"));

  const { api } = fixture();
  const agyPrompt = plugin.buildChatPrompt(api, { provider: "antigravity", messages: [] }, "hi");
  assert.ok(!agyPrompt.includes("columbia-question"));
  const codexPrompt = plugin.buildChatPrompt(api, { provider: "codex", messages: [] }, "hi");
  assert.ok(codexPrompt.includes("columbia-question"));

  const [session] = plugin.normalizeSessions([{
    id: "s1",
    provider: "antigravity",
    messages: [{
      id: "m1",
      role: "assistant",
      content: "done",
      questions: [{ question: "方向？", is_multi_select: true, options: ["A", "B"] }],
    }],
  }]);
  assert.deepEqual(session.messages[0].questions, [{ question: "方向？", multi: true, options: ["A", "B"] }]);
});

test("normalizeSessions and buildHistoryReplay preserve inline questionRounds and answers", () => {
  const [session] = plugin.normalizeSessions([{
    id: "s2",
    provider: "antigravity",
    replayHistory: true,
    messages: [
      { id: "u1", role: "user", content: "/grill-me 你好" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        questionRounds: [{
          questions: [{ question: "核心目标？", multi: false, options: ["写新文章", "改稿"] }],
          answers: [{ selected: [0], other: "聚焦科研写作" }],
        }],
      },
      { id: "u2", role: "user", content: "继续" },
    ],
  }]);
  assert.deepEqual(session.messages[1].questionRounds[0].answers, [{ selected: [0], other: "聚焦科研写作" }]);
  const replay = plugin.buildHistoryReplay(session);
  assert.ok(replay.includes("Q: 核心目标？"));
  assert.ok(replay.includes("A: 写新文章、聚焦科研写作"));
});

test("normalizeUsage and formatUsage show cached read breakdown", () => {
  const cached = plugin.normalizeUsage({
    inputTokens: 2486,
    outputTokens: 595,
    cachedReadTokens: 16813,
    thoughtTokens: 202,
    totalTokens: 19894,
  });
  assert.equal(plugin.formatUsage(cached), "新增 2.5k · 缓存 16.8k (87%) · 思考 202 · 输出 595 · 总计 19.9k");

  const uncached = plugin.normalizeUsage({ inputTokens: 19009, outputTokens: 80, totalTokens: 19089 });
  assert.equal(plugin.formatUsage(uncached), "输入 19k · 输出 80 · 总计 19.1k");

  assert.equal(plugin.formatUsage(plugin.normalizeUsage({ totalTokens: 420 })), "总计 420 tokens");

  // Codex / OpenAI / DeepSeek inclusive cache fields & reasoning_output_tokens.
  const codexUsage = plugin.normalizeUsage({
    input_tokens: 24763,
    cached_input_tokens: 24448,
    cache_write_input_tokens: 120,
    output_tokens: 122,
    reasoning_output_tokens: 45,
  });
  assert.equal(codexUsage.cachedRead, 24448);
  assert.equal(codexUsage.cachedReadInclusive, true);
  assert.equal(codexUsage.cachedWrite, 120);
  assert.equal(codexUsage.thought, 45);
  assert.equal(plugin.formatUsage(codexUsage), "新增 315 · 缓存 24.4k (99%) · 写入 120 · 思考 45 · 输出 122");
  assert.equal(plugin.deriveContextUsageFromTurn(codexUsage, { size: 200000 }).used, 24763);

  const openaiNested = plugin.normalizeUsage({
    prompt_tokens: 20000,
    completion_tokens: 100,
    total_tokens: 20100,
    prompt_tokens_details: { cached_tokens: 18000 },
    completion_tokens_details: { reasoning_tokens: 30 },
  });
  assert.equal(openaiNested.cachedReadInclusive, true);
  assert.equal(openaiNested.thought, 30);
  assert.equal(plugin.deriveContextUsageFromTurn(openaiNested, null).used, 20000);

  const deepseekNative = plugin.normalizeUsage({
    prompt_tokens: 12000,
    prompt_cache_hit_tokens: 9500,
    completion_tokens: 200,
    total_tokens: 12200,
  });
  assert.equal(deepseekNative.cachedReadInclusive, true);
  assert.equal(plugin.deriveContextUsageFromTurn(deepseekNative, null).used, 12000);

  const agyTurn = plugin.normalizeUsage({
    inputTokens: 2173,
    outputTokens: 41,
    cachedReadTokens: 22636,
    cachedWriteTokens: 0,
    thoughtTokens: 38,
    totalTokens: 24850,
  });
  assert.equal(agyTurn.cachedReadInclusive, undefined);
  assert.equal(plugin.deriveContextUsageFromTurn(agyTurn, { size: 1048576 }).used, 24809);

  // Cumulative session usage across mixed exclusive & inclusive turns.
  const summary = plugin.summarizeSessionUsage([
    { role: "user", content: "hi" },
    { role: "assistant", usage: agyTurn },
    { role: "assistant", usage: codexUsage },
    { role: "assistant", usage: openaiNested },
  ]);
  assert.deepEqual(summary, { total: 24850 + (24763 + 122) + 20100, cachedRead: 22636 + 24448 + 18000, turns: 3, hitRate: 94 });
  assert.equal(plugin.summarizeSessionUsage([{ role: "assistant", content: "no usage" }]), null);
});

test("stripAcpQuestionEcho handles multi-select suffix and partial streaming options", () => {
  const qs = [{
    question: "是否需要顺便包含以下 Pagella 特色排版元素？",
    multi: true,
    options: [
      "(Recommended) 纯文本 + 多级标题即可",
      "加入 GFM 三线表与表题引用",
      "加入块级公式",
    ],
  }];
  const partialEcho = "准备好了：\n是否需要顺便包含以下 Pagella 特色排版元素？（可多选）\n- [1] (Recommended) 纯文本 + 多级标题即可\n- [2] 加入 GFM 三线表与表题引用\n";
  assert.equal(plugin.stripAcpQuestionEcho(partialEcho, qs), "准备好了：");
});

test("DSH ACP helpers flatten grouped models and resolve reasoning_effort config option", () => {
  assert.deepEqual(plugin.dshAcpArgs("C:/patch.yml"), ["--profile", "acp", "--patch", "C:/patch.yml"]);
  assert.deepEqual(plugin.dshAcpArgs(""), ["--profile", "acp"]);

  const dshSession = {
    configOptions: [
      {
        id: "model",
        category: "model",
        currentValue: '["deepseek-official","deepseek-v4-flash"]',
        options: [
          {
            group: "deepseek-official",
            name: "DeepSeek API",
            options: [
              { value: '["deepseek-official","deepseek-v4-flash"]', name: "deepseek-v4-flash" },
              { value: '["deepseek-official","deepseek-v4-pro"]', name: "DeepSeek-V4-Pro", description: "Stronger reasoning" },
            ],
          },
          {
            group: "deepseek-account",
            name: "DeepSeek Account",
            options: [
              { value: '["deepseek-account","deepseek-flash"]', name: "DeepSeek-V4.1-Flash" },
            ],
          },
        ],
      },
      {
        id: "reasoning_effort",
        category: "thought_level",
        currentValue: "high",
        options: [
          { value: "off", name: "Off" },
          { value: "low", name: "Low" },
          { value: "high", name: "High" },
          { value: "max", name: "Max" },
        ],
      },
    ],
  };

  const flat = plugin.flattenAcpSelectOptions(dshSession.configOptions[0].options);
  assert.equal(flat.length, 3);
  assert.equal(flat[1].group, "DeepSeek API");
  assert.equal(flat[2].group, "DeepSeek Account");

  const resolved = plugin.resolveAcpModelSelection(
    { model: '["deepseek-official","deepseek-v4-pro"]', effort: "max" },
    dshSession,
  );
  assert.deepEqual(resolved.updates, [
    { configId: "model", value: '["deepseek-official","deepseek-v4-pro"]' },
    { configId: "reasoning_effort", value: "max" },
  ]);
});

test("buildHistoryReplay enforces budget cap and folds old selection contexts", () => {
  const messages = [];
  for (let i = 0; i < 16; i++) {
    messages.push({
      role: "user",
      content: `第${i}轮：` + "文".repeat(5000),
      contexts: [{
        kind: "selection",
        path: `C:/A/ch${i}.md`,
        name: `ch${i}.md`,
        startLine: 1,
        endLine: 10,
        text: `选区${i}_` + "容".repeat(2000),
        chars: 2005,
      }],
    });
    messages.push({
      role: "assistant",
      content: `回复${i}：` + "答".repeat(4000),
    });
  }
  messages.push({ role: "user", content: "当前请求" });

  const replay = plugin.buildHistoryReplay({ messages });
  assert.ok(replay.length <= 60500, `expected capped replay, got ${replay.length}`);
  assert.ok(replay.includes("条历史消息已省略"));
  assert.ok(replay.includes("第15轮"));
  assert.ok(replay.includes("回复15"));
  assert.ok(!replay.includes("第0轮"));

  const folded = plugin.buildHistoryReplay({
    messages: [
      {
        role: "user",
        content: "早期问题",
        contexts: [{
          kind: "selection",
          path: "C:/A/old.md",
          name: "old.md",
          startLine: 1,
          endLine: 5,
          text: "OLD_SELECTION_BODY",
          chars: 18,
        }],
      },
      { role: "assistant", content: "r1" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "r2" },
      { role: "user", content: "u3" },
      { role: "assistant", content: "r3" },
      { role: "user", content: "u4" },
      { role: "assistant", content: "r4" },
      { role: "user", content: "current" },
    ],
  });
  assert.ok(folded.includes("历史已折叠"));
  assert.ok(!folded.includes("OLD_SELECTION_BODY"));
});

test("buildChatPromptWithMeta omits unchanged rules only on matching active thread", () => {
  const state = { rules: { name: "母版A", page: { size: "A4" } } };
  const api = {
    getRules: () => state.rules,
    getSettings: () => ({}),
    editor: { getSnapshot: () => null },
    workspace: { getFolders: () => ["C:/A"], getOpenTabs: () => [] },
  };
  const first = plugin.buildChatPromptWithMeta(api, { provider: "antigravity", conversationId: "", messages: [] }, "hi");
  assert.equal(first.rulesOmitted, false);
  assert.ok(first.prompt.includes("母版A"));

  const second = plugin.buildChatPromptWithMeta(
    api,
    { provider: "antigravity", conversationId: "conv-1", rulesFingerprint: first.rulesFingerprint, replayHistory: false, messages: [] },
    "follow-up",
  );
  assert.equal(second.rulesOmitted, true);
  assert.ok(second.prompt.includes(plugin.RULES_UNCHANGED_NOTE));
  assert.ok(!second.prompt.includes("母版A"));

  state.rules = { name: "母版B", page: { size: "A4" } };
  const changed = plugin.buildChatPromptWithMeta(
    api,
    { provider: "antigravity", conversationId: "conv-1", rulesFingerprint: first.rulesFingerprint, replayHistory: false, messages: [] },
    "after change",
  );
  assert.equal(changed.rulesOmitted, false);
  assert.ok(changed.prompt.includes("母版B"));

  const forced = plugin.buildChatPromptWithMeta(
    api,
    { provider: "antigravity", conversationId: "conv-1", rulesFingerprint: changed.rulesFingerprint, replayHistory: false, messages: [] },
    "forced",
    "",
    [],
    [],
    [],
    { forceFullRules: true },
  );
  assert.equal(forced.rulesOmitted, false);
  assert.ok(forced.prompt.includes("母版B"));
});

test("normalizeContextUsage and deriveContextUsageFromTurn handle exact and estimated usage", () => {
  const exact = plugin.normalizeContextUsage({ used: 42000, size: 200000, updatedAt: 1234 });
  assert.deepEqual(exact, { used: 42000, size: 200000, updatedAt: 1234 });
  assert.equal(plugin.normalizeContextUsage({ used: -1 }), null);

  const estimated = plugin.deriveContextUsageFromTurn({ input: 2400, cachedRead: 16000, output: 500, total: 18900 }, { size: 200000 });
  assert.equal(estimated.used, 18400);
  assert.equal(estimated.size, 200000);
  assert.equal(estimated.estimated, true);

  assert.equal(plugin.formatUsageCount(1048576), "1M");
  assert.equal(plugin.formatUsageCount(2000000), "2M");
  assert.equal(plugin.formatUsageCount(18998), "19k");
  assert.equal(plugin.contextRingColor(0.2), "");
  assert.equal(plugin.contextRingColor(0.5), "");
  assert.equal(plugin.contextRingColor(0.8), "rgb(234, 179, 8)");
  assert.equal(plugin.contextRingColor(1.0), "rgb(239, 68, 68)");
});

test("buildChatPromptWithMeta survives session roundtrip via normalizeSessions", () => {
  const api = {
    getRules: () => ({ name: "默认母版", page: { size: "A4" } }),
    getSettings: () => ({}),
    editor: { getSnapshot: () => null },
    workspace: { getFolders: () => ["C:/A"], getOpenTabs: () => [] },
  };
  const first = plugin.buildChatPromptWithMeta(api, { provider: "antigravity", conversationId: "", messages: [] }, "turn 1");
  const [restored] = plugin.normalizeSessions([{
    id: "sess-1",
    provider: "antigravity",
    conversationId: "conv-abc",
    replayHistory: false,
    rulesFingerprint: first.rulesFingerprint,
    contextUsage: { used: 18998, size: 1048576, updatedAt: 999 },
    messages: [
      { id: "u1", role: "user", content: "turn 1" },
      { id: "a1", role: "assistant", content: "ok" },
    ],
  }]);
  assert.equal(restored.rulesFingerprint, first.rulesFingerprint);
  assert.deepEqual(restored.contextUsage, { used: 18998, size: 1048576, updatedAt: 999 });
  const second = plugin.buildChatPromptWithMeta(api, restored, "turn 2");
  assert.equal(second.rulesOmitted, true);
  assert.ok(second.prompt.includes(plugin.RULES_UNCHANGED_NOTE));
});

test("only reply examples expose copyable Markdown without the outer quote markers", () => {
  const source = [
    "一般引用：",
    "> 普通引用。",
    "",
    "下面是改写示例（保留公式和引用）：",
    "> ## 方法  ",
    ">",
    "> 参数 $\\Delta p$，见 [@ 图 4-3]。",
    ">   - 缩进",
    "> > 嵌套引用",
    "> </textarea><script>x</script>",
    "",
    "另一个片段：",
    "> [!EXAMPLE]",
    "> # 结果",
    "",
    "```md",
    "> [!EXAMPLE]",
    "```",
  ].join("\n");
  const html = plugin.renderMarkdown(source, { exampleViews: true, rawExamples: new Set(["1"]) });
  assert.equal((html.match(/data-columbia-example=/g) || []).length, 2);
  assert.match(html, /<blockquote><p>普通引用。<\/p><\/blockquote>/);
  assert.match(html, /data-columbia-example="0" data-mode="preview"/);
  assert.match(html, /data-columbia-example="1" data-mode="raw"/);
  assert.match(html, /data-example-preview hidden><h2>结果<\/h2>/);
  assert.match(html, /data-example-raw readonly spellcheck="false" aria-label="Raw Markdown" hidden>\n## 方法  \n\n参数 \$\\Delta p\$，见 \[@ 图 4-3\]。\n  - 缩进\n&gt; 嵌套引用\n&lt;\/textarea&gt;&lt;script&gt;x&lt;\/script&gt;<\/textarea>/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(plugin.renderMarkdown(source), /data-example-view=/);
});

test("renderMarkdown renders GFM tables, blockquotes, hr, links, inline/block math, and protects code/XSS", () => {
  const sample = [
    "**“卸载膨胀”是什么意思？**",
    "",
    "在力学语境里，下降了 $\\Delta p_b$，对应公式中的 $V_m^{(1)} C_l \\Delta p_b$ 项，价格 \\$100。",
    "",
    "---",
    "",
    "原句（[4.1_泄漏参数分步计算模型.md](file:///E:/文件/大论文/4.1_泄漏参数分步计算模型.md#L21)）：",
    "> 保护液**卸载膨胀**、温变热膨胀及管柱回缩",
    "",
    "| 替代词 | 替换后效果 | 评价 |",
    "| :--- | :---: | ---: |",
    "| **降压弹性膨胀**（最推荐） | 保护液**降压弹性膨胀**…… | 紧扣“压降 $\\Delta p_b$” |",
    "| `a\\|b` | ~~旧词~~ | [文档](https://example.com/a_(b)) |",
    "",
    "$$",
    "H_l = H_p - H_g",
    "$$",
    "",
    "1. 第一项",
    "  - [x] 已完成任务",
    "  - [ ] 待办任务",
    "",
    "```python",
    "x = 1 < 2 and $HOME",
    "```",
  ].join("\n");

  const mathCalls = [];
  const html = plugin.renderMarkdown(sample, {
    renderMath(expr, display) {
      mathCalls.push({ expr, display });
      return `<katex data-display="${display ? "1" : "0"}">${expr}</katex>`;
    },
  });

  // Headings/bold/hr/blockquote/table/code/lists
  assert.ok(html.includes("<strong>“卸载膨胀”是什么意思？</strong>"));
  assert.ok(html.includes('<hr class="columbia-hr">'));
  assert.ok(html.includes("<blockquote><p>保护液<strong>卸载膨胀</strong>、温变热膨胀及管柱回缩</p></blockquote>"));
  assert.ok(html.includes('<table class="columbia-table">'));
  assert.ok(html.includes('<th style="text-align:center">替换后效果</th>'));
  assert.ok(html.includes('<th style="text-align:right">评价</th>'));
  assert.ok(html.includes('<del>旧词</del>'));
  assert.ok(html.includes('<code class="columbia-inline-code">a|b</code>'));
  assert.ok(html.includes("<ol><li>第一项<ul>"));
  assert.ok(html.includes('columbia-task-box is-checked'));
  assert.ok(html.includes('columbia-code-copy'));
  assert.ok(html.includes("x = 1 &lt; 2 and $HOME"));

  // Math rendered via host callback (both inline, inside table, and block)
  assert.equal(mathCalls.length, 4);
  assert.deepEqual(mathCalls[0], { expr: "\\Delta p_b", display: false });
  assert.deepEqual(mathCalls[1], { expr: "V_m^{(1)} C_l \\Delta p_b", display: false });
  assert.deepEqual(mathCalls[2], { expr: "\\Delta p_b", display: false });
  assert.deepEqual(mathCalls[3], { expr: "H_l = H_p - H_g", display: true });
  assert.ok(html.includes("价格 $100"));

  // File link preserves snake_case label without italicizing underscores, and parses path + line
  assert.ok(html.includes('class="columbia-link is-file"'));
  assert.ok(html.includes(">4.1_泄漏参数分步计算模型.md</a>"));
  assert.ok(!html.includes("<em>泄漏参数分步计算模型</em>"));
  assert.ok(html.includes('href="https://example.com/a_(b)"'));

  const parsedFile = plugin.parseMarkdownLinkTarget("file:///E:/文件/4.1_泄漏参数.md#L21");
  assert.equal(parsedFile.kind, "file");
  assert.equal(parsedFile.filePath, "E:/文件/4.1_泄漏参数.md");
  assert.equal(parsedFile.line, 21);

  // Fallback Unicode math & XSS protection
  const fallbackHtml = plugin.renderMarkdown("式 $\\Delta p_b$ 与 [bad](javascript:alert(1)) <script>x</script>");
  assert.ok(fallbackHtml.includes("columbia-math-fallback"));
  assert.ok(fallbackHtml.includes("Δ p<sub>b</sub>"));
  assert.ok(!fallbackHtml.includes("<a "));
  assert.ok(fallbackHtml.includes("&lt;script&gt;x&lt;/script&gt;"));
});


test("only a missing Codex rollout qualifies for resume recovery", () => {
  assert.equal(plugin.isMissingCodexThread("Error: thread/resume: thread/resume failed: no rollout found for thread id 0001 (code -32600)"), true);
  assert.equal(plugin.isMissingCodexThread("Error: thread/resume: authentication expired"), false);
  assert.equal(plugin.isMissingCodexThread("Error: workspace contains no rollout found for thread id"), false);
});


test("rewind confirmation survives immediate modal remount and resolves on dismissal", async () => {
  let modal;
  const api = { ui: { openModal(value) { modal = value; } } };
  const button = { dataset: { rewind: "both" } };
  const container = () => ({
    querySelectorAll(selector) { return selector === "[data-rewind]" ? [button] : []; },
  });
  const choice = plugin.chooseRewind(api, { changes: [] }, 1);
  modal.render(container(), () => {})();
  const close = modal.render(container(), () => {});
  await Promise.resolve();
  button.onclick();
  close();
  assert.equal(await choice, "both");

  const dismissed = plugin.chooseRewind(api, {}, 1);
  modal.render(container(), () => {})();
  assert.equal(await dismissed, "cancel");
});


test("openFloatingDropdown mounts and listens inside detached ownerDocument and ownerWindow", () => {
  const mainAppended = [];
  const popupAppended = [];
  const popupDocEvents = [];
  const popupWinEvents = [];
  const mainDocEvents = [];
  const mainWinEvents = [];
  const makeMenu = () => ({
    className: "",
    innerHTML: "",
    style: {},
    setAttribute() {},
    getBoundingClientRect() { return { width: 200, height: 120 }; },
    addEventListener() {},
    removeEventListener() {},
    contains() { return false; },
    querySelectorAll() { return []; },
    remove() { this.removed = true; },
  });
  const popupWin = {
    innerWidth: 640,
    innerHeight: 480,
    addEventListener(type) { popupWinEvents.push(type); },
    removeEventListener(type) { popupWinEvents.push(`off:${type}`); },
  };
  const popupDoc = {
    defaultView: popupWin,
    activeElement: null,
    createElement() { return makeMenu(); },
    body: { appendChild(node) { popupAppended.push(node); } },
    addEventListener(type) { popupDocEvents.push(type); },
    removeEventListener(type) { popupDocEvents.push(`off:${type}`); },
  };
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  globalThis.document = {
    body: { appendChild(node) { mainAppended.push(node); } },
    createElement() { throw new Error("must use trigger.ownerDocument.createElement"); },
    addEventListener(type) { mainDocEvents.push(type); },
    removeEventListener(type) { mainDocEvents.push(`off:${type}`); },
  };
  globalThis.window = {
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener(type) { mainWinEvents.push(type); },
    removeEventListener(type) { mainWinEvents.push(`off:${type}`); },
  };
  try {
    const attrs = {};
    const trigger = {
      ownerDocument: popupDoc,
      getBoundingClientRect() { return { left: 500, right: 620, top: 420, bottom: 448 }; },
      setAttribute(k, v) { attrs[k] = v; },
      focus() {},
    };
    assert.equal(plugin.getOwnerDoc(trigger), popupDoc);
    assert.equal(plugin.getOwnerWin(trigger), popupWin);
    plugin.openFloatingDropdown({
      trigger,
      options: [{ value: "codex", label: "Codex" }],
      value: "codex",
      onSelect() {},
    });
    assert.equal(mainAppended.length, 0);
    assert.equal(popupAppended.length, 1);
    assert.equal(mainDocEvents.length, 0);
    assert.equal(mainWinEvents.length, 0);
    assert.deepEqual(popupDocEvents, ["pointerdown", "keydown"]);
    assert.deepEqual(popupWinEvents, ["resize", "scroll"]);
    assert.equal(attrs["aria-expanded"], "true");
    // Clamped inside popup viewport (640x480), not main viewport (1920x1080).
    assert.equal(popupAppended[0].style.left, "432px");
    plugin.closeFloatingDropdown();
    assert.equal(popupAppended[0].removed, true);
    assert.equal(attrs["aria-expanded"], "false");
    assert.ok(popupDocEvents.includes("off:pointerdown"));
    assert.ok(popupWinEvents.includes("off:resize"));
  } finally {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  }
});


test("insertPlainTextInto uses input ownerDocument and ownerWindow instead of main window", () => {
  const calls = [];
  const insertedNodes = [];
  const range = {
    deleted: false,
    deleteContents() { this.deleted = true; },
    insertNode(node) { insertedNodes.push(node); },
    setStartAfter() {},
    collapse() {},
    selectNodeContents() {},
  };
  const sel = {
    rangeCount: 1,
    anchorNode: { inside: true },
    getRangeAt() { return range; },
    removeAllRanges() {},
    addRange() {},
  };
  const popupWin = {
    getSelection() { return sel; },
  };
  const popupDoc = {
    defaultView: popupWin,
    execCommand(cmd, ui, val) {
      calls.push({ where: "popup", cmd, ui, val });
      return true;
    },
    createRange() { return range; },
    createTextNode(text) { return { text }; },
  };
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  globalThis.document = {
    execCommand() { throw new Error("must not call main document.execCommand"); },
  };
  globalThis.window = {
    getSelection() { throw new Error("must not call main window.getSelection"); },
  };
  try {
    const inputEl = {
      ownerDocument: popupDoc,
      contains(node) { return Boolean(node && node.inside); },
      focus() {},
    };
    assert.equal(plugin.insertPlainTextInto(inputEl, "hello"), true);
    assert.deepEqual(calls, [{ where: "popup", cmd: "insertText", ui: false, val: "hello" }]);

    // Fallback Range insertion when execCommand returns false
    popupDoc.execCommand = () => false;
    assert.equal(plugin.insertPlainTextInto(inputEl, "world"), true);
    assert.equal(range.deleted, true);
    assert.deepEqual(insertedNodes, [{ text: "world" }]);
  } finally {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  }
});


test("question parser handles object options, single ACP payload, and pending streaming footer", () => {
  const parsed = plugin.extractColumbiaQuestions([
    "请确认方向：",
    "```columbia-question",
    JSON.stringify({
      question: "采用哪种结构？",
      multi: false,
      options: [{ label: "(推荐) 三段式" }, { text: "问题-方法-结论" }, { title: "按时间线" }],
    }),
    "```",
  ].join("\n"));
  assert.equal(parsed.questions.length, 1);
  assert.deepEqual(parsed.questions[0].options, ["(推荐) 三段式", "问题-方法-结论", "按时间线"]);

  const acpSingle = plugin.extractAcpQuestions({
    name: "ask_question",
    rawInput: {
      question: "目标受众？",
      options: ["审稿人", { label: "课题组" }],
    },
  });
  assert.equal(acpSingle.length, 1);
  assert.deepEqual(acpSingle[0].options, ["审稿人", "课题组"]);

  const pendingHtml = plugin.renderQuestionCardsHtml("m1", parsed.questions, false, {}, null, true);
  assert.match(pendingHtml, /生成中…/);
  assert.doesNotMatch(pendingHtml, /已结束/);

  const doneHtml = plugin.renderQuestionCardsHtml("m1", parsed.questions, false, {}, null, false);
  assert.match(doneHtml, /已结束/);
});


test("renderWorkflowHtml stays open and active with forceActive after /grill-me continuation", () => {
  const msg = {
    id: "m-cont",
    status: "running",
    workflowStartedAt: Date.now() - 2500,
    workflowSteps: [
      { id: "t1", type: "tool", kind: "read", status: "running", paths: ["C:/repo/notes.md"], detail: "C:/repo/notes.md" },
    ],
  };
  const collapsed = plugin.renderWorkflowHtml(msg, { hasAnswer: true });
  assert.doesNotMatch(collapsed, /data-workflow="timeline" open/);

  const active = plugin.renderWorkflowHtml(msg, { hasAnswer: true, forceActive: true });
  assert.match(active, /columbia-workflow-timeline is-streaming" data-workflow="timeline" open/);
  assert.match(active, /正在读取 notes\.md/);
});


test("chronological timelineBlocks interleave thought, text, tools, question, and waiting state", () => {
  const t0 = Date.now() - 4000;
  const assistant = { id: "a-tl", status: "running", timelineBlocks: [] };
  plugin.appendTimelineThought(assistant, "先分析背景。", "g1", t0);
  plugin.appendTimelineText(assistant, "确认你的需求：", "delta", t0 + 1500);
  assert.equal(assistant.timelineBlocks[0].sealed, true);
  assert.equal(assistant.timelineBlocks[0].durationMs, 1500);

  plugin.appendTimelineQuestion(
    assistant,
    [{ question: "采用哪种模式？", multi: false, options: ["(推荐) 模式 A", "模式 B"] }],
    [{ selected: [0], other: "" }],
    ["call-q1"],
    t0 + 2000
  );
  plugin.appendTimelineWaitingThought(assistant, t0 + 2100);
  assert.equal(assistant.timelineBlocks.at(-1).waiting, true);

  const waitingHtml = plugin.renderTimelineBlocksHtml(assistant, {
    renderThoughtMarkdown: (raw) => `<p>${raw}</p>`,
    renderTextMarkdown: (raw) => `<p>${raw}</p>`,
  });
  assert.match(waitingHtml, /思考了 2 秒/);
  assert.match(waitingHtml, /确认你的需求：/);
  assert.match(waitingHtml, /1 个问题/);
  assert.match(waitingHtml, /正在思考 \(<span class="columbia-tl-timer"/);
  assert.match(waitingHtml, /正在等待回复…/);

  // Real thought replaces waiting placeholder in-place preserving startedAt.
  plugin.appendTimelineThought(assistant, "收到选择，继续推理。", "g2", t0 + 3000);
  assert.equal(assistant.timelineBlocks.at(-1).waiting, false);
  assert.equal(assistant.timelineBlocks.at(-1).startedAt, t0 + 2100);

  // Two adjacent tools auto-group; empty waiting placeholder removed when tool arrives.
  plugin.appendTimelineWaitingThought(assistant, t0 + 3200);
  plugin.appendTimelineTool(assistant, "k1", { name: "read_file", kind: "read", status: "done", paths: ["a.md"] }, t0 + 3300);
  plugin.appendTimelineTool(assistant, "k2", { name: "read_file", kind: "read", status: "done", paths: ["b.md"] }, t0 + 3400);
  assert.equal(assistant.timelineBlocks.some((b) => b.waiting), false);

  const grouped = plugin.groupTimelineBlocks(assistant.timelineBlocks);
  assert.equal(grouped.at(-1).type, "tool_group");
  assert.equal(grouped.at(-1).items.length, 2);

  // While the turn is running, a live waiting/streaming thought block stays open,
  // while completed/sealed thought blocks auto-collapse immediately.
  plugin.appendTimelineWaitingThought(assistant, t0 + 3500);
  const runningHtml = plugin.renderTimelineBlocksHtml(assistant, {
    renderThoughtMarkdown: (raw) => `<p>${raw}</p>`,
    renderTextMarkdown: (raw) => `<p>${raw}</p>`,
  });
  const sealedThoughtMatches = [...runningHtml.matchAll(/<details class="columbia-tl-thought" data-tl-node="thought:[^"]+"([^>]*)>/g)];
  assert.equal(sealedThoughtMatches.length, 2);
  for (const m of sealedThoughtMatches) {
    assert.doesNotMatch(m[1], /\bopen\b/);
  }
  assert.match(runningHtml, /<details class="columbia-tl-thought is-streaming" data-tl-node="thought:[^"]+" open>/);
  assert.match(runningHtml, /<details class="columbia-tl-tool-group" data-tl-node="tlgroup:[^"]+" open>/);

  // Explicit user choice to open a finished thought block is preserved while running.
  const firstThoughtId = assistant.timelineBlocks.find((b) => b.type === "thought").id;
  const userOpenedHtml = plugin.renderTimelineBlocksHtml(assistant, {
    tlChoices: new Map([[`thought:${firstThoughtId}`, "open"]]),
    renderThoughtMarkdown: (raw) => `<p>${raw}</p>`,
    renderTextMarkdown: (raw) => `<p>${raw}</p>`,
  });
  assert.match(
    userOpenedHtml,
    new RegExp(`<details class="columbia-tl-thought" data-tl-node="thought:${firstThoughtId}" data-tl-choice="open" open>`)
  );

  plugin.appendTimelineText(assistant, "最终结论。", "delta", t0 + 3600);
  plugin.sealTimelineOpenBlocks(assistant, t0 + 4000, { removeEmptyWaiting: true });

  const persisted = plugin.normalizeTimelineBlocks([
    ...assistant.timelineBlocks,
    { id: "orphan", type: "thought", text: "", waiting: true },
  ]);
  assert.equal(persisted.length, assistant.timelineBlocks.length);
  assert.equal(persisted[0].type, "thought");
  assert.equal(persisted[2].type, "question");
  assert.equal(persisted.at(-1).type, "text");

  assistant.status = "done";
  const doneHtml = plugin.renderTimelineBlocksHtml(assistant, {
    renderThoughtMarkdown: (raw) => `<p>${raw}</p>`,
    renderTextMarkdown: (raw) => `<p>${raw}</p>`,
  });
  assert.match(doneHtml, /<details class="columbia-tl-process" data-tl-node="tlproc:[^"]+">/);
  assert.doesNotMatch(doneHtml, /<details class="columbia-tl-process"[^>]*\bopen\b/);
  assert.match(doneHtml, /读取 2 个文件 · 思考 1 次/);
  assert.match(doneHtml, /已读取 2 个文件/);
  assert.match(doneHtml, /最终结论。/);
  assert.doesNotMatch(doneHtml, /正在思考/);
  assert.doesNotMatch(doneHtml, /<details class="columbia-tl-thought"[^>]*\bopen\b/);
  assert.doesNotMatch(doneHtml, /<details class="columbia-tl-tool-group"[^>]*\bopen\b/);
});


test("findAutoApproveAcpPermissionOption only approves sandboxed execute requests in auto mode", () => {
  const options = [
    { optionId: "allow", kind: "allow_once", name: "Allow" },
    { optionId: "deny", kind: "reject_once", name: "Deny" },
  ];
  assert.equal(
    plugin.findAutoApproveAcpPermissionOption({ mode: "auto", sandbox: true }, { kind: "execute" }, options)?.optionId,
    "allow"
  );
  assert.equal(
    plugin.findAutoApproveAcpPermissionOption({ mode: "auto", sandbox: false }, { kind: "execute" }, options),
    null
  );
  assert.equal(
    plugin.findAutoApproveAcpPermissionOption({ mode: "accept-edits", sandbox: true }, { kind: "execute" }, options),
    null
  );
  assert.equal(
    plugin.findAutoApproveAcpPermissionOption({ mode: "default", sandbox: true }, { kind: "execute" }, options),
    null
  );
  assert.equal(
    plugin.findAutoApproveAcpPermissionOption({ mode: "auto", sandbox: true }, { kind: "edit" }, options),
    null
  );
  assert.equal(
    plugin.findAutoApproveAcpPermissionOption(
      { mode: "auto", sandbox: true },
      { kind: "execute" },
      [{ optionId: "allow_always", kind: "allow_always", name: "Always" }]
    ),
    null
  );
});


test("DeepSeek ACP skips agy mode mapping and honors approval never", () => {
  const sessionResult = {
    configOptions: [
      {
        id: "mode",
        category: "mode",
        currentValue: "read-only",
        options: [
          { value: "read-only", name: "Read-only" },
          { value: "accept-edits", name: "Accept edits" },
        ],
      },
    ],
  };
  const dshSelection = plugin.resolveAcpModelSelection(
    { model: "", permission: "read-only", approval: "never" },
    sessionResult,
    "deepseek"
  );
  assert.equal(dshSelection.mode, "");
  assert.deepEqual(dshSelection.updates, []);

  const agySelection = plugin.resolveAcpModelSelection(
    { model: "", mode: "accept-edits" },
    sessionResult,
    "antigravity"
  );
  assert.equal(agySelection.mode, "accept-edits");
  assert.deepEqual(agySelection.updates, [{ configId: "mode", value: "accept-edits" }]);

  assert.deepEqual(
    plugin.findAutoRejectAcpPermissionOutcome(
      "deepseek",
      { approval: "never" },
      [
        { optionId: "allow", kind: "allow_once", name: "Allow" },
        { optionId: "deny", kind: "reject_once", name: "Deny" },
      ]
    ),
    { outcome: "selected", optionId: "deny" }
  );
  assert.deepEqual(
    plugin.findAutoRejectAcpPermissionOutcome(
      "deepseek",
      { approval: "never" },
      [{ optionId: "allow", kind: "allow_once", name: "Allow" }]
    ),
    { outcome: "cancelled" }
  );
  assert.equal(
    plugin.findAutoRejectAcpPermissionOutcome(
      "deepseek",
      { approval: "ask" },
      [{ optionId: "deny", kind: "reject_once", name: "Deny" }]
    ),
    null
  );
  assert.equal(
    plugin.findAutoRejectAcpPermissionOutcome(
      "antigravity",
      { approval: "never" },
      [{ optionId: "deny", kind: "reject_once", name: "Deny" }]
    ),
    null
  );
});

test("thought typewriter targets the active unsealed thought block and renders displayed slices", () => {
  const match = src.match(/function resolveActiveThoughtTarget\(message\) \{[\s\S]*?\n    \}/);
  assert.ok(match, "resolveActiveThoughtTarget helper should exist");
  const resolveActiveThoughtTarget = new Function(`return (${match[0]})`)();

  assert.deepEqual(
    resolveActiveThoughtTarget({
      thought: "old thought\n\nnew thought",
      timelineBlocks: [
        { id: "t1", type: "thought", text: "old thought", sealed: true },
        { id: "tool1", type: "tool", name: "read_file" },
        { id: "t2", type: "thought", text: "new thought", sealed: false },
      ],
    }),
    { id: "t2", text: "new thought" }
  );
  assert.deepEqual(
    resolveActiveThoughtTarget({
      thought: "done thought",
      timelineBlocks: [
        { id: "t1", type: "thought", text: "done thought", sealed: true },
      ],
    }),
    { id: "", text: "" }
  );
  assert.deepEqual(
    resolveActiveThoughtTarget({
      thought: "fallback thought",
      workflowSteps: [{ id: "wf1", type: "thought", text: "wf thought" }],
    }),
    { id: "wf1", text: "wf thought" }
  );
  assert.deepEqual(
    resolveActiveThoughtTarget({ thought: "legacy thought" }),
    { id: "", text: "legacy thought" }
  );

  assert.match(src, /const rawText = tw\.displayed;/);
  assert.doesNotMatch(src, /activeThoughtDisplay: thoughtTw && !thoughtTw\.done \? undefined : undefined/);
});

test("example blocks render Apply button and preserve applied state", () => {
  const source = "> [!EXAMPLE]\n> 改写后的内容。";
  const html = plugin.renderMarkdown(source, { exampleViews: true });
  assert.match(html, /data-example-apply="0"/);
  assert.match(html, />应用<\/button>/);

  const appliedHtml = plugin.renderMarkdown(source, {
    exampleViews: true,
    appliedExamples: new Set(["0"]),
  });
  assert.match(appliedHtml, /class="columbia-example-apply is-applied"/);
  assert.match(appliedHtml, />已应用<\/button>/);

  const streamHtml = plugin.renderMarkdown(source, { exampleViews: false });
  assert.doesNotMatch(streamHtml, /data-example-apply/);
});

test("extractColumbiaApplyRequests strips legacy columbia-apply blocks silently", () => {
  const raw = [
    "建议如下：",
    "```columbia-apply",
    JSON.stringify({ summary: "旧卡片", path: "a.md", edits: [{ search: "x", replace: "y" }] }),
    "```",
  ].join("\n");
  const parsed = plugin.extractColumbiaApplyRequests(raw);
  assert.equal(parsed.content, "建议如下：");
  assert.equal(parsed.pending, false);
  assert.equal(parsed.requests.length, 0);

  const streaming = plugin.extractColumbiaApplyRequests("说明\n```columbia-apply\n{\"summary\":\"unclosed");
  assert.equal(streaming.content, "说明");
  assert.equal(streaming.pending, true);
  assert.equal(streaming.requests.length, 0);
});

test("findTextRangeInDoc and computeCombinedEditSpan match accurately and reject conflicts", () => {
  const crlfDoc = "第一行\r\n目标甲\r\n中间行\r\n目标乙\r\n末尾";
  const single = plugin.findTextRangeInDoc(crlfDoc, "目标甲\n中间行");
  assert.equal(single.ok, true);
  assert.equal(single.expectedText, "目标甲\r\n中间行");

  const dup = plugin.findTextRangeInDoc("aa bb aa", "aa");
  assert.equal(dup.ok, false);

  const missing = plugin.findTextRangeInDoc("hello world", "absent");
  assert.equal(missing.ok, false);

  const combined = plugin.computeCombinedEditSpan("L1\nfoo\nL3\nbar\nL5", [
    { search: "bar", replace: "BAR" },
    { search: "foo", replace: "FOO" },
  ]);
  assert.equal(combined.ok, true);
  assert.equal(combined.startLine, 2);
  assert.equal(combined.expectedText, "foo\nL3\nbar");
  assert.equal(combined.proposed, "FOO\nL3\nBAR");

  const overlap = plugin.computeCombinedEditSpan("abcdef", [
    { search: "abcd", replace: "X" },
    { search: "cdef", replace: "Y" },
  ]);
  assert.equal(overlap.ok, false);
});

test("resolveExampleApplyTarget handles context, shifted offsets, selection, and fallback", () => {
  const doc = "前缀\n需要改写的原文\n后缀";
  const from = doc.indexOf("需要改写的原文");
  const to = from + "需要改写的原文".length;
  const snapshot = { docId: "d1", path: "C:/w/a.md", markdown: doc, selection: { from: 0, to: 0 } };

  const fromCtx = plugin.resolveExampleApplyTarget(snapshot, [
    { kind: "selection", docId: "d1", path: "C:/w/a.md", from, to, text: "需要改写的原文" },
  ]);
  assert.equal(fromCtx.ok, true);
  assert.equal(fromCtx.startLine, 2);
  assert.equal(fromCtx.expectedText, "需要改写的原文");

  // Shifted offset still locates unique original text.
  const shifted = plugin.resolveExampleApplyTarget(
    { ...snapshot, markdown: "新增行\n" + doc },
    [{ kind: "selection", docId: "d1", path: "C:/w/a.md", from, to, text: "需要改写的原文" }]
  );
  assert.equal(shifted.ok, true);
  assert.equal(shifted.startLine, 3);

  // Fallback to current editor selection when no prior selection context exists.
  const fromSel = plugin.resolveExampleApplyTarget(
    { ...snapshot, selection: { from, to } },
    []
  );
  assert.equal(fromSel.ok, true);
  assert.equal(fromSel.expectedText, "需要改写的原文");

  const none = plugin.resolveExampleApplyTarget(snapshot, []);
  assert.equal(none.ok, false);
  assert.doesNotMatch(src, /renderApplyCardsHtml|columbia-apply-card/);
});

test("streaming auto-scroll disables smooth scrolling lag and tracks stickToBottom intent", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const msgRule = css.match(/\.columbia-messages\s*\{[^}]*\}/);
  assert.ok(msgRule, ".columbia-messages rule should exist");
  assert.doesNotMatch(msgRule[0], /scroll-behavior:\s*smooth/);
  assert.match(src, /const scrollStreamToBottom = \(force = false\) =>/);
  assert.match(src, /\.columbia-workflow-body\.is-streaming,\s*\.columbia-thought-body\.is-streaming/);
});

test("Apply expands partial selections to full lines, deduplicates prefixes, and honors boolean onDecision", () => {
  const headingDoc = "前文\n### 4.3.2 参数搜索边界与初值筛选\n正文";
  const partial = "参数搜索边界与初值筛选";
  const from = headingDoc.indexOf(partial);
  const to = from + partial.length;

  // User selected only the heading title, model returned the full heading line.
  const deduped = plugin.resolveExampleApplyTarget(
    { docId: "d1", path: "C:/w/a.md", markdown: headingDoc, selection: { from, to } },
    [],
    "### 4.3.2 参数搜索边界与初值筛选（修订）"
  );
  assert.equal(deduped.ok, true);
  assert.equal(deduped.expectedText, "### 4.3.2 参数搜索边界与初值筛选");
  assert.equal(deduped.proposed, "### 4.3.2 参数搜索边界与初值筛选（修订）");
  assert.equal(deduped.startLine, 2);

  // Normal inline replacement keeps untouched prefix/suffix in both diff and commit.
  const inlineDoc = "前文\n反演前先利用前置标定确定系数。\n后文";
  const word = "前置标定";
  const wf = inlineDoc.indexOf(word);
  const wt = wf + word.length;
  const kept = plugin.resolveExampleApplyTarget(
    { docId: "d1", path: "C:/w/a.md", markdown: inlineDoc, selection: { from: wf, to: wt } },
    [],
    "标定"
  );
  assert.equal(kept.ok, true);
  assert.equal(kept.expectedText, "反演前先利用前置标定确定系数。");
  assert.equal(kept.proposed, "反演前先利用标定确定系数。");

  // computeCombinedEditSpan also expands to full lines so Diff matches committed line.
  const combined = plugin.computeCombinedEditSpan("L1\n前缀 foo 中间 bar 后缀\nL3", [
    { search: "foo", replace: "FOO" },
    { search: "bar", replace: "BAR" },
  ]);
  assert.equal(combined.ok, true);
  assert.equal(combined.expectedText, "前缀 foo 中间 bar 后缀");
  assert.equal(combined.proposed, "前缀 FOO 中间 BAR 后缀");

  // Host editorReview.ts calls onDecision(accepted: boolean), never "accepted".
  assert.doesNotMatch(src, /decision === "accepted"/);
  assert.match(src, /onDecision:\s*\(accepted\)\s*=>\s*\{\s*if \(accepted === true\)/);
});

test("Apply preserves adjacent sentences and supports explicit whole-line examples", () => {
  const before = "前一句。针对三维宽边界非线性反演问题，采用全局搜索与局部精修协同求解，详细流程如 [@ 图 4-7] 所示。后一句。";
  const after = "求解时先用差分进化算法在参数范围内进行全局搜索，再用信赖域反射算法进行局部优化，整体流程如 [@ 图 4-7] 所示。";
  const fragment = "三维宽边界非线性反演问题";
  const markdown = "前文\r\n" + before + "\r\n后文";
  const from = markdown.indexOf(fragment);
  const snapshot = { markdown, selection: { from, to: from + fragment.length } };
  const result = plugin.resolveExampleApplyTarget(snapshot, [], after);
  assert.equal(result.expectedText, before);
  assert.equal(result.proposed, "前一句。" + after + "后一句。");
  assert.equal(markdown.slice(0, result.from) + result.proposed + markdown.slice(result.to),
    "前文\r\n前一句。" + after + "后一句。\r\n后文");

  const html = plugin.renderMarkdown("> [!EXAMPLE:LINE]\n> 第一行\n> 第二行", { exampleViews: true });
  assert.match(html, /data-replace-lines="true"/);
  assert.equal(plugin.resolveExampleApplyTarget(snapshot, [], "第一行\n第二行", "", true).proposed,
    "第一行\r\n第二行");
  const newlineSelection = { markdown: "原行\r\n保留行\r\n末行", selection: { from: 0, to: 4 } };
  const newlineEdit = plugin.resolveExampleApplyTarget(newlineSelection, [], "新行\n");
  assert.equal(newlineEdit.expectedText, "原行\r\n保留行");
  assert.equal(newlineEdit.proposed, "新行\r\n保留行");
});

test("Apply refuses a same-named document and a stale bound selection", () => {
  const old = "需要改写的原文";
  const context = { kind: "selection", docId: "a", path: "C:/w/a/Chapter.md", from: 0, to: old.length, text: old };
  const sameName = { docId: "b", path: "C:/w/b/Chapter.md", markdown: old, selection: { from: 0, to: old.length } };
  assert.equal(plugin.resolveExampleApplyTarget(sameName, [context], "改写").ok, false);
  const stale = { ...sameName, docId: "a", path: "c:\\w\\a\\Chapter.md", markdown: "后来新写的正文" };
  assert.equal(plugin.resolveExampleApplyTarget(stale, [context], "改写").ok, false);
  const mixedNewlines = "第一行\r\n第二行\n\n第一行\n第二行";
  assert.equal(plugin.findTextRangeInDoc(mixedNewlines, "第一行\n第二行").ok, false);
});

test("Apply binds repeated attachment text by surrounding context and never applies a clipped selection", () => {
  const text = "相同片段\n第二行";
  const markdown = "第一处前文\r\n相同片段\r\n第二行\r\n" + "甲".repeat(60) +
    "\r\n第二处标题\r\n相同片段\r\n第二行\r\n第二处后文";
  const from = markdown.lastIndexOf("相同片段");
  const to = from + text.length + 1;
  const snapshot = { path: "C:/w/a.md", markdown, selection: { from, to, text } };
  const context = plugin.buildChatContextAttachment(snapshot);
  const shifted = { ...snapshot, markdown: "新增前文\n" + markdown, selection: { from: 0, to: 0 } };
  const result = plugin.resolveExampleApplyTarget(shifted, [context], "新文");
  assert.equal(result.ok, true);
  assert.equal(result.from, shifted.markdown.lastIndexOf("相同片段"));
  assert.equal(result.expectedText, "相同片段\r\n第二行");
  assert.equal(plugin.resolveExampleApplyTarget(shifted, [{ ...context, truncated: true }], "新文").ok, false);
  const changed = { ...shifted, markdown: markdown.slice(0, from) + "已修改\r\n第二行\r\n第二处后文" };
  assert.equal(plugin.resolveExampleApplyTarget(changed, [context], "新文").ok, false);
  assert.equal(plugin.resolveExampleApplyTarget(changed, [context], "新文", "", false, "相同片段").ok, false);
  const cursor = plugin.buildChatContextAttachment({ ...snapshot, selection: {}, cursorLine: 6 });
  assert.equal(cursor.from, from);
  assert.equal(markdown.slice(cursor.from, cursor.to), "相同片段");
});

test("Anchored examples render only the replacement and require complete source and replacement sections", () => {
  const html = plugin.renderMarkdown("> [!EXAMPLE:REPLACE]\n> 原文 \"甲\"\n>\n> 原文乙\n> [!REPLACEMENT]\n> 新文", { exampleViews: true });
  assert.match(html, /data-example-original="原文 &quot;甲&quot;\n\n原文乙"/);
  assert.match(html, /data-example-preview><p>新文<\/p>/);
  assert.match(html, /data-example-raw[^>]*>\n新文<\/textarea>/);
  for (const incomplete of ["> 原文", "> 原文\n> [!REPLACEMENT]", "> [!REPLACEMENT]\n> 新文"]) {
    assert.doesNotMatch(plugin.renderMarkdown("参考写法：\n> [!EXAMPLE:REPLACE]\n" + incomplete,
      { exampleViews: true }), /data-example-apply/);
  }
});

test("Anchored Apply replaces exactly the source span, preserves CRLF and rejects conflicts", () => {
  const markdown = "导语。目标句。相邻句。\r\n\r\n### 标题\r\n尾文";
  const path = "C:/w/a.md";
  const snapshot = { markdown, path };
  const result = plugin.resolveExampleApplyTarget(snapshot, [], "全新内容。\n\n### 新题目", "", false,
    "目标句。相邻句。\n\n### 标题", { path });
  assert.equal(result.expectedText, "导语。目标句。相邻句。\r\n\r\n### 标题");
  assert.equal(result.proposed, "导语。全新内容。\r\n\r\n### 新题目");
  assert.equal(markdown.slice(0, result.from) + result.proposed + markdown.slice(result.to),
    "导语。全新内容。\r\n\r\n### 新题目\r\n尾文");
  const heading = plugin.resolveExampleApplyTarget(snapshot, [], "新标题", "", false, "标题", { path });
  assert.equal(heading.proposed, "### 新标题");
  for (const [source, target] of [["已修改的目标句。", path], ["目标句。", "C:/w/other/a.md"]]) {
    assert.equal(plugin.resolveExampleApplyTarget(snapshot, [], "新文", "", false, source, { path: target }).ok, false);
  }
  const duplicate = { markdown: "开头原句结尾\n开头原句结尾", path };
  assert.equal(plugin.resolveExampleApplyTarget(duplicate, [], "修改", "", false, "原句").ok, false);
  const second = plugin.resolveExampleApplyTarget({ ...duplicate, selection: { from: 7, to: 13 } },
    [], "修改", "", false, "原句");
  assert.equal(second.startLine, 2);
  assert.equal(second.proposed, "开头修改结尾");
});

test("Apply changes table cells or replaces exactly the bound table", () => {
  const before = "| 参数 | 取值 |\r\n| :--- | ---: |\r\n| 液面高度 | 10 |\r\n| 漏点深度 | 20 |";
  const after = "| 参数 | 取值 |\n| :--- | ---: |\n| 液面高度 | 15 |\n| 漏点深度 | 25 |\n| 直径 | 1 |";
  const markdown = "前文\r\n\r\n" + before + "\r\n\r\n后文\r\n\r\n" + before;
  const from = markdown.indexOf("10");
  const snapshot = { markdown, selection: { from, to: from + 2 } };
  const cell = plugin.resolveExampleApplyTarget(snapshot, [], "15");
  assert.equal(cell.expectedText, "| 液面高度 | 10 |");
  assert.equal(cell.proposed, "| 液面高度 | 15 |");
  assert.equal(plugin.resolveExampleApplyTarget(snapshot, [], "15 | 99").ok, false);
  assert.equal(plugin.resolveExampleApplyTarget(snapshot, [], "15 \\| 99").ok, true);

  const table = plugin.resolveExampleApplyTarget(snapshot, [], after);
  assert.equal(table.expectedText, before);
  assert.equal(table.proposed, after.replaceAll("\n", "\r\n"));
  assert.equal(markdown.slice(0, table.from) + table.proposed + markdown.slice(table.to),
    "前文\r\n\r\n" + table.proposed + "\r\n\r\n后文\r\n\r\n" + before);
  const withoutBinding = "前文\r\n\r\n" + before + "\r\n\r\n后文\r\n\r\n```md\r\n" + before + "\r\n```";
  assert.equal(plugin.resolveExampleApplyTarget({ markdown: withoutBinding }, [], after).expectedText, before);
  assert.equal(plugin.resolveExampleApplyTarget({ markdown }, [], after).ok, false);
  assert.equal(plugin.resolveExampleApplyTarget({ markdown, selection: { from, to: markdown.length } }, [], after).ok, false);
});

test("Ask Columbia focus waits for dock reparent / inert release and cancels on outside pointerdown", () => {
  assert.match(src, /dockHostNode\.inert\s*\|\|\s*dockHostNode\.classList\?\.contains\("dock-host-inactive"\)/);
  assert.match(src, /const onDockReparent = \(\) => \{[\s\S]*?flushPendingComposerFocus\(\)/);
  assert.match(src, /if \(pendingComposerFocus && !composerBox\.contains\(event\.target\)\)/);
  assert.match(src, /pendingFocusAfterMount = false;\s*scheduleComposerFocus\(\{ focusWindow: true \}\)/);
  assert.match(src, /ownerWin\.addEventListener\("focus", onWinFocus\)/);
  assert.match(src, /ownerWin\.addEventListener\("pagella-window-focus", onWinFocus\)/);
});

test("floating dropdown ignores unrelated scroll events and scroll-to-bottom button restores stickToBottom", () => {
  assert.match(src, /target !== ownerDoc[\s\S]*?target\.contains\(trigger\)/);
  assert.match(src, /data-role="scroll-bottom"/);
  assert.match(src, /scrollBottomBtn\.hidden = distance <= 48/);
  assert.match(src, /scrollBottomBtn\.addEventListener\("click", \(\) => \{\s*scrollStreamToBottom\(true\);/);
});

test("autoLocateExampleTarget matches paraphrased prose via formula/heading anchors and line hints", () => {
  const doc = [
    "---",
    "title: test",
    "---",
    "",
    "### 4.3.1 前置说明",
    "",
    "本文首先给出测试数据的预处理流程，用于剔除仪表噪声并对齐采样时刻。",
    "",
    "### 4.3.2 参数搜索边界与初值筛选",
    "",
    "联合反演依托宽物理边界与多深度试算构造高质量三维初始种群，兼顾全域寻优能力与收敛效率。三项待估参数须满足井筒几何约束 $0 \\le H_l < H_p$、$0 < H_m \\le H_p$ 与 $d_h > 0$。将液面高度与漏点深度按搜索上下界线性映射，等效漏点直径经对数变换后线性映射至单位立方体 $\\boldsymbol{u} \\in [0, 1]^3$：",
    "",
    "```md",
    "### 4.3.2 示例代码块不应被匹配",
    "```",
  ].join("\n");

  const paraphrased = "差分进化求解前，需先设定待估参数的约束边界、完成归一化处理，并筛选出初始候选解构成初始种群。受井筒几何条件限制，三项参数须满足 $0 \\le H_l < H_p$、$0 < H_m \\le H_p$ 及 $d_h > 0$。由于三者量纲与相对变化跨度不同，计算中将液面高度和等效漏点深度按搜索上下界线性归一化，将相对变化跨度较大的等效漏点直径先取对数再线性归一化，统一映射到无量纲空间 $\\boldsymbol{u} \\in [0, 1]^3$：";

  const hit = plugin.resolveExampleApplyTarget(
    { docId: "d1", path: "C:/w/4.3.md", markdown: doc, selection: { from: 0, to: 0 } },
    [],
    paraphrased
  );
  assert.equal(hit.ok, true);
  assert.equal(hit.startLine, 11);
  assert.match(hit.expectedText, /^联合反演依托宽物理边界/);
  assert.equal(hit.proposed, paraphrased);

  // Heading match skips fenced code block with the same number.
  const headingHit = plugin.autoLocateExampleTarget(doc, "### 4.3.2 参数边界与初值筛选");
  assert.equal(headingHit.ok, true);
  assert.equal(headingHit.startLine, 9);
  assert.equal(headingHit.expectedText, "### 4.3.2 参数搜索边界与初值筛选");

  // Low-confidence unrelated text refuses to guess.
  const miss = plugin.autoLocateExampleTarget(doc, "这是一段完全无关的新增结论文本。");
  assert.equal(miss.ok, false);

  // Duplicate identical paragraphs fail safely when no line hint distinguishes them.
  const dupDoc = "第一段相同的描述文本。\n\n第一段相同的描述文本。";
  assert.equal(plugin.autoLocateExampleTarget(dupDoc, "第一段相同的描述文本（改写）。").ok, false);

  // Line hint breaks the tie cleanly.
  const hinted = plugin.autoLocateExampleTarget(dupDoc, "第一段相同的描述文本（改写）。", "请修改第 3 行表述：");
  assert.equal(hinted.ok, true);
  assert.equal(hinted.startLine, 3);
});
