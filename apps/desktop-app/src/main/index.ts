/**
 * ReplyMate 主进程入口
 * 职责：应用生命周期、托盘、窗口管理、IPC 调度
 */
import './logger'  // 必须第一个导入 — 初始化日志系统
import { app, BrowserWindow, ipcMain, clipboard, Tray, Menu, nativeImage, screen, dialog, safeStorage } from 'electron'
import { join } from 'path'
import { autoUpdater } from 'electron-updater'
import log from 'electron-log'
import { registerHotkeys, unregisterHotkeys, reregisterHotkeys } from './hotkeys'
import { startSidecar, stopSidecar, callSidecar } from './sidecar'
import { store, getSettings, saveSettings } from './storage'

/* ── 单实例锁 —— 防止用户重复打开应用 ── */
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
}

/* ── 全局异常兜底 ── */
process.on('uncaughtException', (error) => {
  log.error('[uncaughtException]', error)
  // 非致命错误不退出，仅记录
})
process.on('unhandledRejection', (reason) => {
  log.error('[unhandledRejection]', reason)
})

/* ── 自动更新配置 ── */
autoUpdater.logger = log
autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = true

function setupAutoUpdater(): void {
  autoUpdater.on('update-available', (info) => {
    log.info('[updater] Update available:', info.version)
    dialog.showMessageBox({
      type: 'info',
      title: '发现新版本',
      message: `ReplyMate ${info.version} 已发布`,
      detail: '是否立即下载更新？更新将在下次启动时自动安装。',
      buttons: ['立即下载', '稍后'],
      defaultId: 0,
    }).then(({ response }) => {
      if (response === 0) {
        autoUpdater.downloadUpdate()
      }
    })
  })

  autoUpdater.on('update-downloaded', () => {
    log.info('[updater] Update downloaded, will install on quit')
    dialog.showMessageBox({
      type: 'info',
      title: '更新已就绪',
      message: '新版本已下载完成，将在下次启动时自动安装。',
      detail: '你也可以选择立即重启应用来完成更新。',
      buttons: ['稍后重启', '立即重启'],
      defaultId: 0,
    }).then(({ response }) => {
      if (response === 1) {
        autoUpdater.quitAndInstall()
      }
    })
  })

  autoUpdater.on('error', (err) => {
    log.warn('[updater] Update check failed:', err.message)
    // 静默失败，不打扰用户
  })

  // 启动后延迟检查更新（不阻塞启动流程）
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {})
  }, 10_000)
}

let overlayWindow: BrowserWindow | null = null
let settingsWindow: BrowserWindow | null = null
let regionWindow: BrowserWindow | null = null
let tray: Tray | null = null

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function normalizeProcessName(processName?: string): string {
  return (processName || '').trim().toLowerCase()
}

function getMessageRegion(profile: any): any {
  return profile?.messageRegion || profile?.region || null
}

function getContactRegion(profile: any): any {
  return profile?.contactRegion || profile?.messageRegion || profile?.region || null
}

function normalizeProfile(profile: any): any {
  if (!profile) return profile
  const messageRegion = getMessageRegion(profile)
  const contactRegion = getContactRegion(profile)
  return {
    ...profile,
    messageRegion,
    contactRegion,
    region: messageRegion || profile?.region,
  }
}

function upsertProfile(profile: any): void {
  const normalizedProfile = normalizeProfile(profile)
  const currentProfiles = (store.get('profiles') as any[]) || []
  const targetProcess = normalizeProcessName(normalizedProfile?.processName)
  const nextProfiles = [...currentProfiles]

  if (!targetProcess) {
    nextProfiles.push(normalizedProfile)
  } else {
    const existingIndex = nextProfiles.findIndex(item => normalizeProcessName(item?.processName) === targetProcess)
    if (existingIndex >= 0) {
      nextProfiles[existingIndex] = normalizedProfile
    } else {
      nextProfiles.push(normalizedProfile)
    }
  }

  store.set('profiles', nextProfiles)
}

