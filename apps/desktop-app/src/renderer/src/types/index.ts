/* ── Sidecar 数据契约 ── */

export interface CaptureRequest {
  mode: 'capture_ocr'
  target: {
    window: { hwnd?: number; processName?: string; windowClass?: string }
    region: RegionCoords
  }
  options: {
    maxLinesHint: number
    languageHint: string
  }
}

/** V0.1 使用 screen_absolute；后续版本支持 relative_to_client */
export type RegionCoords =
  | { type: 'screen_absolute'; left: number; top: number; width: number; height: number }
  | { type: 'relative_to_client'; x: number; y: number; w: number; h: number;
      /** 标定时的窗口客户区尺寸（逻辑像素），窗口缩放时用于比例换算 */
      refW?: number; refH?: number }

export interface WindowBinding {
  hwnd?: number
  processName?: string
  className?: string
  title?: string
}

export interface CaptureResponse {
  ok: boolean
  capture?: {
    text: string
    annotatedText?: string  // 带发送者方向标记 [对方]/[我]
    confidence: number
    imageBase64?: string     // 聊天截图 JPEG base64（供 VLM 模型使用）
    stats: { elapsedMs: number; lines: number }
  }
  error?: string
  message?: string
}

/* ── 增量 OCR 相关（Phase 1 新增） ── */

export interface IncrementalCaptureResult {
  ok: boolean
  changed: boolean
  fullText?: string
  annotatedText?: string  // 带发送者方向标记 [对方]/[我]
  normalizedText?: string
  addedText?: string
  annotatedAddedText?: string  // 带方向标记的新增文本
  removedText?: string
  addedLines?: string[]
  confidence?: number
  imageBase64?: string     // 聊天截图 JPEG base64（供 VLM 模型使用）
  imageHash?: string
  changeRatio?: number
  capturedAt: number
  stats?: { elapsedMs: number; lines: number }
  error?: string
  message?: string
}

/* ── 快响应结果 ── */

export interface FastAnalysisResult {
  shouldNotify: boolean
  riskLevel: 'green' | 'yellow' | 'red'
  urgency: number
  triggerReason: string
  triggerContext?: string
}

/* ── 会话运行时缓存 ── */

export interface SessionRuntimeCache {
  sessionId: string
  lastImageHash: string
  lastFullText: string
  lastAnnotatedText: string  // 带方向标记 [对方]/[我] 的完整文本
  lastNormalizedText: string
  recentMessages: string[]
  lastSummary?: string
  lastRiskLevel?: 'green' | 'yellow' | 'red'
  lastFastTrigger?: string
  lastFastTriggerAt?: number
  lastTaskId?: string
  watcherState: 'stopped' | 'running' | 'paused'
  adaptiveInterval: number
  updatedAt: number
}

/* ── 监听事件 ── */

export interface WatchEvent {
  changed: boolean
  imageHash: string
  hammingDistance: number
  capturedAt: number
  elapsedMs: number
  intervalMs: number
}

/* ── LLM 结构化输出 ── */

export interface LLMResult {
  subtext: {
    summary: string
    evidence: Array<{ quote: string; explanation: string }>
  }
  emotion: {
    score: number        // 0-100
    urgency: number      // 0-100
    riskLevel: 'green' | 'yellow' | 'red'
    riskNote: string
  }
  replies: Array<{
    style: string        // 如 "稳住节奏" / "澄清边界" / "争取时间"
    text: string
    purpose: string
    risk: string
  }>
  taboos: Array<{
    word: string
    reason: string
    alternative: string
  }>
  contextSummary?: string   // Phase 1 新增：滚动摘要
}

/* ── 应用 Profile（区域标定） ── */

export interface AppProfile {
  id: string
  name: string           // 如 "微信"
  processName: string
  windowClass?: string
  region?: RegionCoords
  contactRegion?: RegionCoords
  messageRegion?: RegionCoords
  windowBinding?: WindowBinding
  createdAt: string
}

export function getProfileMessageRegion(profile?: AppProfile | null): RegionCoords | null {
  return profile?.messageRegion || profile?.region || null
}

export function getProfileContactRegion(profile?: AppProfile | null): RegionCoords | null {
  return profile?.contactRegion || profile?.messageRegion || profile?.region || null
}

export function hasDualRegionCalibration(profile?: AppProfile | null): boolean {
  return !!(profile?.contactRegion && profile?.messageRegion)
}

export function formatRegionCoords(region?: RegionCoords | null, label = '区域'): string | null {
  if (!region) return null
  if (region.type === 'screen_absolute') {
    return `${label}(屏幕绝对坐标): (${region.left}, ${region.top}) ${region.width}×${region.height}`
  }
  return `${label}(相对窗口坐标): (${region.x}, ${region.y}) ${region.w}×${region.h}`
}

/* ── 联系人标签策略 ── */

export interface ContactTag {
  id: string              // uuid
  name: string            // "甲方爸爸", "直属上级"
  color: string           // "#f59e0b"
  icon: string            // emoji "👔"
  promptDirective: string // 注入系统 prompt 的策略指令
  isPreset: boolean       // 预设标签不可删除
  createdAt: number
}

/* ── 自定义应用配置 ── */

