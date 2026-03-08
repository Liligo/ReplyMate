/**
 * Sidecar（Python FastAPI）进程管理
 * 职责：启停、健康检查、崩溃自动重启、HTTP 调用封装
 *
 * 生产环境：使用 PyInstaller 打包的 replymate-sidecar.exe
 * 开发环境：使用 Python + uvicorn 直接启动
 */
import { spawn, ChildProcess } from 'child_process'
import { join } from 'path'
import { app } from 'electron'
import { existsSync } from 'fs'
import { getSettings } from './storage'

const SIDECAR_PORT = 18960
const SIDECAR_BASE = `http://127.0.0.1:${SIDECAR_PORT}`
const HEALTH_INTERVAL = 10_000 // 10s
const MAX_RESTART = 5

let sidecarProcess: ChildProcess | null = null
let healthTimer: NodeJS.Timeout | null = null
let restartCount = 0

/** 判断是否在打包后的生产环境 */
function isPackaged(): boolean {
  return app.isPackaged
}

/**
 * 获取打包后 sidecar 可执行文件路径
 * electron-builder extraResources 会把 resources/sidecar/ 复制到
 * <安装目录>/resources/sidecar/
 */
function getPackagedSidecarPath(): string {
  return join(process.resourcesPath, 'sidecar', 'replymate-sidecar.exe')
}

/** 查找可用的 Python 路径（仅开发模式） */
function findPython(): string {
  // 1. 用户配置的路径
  const settings = getSettings() as any
  if (settings.pythonPath && existsSync(settings.pythonPath)) {
    return settings.pythonPath
  }
  // 2. 常见 conda env 路径
  const condaPaths = [
    join(process.env.USERPROFILE || '', '.conda', 'envs', 'ReplyMate', 'python.exe'),
    join(process.env.USERPROFILE || '', 'anaconda3', 'envs', 'ReplyMate', 'python.exe'),
    join(process.env.USERPROFILE || '', 'miniconda3', 'envs', 'ReplyMate', 'python.exe'),
  ]
  for (const p of condaPaths) {
    if (existsSync(p)) return p
  }
  // 3. 回退到系统 python
  return 'python'
}

/** 尝试释放被占用的端口 */
async function freePort(): Promise<void> {
  try {
    const { execSync } = require('child_process')
    const result = execSync(
      `netstat -ano | findstr :${SIDECAR_PORT} | findstr LISTENING`,
      { encoding: 'utf8', timeout: 3000 }
    ).trim()
    if (result) {
      const lines = result.split('\n')
      const pids = new Set<string>()
      for (const line of lines) {
        const parts = line.trim().split(/\s+/)
        const pid = parts[parts.length - 1]
        if (pid && pid !== '0') pids.add(pid)
      }
      for (const pid of pids) {
        try {
          execSync(`taskkill /F /PID ${pid}`, { timeout: 3000 })
          console.log(`[sidecar] killed process ${pid} on port ${SIDECAR_PORT}`)
        } catch { /* may already be dead */ }
      }
    }
  } catch {
    // netstat found nothing → port is free
  }
}