function ensureProfilesSeeded(): void {
  const activeProfile = normalizeProfile(store.get('activeProfile') as any)
  if (!activeProfile) return

  store.set('activeProfile', activeProfile)

  const profiles = (store.get('profiles') as any[]) || []
  const targetProcess = normalizeProcessName(activeProfile?.processName)
  const exists = profiles.some(item => normalizeProcessName(item?.processName) === targetProcess)
  if (!exists) {
    upsertProfile(activeProfile)
  }
}

function switchActiveProfileForProcess(processName?: string): boolean {
  const targetProcess = normalizeProcessName(processName)
  if (!targetProcess) return false

  const activeProfile = normalizeProfile(store.get('activeProfile') as any)
  if (normalizeProcessName(activeProfile?.processName) === targetProcess) {
    return false
  }

  const profiles = (store.get('profiles') as any[]) || []
  const matched = normalizeProfile(profiles.find(item => normalizeProcessName(item?.processName) === targetProcess))
  if (!matched) return false

  store.set('activeProfile', matched)
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('profile-updated')
  }
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('profile-updated')
  }
  console.log(`[profile] auto-switched to ${matched.processName || targetProcess}`)
  return true
}

/* 悬浮窗默认尺寸（用户可在设置中自定义） */
const DEFAULT_OVERLAY_WIDTH = 420
const DEFAULT_OVERLAY_HEIGHT = 560

function getOverlaySize(): { width: number; height: number } {
  const settings = getSettings()
  const widthRaw = settings.overlay?.width
  const heightRaw = settings.overlay?.height
  const width = isFiniteNumber(widthRaw) ? Math.round(widthRaw) : DEFAULT_OVERLAY_WIDTH
  const height = isFiniteNumber(heightRaw) ? Math.round(heightRaw) : DEFAULT_OVERLAY_HEIGHT
  return {
    width: clamp(width, 240, 1200),
    height: clamp(height, 240, 1400),
  }
}

function getOverlaySafePosition(width: number, height: number, preferredX?: number, preferredY?: number): { x: number; y: number } {
  const displays = screen.getAllDisplays()
  const primaryWorkArea = screen.getPrimaryDisplay().workArea

  const initialX = isFiniteNumber(preferredX)
    ? preferredX
    : primaryWorkArea.x + primaryWorkArea.width - width - 16
  const initialY = isFiniteNumber(preferredY)
    ? preferredY
    : primaryWorkArea.y + primaryWorkArea.height - height - 16

  const candidate = { x: initialX, y: initialY, width, height }
  const hasIntersection = displays.some((display) => {
    const area = display.workArea
    return (
      candidate.x < area.x + area.width &&
      candidate.x + candidate.width > area.x &&
      candidate.y < area.y + area.height &&
      candidate.y + candidate.height > area.y
    )
  })

  const targetArea = hasIntersection
    ? screen.getDisplayMatching(candidate).workArea
    : primaryWorkArea

  const maxX = targetArea.x + Math.max(0, targetArea.width - width)
  const maxY = targetArea.y + Math.max(0, targetArea.height - height)
  return {
    x: clamp(initialX, targetArea.x, maxX),
    y: clamp(initialY, targetArea.y, maxY),
  }
}

/* ── 创建悬浮窗（透明 + 置顶 + 无框） ── */
function createOverlayWindow(): BrowserWindow {
  const { width: overlayW, height: overlayH } = getOverlaySize()
  const { x, y } = getOverlaySafePosition(overlayW, overlayH)

  const win = new BrowserWindow({
    width: overlayW,
    height: overlayH,
    x,
    y,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    thickFrame: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // 加载 renderer
  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // 默认开启鼠标穿透 + forward：透明区域可被点穿，
  // 有内容的区域（CSS pointer-events:auto）仍可接收事件
  win.setIgnoreMouseEvents(true, { forward: true })

  win.on('closed', () => {
    if (overlayWindow === win) {
      overlayWindow = null
    }
    log.warn('[overlay] window closed')
  })

  return win
}

function ensureOverlayWindow(): BrowserWindow {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    overlayWindow = createOverlayWindow()
  }
  return overlayWindow
}

function showOverlayWindow(): void {
  const win = ensureOverlayWindow()
  const { width, height } = getOverlaySize()
  const currentBounds = win.getBounds()
  const { x, y } = getOverlaySafePosition(width, height, currentBounds.x, currentBounds.y)
  win.setBounds({ x, y, width, height })
  win.setAlwaysOnTop(true, 'screen-saver')

  if (win.isMinimized()) {
    win.restore()
  }

  win.show()
}

/* ── 创建设置窗口 ── */
function createSettingsWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 780,
    height: 580,
    minWidth: 680,
    minHeight: 480,
    title: 'ReplyMate 设置',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL + '#/settings')
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/settings' })
  }
  return win
}

