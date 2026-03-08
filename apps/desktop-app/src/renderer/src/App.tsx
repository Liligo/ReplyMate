/**
 * App 主入口 — 根据 URL hash 路由到不同视图
 * #/settings → 设置页
 * #/region   → 区域标定
 * 默认       → 悬浮面板（FloatingDot + ResultCard）
 *
 * Phase 1 扩展：
 * - 实时监听管道：watching → new_message → fast_result → full_result
 * - 增量 OCR + 快响应 + debounced LLM
 * - 手动分析保持不变
 */
import React, { useEffect, useState, useRef, useCallback } from 'react'
import FloatingDot from './components/FloatingDot'
import ResultCard from './components/ResultCard'
import Settings from './components/Settings'
import RegionSelector from './components/RegionSelector'
import { useOverlayStore } from './hooks/useOverlayStore'
import { analyzeLLM } from './services/llmClient'
import { sanitizeText } from './services/privacyGuard'
import { captureOCR, detectContactName, checkContactNameChanged } from './services/captureClient'
import { analyzeFast, resetCooldowns } from './services/fastAnalyzer'
import { getTaskScheduler, resetTaskScheduler } from './services/taskScheduler'
import { getWatchClient, resetWatchClient } from './services/watchClient'
import { buildPrompt, buildIncrementalPrompt } from './services/promptBuilder'
import {
  getProfileContactRegion,
  getProfileMessageRegion,
} from './types'
import type { DetectedChatWindow, WatchEvent, IncrementalCaptureResult } from './types'

/* ── 联系人标签匹配工具 ── */

/** 内置应用标题集合 — 精简为常用 IM */
const BASE_GENERIC_APP_TITLES = new Set([
  '微信', '钉钉', 'qq', 'tim',
  '飞书', '企业微信', 'wecom',
  'wechat', 'dingtalk', 'lark', 'feishu',
])

/** 内置需要 OCR 识别联系人名的进程 */
const BASE_APPS_NEED_OCR_NAME = new Set(['wechat.exe', 'weixin.exe', 'qq.exe', 'tim.exe'])

/** 内置可从标题中剥离的应用名（用于 extractContactName） */
const BASE_APP_SUFFIXES = ['微信', '钉钉', 'QQ', 'TIM', '飞书', '企业微信']

/** 根据自定义应用配置构建动态集合 */
function buildDynamicAppSets(customApps: import('./types').CustomAppConfig[]) {
  const enabled = customApps.filter(a => a.enabled && a.processName)
  const genericTitles = new Set(BASE_GENERIC_APP_TITLES)
  const ocrNames = new Set(BASE_APPS_NEED_OCR_NAME)
  const suffixes = [...BASE_APP_SUFFIXES]

  for (const app of enabled) {
    // 将 displayName 和 processName（去 .exe）加入通用标题集
    if (app.displayName) {
      genericTitles.add(app.displayName.toLowerCase())
      suffixes.push(app.displayName)
    }
    const noExt = app.processName.replace(/\.exe$/i, '')
    genericTitles.add(noExt.toLowerCase())
    // 需要 OCR 的进程
    if (app.needsOcrName) {
      ocrNames.add(app.processName.toLowerCase())
    }
  }
  return { genericTitles, ocrNames, suffixes }
}

/** 从窗口标题中提取联系人名（去除应用名后缀、未读计数等） */
function extractContactName(title: string, extraSuffixes: string[] = []): string {
  let name = title.trim()
  // 构建完整的应用名称正则
  const allSuffixes = [...BASE_APP_SUFFIXES, ...extraSuffixes]
  const escaped = allSuffixes.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (escaped.length > 0) {
    const suffixRe = new RegExp(`\\s*[-–—]\\s*(${escaped.join('|')})\\s*$`, 'i')
    name = name.replace(suffixRe, '')
    const prefixRe = new RegExp(`^(${escaped.join('|')})\\s*[-–—]\\s*`, 'i')
    name = name.replace(prefixRe, '')
  }
  // 去掉未读消息计数: "(3)" "[5]" "（2）"
  name = name.replace(/\s*[\(（\[]\s*\d+\s*[\)）\]]\s*$/, '')
  // 去掉尾部空白和标点
  name = name.replace(/[\s:：]+$/, '')
  return name.trim() || title.trim()
}

function isGenericAppTitle(name: string, titleSet: Set<string> = BASE_GENERIC_APP_TITLES): boolean {
  if (!name || name.length === 0) return true
  return titleSet.has(name.toLowerCase())
}

/** 统一联系人绑定 key 的规范化 — 去空白、转小写、去括号数字后缀，避免 OCR 微小差异导致 key 不一致 */
function normalizeForKey(s: string): string {
  return s.trim()
    .replace(/\s*[\(（\[]\s*\d+\s*[\)）\]]\s*$/, '')   // 去除未读计数 (35)
    .replace(/\s+/g, '')
    .toLowerCase()
}