export interface CustomAppConfig {
  processName: string    // 进程名，如 "other.exe"
  displayName: string    // 显示名，如 "自定义应用"
  needsOcrName: boolean  // 是否需要 OCR 检测联系人名（标题不包含联系人时开启）
  enabled: boolean       // 是否启用
}

/* ── 用户设置 ── */

export interface AppSettings {
  llm: {
    baseUrl: string
    apiKey: string
    model: string
    supportsVision?: boolean  // undefined=未检测, true=支持图片, false=纯文本
  }
  privacy: {
    sanitizeEnabled: boolean
    transparentMode: boolean
  }
  hotkeys: {
    analyze: string
  }
  sidecarPort: number
  pythonPath: string
  // Phase 1 新增：实时功能开关
  realtime: {
    enableRealtimeWatch: boolean
    enableIncrementalOCR: boolean
    enableFastAnalysis: boolean
  }
  // 悬浮面板外观
  overlay: {
    width: number
    height: number
    opacity: number
  }
  // 联系人标签策略
  tags: ContactTag[]
  // 联系人/群 → 标签绑定记忆（"processName|contactName" → tagId）
  contactTagMap: Record<string, string>
  // 用户自定义应用（默认列表之外的进程）
  customApps: CustomAppConfig[]
}

/* ── 聊天软件窗口信息 ── */

export interface DetectedChatWindow {
  hwnd: number
  title: string
  className: string
  processName: string
  clientWidth: number
  clientHeight: number
  clientLeft: number
  clientTop: number
}

export interface DetectChatAppsResponse {
  ok: boolean
  windows: DetectedChatWindow[]
  hasAnyChatWindow?: boolean
}

/* ── 对话会话 ── */

export interface ChatSession {
  id: string
  appName: string
  appProcess: string
  contact: string
  updatedAt: number
  msgCount: number
}

export interface ConversationRecord {
  id: number
  ocrText: string
  confidence: number
  llmResult: LLMResult | null
  capturedAt: number
  deltaText?: string
  imageHash?: string
  analysisStage?: string
  taskId?: string
  contextSummary?: string
}

/* ── Overlay 状态（Phase 1 扩展） ── */

export type OverlayState =
  | 'idle'
  | 'analyzing'
  | 'result'
  | 'error'
  | 'editing'
  // Phase 1 新增
  | 'watching'
  | 'new_message'
  | 'fast_result'
  | 'full_result'

/* ── Window API 类型 (preload) ── */

export interface ReplyMateAPI {
  captureAndAnalyze: () => Promise<CaptureResponse>
  copyToClipboard: (text: string) => Promise<boolean>
  getSettings: () => Promise<AppSettings>
  saveSettings: (settings: Partial<AppSettings>) => Promise<boolean>
  getActiveProfile: () => Promise<AppProfile | null>
  saveProfile: (profile: AppProfile) => Promise<boolean>
  openSettings: () => Promise<boolean>
  openRegionSelector: () => Promise<boolean>
  closeRegionWindow: () => Promise<boolean>
  setIgnoreMouse: (ignore: boolean) => Promise<boolean>
  resizeOverlay: (w: number, h: number) => Promise<boolean>
  moveOverlay: (dx: number, dy: number) => Promise<boolean>
  moveOverlayTo: (x: number, y: number) => Promise<boolean>
  sidecarHealth: () => Promise<{ ok: boolean }>
  detectChatApps: () => Promise<DetectChatAppsResponse>
  saveConversation: (data: any) => Promise<{ ok: boolean; sessionId?: string; conversationId?: number }>
  updateConversationResult: (convId: number, llmResult: any) => Promise<{ ok: boolean }>
  listSessions: () => Promise<{ ok: boolean; sessions: ChatSession[] }>
  getSessionConversations: (sessionId: string) => Promise<{ ok: boolean; conversations: ConversationRecord[] }>
  getLatestResult: (sessionId: string) => Promise<{ ok: boolean; conversation: ConversationRecord | null }>
  // Phase 1 新增
  startWatch: (region: any) => Promise<{ ok: boolean; state: string }>
  stopWatch: () => Promise<{ ok: boolean; state: string }>
  pauseWatch: () => Promise<{ ok: boolean; state: string }>
  resumeWatch: () => Promise<{ ok: boolean; state: string }>
  getWatchStatus: () => Promise<{ ok: boolean; state: string; intervalMs: number; stats: any }>
  getWatchEvents: () => Promise<{ ok: boolean; events: WatchEvent[] }>
  incrementalOCR: (params: any) => Promise<IncrementalCaptureResult>
  // 应用信息
  getAppVersion: () => Promise<string>
  checkForUpdates: () => Promise<{ ok: boolean; updateInfo?: any; message?: string }>
  getLogPath: () => Promise<string>
  // 加密存储
  encryptString: (text: string) => Promise<{ ok: boolean; data?: string; message?: string }>
  decryptString: (encrypted: string) => Promise<{ ok: boolean; data?: string; message?: string }>
  // 事件监听
  onHotkeyTrigger: (cb: (action: string) => void) => void

  onProfileUpdated: (cb: () => void) => void
  onSettingsUpdated: (cb: () => void) => void
  onWatchEvent: (cb: (event: WatchEvent) => void) => void
}

declare global {
  interface Window {
    replymate: ReplyMateAPI
  }
}

