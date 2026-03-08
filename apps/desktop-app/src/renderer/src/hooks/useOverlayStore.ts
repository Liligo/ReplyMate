/**
 * Zustand 全局状态（Overlay 面板）
 *
 * Phase 1 扩展：
 * - 新状态：watching / new_message / fast_result / full_result
 * - 运行时缓存：SessionRuntimeCache
 * - 快响应结果：FastAnalysisResult
 */
import { create } from 'zustand'
import type {
  OverlayState, LLMResult, AppProfile, AppSettings,
  FastAnalysisResult, SessionRuntimeCache, ContactTag
} from '../types'

/* ── 初始运行时缓存 ── */

function createInitialCache(): SessionRuntimeCache {
  return {
    sessionId: '',
    lastImageHash: '',
    lastFullText: '',
    lastAnnotatedText: '',
    lastNormalizedText: '',
    recentMessages: [],
    watcherState: 'stopped',
    adaptiveInterval: 0,
    updatedAt: 0,
  }
}

/* ── Store 类型 ── */

interface OverlayStore {
  // ── 核心状态 ──
  state: OverlayState
  result: LLMResult | null
  capturedText: string
  editingText: string
  llmInputPreview: string
  errorMessage: string

  // ── Profile ──
  activeProfile: AppProfile | null

  // ── 设置 ──
  settings: AppSettings | null

  // ── Phase 1 新增：快响应 ──
  fastResult: FastAnalysisResult | null

  // ── Phase 1 新增：会话运行时缓存 ──
  runtimeCache: SessionRuntimeCache

  // ── 标签策略 + 单次意图 ──
  activeTagId: string | null
  userIntent: string
  /** 上次分析时使用的意图（用于 ResultCard 显示） */
  lastUsedIntent: string
  /** 当前联系人名（可自动检测或手动输入，用于标签绑定） */
  currentContactName: string

  // ── Actions ──
  setState: (s: OverlayState) => void
  setResult: (r: LLMResult | null) => void
  setCapturedText: (t: string) => void
  setEditingText: (t: string) => void
  setLLMInputPreview: (t: string) => void
  setError: (msg: string) => void
  setActiveProfile: (p: AppProfile | null) => void
  setSettings: (s: AppSettings) => void
  reset: () => void

  // Phase 1 新增 actions
  setFastResult: (r: FastAnalysisResult | null) => void
  updateRuntimeCache: (patch: Partial<SessionRuntimeCache>) => void
  resetRuntimeCache: () => void

  // 标签策略 actions
  setActiveTagId: (id: string | null) => void
  setCurrentContactName: (name: string) => void
  setUserIntent: (intent: string) => void
  clearUserIntent: () => void
  /** 获取当前激活的标签对象（从 settings.tags 中查找） */
  getActiveTag: () => ContactTag | null

  /** 手动分析完成 → result */
  completeManualAnalysis: (r: LLMResult, text: string) => void
  /** 增量分析: watching → new_message */
  notifyNewMessage: () => void
  /** 快响应完成: new_message → fast_result */
  completeFastAnalysis: (r: FastAnalysisResult) => void
  /** 完整分析完成: fast_result → full_result */
  completeFullAnalysis: (r: LLMResult) => void
  /** 开始监听 */
  startWatching: () => void
  /** 停止监听 → idle */
  stopWatching: () => void
}

/* ── Store 实现 ── */

export const useOverlayStore = create<OverlayStore>((set, get) => ({
  state: 'idle',
  result: null,
  capturedText: '',
  editingText: '',
  llmInputPreview: '',
  errorMessage: '',
  activeProfile: null,
  settings: null,
  fastResult: null,
  runtimeCache: createInitialCache(),
  activeTagId: null,
  userIntent: '',
  lastUsedIntent: '',
  currentContactName: '',

  setState: (s) => set({ state: s }),
  setResult: (r) => set({ result: r, state: r ? 'result' : 'idle' }),
  setCapturedText: (t) => set({ capturedText: t, editingText: t }),
  setEditingText: (t) => set({ editingText: t }),
  setLLMInputPreview: (t) => set({ llmInputPreview: t }),
  setError: (msg) => set({ errorMessage: msg, state: 'error' }),
  setActiveProfile: (p) => set({ activeProfile: p }),
  setSettings: (s) => set({ settings: s }),

  reset: () => set({
    state: 'idle',
    result: null,
    capturedText: '',
    editingText: '',
    llmInputPreview: '',
    errorMessage: '',
    fastResult: null,
  }),

  // ── Phase 1 actions ──

  setFastResult: (r) => set({ fastResult: r }),

  updateRuntimeCache: (patch) => set((prev) => ({
    runtimeCache: { ...prev.runtimeCache, ...patch, updatedAt: Date.now() }
  })),

  resetRuntimeCache: () => set({ runtimeCache: createInitialCache() }),

  // ── 标签策略 actions ──
  setActiveTagId: (id) => set({ activeTagId: id }),
  setCurrentContactName: (name) => set({ currentContactName: name }),
  setUserIntent: (intent) => set({ userIntent: intent }),
  clearUserIntent: () => {
    const current = get().userIntent
    set({ userIntent: '', lastUsedIntent: current || get().lastUsedIntent })
  },
  getActiveTag: () => {
    const { activeTagId, settings } = get()
    if (!activeTagId || !settings?.tags) return null
    return settings.tags.find(t => t.id === activeTagId) || null
  },

  completeManualAnalysis: (r, text) => set({
    result: r,
    capturedText: text,
    editingText: text,
    llmInputPreview: '',
    state: 'result',
    fastResult: null,
  }),

  notifyNewMessage: () => {
    const { state } = get()
    // 仅在 watching 或 idle 时转换
    if (state === 'watching' || state === 'idle') {
      set({ state: 'new_message' })
    }
  },

  completeFastAnalysis: (r) => set({
    fastResult: r,
    state: r.shouldNotify ? 'fast_result' : 'watching',
  }),

  completeFullAnalysis: (r) => set({
    result: r,
    state: 'full_result',
    // 更新摘要缓存
    runtimeCache: {
      ...get().runtimeCache,
      lastSummary: r.contextSummary,
      lastRiskLevel: r.emotion.riskLevel,
      updatedAt: Date.now(),
    },
  }),

  startWatching: () => set({
    state: 'watching',
    fastResult: null,
    runtimeCache: { ...get().runtimeCache, watcherState: 'running', updatedAt: Date.now() },
  }),

  stopWatching: () => set({
    state: 'idle',
    fastResult: null,
    runtimeCache: { ...get().runtimeCache, watcherState: 'stopped', updatedAt: Date.now() },
  }),
}))
