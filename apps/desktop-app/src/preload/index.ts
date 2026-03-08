/**
 * Preload 脚本 — 通过 contextBridge 暴露安全的 IPC 方法给 renderer
 */
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('replymate', {
  // ── 采集与分析 ──
  captureAndAnalyze: () => ipcRenderer.invoke('capture-and-analyze'),

  // ── 剪贴板 ──
  copyToClipboard: (text: string) => ipcRenderer.invoke('copy-to-clipboard', text),

  // ── 设置 ──
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings: any) => ipcRenderer.invoke('save-settings', settings),

  // ── Profile（区域标定）──
  getActiveProfile: () => ipcRenderer.invoke('get-active-profile'),
  saveProfile: (profile: any) => ipcRenderer.invoke('save-profile', profile),

  // ── 窗口控制 ──
  openSettings: () => ipcRenderer.invoke('open-settings'),
  openRegionSelector: () => ipcRenderer.invoke('open-region-selector'),
  closeRegionWindow: () => ipcRenderer.invoke('close-region-window'),
  setIgnoreMouse: (ignore: boolean) => ipcRenderer.invoke('set-ignore-mouse', ignore),
  resizeOverlay: (w: number, h: number) => ipcRenderer.invoke('resize-overlay', w, h),
  moveOverlay: (dx: number, dy: number) => ipcRenderer.invoke('move-overlay', dx, dy),
  moveOverlayTo: (x: number, y: number) => ipcRenderer.invoke('move-overlay-to', x, y),

  // ── Sidecar ──
  sidecarHealth: () => ipcRenderer.invoke('sidecar-health'),

  // ── 聊天软件检测 ──
  detectChatApps: () => ipcRenderer.invoke('detect-chat-apps'),

  // ── 对话存储 ──
  saveConversation: (data: any) => ipcRenderer.invoke('save-conversation', data),
  updateConversationResult: (convId: number, llmResult: any) =>
    ipcRenderer.invoke('update-conversation-result', convId, llmResult),
  listSessions: () => ipcRenderer.invoke('list-sessions'),
  getSessionConversations: (sessionId: string) =>
    ipcRenderer.invoke('get-session-conversations', sessionId),
  getLatestResult: (sessionId: string) =>
    ipcRenderer.invoke('get-latest-result', sessionId),

  // ── Phase 1 新增：实时监听 ──
  startWatch: (region: any) => ipcRenderer.invoke('start-watch', region),
  stopWatch: () => ipcRenderer.invoke('stop-watch'),
  pauseWatch: () => ipcRenderer.invoke('pause-watch'),
  resumeWatch: () => ipcRenderer.invoke('resume-watch'),
  getWatchStatus: () => ipcRenderer.invoke('get-watch-status'),
  getWatchEvents: () => ipcRenderer.invoke('get-watch-events'),
  incrementalOCR: (params: any) => ipcRenderer.invoke('incremental-ocr', params),

  // ── 应用信息 ──
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  getLogPath: () => ipcRenderer.invoke('get-log-path'),

  // ── 加密存储 ──
  encryptString: (text: string) => ipcRenderer.invoke('encrypt-string', text),
  decryptString: (encrypted: string) => ipcRenderer.invoke('decrypt-string', encrypted),

  // ── 监听主进程事件 ──
  onHotkeyTrigger: (callback: (action: string) => void) => {
    ipcRenderer.on('hotkey-trigger', (_event, action) => callback(action))
  },
  onProfileUpdated: (callback: () => void) => {
    ipcRenderer.on('profile-updated', () => callback())
  },
  onSettingsUpdated: (callback: () => void) => {
    ipcRenderer.on('settings-updated', () => callback())
  },
  onWatchEvent: (callback: (event: any) => void) => {
    ipcRenderer.on('watch-event', (_event, data) => callback(data))
  },
})

