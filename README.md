<div align="center">

# Columbia

Workspace writing assistant extension for Pagella.

[English](README.md) · [简体中文](README.zh-CN.md) · [Pagella](https://github.com/pagella-studio/pagella) · [Releases](https://github.com/pagella-studio/columbia/releases)

</div>

---

**Columbia** is an external extension for [Pagella](https://github.com/pagella-studio/pagella). It docks as a workspace tab and connects local agent CLIs over the Agent Client Protocol (ACP), keeping each conversation aligned with the active manuscript, master preset, and citation syntax.

## Features

- **Local backends** — Connects DeepSeek Harness, Antigravity CLI, and Codex CLI installed on your machine.
- **Agent / Tutor modes** — Switch between Agent and Tutor in the Columbia top bar, or run “用 Columbia 学习” from the editor command for the current Markdown document. Entering Tutor for a new project shows a Tutor start button instead of sending the first question automatically; the right-docked conversation panel stays locked until you click it. Tutor keeps asking until it understands the learner’s knowledge boundaries and ability; there is no fixed cap on the number of questions or rounds. Tutor fills the workspace with an infinite learning-path canvas that supports pan and zoom; Tutor may use read-only search and read tools to inspect other workspace files as background, while the current Markdown remains the learning target and writing files or running state-changing commands stays forbidden. Buttons, toolbars, and dropdown menus inside Columbia use the host's shared tooltip layer so they match the rest of the application; source-reference tooltips follow the same typography, surface, border, and corner radius. The monochrome icon stays transparent in light mode and sits on a light circular badge with dark ink in dark mode. The active node conversation docks in a tall panel on the right while the tree stays visible behind it. The active node’s title and goal stay fixed at the top of the panel while messages scroll. Drag the panel from its expanded top region or resize it from its left, right, top, bottom edge, or lower-right corner; resize hit targets are generously sized. Learning-path cards can be dragged freely in any direction, including past the original stage and into negative coordinates, and remember their positions; Fit still includes them. Node cards show their full title and goal, and card height grows to fit wrapped text. Right-click a node card to start a branch conversation; the assistant first asks what you want to explore further, then appends the new child nodes under that parent in a subtle branch group with a low-contrast solid frame. Branch-group nodes flow top-to-bottom by level with siblings side by side; untouched legacy groups migrate to this vertical arrangement on load. Right-dragging on blank canvas draws a marquee to select multiple cards; Shift or Ctrl toggles the selection, and Ctrl- or Cmd-clicking a card toggles its selection without switching the active node. Grouping and selection commands live only in the context menus: right-clicking blank canvas offers grouping, Select All, and Clear Selection, and a selected node’s menu can group the current selection. Autonomous combined containers can be ungrouped from the container’s menu or a member node’s menu; branch groups cannot. Branch groups are named after the generated plan, combined groups use a short generated name, and both can be renamed inline and dragged as a whole; member nodes remain freely movable and the container grows or shrinks to fit them, and emptied source groups are removed. Connectors choose the side closest to the target card, and groups are placed around occupied content. Main-path, branch, and combined nodes, edges, and containers use restrained steel-blue, warm-ochre, and teal tones with a small legend. The canvas uses a plain dot grid without coloured glows. The bottom-left tools can center the current node in the unobstructed canvas area; it stays pinned there through panel or window resizes until the user pans, zooms, fits, switches, or drags a node. The bottom-left tools also provide Clear Tutor, which removes the path, groups, and all Tutor sessions, then returns to the locked Tutor gate so a new path can be started. Every source reference is listed directly on the card and can jump to the original text; clicking it selects the referenced text in the editor. Source references in answer text are also clickable and select the referenced text in the original document. Source references use custom in-app tooltips instead of native titles; cards have no tooltip. The first complete learning path applies automatically, and switching nodes is immediate; when adjusting a path, you can replace it or keep the current one. Each node opens its own conversation; there are no quizzes, scores, or mastery assessments. If the tab is docked or detached into a separate window and then returned to the main window, Columbia restores its interactions and panel layout.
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
