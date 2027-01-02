import { PROVIDERS } from "../constants.mjs";
import { getOwnerDoc } from "../dom.mjs";
import { uid } from "../utils.mjs";

export const TYPEWRITER_BASE_CPS = 46;

export const TYPEWRITER_CATCHUP_SECONDS = 1.05;

export const TYPEWRITER_MAX_CPS = 1600;

export const PROVIDER_OPTIONS = Object.entries(PROVIDERS).map(([value, info]) => ({ value, label: info.label }));

export const EFFORT_OPTIONS = [
  { value: "", label: "推理 默认" },
  { value: "low", label: "推理 低" },
  { value: "medium", label: "推理 中" },
  { value: "high", label: "推理 高" },
  { value: "xhigh", label: "推理 极高" },
  { value: "max", label: "推理 最高" },
];

export const DSH_EFFORT_OPTIONS = [
  { value: "", label: "推理 默认" },
  { value: "off", label: "推理 关闭" },
  { value: "low", label: "推理 低" },
  { value: "high", label: "推理 高" },
  { value: "max", label: "推理 最高" },
];

export const AG_MODE_OPTIONS = [
  { value: "plan", label: "模式 仅规划", hint: "只读分析与规划" },
  { value: "default", label: "模式 默认", hint: "按你的权限设置询问编辑与命令" },
  { value: "accept-edits", label: "模式 接受编辑", hint: "自动批准工作区文件编辑" },
  { value: "auto", label: "模式 自动执行", hint: "接受编辑并自动批准沙箱内命令，其他操作仍需确认" },
];

export const PERMISSION_OPTIONS = [
  { value: "read-only", label: "权限 只读", hint: "只读取工作区" },
  { value: "workspace-write", label: "权限 工作区可写", hint: "可编辑当前工作区" },
  { value: "danger-full-access", label: "权限 完全访问", hint: "放开工作区外操作" },
];

export const APPROVAL_OPTIONS = [
  { value: "ask", label: "审批 询问", hint: "无人应答时，需要批准的调用会失败" },
  { value: "never", label: "审批 拒绝", hint: "需要人工批准的调用会被直接拒绝" },
];

export const optionLabel = (options, value) => (options.find((item) => item.value === value) || options[0]).label;

export const ANTIGRAVITY_BUILTIN_SLASH_COMMANDS = [
  ["grill-me", "逐项提问，梳理并确认设计方案"],
  ["plan", "执行前先制定分步计划"],
  ["goal", "长程深度任务，持续推进直到达成目标"],
  ["compact", "压缩当前对话上下文"],
  ["schedule", "创建定时或周期任务"],
  ["browser", "浏览网页或操作 Web 应用"],
  ["teamwork", "多智能体协作完成大型任务"],
  ["learn", "将经验与偏好持久化为规则"],
  ["boost", "复杂任务的深度思考与多视角验证"],
];

