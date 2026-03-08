/**
 * FloatingDot — 悬浮圆点（静默状态）
 * 可拖拽移动窗口；点击触发分析；右键呼出设置
 *
 * Phase 1 扩展：
 * - watching 状态：脉冲呼吸动画
 * - new_message：短震提示
 * - fast_result：根据 riskLevel 显示外圈颜色
 * - 角标 badge 显示
 * - 集成聊天应用检测显示 + 监听启停
 */
import React, { useCallback, useRef, useState, useMemo, useEffect } from 'react'
import type { OverlayState, FastAnalysisResult, DetectedChatWindow, ContactTag, CustomAppConfig } from '../types'
import dotIcon from '../assets/dot-icon.png'

interface Props {
  onAnalyze: () => void
  overlayState?: OverlayState
  fastResult?: FastAnalysisResult | null
  isWatching?: boolean
  detectedApps?: DetectedChatWindow[]
  onToggleWatch?: () => void
  canWatch?: boolean
  // 标签策略
  tags?: ContactTag[]
  activeTagId?: string | null
  onSelectTag?: (id: string | null) => void
  userIntent?: string
  onUserIntentChange?: (v: string) => void
  // 当前联系人名（用于展示绑定信息）
  currentContactName?: string
  onContactNameChange?: (name: string) => void
  // 自定义应用（用于显示友好名）
  customApps?: CustomAppConfig[]
}

const DRAG_THRESHOLD = 4 // 超过此像素判定为拖拽

/* 风险等级 → 颜色映射 */
const RISK_RING_COLORS: Record<string, string> = {
  red:    'ring-red-500 shadow-red-500/40',
  yellow: 'ring-yellow-400 shadow-yellow-400/30',
  green:  'ring-eq-success shadow-eq-success/20',
}

/* 内置进程名 → 友好显示名（仅常用 IM） */
const APP_DISPLAY_NAMES: Record<string, string> = {
  'wechat.exe':    '微信',
  'weixin.exe':    '微信',
  'qq.exe':        'QQ',
  'tim.exe':       'TIM',
  'dingtalk.exe':  '钉钉',
  'aliim.exe':     '钉钉',
  'wework.exe':    '企业微信',
  'wxwork.exe':    '企业微信',
  'feishu.exe':    '飞书',
  'lark.exe':      '飞书',
}

/** 从 processName 提取友好名（兼容自定义应用的 displayName） */
function getAppLabel(chatApp: DetectedChatWindow, customApps?: import('../types').CustomAppConfig[]): string {
  const procLower = chatApp.processName.toLowerCase()
  // 内置映射
  if (APP_DISPLAY_NAMES[procLower]) return APP_DISPLAY_NAMES[procLower]
  // 自定义应用映射
  if (customApps) {
    const custom = customApps.find(a => a.enabled && a.processName.toLowerCase() === procLower)
    if (custom?.displayName) return custom.displayName
  }
  // 回退：去掉 .exe
  return chatApp.processName.replace(/\.exe$/i, '')
}

