/**
 * taskScheduler.ts — 任务调度器 (Phase 1 - D2)
 *
 * 功能：
 * 1. 600~800ms 自适应 debounce
 * 2. AbortController 取消机制 — 新任务进来自动取消旧任务
 * 3. 每个 session 仅保留 1 个活跃任务
 * 4. 计时器用于性能日志
 */

type TaskFn<T> = (signal: AbortSignal) => Promise<T>

interface ScheduledTask<T> {
  taskId: string
  abortController: AbortController
  promise: Promise<T>
  startedAt: number
}

/* ────── 常量 ────── */

const DEFAULT_DEBOUNCE_MS = 700       // 默认 debounce 时间
const MIN_DEBOUNCE_MS = 400
const MAX_DEBOUNCE_MS = 1200

/* ────── 调度器 ────── */

export class TaskScheduler {
  private _debounceMs: number
  private _debounceTimer: ReturnType<typeof setTimeout> | null = null
  private _activeTask: ScheduledTask<any> | null = null
  private _taskCounter = 0

  constructor(debounceMs = DEFAULT_DEBOUNCE_MS) {
    this._debounceMs = Math.max(MIN_DEBOUNCE_MS, Math.min(MAX_DEBOUNCE_MS, debounceMs))
  }

  /* ── 调度 (debounce + cancel) ── */

  /**
   * 提交一个新任务。
   * - 如果上一个 debounce 还没触发 → 取消 debounce
   * - 如果上一个任务还在执行 → abort 它
   * - 等待 debounce 后执行新任务
   *
   * @returns Promise<T> 解析为任务结果，或在被取消时 reject
   */
  schedule<T>(fn: TaskFn<T>): Promise<T> {
    // 1. 清除 debounce 计时器
    if (this._debounceTimer !== null) {
      clearTimeout(this._debounceTimer)
      this._debounceTimer = null
    }

    // 2. 取消正在进行的任务
    this.cancelActive()

    // 3. 返回 debounce 后的 Promise
    return new Promise<T>((resolve, reject) => {
      this._debounceTimer = setTimeout(() => {
        this._debounceTimer = null
        this._executeTask(fn).then(resolve, reject)
      }, this._debounceMs)
    })
  }

  /**
   * 立即执行（跳过 debounce），仍会取消旧任务。
   */
  scheduleImmediate<T>(fn: TaskFn<T>): Promise<T> {
    if (this._debounceTimer !== null) {
      clearTimeout(this._debounceTimer)
      this._debounceTimer = null
    }
    this.cancelActive()
    return this._executeTask(fn)
  }

  /* ── 取消 ── */

  cancelActive(): void {
    if (this._activeTask) {
      this._activeTask.abortController.abort()
      this._activeTask = null
    }
  }

  cancelAll(): void {
    if (this._debounceTimer !== null) {
      clearTimeout(this._debounceTimer)
      this._debounceTimer = null
    }
    this.cancelActive()
  }

  /* ── 状态查询 ── */

  get isActive(): boolean {
    return this._activeTask !== null
  }

  get currentTaskId(): string | null {
    return this._activeTask?.taskId ?? null
  }

  get debounceMs(): number {
    return this._debounceMs
  }

  /** 动态调整 debounce（可根据网络延迟自适应） */
  setDebounce(ms: number): void {
    this._debounceMs = Math.max(MIN_DEBOUNCE_MS, Math.min(MAX_DEBOUNCE_MS, ms))
  }

  /* ── 内部 ── */

  private async _executeTask<T>(fn: TaskFn<T>): Promise<T> {
    const taskId = `task_${++this._taskCounter}_${Date.now()}`
    const abortController = new AbortController()
    const startedAt = performance.now()

    const promise = fn(abortController.signal)

    this._activeTask = { taskId, abortController, promise, startedAt }

    try {
      const result = await promise
      const elapsed = performance.now() - startedAt
      console.debug(`[TaskScheduler] ${taskId} 完成 (${elapsed.toFixed(0)}ms)`)
      return result
    } catch (err: any) {
      if (err?.name === 'AbortError' || abortController.signal.aborted) {
        console.debug(`[TaskScheduler] ${taskId} 已取消`)
        throw new DOMException('Task cancelled', 'AbortError')
      }
      throw err
    } finally {
      // 仅在仍是自己时清除
      if (this._activeTask?.taskId === taskId) {
        this._activeTask = null
      }
    }
  }
}

/* ── 全局单例 ── */

let _instance: TaskScheduler | null = null

export function getTaskScheduler(): TaskScheduler {
  if (!_instance) {
    _instance = new TaskScheduler()
  }
  return _instance
}

/** 重置（用于测试 / 切换会话） */
export function resetTaskScheduler(): void {
  _instance?.cancelAll()
  _instance = null
}