/** 启动 sidecar 进程 */
export async function startSidecar(): Promise<void> {
  if (sidecarProcess) return

  await freePort()

  let cmd: string
  let args: string[]
  let cwd: string

  if (isPackaged()) {
    // ── 生产模式：使用 PyInstaller 打包的 exe ──
    const exePath = getPackagedSidecarPath()
    if (!existsSync(exePath)) {
      console.error(`[sidecar] packaged exe not found: ${exePath}`)
      throw new Error('Sidecar 可执行文件未找到，请重新安装 ReplyMate')
    }
    cmd = exePath
    args = []
    cwd = join(process.resourcesPath, 'sidecar')
    console.log(`[sidecar] mode: packaged`)
    console.log(`[sidecar] exe: ${exePath}`)
  } else {
    // ── 开发模式：使用 Python + uvicorn ──
    const appRoot = app.getAppPath()
    const sidecarDir = join(appRoot, '../../services/sidecar')
    cmd = findPython()
    args = [
      '-m', 'uvicorn',
      'replymate_sidecar.api:app',
      '--host', '127.0.0.1',
      '--port', String(SIDECAR_PORT),
      '--log-level', 'info'
    ]
    cwd = join(sidecarDir, 'src')
    console.log(`[sidecar] mode: development`)
    console.log(`[sidecar] python: ${cmd}`)
    console.log(`[sidecar] cwd: ${cwd}`)
    console.log(`[sidecar] cwd exists: ${existsSync(cwd)}`)
  }

  sidecarProcess = spawn(cmd, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: !isPackaged(), // 打包模式不需要 shell
    env: {
      ...process.env,
      REPLYMATE_SIDECAR_PORT: String(SIDECAR_PORT),
    },
    windowsHide: true, // 隐藏控制台窗口
  })

  sidecarProcess.stdout?.on('data', (data: Buffer) => {
    console.log(`[sidecar] ${data.toString().trim()}`)
  })

  sidecarProcess.stderr?.on('data', (data: Buffer) => {
    console.error(`[sidecar] ${data.toString().trim()}`)
  })

  sidecarProcess.on('exit', (code) => {
    console.warn(`[sidecar] exited with code ${code}`)
    sidecarProcess = null
    if (restartCount < MAX_RESTART) {
      restartCount++
      console.log(`[sidecar] restarting (${restartCount}/${MAX_RESTART})...`)
      setTimeout(() => {
        startSidecar().catch(e => console.error('[sidecar] restart failed:', e))
      }, 2000)
    }
  })

  // 等待 sidecar 就绪（最多 15 秒）
  const ready = await waitForSidecarReady()
  if (ready) {
    console.log('[sidecar] ✓ started and healthy')
    restartCount = 0
  } else {
    console.warn('[sidecar] started but health check not responding — may still be initializing')
  }

  // 启动定时健康检查
  if (!healthTimer) {
    healthTimer = setInterval(checkHealth, HEALTH_INTERVAL)
  }
}

/** 等待 sidecar 健康检查通过 */
async function waitForSidecarReady(maxWaitMs = 15_000): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < maxWaitMs) {
    // 如果进程已退出，立即放弃
    if (!sidecarProcess) return false
    try {
      const resp = await fetch(`${SIDECAR_BASE}/health`, { signal: AbortSignal.timeout(2000) })
      if (resp.ok) return true
    } catch { /* sidecar not yet ready, retry */ }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  return false
}

/** 停止 sidecar */
export function stopSidecar(): void {
  if (healthTimer) {
    clearInterval(healthTimer)
    healthTimer = null
  }
  if (sidecarProcess) {
    const proc = sidecarProcess
    sidecarProcess = null   // 置空防止 exit 回调触发自动重启
    try {
      proc.kill('SIGTERM')  // 温和终止，让 sidecar 完成数据库写入
    } catch { /* ignore */ }
    // 2 秒后强杀兜底
    setTimeout(() => {
      try { proc.kill('SIGKILL') } catch { /* already dead */ }
    }, 2000)
  }
}

/** 健康检查 */
async function checkHealth(): Promise<void> {
  try {
    const resp = await fetch(`${SIDECAR_BASE}/health`, { signal: AbortSignal.timeout(3000) })
    if (resp.ok) {
      restartCount = 0
    }
  } catch {
    console.warn('[sidecar] health check failed')
  }
}

/** 调用 sidecar API */
export async function callSidecar(
  path: string,
  body: any,
  method: 'GET' | 'POST' | 'PUT' = 'POST'
): Promise<any> {
  const url = `${SIDECAR_BASE}${path}`
  const options: RequestInit = {
    method,
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15_000)
  }

  if ((method === 'POST' || method === 'PUT') && body) {
    options.body = JSON.stringify(body)
  }

  const resp = await fetch(url, options)
  if (!resp.ok) {
    throw new Error(`Sidecar error: ${resp.status} ${resp.statusText}`)
  }
  return resp.json()
}