/* ── 创建区域标定窗口（全屏透明遮罩） ── */
function createRegionWindow(): BrowserWindow {
  const primaryDisplay = screen.getPrimaryDisplay()

  const win = new BrowserWindow({
    x: 0,
    y: 0,
    width: primaryDisplay.size.width,
    height: primaryDisplay.size.height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    focusable: true,
    hasShadow: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.setAlwaysOnTop(true, 'screen-saver')

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL + '#/region')
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'), { hash: '/region' })
  }
  return win
}

/* ── 创建系统托盘 ── */
function createTray(): void {
  // 使用资源目录中的图标
  const iconPath = join(app.getAppPath(), 'resources', 'tray-icon.png')
  let icon: Electron.NativeImage
  try {
    icon = nativeImage.createFromPath(iconPath)
    if (icon.isEmpty()) throw new Error('empty')
  } catch {
    // fallback: 生成 1x1 透明图标
    icon = nativeImage.createFromDataURL(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAQ0lEQVQ4T2NkYPj/n4GBgZGBCAwDDAwMjDABmABMAKaAkZERl0YGBgYGRpgCGBsmABNgxKWRgQFTLYwN04BLHQMA1tEQEd9UHPIAAAAASUVORK5CYII='
    )
  }
  tray = new Tray(icon)
  tray.setToolTip(`ReplyMate v${app.getVersion()}`)

  const contextMenu = Menu.buildFromTemplate([
    { label: '显示悬浮球', click: () => showOverlayWindow() },
    { label: '标定聊天区域', click: () => openRegionSelector() },
    { type: 'separator' },
    { label: '设置', accelerator: 'CmdOrCtrl+,', click: () => openSettings() },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked })
      },
    },
    { type: 'separator' },
    {
      label: '重启识别服务',
      click: async () => {
        try {
          stopSidecar()
          await startSidecar()
        } catch (err: any) {
          dialog.showErrorBox('服务重启失败', err.message || '未知错误')
        }
      },
    },
    {
      label: '关于 ReplyMate',
      click: () => {
        dialog.showMessageBox({
          type: 'info',
          title: '关于 ReplyMate',
          message: `ReplyMate`,
          detail: `版本 ${app.getVersion()}\n实时对话辅助助手\n\n© ${new Date().getFullYear()} ReplyMate`,
          buttons: ['确定'],
        })
      },
    },
    { type: 'separator' },
    { label: '退出 ReplyMate', click: () => app.quit() },
  ])
  tray.setContextMenu(contextMenu)
  // 单击显示悬浮球
  tray.on('click', () => showOverlayWindow())
  // 双击打开设置（Windows 标准行为）
  tray.on('double-click', () => openSettings())
}

/* ── 打开设置窗口 ── */
function openSettings(): void {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus()
    return
  }
  settingsWindow = createSettingsWindow()
  settingsWindow.on('closed', () => { settingsWindow = null })
}

/* ── 打开区域标定 ── */
function openRegionSelector(): void {
  if (regionWindow && !regionWindow.isDestroyed()) {
    regionWindow.focus()
    return
  }
  regionWindow = createRegionWindow()
  regionWindow.on('closed', () => {
    regionWindow = null
    // 标定完成后通知 overlay 刷新 profile
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('profile-updated')
    }
  })
}

