/**
 * 全局快捷键注册 — 从用户设置中读取绑定
 */
import { globalShortcut, BrowserWindow } from 'electron'
import { getSettings } from './storage'

let overlayWin: BrowserWindow | null = null

export function registerHotkeys(win: BrowserWindow): void {
  overlayWin = win
  const { hotkeys } = getSettings()

  // 分析快捷键（默认 Alt+S）
  tryRegister(hotkeys.analyze || 'Alt+S', () => {
    if (!overlayWin || overlayWin.isDestroyed()) return
    overlayWin.show()
    overlayWin.webContents.send('hotkey-trigger', 'analyze')
  })

  // Esc — 关闭面板（固定，不可配置）
  tryRegister('Escape', () => {
    if (!overlayWin || overlayWin.isDestroyed()) return
    overlayWin.webContents.send('hotkey-trigger', 'close')
  })
}

/** 重新注册快捷键（设置变更后调用） */
export function reregisterHotkeys(): void {
  if (!overlayWin || overlayWin.isDestroyed()) return
  globalShortcut.unregisterAll()
  registerHotkeys(overlayWin)
}

export function unregisterHotkeys(): void {
  globalShortcut.unregisterAll()
}

/** 安全注册：捕获无效快捷键字符串的异常 */
function tryRegister(accelerator: string, callback: () => void): void {
  try {
    if (accelerator && !globalShortcut.isRegistered(accelerator)) {
      globalShortcut.register(accelerator, callback)
    }
  } catch (e) {
    console.warn(`[hotkeys] Failed to register "${accelerator}":`, e)
  }
}
