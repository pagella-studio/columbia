import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMainJs, buildStylesCss } from "../scripts/build.mjs";
import { collectRuntimeFiles } from "../scripts/pack-release.mjs";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testDir, "..");

function walkFiles(dir, ext, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, ext, out);
    else if (entry.isFile() && entry.name.endsWith(ext)) out.push(full);
  }
  return out.sort((a, b) => a.localeCompare(b, "en"));
}

function createPagellaPluginApiStub() {
  const recorded = {
    workspaceTabs: [],
    settingsPages: [],
    editorCommands: [],
    contextMenuItems: [],
    unloadCallbacks: [],
    notifications: [],
  };
  const api = {
    pluginId: "columbia",
    getPluginDir: () => repoRoot,
    manifest: JSON.parse(fs.readFileSync(path.join(repoRoot, "manifest.json"), "utf8")),
    storage: {
      get: async () => null,
      set: async () => {},
      delete: async () => {},
    },
    ui: {
      openWorkspaceTab: () => {},
      openSettings: () => {},
      renderMath: (expr) => `<span class="katex">${expr}</span>`,
      notify: (msg) => recorded.notifications.push(msg),
    },
    editor: {
      getSnapshot: () => null,
    },
    workspace: {
      getFolders: () => [],
      getOpenTabs: () => [],
    },
    notify: (msg) => recorded.notifications.push(msg),
    registerWorkspaceTab: (tab) => recorded.workspaceTabs.push(tab),
    registerSettingsPage: (page) => recorded.settingsPages.push(page),
    registerEditorCommand: (cmd) => recorded.editorCommands.push(cmd),
    registerContextMenuItem: (item) => recorded.contextMenuItems.push(item),
    onUnload: (fn) => recorded.unloadCallbacks.push(fn),
  };
  return { api, recorded };
}