/* ── IPC 处理 ── */
function setupIPC(): void {
  // 触发分析
  ipcMain.handle('capture-and-analyze', async () => {
    try {
      const settings = getSettings()
      const profile = normalizeProfile(store.get('activeProfile') as any)
      const messageRegion = getMessageRegion(profile)

      if (!messageRegion) {
        return { ok: false, error: 'NO_REGION', message: '请先标定聊天区域' }
      }

      // 1. 调 sidecar 截图+OCR
      const captureResult = await callSidecar('/capture/ocr', {
        mode: 'capture_ocr',
        target: {
          window: profile.windowBinding || profile.window || {},
          region: messageRegion
        },
        options: { maxLinesHint: 40, languageHint: 'ch' }
      })

      if (!captureResult.ok) {
        return { ok: false, error: 'CAPTURE_FAILED', message: '采集失败，请重试或重新标定区域' }
      }

      return { ok: true, capture: captureResult.capture }
    } catch (err: any) {
      return { ok: false, error: 'CAPTURE_ERROR', message: err.message }
    }
  })

  // 复制文本到剪贴板
  ipcMain.handle('copy-to-clipboard', (_event, text: string) => {
    clipboard.writeText(text)
    return true
  })

  // 获取设置
  ipcMain.handle('get-settings', () => getSettings())

  // 保存设置
  ipcMain.handle('save-settings', (_event, settings: any) => {
    saveSettings(settings)
    // 通知 overlay 窗口刷新设置
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('settings-updated')
      // 如果面板尺寸有变，实时调整窗口大小
      const s = getSettings()
      const ow = s.overlay?.width ?? DEFAULT_OVERLAY_WIDTH
      const oh = s.overlay?.height ?? DEFAULT_OVERLAY_HEIGHT
      const [cx, cy] = overlayWindow.getPosition()
      overlayWindow.setBounds({ x: cx, y: cy, width: ow, height: oh })
    }
    // 重新注册快捷键（可能已变更）
    reregisterHotkeys()
    return true
  })

  // 获取当前 profile
  ipcMain.handle('get-active-profile', () => {
    return normalizeProfile(store.get('activeProfile') || null)
  })

  // 保存 profile（区域标定结果）
  ipcMain.handle('save-profile', (_event, profile: any) => {
    const normalizedProfile = normalizeProfile(profile)
    store.set('activeProfile', normalizedProfile)
    upsertProfile(normalizedProfile)
    return true
  })

  // 打开设置窗口
  ipcMain.handle('open-settings', () => {
    openSettings()
    return true
  })

  // 打开区域标定
  ipcMain.handle('open-region-selector', () => {
    openRegionSelector()
    return true
  })

  // 关闭区域标定窗口
  ipcMain.handle('close-region-window', () => {
    if (regionWindow && !regionWindow.isDestroyed()) {
      regionWindow.close()
    }
    return true
  })

  // sidecar 健康检查
  ipcMain.handle('sidecar-health', async () => {
    try {
      const resp = await callSidecar('/health', null, 'GET')
      return { ok: true, data: resp }
    } catch {
      return { ok: false }
    }
  })

  // 设置鼠标穿透
  ipcMain.handle('set-ignore-mouse', (_event, ignore: boolean) => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      if (ignore) {
        // 穿透模式：forward 使 renderer 仍能收到 mousemove 来检测圆点 hover
        overlayWindow.setIgnoreMouseEvents(true, { forward: true })
      } else {
        // 交互模式：完全接收鼠标事件
        overlayWindow.setIgnoreMouseEvents(false)
      }
    }
    return true
  })

  // 调整悬浮窗大小
  ipcMain.handle('resize-overlay', (_event, width: number, height: number) => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      const [x, y] = overlayWindow.getPosition()
      overlayWindow.setBounds({ x, y, width, height })
    }
    return true
  })

  // 移动悬浮窗（增量）— 用设置中的尺寸，避免 getBounds 返回含不可见边框的值
  ipcMain.handle('move-overlay', (_event, dx: number, dy: number) => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      const s = getSettings()
      const ow = s.overlay?.width ?? DEFAULT_OVERLAY_WIDTH
      const oh = s.overlay?.height ?? DEFAULT_OVERLAY_HEIGHT
      const [x, y] = overlayWindow.getPosition()
      overlayWindow.setBounds({ x: x + dx, y: y + dy, width: ow, height: oh })
    }
    return true
  })

  // 移动悬浮窗（绝对坐标）
  ipcMain.handle('move-overlay-to', (_event, x: number, y: number) => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      const s = getSettings()
      const ow = s.overlay?.width ?? DEFAULT_OVERLAY_WIDTH
      const oh = s.overlay?.height ?? DEFAULT_OVERLAY_HEIGHT
      overlayWindow.setBounds({ x, y, width: ow, height: oh })
    }
    return true
  })

  // ── 聊天软件检测 ──
  ipcMain.handle('detect-chat-apps', async () => {
    try {
      // 读取用户自定义应用列表，拼接为 extra 查询参数传给 Sidecar
      const settings = getSettings()
      const customApps = (settings as any).customApps || []
      const extraProcs = customApps
        .filter((a: any) => a.enabled && a.processName)
        .map((a: any) => a.processName.trim().toLowerCase())
        .join(',')
      const qs = extraProcs ? `?extra=${encodeURIComponent(extraProcs)}` : ''
      const [chatAppsResult, foregroundResult] = await Promise.all([
        callSidecar(`/window/chat-apps${qs}`, null, 'GET'),
        callSidecar('/window/foreground', null, 'GET'),
      ])

      if (!chatAppsResult?.ok) {
        return chatAppsResult
      }

      const windows = Array.isArray(chatAppsResult.windows) ? chatAppsResult.windows : []
      const foregroundHwnd = Number(foregroundResult?.window?.hwnd || 0)
      const activeWindows = foregroundHwnd > 0
        ? windows.filter((w: any) => Number(w?.hwnd || 0) === foregroundHwnd)
        : []

      const result = {
        ...chatAppsResult,
        windows: activeWindows,
        hasAnyChatWindow: windows.length > 0,
      }

      if (activeWindows.length > 0) {
        switchActiveProfileForProcess(activeWindows[0].processName)
      }
      return result
    } catch (err: any) {
      return { ok: false, windows: [], message: err.message }
    }
  })

  // ── 对话存储 ──
  ipcMain.handle('save-conversation', async (_event, data: any) => {
    try {
      return await callSidecar('/conversations/save', data)
    } catch (err: any) {
      return { ok: false, message: err.message }
    }
  })

  ipcMain.handle('update-conversation-result', async (_event, convId: number, llmResult: any) => {
    try {
      return await callSidecar(`/conversations/${convId}/result`, { llmResult }, 'PUT')
    } catch (err: any) {
      return { ok: false, message: err.message }
    }
  })

  ipcMain.handle('list-sessions', async () => {
    try {
      return await callSidecar('/conversations/sessions', null, 'GET')
    } catch (err: any) {
      return { ok: false, sessions: [], message: err.message }
    }
  })

  ipcMain.handle('get-session-conversations', async (_event, sessionId: string) => {
    try {
      return await callSidecar(`/conversations/session/${sessionId}`, null, 'GET')
    } catch (err: any) {
      return { ok: false, conversations: [], message: err.message }
    }
  })

  ipcMain.handle('get-latest-result', async (_event, sessionId: string) => {
    try {
      return await callSidecar(`/conversations/latest/${sessionId}`, null, 'GET')
    } catch (err: any) {
      return { ok: false, conversation: null, message: err.message }
    }
  })

  /* ── Phase 1 新增：实时监听 IPC ── */

  // 启动监听
  ipcMain.handle('start-watch', async (_event, region: any) => {
    try {
      const profile = normalizeProfile(store.get('activeProfile') as any)
      return await callSidecar('/watch/start', {
        region: region || getMessageRegion(profile),
        window: profile?.windowBinding || profile?.window || {}
      })
    } catch (err: any) {
      return { ok: false, state: 'stopped', message: err.message }
    }
  })

  // 停止监听
  ipcMain.handle('stop-watch', async () => {
    try {
      return await callSidecar('/watch/stop', {})
    } catch (err: any) {
      return { ok: false, state: 'stopped', message: err.message }
    }
  })

  // 暂停监听
  ipcMain.handle('pause-watch', async () => {
    try {
      return await callSidecar('/watch/pause', {})
    } catch (err: any) {
      return { ok: false, state: 'stopped', message: err.message }
    }
  })

  // 恢复监听
  ipcMain.handle('resume-watch', async () => {
    try {
      return await callSidecar('/watch/resume', {})
    } catch (err: any) {
      return { ok: false, state: 'stopped', message: err.message }
    }
  })

  // 监听状态
  ipcMain.handle('get-watch-status', async () => {
    try {
      return await callSidecar('/watch/status', null, 'GET')
    } catch (err: any) {
      return { ok: false, state: 'stopped', intervalMs: 0, stats: {}, message: err.message }
    }
  })

  // 拉取事件（Phase 1 轮询）
  ipcMain.handle('get-watch-events', async () => {
    try {
      return await callSidecar('/watch/events', null, 'GET')
    } catch (err: any) {
      return { ok: false, events: [], message: err.message }
    }
  })

  // 增量 OCR
  ipcMain.handle('incremental-ocr', async (_event, params: any) => {
    try {
      const profile = normalizeProfile(store.get('activeProfile') as any)
      const messageRegion = getMessageRegion(profile)
      if (!messageRegion) {
        return { ok: false, changed: false, error: 'NO_REGION', message: '请先标定聊天区域' }
      }
      return await callSidecar('/capture/incremental-ocr', {
        region: messageRegion,
        window: profile.windowBinding || profile.window || {},
        ...params,
      })
    } catch (err: any) {
      return { ok: false, changed: false, error: 'INCREMENTAL_OCR_ERROR', message: err.message }
    }
  })

  // ── 应用信息 ──
  ipcMain.handle('get-app-version', () => app.getVersion())

  // ── API Key 加密存储 ──
  ipcMain.handle('encrypt-string', (_event, plainText: string) => {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(plainText)
        return { ok: true, data: encrypted.toString('base64') }
      }
      return { ok: false, message: 'Encryption not available' }
    } catch (err: any) {
      return { ok: false, message: err.message }
    }
  })

  ipcMain.handle('decrypt-string', (_event, encryptedBase64: string) => {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        const buffer = Buffer.from(encryptedBase64, 'base64')
        const decrypted = safeStorage.decryptString(buffer)
        return { ok: true, data: decrypted }
      }
      return { ok: false, message: 'Decryption not available' }
    } catch (err: any) {
      return { ok: false, message: err.message }
    }
  })

  // ── 检查更新（手动触发） ──
  ipcMain.handle('check-for-updates', async () => {
    if (!app.isPackaged) {
      return { ok: false, message: '开发模式不支持自动更新' }
    }
    try {
      const result = await autoUpdater.checkForUpdates()
      return { ok: true, updateInfo: result?.updateInfo }
    } catch (err: any) {
      return { ok: false, message: err.message }
    }
  })

  // ── 获取日志路径 ──
  ipcMain.handle('get-log-path', () => {
    return join(app.getPath('userData'), 'logs')
  })
}

