/**
 * ResultCard — 分析结果卡片
 * 显示：潜台词、情绪风险灯、3条回复建议、避坑词
 * Header 区域可拖拽移动整个 overlay 窗口
 *
 * Phase 1 扩展：
 * - fast_result 阶段：显示快响应预览条
 * - full_result 阶段：完整卡片（与 result 相同，无缝过渡）
 */
import React, { useState, useRef, useCallback, useEffect } from 'react'
import type { LLMResult, FastAnalysisResult, OverlayState, ContactTag } from '../types'

interface Props {
  result: LLMResult | null
  capturedText: string
  llmInputPreview?: string
  showTransparent?: boolean
  isEditing: boolean
  editingText: string
  onEditingTextChange: (t: string) => void
  onReanalyze: (text: string) => void
  onCopyReply: (text: string) => void
  onClose: () => void
  // Phase 1 新增
  fastResult?: FastAnalysisResult | null
  overlayState?: OverlayState
  // 标签策略
  activeTag?: ContactTag | null
  userIntent?: string
}

export default function ResultCard({
  result, capturedText, llmInputPreview, showTransparent, isEditing, editingText,
  onEditingTextChange, onReanalyze, onCopyReply, onClose,
  fastResult, overlayState, activeTag, userIntent,
}: Props) {
  const [expanded, setExpanded] = useState(false)
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)

  // 键盘快捷键：1/2/3 复制对应回复，Esc 关闭
  useEffect(() => {
    if (!result) return
    const handleKeyDown = (e: KeyboardEvent) => {
      // 避免在输入框内触发
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === '1' || e.key === '2' || e.key === '3') {
        const idx = parseInt(e.key) - 1
        if (result.replies[idx]) {
          handleCopy(result.replies[idx].text, idx)
        }
      }
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [result, onClose])

  // ── 拖拽逻辑（与 FloatingDot 保持一致）──
  const draggingRef = useRef(false)
  const startPosRef = useRef({ x: 0, y: 0 })
  const DRAG_THRESHOLD = 4

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return
    draggingRef.current = false
    startPosRef.current = { x: e.screenX, y: e.screenY }

    const onMove = (ev: MouseEvent) => {
      ev.preventDefault()
      const dx = ev.screenX - startPosRef.current.x
      const dy = ev.screenY - startPosRef.current.y
      if (!draggingRef.current && (Math.abs(dx) > DRAG_THRESHOLD || Math.abs(dy) > DRAG_THRESHOLD)) {
        draggingRef.current = true
      }
      if (draggingRef.current) {
        startPosRef.current = { x: ev.screenX, y: ev.screenY }
        window.replymate.moveOverlay(dx, dy)
      }
    }
    const onUp = () => {
      draggingRef.current = false
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [])

  const handleCopy = (text: string, idx: number) => {
    onCopyReply(text)
    setCopiedIdx(idx)
    setTimeout(() => setCopiedIdx(null), 1500)
  }

  // ── fast_result 预览条 ──
  if (overlayState === 'fast_result' && fastResult?.shouldNotify && !result) {
    return (
      <div className="p-3 h-full overflow-auto">
        <FastResultBanner fastResult={fastResult} onDragStart={handleDragStart} onClose={onClose} />
      </div>
    )
  }

  // ── 编辑模式（OCR 低置信度时） ──
  if (isEditing) {
    return (
      <div className="p-3 h-full overflow-auto">
        <div className="bg-eq-card rounded-2xl p-4 shadow-xl">
          <div className="text-eq-warning text-sm font-medium mb-2 cursor-grab active:cursor-grabbing select-none"
            onMouseDown={handleDragStart}>
            ⚠ OCR 识别可能有误 <span className="text-[10px] text-eq-muted ml-2">⠿ 拖拽移动</span>
          </div>
          <div className="text-eq-muted text-xs mb-3">请检查并修正以下文本，然后点击"重新分析"：</div>
          <textarea
            className="w-full h-40 bg-gray-800/60 text-eq-text text-xs p-3 rounded-lg
              border border-gray-600 focus:border-eq-primary outline-none resize-none"
            value={editingText}
            onChange={(e) => onEditingTextChange(e.target.value)}
          />
          <div className="flex gap-2 mt-3">
            <button
              onClick={onClose}
              className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 text-xs rounded-lg transition"
            >
              取消
            </button>
            <button
              onClick={() => onReanalyze(editingText)}
              className="px-3 py-1.5 bg-eq-primary hover:bg-eq-secondary text-xs rounded-lg transition"
            >
              重新分析
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!result) return null

  const riskColor = {
    green: 'risk-green',
    yellow: 'risk-yellow',
    red: 'risk-red'
  }[result.emotion.riskLevel] || 'risk-yellow'

  const riskIcon = {
    green: '🟢',
    yellow: '🟡',
    red: '🔴'
  }[result.emotion.riskLevel] || '🟡'

  return (
    <div className="p-3 h-full flex flex-col min-h-0"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      {/* 如果正在从 fast_result 过渡，显示一个过渡标记 */}
      {overlayState === 'full_result' && fastResult?.shouldNotify && (
        <div className="mb-2 px-3 py-1.5 bg-eq-primary/10 rounded-lg text-xs text-eq-primary flex items-center gap-2 flex-shrink-0">
          <span>⚡</span>
          <span>快速检测已确认：{fastResult.triggerReason}</span>
          <span className="text-eq-muted ml-auto">深度分析完成 ↓</span>
        </div>
      )}

      <div className="bg-eq-card rounded-2xl shadow-xl flex flex-col min-h-0 flex-1">
        {/* ── Header：潜台词 + 风险灯（固定，可拖拽区域） ── */}
        <div className="px-4 pt-4 pb-3 border-b border-gray-700/50 cursor-grab active:cursor-grabbing select-none flex-shrink-0"
          onMouseDown={handleDragStart}
        >
          <div className="flex items-start justify-between mb-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-lg">{riskIcon}</span>
              <span className={`text-xs font-medium ${riskColor}`}>
                {result.emotion.riskLevel === 'red' ? '高风险' :
                 result.emotion.riskLevel === 'yellow' ? '需注意' : '安全'}
              </span>
              {activeTag && (
                <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-md text-white"
                  style={{ backgroundColor: activeTag.color }}>
                  <span>{activeTag.icon}</span>
                  <span>{activeTag.name}</span>
                </span>
              )}
              <span className="text-[10px] text-eq-muted ml-1">⠿ 拖拽移动</span>
            </div>
            <button onClick={onClose} className="text-eq-muted hover:text-eq-text text-sm transition">✕</button>
          </div>
          {/* 用户意图提示（如果有） */}
          {userIntent && (
            <div className="text-[10px] text-eq-primary/80 bg-eq-primary/10 rounded-md px-2 py-1 mb-1.5 truncate">
              🎯 {userIntent}
            </div>
          )}
          <div className="text-eq-text text-sm font-medium leading-relaxed">
            💬 {result.subtext.summary}
          </div>
        </div>

        {/* ── 可滚动区域：情绪指标 + 回复建议 + 证据/避坑 ── */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* 情绪指标 */}
          <div className="px-4 py-2 flex gap-4 text-xs text-eq-muted border-b border-gray-700/50">
            <span>情绪 <b className="text-eq-text">{result.emotion.score}</b>/100</span>
            <span>紧迫度 <b className="text-eq-text">{result.emotion.urgency}</b>/100</span>
            {result.emotion.riskNote && (
              <span className={riskColor}>⚡ {result.emotion.riskNote}</span>
            )}
          </div>

          {/* 回复建议 */}
          <div className="px-4 py-3">
            <div className="text-xs text-eq-muted mb-2 flex items-center justify-between">
              <span>💡 回复建议（点击复制）</span>
              <span className="text-[9px] text-eq-muted/50">键盘 1/2/3 快捷复制 · Esc 关闭</span>
            </div>
            <div className="space-y-2">
              {result.replies.map((reply, idx) => (
                <div
                  key={idx}
                  onClick={() => handleCopy(reply.text, idx)}
                  className="group bg-gray-800/40 hover:bg-gray-700/60 rounded-xl px-3 py-2.5 cursor-pointer transition"
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-eq-primary text-xs font-medium">
                      {idx + 1}. {reply.style}
                    </span>
                    {copiedIdx === idx ? (
                      <span className="text-eq-success text-[10px]">✓ 已复制</span>
                    ) : (
                      <span className="text-[10px] text-eq-muted/30 group-hover:text-eq-muted/60 transition">
                        ⌘{idx + 1}
                      </span>
                    )}
                  </div>
                  <div className="text-eq-text text-xs leading-relaxed">{reply.text}</div>
                  {reply.purpose && (
                    <div className="text-eq-muted text-[10px] mt-1">目的：{reply.purpose}</div>
                  )}
                  {reply.risk && (
                    <div className="text-yellow-400/80 text-[10px] mt-0.5">⚠ {reply.risk}</div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* 证据（默认展示，紧跟回复建议） */}
          {result.subtext.evidence.length > 0 && (
            <div className="px-4 pb-2">
              <div className="text-xs text-eq-muted mb-1">📝 证据</div>
              {result.subtext.evidence.map((ev, i) => (
                <div key={i} className="text-xs bg-gray-800/30 rounded-lg p-2 mb-1">
                  <span className="text-eq-primary">"{ev.quote}"</span>
                  <span className="text-eq-muted ml-1">→ {ev.explanation}</span>
                </div>
              ))}
            </div>
          )}

          {/* 展开区：避坑词 + 对话摘要 + OCR 检查 */}
          <div className="px-4 pb-3">
            <button
              onClick={() => setExpanded(!expanded)}
              className="text-xs text-eq-muted hover:text-eq-primary transition"
            >
              {expanded ? '▲ 收起详情' : '▼ 避坑词、对话摘要、OCR 检查'}
            </button>

            {expanded && (
              <div className="mt-3 space-y-3">
                {/* 避坑词 */}
                {result.taboos.length > 0 && (
                  <div>
                    <div className="text-xs text-eq-muted mb-1">🚫 避坑词</div>
                    {result.taboos.map((t, i) => (
                      <div key={i} className="text-xs bg-gray-800/30 rounded-lg p-2 mb-1">
                        <span className="text-eq-danger">❌ {t.word}</span>
                        <span className="text-eq-muted ml-1">（{t.reason}）</span>
                        <span className="text-eq-success ml-1">→ {t.alternative}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Phase 1: 滚动摘要 */}
                {result.contextSummary && (
                  <div>
                    <div className="text-xs text-eq-muted mb-1">📋 对话摘要</div>
                    <div className="text-xs bg-gray-800/30 rounded-lg p-2 text-eq-muted leading-relaxed">
                      {result.contextSummary}
                    </div>
                  </div>
                )}

                {(capturedText || (showTransparent && llmInputPreview)) && (
                  <div>
                    <div className="text-xs text-eq-muted mb-1">🔎 OCR / 输入检查</div>
                    {capturedText && (
                      <div className="mb-2">
                        <div className="text-[11px] text-eq-muted mb-1">OCR 原文</div>
                        <pre className="text-xs bg-gray-800/30 rounded-lg p-2 text-eq-text leading-relaxed whitespace-pre-wrap break-words max-h-40 overflow-auto">
                          {capturedText}
                        </pre>
                      </div>
                    )}
                    {showTransparent && llmInputPreview && (
                      <div>
                        <div className="text-[11px] text-eq-muted mb-1">实际发送给模型的文本</div>
                        <pre className="text-xs bg-gray-800/30 rounded-lg p-2 text-eq-text leading-relaxed whitespace-pre-wrap break-words max-h-48 overflow-auto">
                          {llmInputPreview}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/* ════════════════════════════════════════════
 *  快响应预览条 (Phase 1)
 * ════════════════════════════════════════════ */

function FastResultBanner({
  fastResult,
  onDragStart,
  onClose,
}: {
  fastResult: FastAnalysisResult
  onDragStart: (e: React.MouseEvent) => void
  onClose: () => void
}) {
  const bgColor = fastResult.riskLevel === 'red'
    ? 'bg-red-900/40 border-red-700/60'
    : 'bg-yellow-900/30 border-yellow-700/50'
  const riskIcon = fastResult.riskLevel === 'red' ? '🔴' : '🟡'

  return (
    <div className={`${bgColor} border rounded-2xl p-4 shadow-xl cursor-grab active:cursor-grabbing`}
      onMouseDown={onDragStart}>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="text-lg">{riskIcon}</span>
          <span className="text-sm font-medium text-eq-text">
            ⚡ 风险检测
          </span>
        </div>
        <button onClick={onClose} className="text-eq-muted hover:text-eq-text text-sm transition">✕</button>
      </div>

      <div className="text-xs text-eq-text leading-relaxed mb-2">
        {fastResult.triggerReason}
      </div>

      {fastResult.triggerContext && (
        <div className="text-[11px] text-eq-muted bg-black/20 rounded-lg px-2 py-1.5 mb-2">
          {fastResult.triggerContext}
        </div>
      )}

      <div className="flex items-center gap-3 text-[10px] text-eq-muted">
        <span>紧迫度 {fastResult.urgency}</span>
        <span className="flex items-center gap-1">
          <div className="w-3 h-3 border-2 border-eq-primary border-t-transparent rounded-full animate-spin" />
          深度分析中…
        </span>
      </div>
    </div>
  )
}

