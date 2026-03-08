/**
 * RegionSelector — 两步式全屏标定
 * 1) 联系人名称区域
 * 2) 聊天消息区域
 * 优先保存为相对聊天窗口客户区坐标（relative_to_client），避免窗口移动后失效
 */
import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { AppProfile, DetectedChatWindow, RegionCoords } from '../types'

const DARK_CROSSHAIR_CURSOR = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32'%3E%3Cg fill='none' stroke='%23111111' stroke-width='2.2' stroke-linecap='round'%3E%3Cpath d='M16 3v8M16 21v8M3 16h8M21 16h8'/%3E%3C/g%3E%3Ccircle cx='16' cy='16' r='2.8' fill='%231f2937' stroke='%23ffffff' stroke-width='1.4'/%3E%3C/svg%3E") 16 16, crosshair`

interface Rect {
  startX: number
  startY: number
  endX: number
  endY: number
}

interface NormalizedRect {
  left: number
  top: number
  width: number
  height: number
}

type AdjustMode = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

function normalizeRect(rect: Rect): NormalizedRect {
  return {
    left: Math.round(Math.min(rect.startX, rect.endX)),
    top: Math.round(Math.min(rect.startY, rect.endY)),
    width: Math.round(Math.abs(rect.endX - rect.startX)),
    height: Math.round(Math.abs(rect.endY - rect.startY)),
  }
}

function getOverlapArea(a: NormalizedRect, b: NormalizedRect): number {
  const left = Math.max(a.left, b.left)
  const top = Math.max(a.top, b.top)
  const right = Math.min(a.left + a.width, b.left + b.width)
  const bottom = Math.min(a.top + a.height, b.top + b.height)
  return Math.max(0, right - left) * Math.max(0, bottom - top)
}

function findBestMatchedWindow(rect: NormalizedRect, apps: DetectedChatWindow[]): DetectedChatWindow | null {
  const selectionArea = rect.width * rect.height
  let best: { app: DetectedChatWindow; overlap: number } | null = null

  for (const app of apps) {
    const clientRect: NormalizedRect = {
      left: app.clientLeft,
      top: app.clientTop,
      width: app.clientWidth,
      height: app.clientHeight,
    }
    const overlap = getOverlapArea(rect, clientRect)
    if (!best || overlap > best.overlap) {
      best = { app, overlap }
    }
  }

  if (!best) return null
  if (best.overlap / selectionArea < 0.65) return null
  return best.app
}

function guessProfileName(app: DetectedChatWindow | null): string {
  if (!app?.processName) return '默认'
  return app.processName.replace(/\.exe$/i, '')
}

function toRegionCoords(rect: NormalizedRect, matchedApp: DetectedChatWindow | null): RegionCoords {
  if (matchedApp) {
    return {
      type: 'relative_to_client',
      x: rect.left - matchedApp.clientLeft,
      y: rect.top - matchedApp.clientTop,
      w: rect.width,
      h: rect.height,
      refW: matchedApp.clientWidth,
      refH: matchedApp.clientHeight,
    }
  }

  return {
    type: 'screen_absolute',
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  }
}

function clampRect(rect: NormalizedRect, screenW: number, screenH: number): NormalizedRect {
  const width = Math.max(20, Math.min(rect.width, screenW))
  const height = Math.max(20, Math.min(rect.height, screenH))
  const left = Math.min(Math.max(0, rect.left), Math.max(0, screenW - width))
  const top = Math.min(Math.max(0, rect.top), Math.max(0, screenH - height))
  return { left, top, width, height }
}