export default function FloatingDot({
  onAnalyze, overlayState, fastResult, isWatching,
  detectedApps, onToggleWatch, canWatch,
  tags, activeTagId, onSelectTag, userIntent, onUserIntentChange,
  currentContactName, onContactNameChange, customApps,
}: Props) {
  const [hovered, setHovered] = useState(false)
  const [showTagPanel, setShowTagPanel] = useState(false)
  const draggingRef = useRef(false)
  const tagPanelRef = useRef<HTMLDivElement>(null)

  // 点击面板外部自动关闭标签选择
  useEffect(() => {
    if (!showTagPanel) return
    const handleOutsideClick = (e: MouseEvent) => {
      if (tagPanelRef.current && !tagPanelRef.current.contains(e.target as Node)) {
        setShowTagPanel(false)
      }
    }
    // 延迟注册，避免打开面板的右键事件立即触发关闭
    const timer = setTimeout(() => document.addEventListener('mousedown', handleOutsideClick), 50)
    return () => { clearTimeout(timer); document.removeEventListener('mousedown', handleOutsideClick) }
  }, [showTagPanel])
  const didDragRef = useRef(false)
  const startPosRef = useRef({ x: 0, y: 0 })

  /** 当前检测到的首个聊天应用的友好名 */
  const activeAppLabel = useMemo(() => {
    if (!detectedApps || detectedApps.length === 0) return null
    return getAppLabel(detectedApps[0], customApps)
  }, [detectedApps, customApps])

  /** 当前激活的标签 */
  const activeTag = useMemo(() => {
    if (!activeTagId || !tags) return null
    return tags.find(t => t.id === activeTagId) || null
  }, [activeTagId, tags])

  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return // 仅左键
    draggingRef.current = true
    didDragRef.current = false
    startPosRef.current = { x: e.screenX, y: e.screenY }

    const handleMouseMove = (ev: MouseEvent) => {
      if (!draggingRef.current) return
      const dx = ev.screenX - startPosRef.current.x
      const dy = ev.screenY - startPosRef.current.y

      if (Math.abs(dx) > DRAG_THRESHOLD || Math.abs(dy) > DRAG_THRESHOLD) {
        didDragRef.current = true
      }

      if (didDragRef.current) {
        startPosRef.current = { x: ev.screenX, y: ev.screenY }
        window.replymate.moveOverlay(dx, dy)
      }
    }

    const handleMouseUp = () => {
      draggingRef.current = false
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      // 拖拽结束，恢复穿透
      window.replymate.setIgnoreMouse(true)
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
  }, [])

  const handleClick = useCallback(() => {
    if (didDragRef.current) return // 拖拽中不触发点击
    onAnalyze()
  }, [onAnalyze])

  /* ── 计算状态样式 ── */
  const showWatchPulse = isWatching && (overlayState === 'watching' || overlayState === 'idle')
  const showRiskRing = fastResult?.shouldNotify && (overlayState === 'fast_result' || overlayState === 'new_message')
  const riskColor = showRiskRing ? (RISK_RING_COLORS[fastResult!.riskLevel] || '') : ''

  return (
    <div className="w-full h-full" style={{ pointerEvents: 'none' }}>
      <div className="flex items-end justify-end p-3 h-full">
        {/* ── 整个悬浮球区域（圆点 + 应用标签 + 监听按钮） ── */}
        <div
          className="flex flex-col items-center gap-1.5"
          style={{ pointerEvents: 'auto' }}
          onMouseEnter={() => {
            setHovered(true)
            window.replymate.setIgnoreMouse(false)
          }}
          onMouseLeave={() => {
            setHovered(false)
            if (!draggingRef.current) {
              window.replymate.setIgnoreMouse(true)
            }
          }}
        >
          {/* Tooltip — 悬浮球上方 */}
          {hovered && !didDragRef.current && !showTagPanel && (
            <div className="whitespace-nowrap bg-eq-card text-eq-text text-xs px-3 py-1.5 rounded-lg shadow-lg pointer-events-none mb-1">
              {isWatching
                ? '监听中 · 点击查看 · 右键标签'
                : activeTag
                  ? `${activeTag.icon} ${activeTag.name} · 点击分析 · 右键切换`
                  : '点击分析 · 拖拽移动 · 右键标签'}
            </div>
          )}

          {/* ── 圆点主体 ── */}
          <div
            className="relative cursor-grab active:cursor-grabbing group select-none"
            onMouseDown={handleMouseDown}
            onClick={handleClick}
            onContextMenu={(e) => {
              e.preventDefault()
              setShowTagPanel(prev => !prev)
            }}
          >
            {/* 外圈光晕 / 风险环 */}
            <div className={`
              absolute inset-0 rounded-full
              ${showRiskRing
                ? `ring-2 ${riskColor} animate-pulse`
                : showWatchPulse
                  ? 'bg-eq-primary/20 animate-breathe'
                  : hovered
                    ? 'bg-eq-primary/30 animate-pulse-ring'
                    : ''}
            `} />

            {/* 主圆点 */}
            <div className={`
              relative w-10 h-10 rounded-full overflow-hidden
              shadow-lg shadow-eq-primary/30
              transition-all duration-200
              ${hovered ? 'scale-110' : 'scale-100'}
              ${overlayState === 'analyzing' ? 'animate-spin-slow' : ''}
            `}>
              <img
                src={dotIcon}
                alt="ReplyMate"
                className="w-full h-full object-cover rounded-full"
                draggable={false}
              />
              {/* watching 模式下叠加雷达图标 */}
              {isWatching && !hovered && (
                <span className="absolute inset-0 flex items-center justify-center text-white text-sm bg-black/40 rounded-full">📡</span>
              )}
            </div>

            {/* 风险角标 badge */}
            {showRiskRing && fastResult && (
              <div className={`absolute -top-1 -right-1 w-4 h-4 rounded-full flex items-center justify-center text-[9px] font-bold
                ${fastResult.riskLevel === 'red' ? 'bg-red-500 text-white' : 'bg-yellow-400 text-gray-900'}`}>
                !
              </div>
            )}

            {/* 监听中小圆点指示 */}
            {isWatching && !showRiskRing && (
              <div className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-eq-success animate-pulse" />
            )}
          </div>

          {/* ── 检测到的聊天应用标签 ── */}
          {activeAppLabel && (
            <div className="flex items-center gap-1 bg-eq-card/90 backdrop-blur-sm rounded-md
              px-2 py-0.5 border border-gray-700/30 select-none">
              <div className="w-1.5 h-1.5 rounded-full bg-eq-success animate-pulse flex-shrink-0" />
              <span className="text-[10px] text-eq-text whitespace-nowrap">{activeAppLabel}</span>
              {currentContactName && (
                <>
                  <span className="text-[9px] text-eq-muted/40">·</span>
                  <span className="text-[10px] text-eq-text/80 truncate max-w-[80px]">{currentContactName}</span>
                </>
              )}
              {detectedApps && detectedApps.length > 1 && !currentContactName && (
                <span className="text-[9px] text-eq-muted">+{detectedApps.length - 1}</span>
              )}
            </div>
          )}

          {/* ── 监听启停按钮（hover 时展示） ── */}
          {hovered && canWatch && activeAppLabel && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onToggleWatch?.()
              }}
              className={`text-[10px] px-2.5 py-0.5 rounded-md transition whitespace-nowrap select-none
                ${isWatching
                  ? 'bg-eq-danger/20 text-eq-danger hover:bg-eq-danger/30'
                  : 'bg-eq-primary/20 text-eq-primary hover:bg-eq-primary/30'}`}
            >
              {isWatching ? '⏹ 停止监听' : '📡 开始监听'}
            </button>
          )}

          {/* ── 当前标签角标（非 hover 时始终显示） ── */}
          {activeTag && activeAppLabel && !showTagPanel && (
            <div className="flex items-center gap-1 bg-eq-card/90 backdrop-blur-sm rounded-md
              px-2 py-0.5 border border-gray-700/30 select-none cursor-pointer"
              onClick={(e) => { e.stopPropagation(); setShowTagPanel(true) }}
            >
              <span className="text-xs">{activeTag.icon}</span>
              <span className="text-[10px] text-eq-text whitespace-nowrap">{activeTag.name}</span>
            </div>
          )}

          {/* ── 标签选择面板 + 意图输入（右键展开） ── */}
          {showTagPanel && (
            <div ref={tagPanelRef}
              className="bg-eq-card/95 backdrop-blur-md rounded-xl shadow-xl border border-gray-700/50
              p-2.5 min-w-[180px] max-w-[260px] space-y-2"
              onClick={(e) => e.stopPropagation()}
            >
              {/* 标签标题 + 关闭/设置按钮 */}
              <div className="flex items-center justify-between px-1">
                <span className="text-[10px] text-eq-muted font-medium">对象标签</span>
                <div className="flex gap-1">
                  <button onClick={() => window.replymate.openSettings()}
                    className="text-[10px] text-eq-muted hover:text-eq-primary transition" title="标签设置">⚙</button>
                  <button onClick={() => setShowTagPanel(false)}
                    className="text-[10px] text-eq-muted hover:text-eq-text transition">✕</button>
                </div>
              </div>

              {/* 联系人名称（自动检测 + 可手动编辑） */}
              <div className="px-1">
                <div className="flex items-center justify-between mb-0.5">
                  <label className="text-[9px] text-eq-muted">
                    {currentContactName ? '📍 当前聊天' : '当前联系人'}
                  </label>
                  {activeTag && currentContactName && (
                    <span className="text-[9px] px-1 py-0.5 rounded"
                      style={{ backgroundColor: activeTag.color + '20', color: activeTag.color }}>
                      ✓ 已绑定 {activeTag.name}
                    </span>
                  )}
                  {!activeTag && currentContactName && (
                    <span className="text-[9px] text-eq-muted/60">↓ 选标签绑定</span>
                  )}
                </div>
                <input
                  type="text"
                  value={currentContactName || ''}
                  onChange={(e) => onContactNameChange?.(e.target.value)}
                  placeholder="自动识别或手动输入联系人名"
                  maxLength={30}
                  className="w-full bg-gray-700/60 text-eq-text text-[11px] px-2 py-1 rounded-md
                    border border-gray-600 focus:border-eq-primary outline-none transition
                    placeholder:text-gray-500"
                />
              </div>

              {/* 标签列表 */}
              <div className="flex flex-wrap gap-1">
                {(tags || []).map(tag => {
                  const isActive = tag.id === activeTagId
                  return (
                    <button key={tag.id}
                      onClick={() => {
                        onSelectTag?.(isActive ? null : tag.id)
                      }}
                      className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] transition
                        ${isActive
                          ? 'text-white font-medium shadow-sm'
                          : 'bg-gray-700/50 text-eq-muted hover:text-eq-text hover:bg-gray-700/70'}`}
                      style={isActive ? { backgroundColor: tag.color } : undefined}
                    >
                      <span className="text-xs">{tag.icon}</span>
                      <span>{tag.name}</span>
                    </button>
                  )
                })}
              </div>

              {/* 意图输入 */}
              <div>
                <label className="text-[10px] text-eq-muted block mb-1">本次目标（可选，用完即清，Enter↵ 直接分析）</label>
                <input
                  type="text"
                  value={userIntent || ''}
                  onChange={(e) => onUserIntentChange?.(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                      setShowTagPanel(false)
                      onAnalyze()
                    }
                  }}
                  placeholder="如：委婉拒绝加班"
                  maxLength={50}
                  className="w-full bg-gray-700/60 text-eq-text text-[11px] px-2.5 py-1.5 rounded-lg
                    border border-gray-600 focus:border-eq-primary outline-none transition
                    placeholder:text-gray-500"
                />
              </div>

              {/* 快捷分析按钮 */}
              <button onClick={() => { setShowTagPanel(false); onAnalyze() }}
                className="w-full py-1.5 bg-eq-primary/80 hover:bg-eq-primary rounded-lg text-[11px]
                  text-white font-medium transition">
                🔍 开始分析
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}