/* ── App 生命周期 ── */
app.whenReady().then(async () => {
  log.info(`[app] ReplyMate v${app.getVersion()} starting...`)
  log.info(`[app] packaged: ${app.isPackaged}, platform: ${process.platform}`)
  log.info(`[app] userData: ${app.getPath('userData')}`)

  ensureProfilesSeeded()
  setupIPC()
  createTray()
  overlayWindow = ensureOverlayWindow()

  // 注册全局热键
  registerHotkeys(overlayWindow)

  // 启动 sidecar（异步，不阻塞 UI 就绪）
  startSidecar().catch(err => log.error('[sidecar] startup error:', err))

  // 自动更新（仅生产模式）
  if (app.isPackaged) {
    setupAutoUpdater()
  }

  // 首次使用引导：若 API Key 为空则自动打开设置
  const settings = getSettings()
  if (!settings.llm.apiKey) {
    log.info('[app] No API key configured, opening settings for onboarding')
    // 延迟打开，等 overlay 窗口就绪后
    setTimeout(() => openSettings(), 1500)
  }
})

// 单实例锁：第二个实例尝试启动时，聚焦已有窗口
app.on('second-instance', () => {
  showOverlayWindow()
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.focus()
  }
})

app.on('will-quit', () => {
  unregisterHotkeys()
  stopSidecar()
  log.info('[app] ReplyMate quitting')
})

app.on('window-all-closed', () => {
  // 不退出，保持托盘常驻
})
