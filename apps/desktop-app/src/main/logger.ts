/**
 * 日志模块 — 基于 electron-log 提供持久化日志
 * 日志文件位于 %APPDATA%/replymate/logs/
 * 开发模式同时输出到控制台
 */
import log from 'electron-log'
import { app } from 'electron'
import { join } from 'path'

// 配置日志文件路径和格式
log.transports.file.resolvePathFn = () => {
  return join(app.getPath('userData'), 'logs', 'replymate.log')
}
log.transports.file.maxSize = 5 * 1024 * 1024 // 5MB
log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}.{ms}] [{level}] {text}'

// 控制台也显示
log.transports.console.format = '[{h}:{i}:{s}] [{level}] {text}'

// 覆盖全局 console，让所有 console.log 也写入日志文件
log.initialize({ preload: true })

// 替换默认 console 方法
Object.assign(console, {
  log: log.log,
  warn: log.warn,
  error: log.error,
  info: log.info,
  debug: log.debug,
})

export default log

