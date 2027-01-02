export const runtimeStore = {
  sessionWrites: Promise.resolve(true),
  settingsWrites: Promise.resolve(true),
  latestSettings: null,
  settingsSubscribers: new Set(),
  pendingChatContexts: [],
  pendingFocusAfterMount: false,
  hostMathRenderer: null,
  pendingOneShot: new Set(),
};