export function createAppDom(container) {
  container.innerHTML = "";
  const root = (container.ownerDocument || document).createElement("div");
  root.className = "columbia";
  root.innerHTML = `
    <div class="columbia-top-chrome" data-role="top-chrome">
      <div class="columbia-top-hotspot" aria-hidden="true"></div>
      <div class="columbia-top">
        <div class="columbia-top-controls">
          <div class="columbia-mode-switch" role="group" aria-label="Columbia 模式">
            <button type="button" class="columbia-mode-btn is-active" data-action="set-mode" data-mode="agent" aria-pressed="true">Agent</button>
            <button type="button" class="columbia-mode-btn" data-action="set-mode" data-mode="tutor" aria-pressed="false">Tutor</button>
          </div>
          <button type="button" class="columbia-icon-btn columbia-recent-trigger" data-role="recent" aria-haspopup="listbox" aria-expanded="false" title="近期会话" aria-label="近期会话">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9L2.5 5.7"/><path d="M2.5 2.5v3.2h3.2"/><path d="M8 5.2V8l2 1.2"/></svg>
          </button>
          <button type="button" class="columbia-icon-btn" data-action="rename-session" title="重命名" aria-label="重命名">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M10.8 2.7l2.5 2.5M3 13l.5-2.8 7.4-7.4a1.2 1.2 0 0 1 1.7 0l.6.6a1.2 1.2 0 0 1 0 1.7L5.8 12.5 3 13z"/></svg>
          </button>
          <button type="button" class="columbia-icon-btn" data-action="new-session" title="新会话" aria-label="新会话">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>
          </button>
        </div>
      </div>
    </div>
    <div class="columbia-body">
      <section class="columbia-tutor-pane" data-role="tutor-pane" aria-label="学习路径" hidden></section>
      <section class="columbia-main">
      <div class="columbia-tutor-panel-resize-top" data-role="tutor-panel-resize-top" aria-hidden="true"></div>
      <div class="columbia-tutor-panel-handle" data-role="tutor-panel-handle" role="button" tabindex="0" title="拖动会话面板" aria-label="拖动会话面板"><span aria-hidden="true"></span></div>
      <div class="columbia-tutor-node-summary" data-role="tutor-node-summary" hidden>
        <span class="columbia-tutor-node-summary-title"></span>
        <span class="columbia-tutor-node-summary-detail"></span>
      </div>
      <div class="columbia-tutor-session-actions" data-role="tutor-session-actions" hidden></div>
      <div class="columbia-messages" data-role="messages"></div>
      <div class="columbia-composer">
        <button type="button" class="columbia-scroll-bottom-btn" data-role="scroll-bottom" data-action="scroll-bottom" title="滚动到底部" aria-label="滚动到底部" hidden>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3.2v9.2M4.2 8.8 8 12.6l3.8-3.8"/></svg>
        </button>
        <div class="columbia-composer-box" data-accept-native-drop="columbia">
          <div class="columbia-contexts" data-role="composer-contexts" role="list" aria-label="已添加到对话的选区上下文" hidden></div>
          <div class="columbia-images" data-role="composer-images" role="list" aria-label="已添加的附件" hidden></div>
          <div class="columbia-input" contenteditable="plaintext-only" role="textbox" aria-multiline="true" aria-label="消息" data-placeholder="询问 Columbia，输入 / 查看命令，$ 引用技能" data-empty="true" spellcheck="false"></div>
          <div class="columbia-composer-foot">
            <div class="columbia-composer-tools">
              <input type="file" data-role="file-attach-input" multiple hidden>
              <button type="button" class="columbia-attach-btn" data-action="attach-file" title="添加文件" aria-label="添加文件">
                <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>
              </button>
              <button type="button" class="columbia-foot-picker columbia-provider-trigger" data-role="provider" title="提供方" aria-label="提供方" aria-haspopup="listbox" aria-expanded="false"><span class="columbia-foot-picker-label" data-dropdown-label>DeepSeek Harness</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
              <div class="columbia-picker" data-role="model-picker">
                <button type="button" class="columbia-foot-picker" data-action="toggle-model-menu" aria-haspopup="listbox" aria-expanded="false" title="模型">
                  <span class="columbia-foot-picker-label" data-role="model-label">默认模型</span>
                  <svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m4 6 4 4 4-4"/></svg>
                </button>
                <div class="columbia-model-menu" data-role="model-menu" popover="manual" hidden>
                  <div class="columbia-model-list" data-role="model-options" role="listbox" aria-label="模型"></div>
                  <div class="columbia-model-custom">
                    <input data-role="model-custom" type="text" placeholder="自定义模型 ID" autocomplete="off" spellcheck="false" aria-label="自定义模型 ID">
                    <button type="button" data-action="apply-custom-model">使用</button>
                  </div>
                  <div class="columbia-model-foot">
                    <span class="columbia-model-status" data-role="model-status"></span>
                    <button type="button" class="columbia-link-btn" data-role="refresh-models">刷新</button>
                  </div>
                </div>
              </div>
              <span class="columbia-dsh-note" data-role="dsh-note" hidden>模型由 DSH Profile 配置</span>
              <button type="button" class="columbia-foot-picker columbia-effort-trigger" data-role="effort" title="推理强度" aria-label="推理强度" aria-haspopup="listbox" aria-expanded="false"><span class="columbia-foot-picker-label" data-dropdown-label>推理 默认</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
              <button type="button" class="columbia-foot-picker columbia-mode-trigger" data-role="permission" title="权限模式" aria-label="权限模式" aria-haspopup="listbox" aria-expanded="false"><span class="columbia-foot-picker-label" data-dropdown-label>模式 接受编辑</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
              <button type="button" class="columbia-foot-picker columbia-approval-trigger" data-role="approval" title="审批策略" aria-label="审批策略" aria-haspopup="listbox" aria-expanded="false" hidden><span class="columbia-foot-picker-label" data-dropdown-label>审批 询问</span><svg class="columbia-chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button>
              <button type="button" class="columbia-option-pill" data-role="sandbox" data-action="toggle-sandbox" aria-pressed="true" title="终端沙箱">沙箱</button>
              <span class="columbia-tutor-readonly" data-role="tutor-readonly" hidden>只读</span>
              <span class="columbia-doc-context" data-role="context"></span>
            </div>
            <div class="columbia-input-actions">
              <span class="columbia-ctx-gauge" data-role="context-usage" role="status" hidden aria-label="上下文用量"></span>
              <button type="button" class="columbia-send-btn columbia-send-main" data-action="send" title="发送" aria-label="发送">
                <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                  <path d="M8 12.5V3.5M4.2 7.2 8 3.5l3.8 3.7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
                  <rect x="4.5" y="4.5" width="7" height="7" rx="1.1" fill="currentColor"/>
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>
      <div class="columbia-tutor-panel-resize-left" data-role="tutor-panel-resize-left" aria-hidden="true"></div>
      <div class="columbia-tutor-panel-resize-right" data-role="tutor-panel-resize-right" aria-hidden="true"></div>
      <div class="columbia-tutor-panel-resize-bottom" data-role="tutor-panel-resize-bottom" aria-hidden="true"></div>
      <div class="columbia-tutor-panel-resize" data-role="tutor-panel-resize" role="button" tabindex="-1" title="调整会话面板大小" aria-label="调整会话面板大小"></div>
      </section>
    </div>`;
  container.append(root);
  const $ = (sel) => root.querySelector(sel);
  const providerTrigger = $('[data-role="provider"]');
  const providerTriggerLabel = providerTrigger.querySelector("[data-dropdown-label]");
  const modelPicker = $('[data-role="model-picker"]');
  const modelToggleBtn = modelPicker.querySelector('[data-action="toggle-model-menu"]');
  const modelLabel = $('[data-role="model-label"]');
  const modelMenu = $('[data-role="model-menu"]');
  const modelOptionsEl = $('[data-role="model-options"]');
  const modelCustomInput = $('[data-role="model-custom"]');
  const modelStatusEl = $('[data-role="model-status"]');
  const dshNote = $('[data-role="dsh-note"]');
  const effortTrigger = $('[data-role="effort"]');
  const effortTriggerLabel = effortTrigger.querySelector("[data-dropdown-label]");
  const permissionTrigger = $('[data-role="permission"]');
  const permissionTriggerLabel = permissionTrigger.querySelector("[data-dropdown-label]");
  const approvalTrigger = $('[data-role="approval"]');
  const approvalTriggerLabel = approvalTrigger.querySelector("[data-dropdown-label]");
  const sandboxBtn = $('[data-role="sandbox"]');
  const recentTrigger = $('[data-role="recent"]');
  const renameBtn = $('[data-action="rename-session"]');
  const newSessionBtn = $('[data-action="new-session"]');
  const tutorPaneEl = $('[data-role="tutor-pane"]');
  const tutorReadonlyNote = $('[data-role="tutor-readonly"]');
  const tutorSessionActionsEl = $('[data-role="tutor-session-actions"]');
  const tutorPanelHandleEl = $('[data-role="tutor-panel-handle"]');
  const tutorNodeSummaryEl = $('[data-role="tutor-node-summary"]');
  const tutorNodeSummaryTitleEl = tutorNodeSummaryEl.querySelector(".columbia-tutor-node-summary-title");
  const tutorNodeSummaryDetailEl = tutorNodeSummaryEl.querySelector(".columbia-tutor-node-summary-detail");
  const tutorPanelResizeEl = $('[data-role="tutor-panel-resize"]');
  const tutorPanelResizeTopEl = $('[data-role="tutor-panel-resize-top"]');
  const tutorPanelResizeLeftEl = $('[data-role="tutor-panel-resize-left"]');
  const tutorPanelResizeRightEl = $('[data-role="tutor-panel-resize-right"]');
  const tutorPanelResizeBottomEl = $('[data-role="tutor-panel-resize-bottom"]');
  const mainPaneEl = $(".columbia-main");
  const modeButtons = [...root.querySelectorAll('[data-action="set-mode"]')];
  const messagesEl = $('[data-role="messages"]');
  const contextEl = $('[data-role="context"]');
  const composerBox = $('.columbia-composer-box');
  const composerContextsEl = $('[data-role="composer-contexts"]');
  const composerImagesEl = $('[data-role="composer-images"]');
  const fileAttachInput = $('[data-role="file-attach-input"]');
  const attachFileBtn = $('[data-action="attach-file"]');
  const inputEl = $(".columbia-input");
  const contextUsageBtn = $('[data-role="context-usage"]');
  const scrollBottomBtn = $('[data-role="scroll-bottom"]');
  const topChromeEl = $('[data-role="top-chrome"]');
  const sendBtn = $(".columbia-send-main");
  const tutorBodyEl = mainPaneEl?.parentElement || null;
  const suggestions = getOwnerDoc(root).createElement("div");
  suggestions.className = "columbia-commands";
  suggestions.id = uid("commands");
  suggestions.setAttribute("role", "listbox");
  suggestions.setAttribute("aria-label", "命令与技能");
  suggestions.hidden = true;
  inputEl.before(suggestions);
  inputEl.setAttribute("aria-autocomplete", "list");
  inputEl.setAttribute("aria-controls", suggestions.id);
  return {
    root,
    providerTrigger,
    providerTriggerLabel,
    modelPicker,
    modelToggleBtn,
    modelLabel,
    modelMenu,
    modelOptionsEl,
    modelCustomInput,
    modelStatusEl,
    dshNote,
    effortTrigger,
    effortTriggerLabel,
    permissionTrigger,
    permissionTriggerLabel,
    approvalTrigger,
    approvalTriggerLabel,
    sandboxBtn,
    recentTrigger,
    renameBtn,
    newSessionBtn,
    tutorPaneEl,
    tutorReadonlyNote,
    tutorSessionActionsEl,
    tutorPanelHandleEl,
    tutorNodeSummaryEl,
    tutorNodeSummaryTitleEl,
    tutorNodeSummaryDetailEl,
    tutorPanelResizeEl,
    tutorPanelResizeTopEl,
    tutorPanelResizeLeftEl,
    tutorPanelResizeRightEl,
    tutorPanelResizeBottomEl,
    mainPaneEl,
    modeButtons,
    messagesEl,
    contextEl,
    composerBox,
    composerContextsEl,
    composerImagesEl,
    fileAttachInput,
    attachFileBtn,
    inputEl,
    contextUsageBtn,
    scrollBottomBtn,
    topChromeEl,
    sendBtn,
    tutorBodyEl,
    suggestions,
  };
}
