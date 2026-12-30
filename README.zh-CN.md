<div align="center">

# Columbia

Pagella 的工作区写作助手扩展。

[English](README.md) · [简体中文](README.zh-CN.md) · [Pagella](https://github.com/pagella-studio/pagella) · [发行版](https://github.com/pagella-studio/columbia/releases)

</div>

---

**Columbia** 是 [Pagella](https://github.com/pagella-studio/pagella) 的独立外部插件，以标签页形式停靠在工作区内，通过 ACP 协议连接本机智能体后端，并在对话中同步当前文稿、母版参数与引用规则。

## 功能

- **本地后端** — 支持本机安装的 DeepSeek Harness、Antigravity CLI 与 Codex CLI。
- **规则同步** — 自动注入当前母版的页面、字体、标题、题注与引用规则，规则未变化时跳过重复注入。
- **差异审查与撤回** — 改写建议在编辑器内按词展示差异；支持仅撤回对话或校验磁盘版本后带备份恢复文件。
- **上下文与命令** — 支持 `Ctrl+L` / `Ask Columbia` 引用 Markdown 编辑器或 mord 预览中的选区及当前行、附带图片与任意文件、连续使用 `/` 命令与 `$` 技能，以及自定义 `agent.md` 配置。
- **串联时间流** — 按实际发生顺序交错展示思考、正文、工具调用与行内询问卡片；运行中展开当前思考块，并将连续工具调用合并为可折叠组。
- **独立窗口** — 下拉菜单、命令补全、粘贴、弹窗与模型菜单均限定在所属窗口内。
- **正文示例** — 可切换 Preview 和 Raw，也可点击「应用」定位原文并在编辑器中审查修改。
- **用量展示** — 区分新增输入、缓存命中、思考与输出用量，并附只读上下文占用指示。

## 安装

在 **Pagella → 设置 → 插件 → 外部插件** 中安装，或填入仓库地址：

```text
pagella-studio/columbia
```

对话运行依赖本机已安装并配置好的对应 CLI 后端，可在 **「设置 → Columbia」** 中设置路径与默认模型。

## 测试与打包

```powershell
node --test tests/columbia.test.mjs
node scripts/pack-release.mjs
```

## 协议与声明

基于 **GNU General Public License v3.0**（[LICENSE](LICENSE)）开源。

*Antigravity、Codex 与 DeepSeek 为各自权利方的产品名称或商标；Columbia 为独立客户端集成，与上述各方无官方隶属关系。*