/** 计算两个字符串的编辑距离（Levenshtein） */
function editDistance(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  const m = a.length, n = b.length
  let prev = Array.from({ length: n + 1 }, (_, i) => i)
  let curr = new Array(n + 1)
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      curr[j] = a[i - 1] === b[j - 1]
        ? prev[j - 1]
        : 1 + Math.min(prev[j - 1], prev[j], curr[j - 1])
    }
    ;[prev, curr] = [curr, prev]
  }
  return prev[n]
}

export default function App() {
  const [route, setRoute] = useState(window.location.hash)
  const store = useOverlayStore()
  const [detectedApps, setDetectedApps] = useState<DetectedChatWindow[]>([])
  const detectedAppsRef = useRef<DetectedChatWindow[]>([])
  const isWatching = store.runtimeCache.watcherState === 'running'

  /* ── 联系人标签绑定 & 自动匹配 ── */
  const lastContactKeyRef = useRef('')
  const lastMatchedTagRef = useRef<string | null>(null)
  const lastAutoNameRef = useRef('')       // 上次自动填充的名字（避免重复覆盖用户手动输入）
  const currentProcessRef = useRef('')     // 当前检测到的聊天进程名
  const ocrNameTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const manualContactOverrideRef = useRef(false)
  /** 手动输入名称时所在的进程 — 切换进程时自动解除手动覆盖 */
  const manualOverrideProcessRef = useRef('')

  const clearDetectedContact = useCallback((force = false) => {
    if (manualContactOverrideRef.current && !force) return
    manualContactOverrideRef.current = false
    manualOverrideProcessRef.current = ''
    currentProcessRef.current = ''
    lastAutoNameRef.current = ''
    lastContactKeyRef.current = ''
    lastMatchedTagRef.current = null
    useOverlayStore.getState().setCurrentContactName('')
    useOverlayStore.getState().setActiveTagId(null)
  }, [])

  /* ── 聊天应用进程名：这些应用的窗口标题通常不包含联系人名 ── */
  /* 动态合并自定义应用的集合（根据 settings.customApps 计算） */
  const customApps = store.settings?.customApps || []
  const { genericTitles, ocrNames, suffixes } = React.useMemo(
    () => buildDynamicAppSets(customApps),
    [JSON.stringify(customApps)]
  )

  /**
   * OCR 检测联系人名称 — 通过 sidecar 专用端点
   * 优先使用联系人名称区域作为锚点；旧配置回退到消息区域/单 region
   */
  const ocrDetectContactName = useCallback(async (app: DetectedChatWindow) => {
    const profile = useOverlayStore.getState().activeProfile
    const profileRegion = getProfileContactRegion(profile) || undefined

    if (profile?.processName && profile.processName.toLowerCase() !== app.processName.toLowerCase()) {
      console.debug('[ContactTag] profile process mismatch:', profile.processName, 'vs', app.processName)
      return null
    }

    try {
      const result = await detectContactName(app.hwnd, profileRegion)
      if (result.ok && result.name) {
        console.debug('[ContactTag] sidecar detected name:', result.name, '| raw:', result.rawText)
        return result.name
      }
      // 仅在有意义时输出日志（避免刷屏）
      if (result.error && result.error !== 'OCR 无结果') {
        console.debug('[ContactTag] sidecar error:', result.error)
      }
      return null
    } catch (err) {
      console.debug('[ContactTag] detectContactName failed:', err)
      return null
    }
  }, [])

  /** 执行自动标签匹配（支持模糊匹配，容忍 OCR 微小差异） */
  const doAutoMatch = useCallback((contactName: string, processName: string) => {
    const settings = useOverlayStore.getState().settings
    if (!contactName || !processName || !settings?.contactTagMap) return
    const map = settings.contactTagMap
    const normProcess = normalizeForKey(processName)
    const normName = normalizeForKey(contactName)
    const normKey = `${normProcess}|${normName}`

    // 1. 规范化精确匹配
    let matchedTagId: string | null = map[normKey] || null
    let matchedKey = normKey

    // 2. 兼容旧格式 key（未规范化的历史数据）
    if (!matchedTagId) {
      for (const [key, tagId] of Object.entries(map)) {
        const pipe = key.indexOf('|')
        if (pipe < 0) continue
        const kProc = key.substring(0, pipe)
        const kName = key.substring(pipe + 1)
        if (normalizeForKey(kProc) === normProcess && normalizeForKey(kName) === normName) {
          matchedTagId = tagId
          matchedKey = key
          break
        }
      }
    }

    // 3. 模糊匹配 — 编辑距离容忍 OCR 识别的微小差异
    if (!matchedTagId) {
      let bestDist = Infinity
      for (const [key, tagId] of Object.entries(map)) {
        const pipe = key.indexOf('|')
        if (pipe < 0) continue
        const kProc = key.substring(0, pipe)
        const kName = key.substring(pipe + 1)
        if (normalizeForKey(kProc) !== normProcess) continue
        const nk = normalizeForKey(kName)
        if (nk.length < 2 || normName.length < 2) continue
        const dist = editDistance(nk, normName)
        // 阈值: 短名称(≤6字符) 允许编辑距离≤2，长名称允许≤3
        const maxLen = Math.max(nk.length, normName.length)
        const threshold = maxLen <= 6 ? 2 : 3
        if (dist <= threshold && dist < bestDist) {
          bestDist = dist
          matchedTagId = tagId
          matchedKey = key
        }
      }
    }

    // 更新匹配结果
    if (matchedKey !== lastContactKeyRef.current || matchedTagId !== lastMatchedTagRef.current) {
      lastContactKeyRef.current = matchedKey
      lastMatchedTagRef.current = matchedTagId
      useOverlayStore.getState().setActiveTagId(matchedTagId)
      if (matchedTagId) {
        console.debug('[ContactTag] auto-matched:', contactName, '→', matchedTagId)
      } else {
        console.debug('[ContactTag] no binding for:', contactName)
      }
    }
  }, [])

  const applyDetectedContact = useCallback((contactName: string, processName: string) => {
    if (!contactName || !processName) return
    // 如果用户手动输入了名称且仍在同一进程中 → 不覆盖
    if (manualContactOverrideRef.current &&
        normalizeForKey(processName) === normalizeForKey(manualOverrideProcessRef.current)) {
      return
    }
    // 联系人切换时重置运行时缓存，防止上一个联系人的 contextSummary/annotatedText 泄漏
    if (lastAutoNameRef.current && contactName !== lastAutoNameRef.current) {
      console.debug('[ContactTag] contact switched, resetting runtime cache:', lastAutoNameRef.current, '→', contactName)
      useOverlayStore.getState().resetRuntimeCache()
      resetCooldowns()
    }
    manualContactOverrideRef.current = false
    manualOverrideProcessRef.current = ''
    lastAutoNameRef.current = contactName
    currentProcessRef.current = processName
    useOverlayStore.getState().setCurrentContactName(contactName)
    doAutoMatch(contactName, processName)
  }, [doAutoMatch])

  const handleContactNameChange = useCallback((name: string) => {
    const trimmed = name.trim()
    useOverlayStore.getState().setCurrentContactName(name)

    if (trimmed) {
      // 用户输入了非空名称 → 激活手动覆盖，绑定到当前进程
      manualContactOverrideRef.current = true
      manualOverrideProcessRef.current = currentProcessRef.current
      if (currentProcessRef.current) {
        doAutoMatch(trimmed, currentProcessRef.current)
      }
    } else {
      // 用户清空了名称 → 取消手动覆盖
      manualContactOverrideRef.current = false
      manualOverrideProcessRef.current = ''
      useOverlayStore.getState().setActiveTagId(null)
    }
  }, [doAutoMatch])

  /** 自动联系人名检测：进程切换感知 → 窗口标题 → OCR 头部 */
  useEffect(() => {
    if (!detectedApps.length) return
    const primaryApp = detectedApps[0]
    const prevProcess = currentProcessRef.current
    currentProcessRef.current = primaryApp.processName

    // 进程切换时自动解除手动覆盖
    if (prevProcess && normalizeForKey(prevProcess) !== normalizeForKey(primaryApp.processName)) {
      manualContactOverrideRef.current = false
      manualOverrideProcessRef.current = ''
      lastAutoNameRef.current = ''
      console.debug('[ContactTag] process changed:', prevProcess, '→', primaryApp.processName)
    }

    // 1. 尝试从窗口标题提取联系人名
    let detectedName = ''
    let detectedProcess = ''
    for (const app of detectedApps) {
      const name = extractContactName(app.title, suffixes)
      if (name && !isGenericAppTitle(name, genericTitles)) {
        detectedName = name
        detectedProcess = app.processName
        break
      }
    }

    if (detectedName) {
      if (detectedName !== lastAutoNameRef.current) {
        applyDetectedContact(detectedName, detectedProcess)
        console.debug('[ContactTag] ✓ name from window title:', detectedName)
      } else {
        currentProcessRef.current = detectedProcess
        doAutoMatch(detectedName, detectedProcess)
      }
      return
    }

    // 2. 标题无法提取 → 需要 OCR 的应用（微信/QQ 等 + 自定义应用）
    const needsOcr = ocrNames.has(primaryApp.processName.toLowerCase())
    if (!needsOcr) return
    // 手动覆盖期间不自动 OCR
    if (manualContactOverrideRef.current) return

    if (ocrNameTimerRef.current) clearTimeout(ocrNameTimerRef.current)
    ocrNameTimerRef.current = setTimeout(async () => {
      // 再次检查手动覆盖（可能在等待期间用户手动输入了）
      if (manualContactOverrideRef.current) return
      console.debug('[ContactTag] triggering OCR name detection for', primaryApp.processName, 'hwnd=', primaryApp.hwnd)
      const ocrName = await ocrDetectContactName(primaryApp)
      if (ocrName && ocrName !== lastAutoNameRef.current) {
        applyDetectedContact(ocrName, primaryApp.processName)
        console.debug('[ContactTag] ✓ name from OCR:', ocrName)
      } else if (ocrName) {
        currentProcessRef.current = primaryApp.processName
        doAutoMatch(ocrName, primaryApp.processName)
      }
      // OCR 失败时不清除 — 保留上次检测到的名称，避免瞬时故障导致闪烁
    }, 500)

    return () => {
      if (ocrNameTimerRef.current) clearTimeout(ocrNameTimerRef.current)
    }
  }, [applyDetectedContact, detectedApps, doAutoMatch, ocrDetectContactName, ocrNames, genericTitles, suffixes])

  /** 选择标签时保存联系人绑定（使用规范化 key，避免 OCR 微小差异导致重复绑定） */
  const handleSelectTag = useCallback((tagId: string | null) => {
    useOverlayStore.getState().setActiveTagId(tagId)
    const contactName = useOverlayStore.getState().currentContactName.trim()
    const processName = currentProcessRef.current
    if (!contactName || !processName) {
      // 没有联系人名时仅切换标签，不保存绑定
      console.debug('[ContactTag] no contact name, tag switched but not bound')
      return
    }
    // 使用规范化 key — 统一格式避免 OCR 差异导致重复绑定
    const key = `${normalizeForKey(processName)}|${normalizeForKey(contactName)}`
    const settings = useOverlayStore.getState().settings
    if (!settings) return
    const newMap = { ...(settings.contactTagMap || {}) }
    if (tagId) {
      newMap[key] = tagId
    } else {
      delete newMap[key]
    }
    const newSettings = { ...settings, contactTagMap: newMap }
    useOverlayStore.getState().setSettings(newSettings)
    window.replymate.saveSettings({ contactTagMap: newMap })
    lastContactKeyRef.current = key
    lastMatchedTagRef.current = tagId
    console.debug('[ContactTag] binding saved:', contactName, '→', tagId, '(key:', key, ')')
  }, []) // 无依赖 — 调用时从 store/ref 读取最新值

  /**
   * pHash 驱动的联系人变化检测（替代盲目 OCR 轮询）
   * 每 2.5s 执行一次轻量 pHash 检测（~5ms），仅在像素变化时才触发完整 OCR（~200ms+）
   * 相比旧方案（8s 盲目 OCR），响应速度提升 3 倍，CPU 消耗降低 ~80%
   */
  useEffect(() => {
    let active = true
    let checking = false
    const pollTimer = setInterval(async () => {
      if (!active || !detectedApps.length || checking) return
      const app = detectedApps[0]
      const needsOcr = ocrNames.has(app.processName.toLowerCase())
      if (!needsOcr) return
      // 手动覆盖期间跳过
      if (manualContactOverrideRef.current) return
      // 正在分析/显示结果时不干扰
      const curState = useOverlayStore.getState().state
      if (curState === 'analyzing' || curState === 'result' || curState === 'full_result') return

      checking = true
      try {
        // 第 1 步：轻量 pHash 检测联系人区域是否有像素变化
        const profile = useOverlayStore.getState().activeProfile
        const profileRegion = getProfileContactRegion(profile) || undefined
        const hashResult = await checkContactNameChanged(app.hwnd, profileRegion)
        if (!active) return

        if (!hashResult.ok || !hashResult.changed) {
          // 联系人区域无变化 → 跳过昂贵的 OCR
          return
        }

        // 第 2 步：pHash 检测到变化 → 执行完整 OCR 提取联系人名
        console.debug('[ContactTag] pHash detected change (distance=%d), triggering OCR', hashResult.distance)
        const ocrName = await ocrDetectContactName(app)
        if (!active) return
        if (!ocrName) return

        if (ocrName !== lastAutoNameRef.current) {
          applyDetectedContact(ocrName, app.processName)
          console.debug('[ContactTag] ✓ pHash→OCR detected switch:', ocrName)
        } else {
          currentProcessRef.current = app.processName
          doAutoMatch(ocrName, app.processName)
        }
      } finally {
        checking = false
      }
    }, 2_500)

    return () => { active = false; clearInterval(pollTimer) }
  }, [applyDetectedContact, detectedApps, doAutoMatch, ocrDetectContactName, ocrNames])

  useEffect(() => {
    detectedAppsRef.current = detectedApps
  }, [detectedApps])

  // 监听 hash 变化
  useEffect(() => {
    const onHash = () => setRoute(window.location.hash)
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // 初始化：加载设置和 Profile
  useEffect(() => {
    ;(async () => {
      const settings = await window.replymate.getSettings()
      store.setSettings(settings)
      const profile = await window.replymate.getActiveProfile()
      store.setActiveProfile(profile)
    })()
  }, [])

  // 定时检测聊天软件（较高频轮询，确保最小化/切后台后标签及时清空）
  useEffect(() => {
    let active = true
    const poll = async () => {
      try {
        const resp = await window.replymate.detectChatApps()
        if (active && resp.ok) {
          const windows = Array.isArray(resp.windows) ? resp.windows : []
          const hasAnyChatWindow = resp.hasAnyChatWindow ?? windows.length > 0
          setDetectedApps(windows)
          // 仅在确实没有任何可见聊天窗口（如最小化/关闭）时清空联系人与标签；
          // 若只是悬浮球获得焦点导致聊天窗口暂时不在前台，则保留显示避免抖动。
          if (windows.length === 0 && !hasAnyChatWindow) {
            clearDetectedContact(true)
          }
        }
      } catch {
        if (active) {
          setDetectedApps([])
          clearDetectedContact(true)
        }
      }
    }
    poll() // 立即执行一次
    const timer = setInterval(poll, 1_200)
    return () => { active = false; clearInterval(timer) }
  }, [clearDetectedContact])

  // 监听 profile 更新（区域标定完成后）
  useEffect(() => {
    window.replymate.onProfileUpdated(async () => {
      const profile = await window.replymate.getActiveProfile()
      store.setActiveProfile(profile)
      console.log('[App] profile updated:', profile)
    })
    // 监听 settings 更新（设置窗口保存后）
    window.replymate.onSettingsUpdated(async () => {
      const settings = await window.replymate.getSettings()
      store.setSettings(settings)
      console.log('[App] settings updated')
    })
  }, [])

  // 监听主进程热键
  useEffect(() => {
    window.replymate.onHotkeyTrigger(async (action) => {
      if (action === 'analyze') {
        await handleAnalyze()
      } else if (action === 'close') {
        store.reset()
        window.replymate.setIgnoreMouse(true)
      }
    })

  }, [])

  // 窗口失焦时自动收起面板（用户点击其他窗口 = 点击面板外部）
  // 保留 result 数据，用户可通过点击悬浮球重新查看
  useEffect(() => {
    const onBlur = () => {
      const s = useOverlayStore.getState()
      // 仅在展示结果/错误面板时收起；idle/watching/analyzing 不处理
      if (s.state === 'result' || s.state === 'full_result' || s.state === 'fast_result' || s.state === 'error') {
        const watching = s.runtimeCache.watcherState === 'running'
        // 不清除 result / fastResult，仅回到待机状态
        s.setState(watching ? 'watching' : 'idle')
        window.replymate.setIgnoreMouse(true)
      }
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [])

  /* ════════════════════════════════════════════
   *  Phase 1：实时监听管道
   * ════════════════════════════════════════════ */

  // 设置监听客户端的变化回调
  useEffect(() => {
    const watchClient = getWatchClient()

    const unsubChange = watchClient.onChange(async (event: WatchEvent) => {
      if (!event.changed) return
      console.debug('[App] region changed, triggering incremental OCR')
      await handleIncrementalPipeline()
    })

    return () => {
      unsubChange()
    }
  }, [])

  /** 启动/停止实时监听 */
  const toggleWatch = useCallback(async () => {
    const watchClient = getWatchClient()
    const { runtimeCache, activeProfile, settings } = useOverlayStore.getState()

    if (runtimeCache.watcherState === 'running') {
      // 停止
      await watchClient.stop()
      useOverlayStore.getState().stopWatching()
      resetTaskScheduler()
      resetCooldowns()
    } else {
      // 启动
      if (!detectedAppsRef.current.length) {
        useOverlayStore.getState().setError('请先激活聊天窗口再启动监听')
        return
      }
      const messageRegion = getProfileMessageRegion(activeProfile)
      if (!messageRegion) {
        useOverlayStore.getState().setError('请先完成消息区域标定')
        return
      }
      if (!settings?.realtime?.enableRealtimeWatch) {
        useOverlayStore.getState().setError('实时监听已关闭，请到设置 → 实时监听中开启')
        return
      }

      const ok = await watchClient.start(messageRegion)
      if (ok) {
        useOverlayStore.getState().startWatching()
      } else {
        useOverlayStore.getState().setError('启动监听失败，请检查 Sidecar 状态')
      }
    }
  }, [])

  /** 增量管道：变化检测 → 增量OCR → 快响应 → debounced LLM */
  const handleIncrementalPipeline = async () => {
    const activeDetected = detectedAppsRef.current[0]
    if (!activeDetected) return

    const activeProfile = useOverlayStore.getState().activeProfile
    if (
      activeProfile?.processName &&
      activeProfile.processName.toLowerCase() !== activeDetected.processName.toLowerCase()
    ) {
      return
    }

    const { runtimeCache, settings } = useOverlayStore.getState()
    const watchClient = getWatchClient()

    // 1. 请求增量 OCR
    const ocrResult = await watchClient.requestIncrementalOCR(runtimeCache)
    if (!ocrResult || !ocrResult.ok || !ocrResult.changed) return

    // 滚动伪增量检测：超过 60% 内容变化大概率是用户上滑查看历史，不触发分析
    if ((ocrResult.changeRatio ?? 0) > 0.6) {
      console.debug('[App] scroll detected (changeRatio=%.2f), skipping analysis', ocrResult.changeRatio)
      // 仍更新缓存以保持同步，但不触发 LLM
      useOverlayStore.getState().updateRuntimeCache({
        lastImageHash: ocrResult.imageHash || '',
        lastFullText: ocrResult.fullText || '',
        lastAnnotatedText: ocrResult.annotatedText || '',
        lastNormalizedText: ocrResult.normalizedText || '',
      })
      return
    }

    useOverlayStore.getState().setCapturedText(ocrResult.fullText || ocrResult.addedText || '')

    // 更新缓存（保存带方向标记的文本供 LLM 使用）
    useOverlayStore.getState().updateRuntimeCache({
      lastImageHash: ocrResult.imageHash || '',
      lastFullText: ocrResult.fullText || '',
      lastAnnotatedText: ocrResult.annotatedText || '',
      lastNormalizedText: ocrResult.normalizedText || '',
      recentMessages: ocrResult.addedLines || runtimeCache.recentMessages,
    })

    // 2. 通知 new_message
    useOverlayStore.getState().notifyNewMessage()
    window.replymate.setIgnoreMouse(false)

    const addedText = ocrResult.addedText || ''
    // 带方向标记的新增文本（优先用于 LLM 和快响应）
    const annotatedAdded = ocrResult.annotatedAddedText || addedText
    if (!addedText.trim()) return

    // 3. 快响应（如果启用）— 传入带方向标记的文本
    if (settings?.realtime?.enableFastAnalysis) {
      const fastResult = analyzeFast(annotatedAdded, ocrResult.annotatedText || ocrResult.fullText)
      useOverlayStore.getState().completeFastAnalysis(fastResult)

      // 如果是 green → 回到 watching，不触发 LLM
      if (!fastResult.shouldNotify) {
        setTimeout(() => {
          const s = useOverlayStore.getState().state
          if (s === 'new_message' || s === 'watching') {
            useOverlayStore.getState().setState('watching')
            window.replymate.setIgnoreMouse(true)
          }
        }, 300)
        return
      }
    }

    // 4. debounced LLM 分析
    const scheduler = getTaskScheduler()
    try {
      await scheduler.schedule(async (signal) => {
        const latestCache = useOverlayStore.getState().runtimeCache
        const latestSettings = useOverlayStore.getState().settings || await window.replymate.getSettings()

        // 构建增量 prompt（注入标签策略 + 用户意图）
        // 使用带方向标记的 annotatedText 作为近期消息上下文
        const latestFast = useOverlayStore.getState().fastResult
        const activeTag = useOverlayStore.getState().getActiveTag()
        const currentIntent = useOverlayStore.getState().userIntent
        const annotatedLines = latestCache.lastAnnotatedText
          ? latestCache.lastAnnotatedText.split('\n').filter(l => l.trim()).slice(-10)
          : latestCache.recentMessages.slice(-10)
        const { system, user } = buildIncrementalPrompt({
          addedText: annotatedAdded,
          previousSummary: latestCache.lastSummary,
          recentLines: annotatedLines,
          fastTrigger: latestFast?.shouldNotify
            ? { reason: latestFast.triggerReason, context: latestFast.triggerContext }
            : undefined,
          tagDirective: activeTag?.promptDirective,
          userIntent: currentIntent.trim() || undefined,
          hasImage: !!(ocrResult.imageBase64 && latestSettings.llm.supportsVision),
        })
        // 增量模式下也清除单次意图
        if (currentIntent.trim()) {
          useOverlayStore.getState().clearUserIntent()
        }

        // 脱敏
        const sanitizedUser = sanitizeText(user, latestSettings.privacy?.sanitizeEnabled)
        useOverlayStore.getState().setLLMInputPreview(sanitizedUser)

        // 检查取消
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')

        // 调 LLM（支持 VLM 时附带截图）
        const llmResult = await analyzeLLM(
          sanitizedUser, latestSettings.llm, system,
          undefined,
          ocrResult.imageBase64,
        )

        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')

        if (llmResult.ok && llmResult.result) {
          useOverlayStore.getState().completeFullAnalysis(llmResult.result)

          // 保存到数据库（不阻塞）
          const profile = useOverlayStore.getState().activeProfile
          window.replymate.saveConversation({
            appName: profile?.name || '',
            appProcess: profile?.processName || '',
            contact: '',
            ocrText: ocrResult.fullText || '',
            confidence: ocrResult.confidence || 0,
            deltaText: addedText,
            imageHash: ocrResult.imageHash,
            analysisStage: 'incremental',
            contextSummary: llmResult.result.contextSummary,
          }).then(resp => {
            if (resp.ok && resp.conversationId) {
              window.replymate.updateConversationResult(resp.conversationId, llmResult.result).catch(() => {})
            }
          }).catch(() => {})
        } else {
          // LLM 失败，但 fast_result 已显示，不覆盖
          console.warn('[App] incremental LLM failed:', llmResult.error)
        }
      })
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        console.debug('[App] incremental LLM cancelled by new task')
      } else {
        console.error('[App] incremental pipeline error:', err)
      }
    }
  }

  /* ════════════════════════════════════════════
   *  手动分析流程（与 V0.1 相同）
   * ════════════════════════════════════════════ */

  /** 核心分析流程 */
  const handleAnalyze = async () => {
    // 始终从 store/IPC 获取最新数据，避免闭包陈旧问题
    const settings = useOverlayStore.getState().settings || await window.replymate.getSettings()
    const profile = useOverlayStore.getState().activeProfile || await window.replymate.getActiveProfile()
    const activeDetected = detectedAppsRef.current[0]

    // 1. 先保持穿透执行截图，避免把悬浮层自身截进聊天区域
    window.replymate.setIgnoreMouse(true)

    if (!activeDetected) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setError('请先激活要分析的聊天窗口')
      return
    }

    // 2. 检查是否有标定区域
    const messageRegion = getProfileMessageRegion(profile)
    if (!messageRegion) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setError('请先完成消息区域标定（点击悬浮球右键 → 设置 → 标定）')
      return
    }

    // 3. 调用 sidecar 截图 + OCR
    const capture = await captureOCR(messageRegion, profile?.windowBinding)
    if (!capture.ok || !capture.text) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setError(capture.error || '采集失败，请确认 Sidecar 已启动')
      return
    }

    useOverlayStore.getState().setCapturedText(capture.text)

    // 4. 低置信度提示 → 进入编辑模式
    if (capture.confidence !== undefined && capture.confidence < 0.6) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setState('editing')
      return
    }

    // 5. 进入分析态：保持窗口穿透，透明区域可点击到底层窗口
    window.replymate.setIgnoreMouse(true)
    useOverlayStore.getState().setState('analyzing')

    // 6. 脱敏 — 优先使用带方向标记的文本发送给 LLM
    const llmText = capture.annotatedText || capture.text
    const textToSend = sanitizeText(llmText, settings.privacy?.sanitizeEnabled)

    // 6.1 获取标签策略 + 用户意图
    const activeTag = useOverlayStore.getState().getActiveTag()
    const userIntent = useOverlayStore.getState().userIntent
    const tagDirective = activeTag?.promptDirective || undefined
    const intentText = userIntent.trim() || undefined

    // 使用 buildPrompt 注入标签策略和意图（VLM 时注入截图分析指令）
    const hasImage = !!(capture.imageBase64 && settings.llm.supportsVision)
    const { system: customSystem, user: promptUser } = buildPrompt(
      textToSend, undefined, undefined, undefined,
      tagDirective, intentText, hasImage,
    )
    useOverlayStore.getState().setLLMInputPreview(promptUser)

    // 分析完成后清除单次意图
    useOverlayStore.getState().clearUserIntent()

    // 6.5 自动保存对话到 SQLite（不阻塞主流程）
    let convId: number | undefined
    try {
      const saveResp = await window.replymate.saveConversation({
        appName: profile?.name || '',
        appProcess: profile?.processName || '',
        contact: '',
        region: messageRegion,
        ocrText: capture.text,
        confidence: capture.confidence || 0,
        analysisStage: 'manual',
      })
      if (saveResp.ok) convId = saveResp.conversationId
    } catch { /* non-critical */ }

    // 7. 调 LLM（使用注入标签策略的 prompt；支持 VLM 时附带截图）
    const llmResult = await analyzeLLM(
      promptUser, settings.llm, customSystem,
      undefined,
      capture.imageBase64,
    )
    if (llmResult.ok && llmResult.result) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setResult(llmResult.result)
      // 回填 LLM 结果到数据库
      if (convId) {
        window.replymate.updateConversationResult(convId, llmResult.result).catch(() => {})
      }
    } else {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setError(llmResult.error || 'LLM 分析失败')
    }
  }

  /** 编辑后重新分析 */
  const handleReanalyze = async (editedText: string) => {
    const settings = useOverlayStore.getState().settings || await window.replymate.getSettings()
    const profile = useOverlayStore.getState().activeProfile
    // 编辑重分析期间同样保持窗口穿透
    window.replymate.setIgnoreMouse(true)
    useOverlayStore.getState().setState('analyzing')
    const textToSend = sanitizeText(editedText, settings.privacy?.sanitizeEnabled)

    // 获取标签策略 + 用户意图
    const activeTag = useOverlayStore.getState().getActiveTag()
    const userIntent = useOverlayStore.getState().userIntent
    const tagDirective = activeTag?.promptDirective || undefined
    const intentText = userIntent.trim() || undefined

    const { system: customSystem, user: promptUser } = buildPrompt(
      textToSend, undefined, undefined, undefined,
      tagDirective, intentText,
    )
    useOverlayStore.getState().setLLMInputPreview(promptUser)
    useOverlayStore.getState().clearUserIntent()

    // 保存编辑后的对话
    let convId: number | undefined
    try {
      const saveResp = await window.replymate.saveConversation({
        appName: profile?.name || '',
        appProcess: profile?.processName || '',
        contact: '',
        ocrText: editedText,
        confidence: 1,
        analysisStage: 'manual',
      })
      if (saveResp.ok) convId = saveResp.conversationId
    } catch { /* non-critical */ }

    const llmResult = await analyzeLLM(promptUser, settings.llm, customSystem)
    if (llmResult.ok && llmResult.result) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setResult(llmResult.result)
      if (convId) {
        window.replymate.updateConversationResult(convId, llmResult.result).catch(() => {})
      }
    } else {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setError(llmResult.error || 'LLM 分析失败')
    }
  }

  // ── 路由 ──
  if (route === '#/settings') {
    return <Settings />
  }
  if (route === '#/region') {
    return <RegionSelector />
  }

  /** 关闭面板并恢复穿透 */
  const handleClose = () => {
    // 如果正在监听，回到 watching 而非 idle
    if (isWatching) {
      useOverlayStore.getState().setState('watching')
      useOverlayStore.getState().setFastResult(null)
      store.setResult(null)
    } else {
      store.reset()
    }
    window.replymate.setIgnoreMouse(true)
  }

  /** 悬浮球点击行为：有缓存结果 → 重新展开；否则 → 手动分析 */
  const handleDotClick = () => {
    const { result, fastResult } = useOverlayStore.getState()
    // 优先展开上一次分析结果（无论是否处于监听模式）
    if (result) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setState(isWatching ? 'full_result' : 'result')
    } else if (fastResult?.shouldNotify) {
      window.replymate.setIgnoreMouse(false)
      useOverlayStore.getState().setState('fast_result')
    } else {
      handleAnalyze()
    }
  }

  // ── 默认：悬浮面板 ──
  const canWatch = !!(store.settings?.realtime?.enableRealtimeWatch && getProfileMessageRegion(store.activeProfile))
  const panelOpacity = store.settings?.overlay?.opacity ?? 0.95

  return (
    <div className="w-full h-full relative" style={{ pointerEvents: 'none' }}>
      {/* idle / watching 状态 */}
      {(store.state === 'idle' || store.state === 'watching') && (
        <FloatingDot
          onAnalyze={handleDotClick}
          overlayState={store.state}
          fastResult={store.fastResult}
          isWatching={isWatching}
          detectedApps={detectedApps}
          onToggleWatch={toggleWatch}
          canWatch={canWatch}
          tags={store.settings?.tags}
          activeTagId={store.activeTagId}
          onSelectTag={handleSelectTag}
          userIntent={store.userIntent}
          onUserIntentChange={(v) => useOverlayStore.getState().setUserIntent(v)}
          currentContactName={store.currentContactName}
          onContactNameChange={handleContactNameChange}
          customApps={store.settings?.customApps}
        />
      )}

      {store.state === 'analyzing' && (
        <div className="flex items-center justify-center h-full overflow-hidden" style={{ pointerEvents: 'none', opacity: panelOpacity }}>
          <div className="bg-eq-card rounded-2xl px-6 py-4 flex items-center gap-3 shadow-xl" style={{ pointerEvents: 'auto' }}>
            <div className="w-5 h-5 border-2 border-eq-primary border-t-transparent rounded-full animate-spin" />
            <span className="text-eq-text text-sm">正在分析对话…</span>
          </div>
        </div>
      )}

      {/* fast_result: 快响应预览 */}
      {store.state === 'fast_result' && (
        <div className="w-full h-full overflow-hidden" style={{ pointerEvents: 'auto', opacity: panelOpacity }}
          onClick={(e) => { if (e.target === e.currentTarget) handleClose() }}>
          <ResultCard
            result={store.result}
            capturedText={store.capturedText}
            llmInputPreview={store.llmInputPreview}
            showTransparent={!!store.settings?.privacy?.transparentMode}
            isEditing={false}
            editingText={store.editingText}
            onEditingTextChange={store.setEditingText}
            onReanalyze={handleReanalyze}
            onCopyReply={(text) => window.replymate.copyToClipboard(text)}
            onClose={handleClose}
            fastResult={store.fastResult}
            overlayState={store.state}
            activeTag={useOverlayStore.getState().getActiveTag()}
            userIntent={store.lastUsedIntent}
          />
        </div>
      )}

      {/* full_result / result / editing / new_message */}
      {(store.state === 'result' || store.state === 'full_result' || store.state === 'editing' || store.state === 'new_message') && (
        <div className="w-full h-full overflow-hidden" style={{ pointerEvents: 'auto', opacity: panelOpacity }}
          onClick={(e) => { if (e.target === e.currentTarget) handleClose() }}>
          <ResultCard
            result={store.result}
            capturedText={store.capturedText}
            llmInputPreview={store.llmInputPreview}
            showTransparent={!!store.settings?.privacy?.transparentMode}
            isEditing={store.state === 'editing'}
            editingText={store.editingText}
            onEditingTextChange={store.setEditingText}
            onReanalyze={handleReanalyze}
            onCopyReply={(text) => window.replymate.copyToClipboard(text)}
            onClose={handleClose}
            fastResult={store.fastResult}
            overlayState={store.state}
            activeTag={useOverlayStore.getState().getActiveTag()}
            userIntent={store.lastUsedIntent}
          />
        </div>
      )}

      {store.state === 'error' && (
        <div className="flex items-center justify-center h-full overflow-hidden" style={{ pointerEvents: 'auto', opacity: panelOpacity }}
          onClick={(e) => { if (e.target === e.currentTarget) handleClose() }}>
          <div className="bg-eq-card rounded-2xl px-6 py-5 shadow-xl max-w-sm">
            <div className="text-eq-danger text-sm font-medium mb-2">⚠ 出错了</div>
            <div className="text-eq-muted text-xs mb-4">{store.errorMessage}</div>
            <div className="flex gap-2">
              <button
                onClick={handleClose}
                className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 text-xs rounded-lg transition"
              >
                关闭
              </button>
              <button
                onClick={handleAnalyze}
                className="px-3 py-1.5 bg-eq-primary hover:bg-eq-secondary text-xs rounded-lg transition"
              >
                重试
              </button>
              <button
                onClick={() => window.replymate.openRegionSelector()}
                className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 text-xs rounded-lg transition"
              >
                重新标定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

