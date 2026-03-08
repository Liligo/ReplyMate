/**
 * watchClient.ts — 监听客户端 (Phase 1 - A2/C1)
 *
 * 负责：
 * 1. 通过 IPC 调用 Sidecar 的 /watch/* 端点
 * 2. 通过 EventSource(SSE) 或轮询接收 region-change 事件
 * 3. 变化事件 → 触发增量 OCR → 快响应 → 调度 LLM
 */

import type { WatchEvent, IncrementalCaptureResult, SessionRuntimeCache } from '../types'

type ChangeCallback = (event: WatchEvent) => void
type IncrementalResultCallback = (result: IncrementalCaptureResult) => void

/* ────── 常量 ────── */

const POLL_INTERVAL_MS = 800        // Phase 1 轮询间隔
const MAX_CONSECUTIVE_ERRORS = 5

/* ────── WatchClient ────── */

export class WatchClient {
  private _polling = false
  private _pollTimer: ReturnType<typeof setInterval> | null = null
  private _eventSource: EventSource | null = null
  private _consecutiveErrors = 0
  private _onChangeCallbacks: ChangeCallback[] = []
  private _onIncrementalCallbacks: IncrementalResultCallback[] = []

  /* ── 生命周期（通过 IPC → Sidecar） ── */

  async start(region: any): Promise<boolean> {
    try {
      const resp = await window.replymate.startWatch(region)
      if (resp.ok) {
        this._startPolling()
      }
      return resp.ok
    } catch (err) {
      console.error('[WatchClient] start failed:', err)
      return false
    }
  }

  async stop(): Promise<boolean> {
    this._stopPolling()
    try {
      const resp = await window.replymate.stopWatch()
      return resp.ok
    } catch (err) {
      console.error('[WatchClient] stop failed:', err)
      return false
    }
  }

  async pause(): Promise<boolean> {
    try {
      const resp = await window.replymate.pauseWatch()
      return resp.ok
    } catch (err) {
      console.error('[WatchClient] pause failed:', err)
      return false
    }
  }

  async resume(): Promise<boolean> {
    try {
      const resp = await window.replymate.resumeWatch()
      return resp.ok
    } catch (err) {
      console.error('[WatchClient] resume failed:', err)
      return false
    }
  }

  async getStatus(): Promise<{ state: string; intervalMs: number } | null> {
    try {
      const resp = await window.replymate.getWatchStatus()
      if (resp.ok) {
        return { state: resp.state, intervalMs: resp.intervalMs }
      }
      return null
    } catch {
      return null
    }
  }

  /* ── 增量 OCR 请求 ── */

  async requestIncrementalOCR(cache: SessionRuntimeCache): Promise<IncrementalCaptureResult | null> {
    try {
      const result = await window.replymate.incrementalOCR({
        lastImageHash: cache.lastImageHash,
        lastNormalizedText: cache.lastNormalizedText,
        lastAnnotatedText: cache.lastAnnotatedText,
        useHotRegion: true,
        hotRegionRatio: 0.35,
      })
      // 通知回调
      for (const cb of this._onIncrementalCallbacks) {
        try { cb(result) } catch { /* noop */ }
      }
      return result
    } catch (err) {
      console.error('[WatchClient] incrementalOCR failed:', err)
      return null
    }
  }

  /* ── 事件监听 ── */

  onChange(cb: ChangeCallback): () => void {
    this._onChangeCallbacks.push(cb)
    return () => {
      this._onChangeCallbacks = this._onChangeCallbacks.filter(fn => fn !== cb)
    }
  }

  onIncrementalResult(cb: IncrementalResultCallback): () => void {
    this._onIncrementalCallbacks.push(cb)
    return () => {
      this._onIncrementalCallbacks = this._onIncrementalCallbacks.filter(fn => fn !== cb)
    }
  }

  /* ── 销毁 ── */

  destroy(): void {
    this._stopPolling()
    this._onChangeCallbacks = []
    this._onIncrementalCallbacks = []
  }

  /* ── Phase 1: 轮询模式 ── */

  private _startPolling(): void {
    if (this._polling) return
    this._polling = true
    this._consecutiveErrors = 0

    this._pollTimer = setInterval(async () => {
      try {
        const resp = await window.replymate.getWatchEvents()
        this._consecutiveErrors = 0
        if (resp.ok && resp.events.length > 0) {
          for (const event of resp.events) {
            if (event.changed) {
              this._emitChange(event)
            }
          }
        }
      } catch (err) {
        this._consecutiveErrors++
        console.warn(`[WatchClient] poll error (${this._consecutiveErrors}):`, err)
        if (this._consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          console.error('[WatchClient] too many poll errors, stopping')
          this._stopPolling()
        }
      }
    }, POLL_INTERVAL_MS)
  }

  private _stopPolling(): void {
    this._polling = false
    if (this._pollTimer) {
      clearInterval(this._pollTimer)
      this._pollTimer = null
    }
    if (this._eventSource) {
      this._eventSource.close()
      this._eventSource = null
    }
  }

  private _emitChange(event: WatchEvent): void {
    for (const cb of this._onChangeCallbacks) {
      try { cb(event) } catch { /* noop */ }
    }
  }
}

/* ── 全局单例 ── */

let _instance: WatchClient | null = null

export function getWatchClient(): WatchClient {
  if (!_instance) {
    _instance = new WatchClient()
  }
  return _instance
}

export function resetWatchClient(): void {
  _instance?.destroy()
  _instance = null
}

