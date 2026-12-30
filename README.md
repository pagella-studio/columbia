<div align="center">

# Columbia

Workspace writing assistant extension for Pagella.

[English](README.md) · [简体中文](README.zh-CN.md) · [Pagella](https://github.com/pagella-studio/pagella) · [Releases](https://github.com/pagella-studio/columbia/releases)

</div>

---

**Columbia** is an external extension for [Pagella](https://github.com/pagella-studio/pagella). It docks as a workspace tab and connects local agent CLIs over the Agent Client Protocol (ACP), keeping each conversation aligned with the active manuscript, master preset, and citation syntax.

## Features

- **Local backends** — Connects DeepSeek Harness, Antigravity CLI, and Codex CLI installed on your machine.
- **Rule synchronization** — Passes active Pagella master parameters and cross-reference rules to the model, skipping duplicate injection when unchanged.
- **Inline diff and rewind** — Reviews proposed edits word-by-word inside the editor; supports conversation-only rewind or file restoration with backups.
- **Context and commands** — Supports selections or current lines from the Markdown editor and mord preview (`Ctrl+L` / `Ask Columbia`), image and file attachments, multiple slash commands (`/`), skills (`$`), and custom `agent.md` profiles.
- **Chronological timeline** — Renders thoughts, prose, tool calls, and inline question cards in arrival order; auto-expands active thoughts and groups consecutive tool calls into collapsible rows.
- **Detached windows** — Keeps dropdowns, command completion, paste, dialogs, and the model menu scoped to the owning window.
- **Writing examples** — Switch between Preview and Raw Markdown, or use Apply to locate the original text and review the change in the editor.
- **Usage display** — Token breakdown (input, cache, reasoning, output) and read-only context indicator.

## Installation

Install from **Pagella → Settings → Plugins → External Plugins**, or by repository slug:

```text
pagella-studio/columbia
```

Running sessions requires at least one supported CLI installed and configured locally under **Settings → Columbia**.

## Testing & Packaging

```powershell
node --test tests/columbia.test.mjs
node scripts/pack-release.mjs
```

## License

Licensed under **GNU General Public License v3.0** ([LICENSE](LICENSE)).

*Antigravity, Codex, and DeepSeek are product names or trademarks of their respective owners. Columbia is an independent client integration.*