test("built main.js and styles.css match src/ and styles/ deterministically", () => {
  const firstJs = buildMainJs();
  const secondJs = buildMainJs();
  assert.equal(firstJs.output, secondJs.output, "buildMainJs must be deterministic");

  const diskJs = fs.readFileSync(path.join(repoRoot, "main.js"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(diskJs, firstJs.output, "main.js on disk must match build output");

  const cssResult = buildStylesCss();
  assert.ok(cssResult && cssResult.fileCount >= 4, "styles/ partials should exist");
  const diskCss = fs.readFileSync(path.join(repoRoot, "styles.css"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(diskCss, cssResult.output, "styles.css on disk must match build output");

  const checkOut = execFileSync(process.execPath, [path.join(repoRoot, "scripts", "build.mjs"), "--check"], {
    encoding: "utf8",
  });
  assert.match(checkOut, /\[build --check\] OK/);
});

test("every src/**/*.mjs module is reachable from src/index.mjs and loads in native Node ESM", async () => {
  const allSrcFiles = walkFiles(path.join(repoRoot, "src"), ".mjs")
    .map((abs) => path.relative(repoRoot, abs).replace(/\\/g, "/"));
  const built = buildMainJs();
  const builtSet = new Set(built.modules);

  const orphans = allSrcFiles.filter((rel) => !builtSet.has(rel));
  assert.deepEqual(orphans, [], `unexpected orphan modules under src/: ${orphans.join(", ")}`);

  for (const rel of allSrcFiles) {
    const mod = await import(pathToFileURL(path.join(repoRoot, rel)).href);
    assert.ok(mod && typeof mod === "object", `${rel} should import cleanly`);
  }

  const entry = await import(pathToFileURL(path.join(repoRoot, "src", "index.mjs")).href);
  assert.equal(typeof entry.activate, "function", "src/index.mjs must export activate(api)");
});

test("Pagella host loader contract executes built main.js identically to native src/index.mjs", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, "manifest.json"), "utf8"));
  assert.equal(manifest.id, "columbia");
  const mainRel = manifest.main || "main.js";
  const styleRel = manifest.style || "styles.css";
  const mainCode = fs.readFileSync(path.join(repoRoot, mainRel), "utf8");
  const styleCss = fs.readFileSync(path.join(repoRoot, styleRel), "utf8");
  assert.ok(mainCode.trim().length > 0);
  assert.ok(styleCss.trim().length > 0);

  // Mirror pagella/src/plugins/pluginManager.ts external plugin activation exactly.
  const exportsObj = {};
  const moduleObj = { exports: exportsObj };
  const hostStub = createPagellaPluginApiStub();
  const globalSdk = {};
  const factory = new Function("exports", "module", "api", "pagella", "mdTransformer", mainCode);
  factory(exportsObj, moduleObj, hostStub.api, globalSdk, globalSdk);

  assert.equal(typeof moduleObj.exports.activate, "function", "main.js must export activate(api)");
  moduleObj.exports.activate(hostStub.api);

  assert.deepEqual(
    hostStub.recorded.workspaceTabs.map((t) => ({
      id: t.id,
      defaultSide: t.defaultSide,
      openOnDemand: t.openOnDemand,
      railIcon: t.railIcon,
    })),
    [{ id: "assistant", defaultSide: "right", openOnDemand: true, railIcon: "columbia" }]
  );
  assert.deepEqual(
    hostStub.recorded.settingsPages.map((p) => ({ id: p.id, after: p.after })),
    [{ id: "settings", after: "plugins" }]
  );
  assert.deepEqual(
    hostStub.recorded.editorCommands.map((c) => c.id),
    ["add-to-chat", "learn-with-columbia"]
  );
  assert.deepEqual(
    hostStub.recorded.contextMenuItems.map((m) => ({ id: m.id, target: m.target })),
    [{ id: "ask-columbia", target: "file-tree" }]
  );
  assert.equal(hostStub.recorded.unloadCallbacks.length, 1);

  const esmStub = createPagellaPluginApiStub();
  const { activate } = await import(pathToFileURL(path.join(repoRoot, "src", "index.mjs")).href);
  activate(esmStub.api);
  assert.deepEqual(
    esmStub.recorded.workspaceTabs.map((t) => t.id),
    hostStub.recorded.workspaceTabs.map((t) => t.id)
  );
  assert.deepEqual(
    esmStub.recorded.settingsPages.map((p) => p.id),
    hostStub.recorded.settingsPages.map((p) => p.id)
  );
  assert.deepEqual(
    esmStub.recorded.editorCommands.map((c) => c.id),
    hostStub.recorded.editorCommands.map((c) => c.id)
  );
  assert.deepEqual(
    esmStub.recorded.contextMenuItems.map((m) => m.id),
    hostStub.recorded.contextMenuItems.map((m) => m.id)
  );
  assert.equal(esmStub.recorded.unloadCallbacks.length, 1);
  assert.deepEqual(hostStub.recorded.notifications, []);
  assert.deepEqual(esmStub.recorded.notifications, []);

  for (const fn of [...hostStub.recorded.unloadCallbacks, ...esmStub.recorded.unloadCallbacks]) {
    fn();
  }
});

test("pack-release collects only Pagella runtime files and excludes modular sources", () => {
  const runtimeRels = collectRuntimeFiles(repoRoot).map((f) => f.rel);
  assert.deepEqual(runtimeRels, [
    "CHANGELOG.md",
    "dsh-headless-credentials.yml",
    "LICENSE",
    "main.js",
    "manifest.json",
    "styles.css",
  ]);
});

test("modular source files stay bounded well below single-file bloat", () => {
  const srcFiles = walkFiles(path.join(repoRoot, "src"), ".mjs");
  assert.ok(srcFiles.length >= 25, `expected modular split, got ${srcFiles.length} modules`);
  for (const abs of srcFiles) {
    const lineCount = fs.readFileSync(abs, "utf8").split(/\r?\n/).length;
    const rel = path.relative(repoRoot, abs).replace(/\\/g, "/");
    assert.ok(lineCount <= 2200, `${rel} has ${lineCount} lines (limit 2200)`);
  }

  const cssFiles = walkFiles(path.join(repoRoot, "styles"), ".css");
  for (const abs of cssFiles) {
    const lineCount = fs.readFileSync(abs, "utf8").split(/\r?\n/).length;
    const rel = path.relative(repoRoot, abs).replace(/\\/g, "/");
    assert.ok(lineCount <= 1000, `${rel} has ${lineCount} lines (limit 1000)`);
  }
});