function applyAdjust(
  baseRect: NormalizedRect,
  mode: AdjustMode,
  dx: number,
  dy: number,
  screenW: number,
  screenH: number,
): NormalizedRect {
  const minSize = 20
  let { left, top, width, height } = baseRect

  if (mode === 'move') {
    return clampRect({ left: left + dx, top: top + dy, width, height }, screenW, screenH)
  }

  if (mode.includes('e')) {
    width = Math.max(minSize, baseRect.width + dx)
  }
  if (mode.includes('s')) {
    height = Math.max(minSize, baseRect.height + dy)
  }
  if (mode.includes('w')) {
    const nextLeft = baseRect.left + dx
    const nextWidth = baseRect.width - dx
    if (nextWidth <= minSize) {
      left = baseRect.left + baseRect.width - minSize
      width = minSize
    } else {
      left = nextLeft
      width = nextWidth
    }
  }
  if (mode.includes('n')) {
    const nextTop = baseRect.top + dy
    const nextHeight = baseRect.height - dy
    if (nextHeight <= minSize) {
      top = baseRect.top + baseRect.height - minSize
      height = minSize
    } else {
      top = nextTop
      height = nextHeight
    }
  }

  return clampRect({ left, top, width, height }, screenW, screenH)
}

export default function RegionSelector() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rectRef = useRef<Rect | null>(null)
  const rafRef = useRef<number | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [rect, setRect] = useState<Rect | null>(null)
  const [step, setStep] = useState<'contact' | 'message'>('contact')
  const [contactRect, setContactRect] = useState<NormalizedRect | null>(null)
  const [messageRect, setMessageRect] = useState<NormalizedRect | null>(null)
  const [dragAdjust, setDragAdjust] = useState<{
    mode: AdjustMode
    startX: number
    startY: number
    startRect: NormalizedRect
  } | null>(null)

  const screenW = window.screen.width
  const screenH = window.screen.height
  const activeSelection = rect ? normalizeRect(rect) : null

  // ── 绘制遮罩 + 框选 ──
  const draw = useCallback((currentRect: Rect | null, currentStep: 'contact' | 'message', contact: NormalizedRect | null, message: NormalizedRect | null) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    canvas.width = screenW
    canvas.height = screenH

    // 半透明遮罩
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)'
    ctx.fillRect(0, 0, screenW, screenH)

    const paintConfirmedRect = (confirmed: NormalizedRect, color: string) => {
      ctx.save()
      ctx.clearRect(confirmed.left, confirmed.top, confirmed.width, confirmed.height)
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      ctx.setLineDash([])
      ctx.strokeRect(confirmed.left, confirmed.top, confirmed.width, confirmed.height)
      ctx.restore()
    }

    if (contact) {
      paintConfirmedRect(contact, '#22c55e')
    }

    if (message) {
      paintConfirmedRect(message, '#6366f1')
    }

    if (currentRect) {
      const x = Math.min(currentRect.startX, currentRect.endX)
      const y = Math.min(currentRect.startY, currentRect.endY)
      const w = Math.abs(currentRect.endX - currentRect.startX)
      const h = Math.abs(currentRect.endY - currentRect.startY)

      // 清除选区（露出下方内容）
      ctx.clearRect(x, y, w, h)

      // 选区边框
      ctx.strokeStyle = currentStep === 'contact' ? '#22c55e' : '#6366f1'
      ctx.lineWidth = 2
      ctx.setLineDash([6, 3])
      ctx.strokeRect(x, y, w, h)

      // 尺寸提示
      ctx.fillStyle = currentStep === 'contact' ? '#22c55e' : '#6366f1'
      ctx.font = '13px sans-serif'
      ctx.fillText(`${Math.round(w)} × ${Math.round(h)}`, x + 4, y - 6)
    }

  }, [screenW, screenH])

  const requestDraw = useCallback((nextRect: Rect | null) => {
    rectRef.current = nextRect
    if (rafRef.current !== null) return
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null
      draw(rectRef.current, step, contactRect, messageRect)
    })
  }, [contactRect, draw, messageRect, step])

  useEffect(() => {
    rectRef.current = rect
    draw(rect, step, contactRect, messageRect)
  }, [draw, rect, step, contactRect, messageRect])

  useEffect(() => () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  useEffect(() => {
    if (!dragAdjust) return

    const onMove = (event: MouseEvent) => {
      const dx = event.clientX - dragAdjust.startX
      const dy = event.clientY - dragAdjust.startY
      const nextRect = applyAdjust(dragAdjust.startRect, dragAdjust.mode, dx, dy, screenW, screenH)
      const nextRectState = {
        startX: nextRect.left,
        startY: nextRect.top,
        endX: nextRect.left + nextRect.width,
        endY: nextRect.top + nextRect.height,
      }
      rectRef.current = nextRectState
      setRect(nextRectState)
    }

    const onUp = () => setDragAdjust(null)

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [dragAdjust, screenW, screenH])

  const handleMouseDown = (e: React.MouseEvent) => {
    if (dragAdjust) return
    setDrawing(true)
    const nextRect = { startX: e.clientX, startY: e.clientY, endX: e.clientX, endY: e.clientY }
    rectRef.current = nextRect
    setRect(nextRect)
    requestDraw(nextRect)
  }

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!drawing || !rectRef.current) return
    const newRect = { ...rectRef.current, endX: e.clientX, endY: e.clientY }
    rectRef.current = newRect
    requestDraw(newRect)
  }

  const handleMouseUp = () => {
    if (drawing && rectRef.current) {
      setRect(rectRef.current)
    }
    setDrawing(false)
  }

  const beginAdjust = (mode: AdjustMode, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!activeSelection) return
    setDrawing(false)
    setDragAdjust({
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startRect: activeSelection,
    })
  }

  const normalizeCurrentSelection = () => {
    if (!activeSelection) return
    const { left, top, width, height } = activeSelection
    if (width < 20 || height < 20) {
      alert('选区过小，请重新框选')
      return
    }

    return { left, top, width, height }
  }

  const handleNext = async () => {
    const normalized = normalizeCurrentSelection()
    if (!normalized) return

    if (step === 'contact') {
      setContactRect(normalized)
      setRect(null)
      setStep('message')
      return
    }

    setMessageRect(normalized)

    const bindingRect = normalized

    let matchedApp: DetectedChatWindow | null = null
    try {
      const resp = await window.replymate.detectChatApps()
      if (resp.ok && Array.isArray(resp.windows)) {
        matchedApp = findBestMatchedWindow(bindingRect, resp.windows)
      }
    } catch {
      matchedApp = null
    }

    const nextContactRect = contactRect
    const nextMessageRect = normalized
    if (!nextContactRect) {
      alert('请先完成联系人名称区域标定')
      setStep('contact')
      return
    }

    const profile: AppProfile = {
      id: Date.now().toString(),
      name: guessProfileName(matchedApp),
      processName: matchedApp?.processName || '',
      region: toRegionCoords(nextMessageRect, matchedApp),
      contactRegion: toRegionCoords(nextContactRect, matchedApp),
      messageRegion: toRegionCoords(nextMessageRect, matchedApp),
      windowBinding: matchedApp
        ? {
            hwnd: matchedApp.hwnd,
            processName: matchedApp.processName,
            className: matchedApp.className,
            title: matchedApp.title,
          }
        : undefined,
      createdAt: new Date().toISOString()
    }

    await window.replymate.saveProfile(profile)

    // 保存后直接关闭
    window.replymate.closeRegionWindow()
  }

  const handleResetCurrent = () => {
    rectRef.current = null
    setRect(null)
    if (step === 'contact') {
      setContactRect(null)
    } else {
      setMessageRect(null)
    }
  }

  const handleBack = () => {
    if (step === 'message') {
      setStep('contact')
      rectRef.current = null
      setRect(null)
      setMessageRect(null)
    }
  }

  const handleCancel = () => {
    window.replymate.closeRegionWindow()
  }

  // Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="fixed inset-0" style={{ cursor: DARK_CROSSHAIR_CURSOR }}>
      <canvas
        ref={canvasRef}
        className="absolute inset-0"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
      />

      {activeSelection && (
        <div
          className="absolute border-2 shadow-[0_0_0_9999px_rgba(0,0,0,0.02)]"
          style={{
            left: activeSelection.left,
            top: activeSelection.top,
            width: activeSelection.width,
            height: activeSelection.height,
            borderColor: step === 'contact' ? '#22c55e' : '#6366f1',
            cursor: dragAdjust?.mode === 'move' ? 'grabbing' : 'move',
          }}
          onMouseDown={(e) => beginAdjust('move', e)}
        >
          {([
            ['nw', 'nwse-resize', -4, -4],
            ['ne', 'nesw-resize', activeSelection.width - 4, -4],
            ['sw', 'nesw-resize', -4, activeSelection.height - 4],
            ['se', 'nwse-resize', activeSelection.width - 4, activeSelection.height - 4],
            ['n', 'ns-resize', activeSelection.width / 2 - 4, -4],
            ['s', 'ns-resize', activeSelection.width / 2 - 4, activeSelection.height - 4],
            ['w', 'ew-resize', -4, activeSelection.height / 2 - 4],
            ['e', 'ew-resize', activeSelection.width - 4, activeSelection.height / 2 - 4],
          ] as Array<[AdjustMode, string, number, number]>).map(([mode, cursor, left, top]) => (
            <div
              key={mode}
              className="absolute w-2.5 h-2.5 bg-white border border-gray-900 rounded-sm"
              style={{ left, top, cursor }}
              onMouseDown={(e) => beginAdjust(mode, e)}
            />
          ))}
        </div>
      )}

      {/* 顶部提示 */}
      <div className="absolute top-6 left-1/2 -translate-x-1/2 z-10
        bg-eq-card/95 backdrop-blur px-6 py-3 rounded-xl shadow-xl text-center">
        <div className="text-eq-text text-sm font-medium mb-1">
          {step === 'contact' ? '① 框选联系人名称区域' : '② 框选聊天消息区域'}
        </div>
        <div className="text-eq-muted text-xs">
          {step === 'contact'
            ? '请只框住当前聊天窗口顶部的联系人名称区域，后续会用它做联系人识别。'
            : '请框住主要聊天消息区域，系统会自动绑定当前聊天窗口并保存相对坐标。'}
        </div>
        <div className="text-[11px] text-eq-muted mt-2 flex items-center justify-center gap-3">
          <span className={step === 'contact' ? 'text-green-400' : contactRect ? 'text-green-400' : ''}>联系人区域</span>
          <span>→</span>
          <span className={step === 'message' ? 'text-eq-primary' : messageRect ? 'text-eq-primary' : ''}>消息区域</span>
        </div>
      </div>

      {/* 底部操作栏 */}
      {activeSelection && !drawing && (
        <div className="absolute bottom-8 left-1/2 -translate-x-1/2 z-10 flex gap-3">
          {step === 'message' && (
            <button
              onClick={handleBack}
              className="px-5 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm shadow-lg transition"
            >
              上一步
            </button>
          )}
          <button
            onClick={handleResetCurrent}
            className="px-5 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm shadow-lg transition"
          >
            重选本步
          </button>
          <button
            onClick={handleNext}
            className="px-5 py-2 bg-eq-primary hover:bg-eq-secondary rounded-lg text-sm shadow-lg transition"
          >
            {step === 'contact' ? '下一步：标定消息区域' : '完成标定'}
          </button>
          <button
            onClick={handleCancel}
            className="px-5 py-2 bg-gray-800 hover:bg-gray-700 rounded-lg text-sm shadow-lg transition"
          >
            取消
          </button>
        </div>
      )}

      {!rect && !drawing && step === 'message' && contactRect && (
        <div className="absolute bottom-8 left-1/2 -translate-x-1/2 z-10 flex gap-3">
          <button
            onClick={handleBack}
            className="px-5 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm shadow-lg transition"
          >
            返回上一步
          </button>
          <button
            onClick={handleCancel}
            className="px-5 py-2 bg-gray-800 hover:bg-gray-700 rounded-lg text-sm shadow-lg transition"
          >
            取消
          </button>
        </div>
      )}
    </div>
  )
}

