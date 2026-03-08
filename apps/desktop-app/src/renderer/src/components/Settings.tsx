/**
 * Settings — 分类选项卡设置页
 * 左侧导航 + 右侧内容区，修改后自动保存
 */
import React, { useEffect, useState, useRef, useCallback } from 'react'
import Onboarding from './Onboarding'
import {
  formatRegionCoords,
  hasDualRegionCalibration,
} from '../types'
import type { AppSettings, AppProfile, ContactTag, CustomAppConfig } from '../types'
import { probeVisionSupport } from '../services/llmClient'

type TabId = 'model' | 'privacy' | 'hotkeys' | 'capture' | 'realtime' | 'tags' | 'overlay' | 'apps' | 'advanced'

const TABS: { id: TabId; icon: string; label: string }[] = [
  { id: 'model',    icon: '🤖', label: '模型配置' },
  { id: 'privacy',  icon: '🔒', label: '隐私与安全' },
  { id: 'hotkeys',  icon: '⌨',  label: '快捷键' },
  { id: 'capture',  icon: '📐', label: '采集设置' },
  { id: 'realtime', icon: '📡', label: '实时监听' },
  { id: 'tags',     icon: '🏷', label: '标签策略' },
  { id: 'overlay',  icon: '🖼', label: '悬浮面板' },
  { id: 'apps',     icon: '📱', label: '应用管理' },
  { id: 'advanced', icon: '🔧', label: '高级' },
]

export default function Settings() {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [activeTab, setActiveTab] = useState<TabId>('model')
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [sidecarOk, setSidecarOk] = useState<boolean | null>(null)
  const [loadError, setLoadError] = useState('')
  const [appVersion, setAppVersion] = useState('...')
  const [hasDualCalibration, setHasDualCalibration] = useState(false)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refreshOnboardingProfileStatus = useCallback(async () => {
    try {
      const profile = await window.replymate.getActiveProfile?.()
      setHasDualCalibration(hasDualRegionCalibration(profile))
    } catch {
      setHasDualCalibration(false)
    }
  }, [])

  // 加载设置
  useEffect(() => {
    ;(async () => {
      try {
        const s = await window.replymate.getSettings()
        setSettings(s)
      } catch (e: any) {
        setLoadError('加载设置失败: ' + (e.message || '未知错误'))
      }
      try {
        const health = await window.replymate.sidecarHealth()
        setSidecarOk(health.ok)
      } catch {
        setSidecarOk(false)
      }
      // 获取应用版本
      window.replymate.getAppVersion?.().then((v: string) => setAppVersion(v)).catch(() => {})
      // 检查是否完成双区域标定（Onboarding）
      void refreshOnboardingProfileStatus()
    })()

    window.replymate.onProfileUpdated(() => {
      void refreshOnboardingProfileStatus()
    })

    return () => {
      if (saveTimer.current) clearTimeout(saveTimer.current)
      if (statusTimer.current) clearTimeout(statusTimer.current)
    }
  }, [refreshOnboardingProfileStatus])

  // 自动保存（防抖 600ms）
  const autoSave = useCallback((newSettings: AppSettings) => {
    setSettings(newSettings)
    setSaveStatus('saving')
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(async () => {
      try {
        await window.replymate.saveSettings(newSettings)
        setSaveStatus('saved')
        if (statusTimer.current) clearTimeout(statusTimer.current)
        statusTimer.current = setTimeout(() => setSaveStatus('idle'), 2000)
      } catch {
        setSaveStatus('error')
      }
    }, 600)
  }, [])

  // 错误页
  if (loadError) {
    return (
      <div className="h-screen bg-gray-900 text-eq-text p-6 flex items-center justify-center">
        <div className="bg-red-900/30 border border-red-700 rounded-xl p-6 text-sm max-w-md">
          <div className="text-eq-danger font-medium mb-2">⚠ 加载失败</div>
          <div className="text-eq-muted">{loadError}</div>
          <button onClick={() => window.location.reload()}
            className="mt-4 px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-xs transition">
            重试
          </button>
        </div>
      </div>
    )
  }

  // 加载中
  if (!settings) {
    return (
      <div className="h-screen bg-gray-900 text-eq-text flex items-center justify-center">
        <div className="flex items-center gap-3 text-eq-muted">
          <div className="w-5 h-5 border-2 border-eq-primary border-t-transparent rounded-full animate-spin" />
          加载中…
        </div>
      </div>
    )
  }

  // 计算需要关注的标签页
  const tabWarnings: Partial<Record<TabId, string>> = {}
  if (!settings.llm.apiKey) tabWarnings.model = '未配置 API Key'
  if (sidecarOk === false) tabWarnings.capture = 'Sidecar 未连接'

  return (
    <div className="h-screen bg-gray-900 text-eq-text flex settings-root">
      {/* ── 左侧导航 ── */}
      <nav className="w-48 bg-gray-900 border-r border-gray-700/50 flex flex-col py-4 flex-shrink-0">
        <h1 className="text-sm font-bold text-center mb-4 text-eq-muted tracking-wide">ReplyMate 设置</h1>
        {TABS.map(tab => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-2.5 px-5 py-2.5 text-sm transition-all text-left relative
              ${activeTab === tab.id
                ? 'bg-eq-primary/15 text-eq-primary border-r-2 border-eq-primary font-medium'
                : 'text-eq-muted hover:text-eq-text hover:bg-gray-800/50'}`}
            title={tabWarnings[tab.id] || undefined}
          >
            <span className="text-base w-5 text-center">{tab.icon}</span>
            {tab.label}
            {tabWarnings[tab.id] && (
              <span className="absolute right-3 top-1/2 -translate-y-1/2 w-2 h-2 rounded-full bg-yellow-400 animate-pulse"
                title={tabWarnings[tab.id]} />
            )}
          </button>
        ))}
        {/* 底部状态 */}
        <div className="mt-auto px-5 py-3 space-y-2">
          <div className="flex items-center gap-2 text-xs text-eq-muted">
            <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${sidecarOk ? 'bg-eq-success' : sidecarOk === false ? 'bg-eq-danger' : 'bg-yellow-500 animate-pulse'}`} />
            <span>{sidecarOk === null ? '检测服务中' : sidecarOk ? '服务正常' : '服务异常'}</span>
          </div>
          <div className="text-xs text-eq-muted">
            {saveStatus === 'saving' && <span className="text-yellow-400">⏳ 保存中…</span>}
            {saveStatus === 'saved'  && <span className="text-eq-success">✓ 已自动保存</span>}
            {saveStatus === 'error'  && <span className="text-eq-danger">✕ 保存失败</span>}
            {saveStatus === 'idle'   && <span>修改即自动保存</span>}
          </div>
          <div className="text-[10px] text-eq-muted/50">ReplyMate v{appVersion}</div>
        </div>
      </nav>

      {/* ── 右侧内容 ── */}
      <main className="flex-1 overflow-auto p-6">
        {/* 首次使用引导 */}
        <Onboarding
          apiKeySet={!!settings.llm.apiKey}
          regionSet={hasDualCalibration}
          onDismiss={() => {}}
        />
        {activeTab === 'model'    && <TabModel settings={settings} onChange={autoSave} />}
        {activeTab === 'privacy'  && <TabPrivacy settings={settings} onChange={autoSave} />}
        {activeTab === 'hotkeys'  && <TabHotkeys settings={settings} onChange={autoSave} />}
        {activeTab === 'capture'  && <TabCapture settings={settings} sidecarOk={sidecarOk} />}
        {activeTab === 'realtime' && <TabRealtime settings={settings} onChange={autoSave} />}
        {activeTab === 'tags'     && <TabTags settings={settings} onChange={autoSave} />}
        {activeTab === 'overlay'  && <TabOverlay settings={settings} onChange={autoSave} />}
        {activeTab === 'apps'     && <TabApps settings={settings} onChange={autoSave} />}
        {activeTab === 'advanced' && <TabAdvanced settings={settings} onChange={autoSave} />}
      </main>
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 1: 模型配置
 * ════════════════════════════════════════════ */
function TabModel({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle')
  const [testMsg, setTestMsg] = useState('')
  const [showApiKey, setShowApiKey] = useState(false)
  const [visionStatus, setVisionStatus] = useState<'unknown' | 'probing' | 'supported' | 'unsupported'>(
    settings.llm.supportsVision === true ? 'supported'
      : settings.llm.supportsVision === false ? 'unsupported'
      : 'unknown'
  )

  const update = (llm: Partial<AppSettings['llm']>) =>
    onChange({ ...settings, llm: { ...settings.llm, ...llm } })

  const testConnection = async () => {
    if (!settings.llm.baseUrl || !settings.llm.apiKey) {
      setTestStatus('error')
      setTestMsg('请先填写 API Base URL 和 API Key')
      return
    }
    setTestStatus('testing')
    setTestMsg('')
    setVisionStatus('unknown')
    try {
      const resp = await fetch(`${settings.llm.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${settings.llm.apiKey}`
        },
        body: JSON.stringify({
          model: settings.llm.model || 'gpt-4o-mini',
          messages: [{ role: 'user', content: 'Hi' }],
          max_tokens: 5
        }),
        signal: AbortSignal.timeout(15_000)
      })
      if (resp.ok) {
        const data = await resp.json()
        const model = data.model || settings.llm.model
        setTestStatus('success')
        setTestMsg(`连接成功！模型: ${model}`)

        // 连接成功后自动探测 Vision 能力
        setVisionStatus('probing')
        try {
          const vision = await probeVisionSupport(settings.llm)
          setVisionStatus(vision ? 'supported' : 'unsupported')
          update({ supportsVision: vision })
        } catch {
          setVisionStatus('unsupported')
          update({ supportsVision: false })
        }
      } else {
        const errText = await resp.text()
        setTestStatus('error')
        setTestMsg(`API 错误 (${resp.status}): ${errText.slice(0, 120)}`)
      }
    } catch (err: any) {
      setTestStatus('error')
      setTestMsg(`连接失败: ${err.message || '请检查网络或 API 地址'}`)
    }
  }

  return (
    <div>
      <PageTitle title="模型配置" desc="配置 LLM 推理服务（兼容 OpenAI API 格式）" />
      <Section>
        <Field label="API Base URL" value={settings.llm.baseUrl}
          placeholder="https://api.openai.com/v1"
          onChange={(v) => update({ baseUrl: v })} />
        <div>
          <label className="text-xs text-eq-muted block mb-1">API Key</label>
          <div className="relative">
            <input
              type={showApiKey ? 'text' : 'password'}
              value={settings.llm.apiKey}
              placeholder="sk-..."
              onChange={(e) => update({ apiKey: e.target.value })}
              className="w-full bg-gray-700/60 text-eq-text text-sm px-3 py-2 pr-10 rounded-lg
                border border-gray-600 focus:border-eq-primary outline-none transition
                placeholder:text-gray-500"
            />
            <button
              type="button"
              onClick={() => setShowApiKey(v => !v)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-eq-muted hover:text-eq-text transition px-1"
              title={showApiKey ? '隐藏 API Key' : '显示 API Key'}
            >
              {showApiKey ? '🙈' : '👁'}
            </button>
          </div>
        </div>
        <Field label="模型名称" value={settings.llm.model}
          placeholder="gpt-4o-mini"
          onChange={(v) => update({ model: v })} />
      </Section>

      {/* 测试连接 */}
      <div className="mt-3 flex items-center gap-3 flex-wrap">
        <button
          onClick={testConnection}
          disabled={testStatus === 'testing'}
          className="px-5 py-2 bg-eq-primary hover:bg-eq-secondary rounded-lg text-sm transition
            font-medium disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {testStatus === 'testing' ? '⏳ 测试中…' : '🔗 测试连接'}
        </button>
        {testStatus === 'success' && (
          <span className="text-eq-success text-xs">✓ {testMsg}</span>
        )}
        {testStatus === 'error' && (
          <span className="text-eq-danger text-xs">✕ {testMsg}</span>
        )}
      </div>

      {/* Vision 能力检测结果 */}
      {visionStatus !== 'unknown' && (
        <div className="mt-2 flex items-center gap-2">
          {visionStatus === 'probing' && (
            <span className="text-yellow-400 text-xs animate-pulse">🔍 正在检测图片理解能力…</span>
          )}
          {visionStatus === 'supported' && (
            <span className="text-eq-success text-xs">🖼️ 该模型支持图片理解（VLM），将自动附带聊天截图进行更精准的分析</span>
          )}
          {visionStatus === 'unsupported' && (
            <span className="text-eq-muted text-xs">📝 该模型仅支持纯文本，将使用 OCR 文本进行分析（不影响正常使用）</span>
          )}
        </div>
      )}

      {!settings.llm.apiKey && (
        <HintBox type="warning" text="尚未配置 API Key，对话分析功能将无法使用。" />
      )}
      <HintBox type="info" text="支持所有 OpenAI 兼容的 API 服务：DeepSeek、智谱、月之暗面、本地 Ollama 等。修改 Base URL 即可。" />
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 2: 隐私与安全
 * ════════════════════════════════════════════ */
function TabPrivacy({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const update = (privacy: Partial<AppSettings['privacy']>) =>
    onChange({ ...settings, privacy: { ...settings.privacy, ...privacy } })

  return (
    <div>
      <PageTitle title="隐私与安全" desc="控制发送给大模型的内容脱敏与可见性" />
      <Section>
        <Toggle label="发送前脱敏" checked={settings.privacy.sanitizeEnabled}
          desc="自动屏蔽聊天文本中的手机号、邮箱、身份证号等敏感信息"
          onChange={(v) => update({ sanitizeEnabled: v })} />
        <div className="border-t border-gray-700/40 my-1" />
        <Toggle label="透明模式" checked={settings.privacy.transparentMode}
          desc="分析前显示即将发送给模型的完整内容，便于审查"
          onChange={(v) => update({ transparentMode: v })} />
      </Section>
      <HintBox type="info" text="开启脱敏后，手机号将替换为 [手机号]，邮箱替换为 [邮箱]，身份证/银行卡/固话/IP/链接等均会自动遮蔽。脱敏在本地完成，原始文本不会离开你的电脑。" />
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 3: 快捷键
 * ════════════════════════════════════════════ */
function TabHotkeys({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const [recording, setRecording] = useState(false)
  const [draftKeys, setDraftKeys] = useState('')
  const recorderRef = useRef<HTMLDivElement>(null)

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!recording) return
    e.preventDefault()
    e.stopPropagation()
    // Esc 取消录制
    if (e.key === 'Escape') {
      setRecording(false)
      setDraftKeys('')
      return
    }
    const parts: string[] = []
    if (e.ctrlKey) parts.push('Ctrl')
    if (e.altKey) parts.push('Alt')
    if (e.shiftKey) parts.push('Shift')
    const key = e.key
    // 仅修饰键 → 显示中间状态
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) {
      setDraftKeys(parts.join('+') + '+…')
      return
    }
    const keyName = key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key
    parts.push(keyName)
    const combo = parts.join('+')
    onChange({ ...settings, hotkeys: { ...settings.hotkeys, analyze: combo } })
    setRecording(false)
    setDraftKeys('')
  }

  return (
    <div>
      <PageTitle title="快捷键" desc="自定义全局快捷键绑定" />
      <Section>
        <div>
          <label className="text-xs text-eq-muted block mb-1">触发分析</label>
          <div
            ref={recorderRef}
            tabIndex={0}
            onClick={() => { setRecording(true); setDraftKeys(''); recorderRef.current?.focus() }}
            onKeyDown={handleKeyDown}
            onBlur={() => { setRecording(false); setDraftKeys('') }}
            className={`w-full text-sm px-3 py-2.5 rounded-lg border outline-none transition cursor-pointer select-none
              ${recording
                ? 'bg-eq-primary/10 border-eq-primary text-eq-primary'
                : 'bg-gray-700/60 border-gray-600 text-eq-text hover:border-eq-primary/50'}`}
          >
            {recording
              ? (draftKeys || '🎹 请按下快捷键组合…')
              : (settings.hotkeys.analyze
                ? <span className="font-mono tracking-wide">{settings.hotkeys.analyze}</span>
                : <span className="text-eq-muted">未设置，点击录制</span>)}
          </div>
          {recording && (
            <p className="text-[10px] text-eq-muted mt-1">按下组合键后自动保存 · 按 Esc 取消</p>
          )}
        </div>
      </Section>
      <HintBox type="info" text="点击上方区域后按下快捷键即可录制。支持 Alt+S、Ctrl+Shift+A、F2 等组合。Esc（关闭面板）为固定键，不可更改。修改后即时生效。" />
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 4: 采集设置
 * ════════════════════════════════════════════ */
function TabCapture({ settings, sidecarOk }: { settings: AppSettings; sidecarOk: boolean | null }) {
  const [profile, setProfile] = useState<AppProfile | null>(null)
  const [profileLoaded, setProfileLoaded] = useState(false)

  useEffect(() => {
    window.replymate.getActiveProfile()
      .then(p => { setProfile(p); setProfileLoaded(true) })
      .catch(() => setProfileLoaded(true))

    window.replymate.onProfileUpdated(() => {
      window.replymate.getActiveProfile().then(setProfile).catch(() => {})
    })
  }, [])

  const contactRegionInfo = formatRegionCoords(profile?.contactRegion, '联系人名称区域')
  const messageRegionInfo = formatRegionCoords(profile?.messageRegion || profile?.region, '聊天消息区域')
  const dualReady = hasDualRegionCalibration(profile)

  return (
    <div>
      <PageTitle title="采集设置" desc="管理屏幕采集服务与聊天区域标定" />

      {/* 当前匹配的应用 */}
      <Section title="当前匹配应用">
        {!profileLoaded ? (
          <span className="text-eq-muted text-sm">加载中…</span>
        ) : profile ? (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <div className="w-2.5 h-2.5 rounded-full bg-eq-success" />
              <span className="text-sm font-medium">{profile.name || '未命名'}</span>
              <span className="text-eq-muted text-xs">进程: {profile.processName || '-'}</span>
            </div>
            {contactRegionInfo && (
              <p className="text-eq-muted text-xs pl-5">👤 {contactRegionInfo}</p>
            )}
            {messageRegionInfo && (
              <p className="text-eq-muted text-xs pl-5">💬 {messageRegionInfo}</p>
            )}
            {profile.windowBinding?.processName && (
              <p className="text-eq-muted text-xs pl-5">
                🪟 已绑定窗口: {profile.windowBinding.processName}
                {profile.windowBinding.className ? ` / ${profile.windowBinding.className}` : ''}
              </p>
            )}
            <p className="text-eq-muted text-xs pl-5">
              {dualReady ? '✅ 已完成双区域标定' : '⚠ 当前仍是旧版单区域或未完整标定，建议重新标定'}
            </p>
            {profile.createdAt && (
              <p className="text-eq-muted text-xs pl-5">🕐 标定于 {new Date(profile.createdAt).toLocaleString('zh-CN')}</p>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <div className="w-2.5 h-2.5 rounded-full bg-gray-500" />
            <span className="text-eq-muted text-sm">尚未完成标定，请点击下方按钮开始两步标定</span>
          </div>
        )}
      </Section>

      {/* Sidecar 状态 */}
      <Section title="Sidecar 服务状态">
        <div className="flex items-center gap-3">
          <div className={`w-2.5 h-2.5 rounded-full ${sidecarOk ? 'bg-eq-success' : sidecarOk === false ? 'bg-eq-danger' : 'bg-yellow-500 animate-pulse'}`} />
          <span className="text-sm">
            {sidecarOk === null ? '检测中…' : sidecarOk ? '已连接' : '未连接'}
          </span>
          <span className="text-eq-muted text-xs">端口 {settings.sidecarPort}</span>
        </div>
        {sidecarOk === false && (
          <p className="text-eq-danger text-xs mt-2 bg-red-900/20 rounded-lg p-2">
            Sidecar 服务未运行。请检查 Python 环境配置或重启应用。
          </p>
        )}
      </Section>

      {/* 区域标定 */}
      <Section title="双区域标定">
        <p className="text-eq-muted text-xs mb-3">
          按引导分两步完成：先框选联系人名称区域，再框选聊天消息区域。ReplyMate 会自动绑定当前聊天窗口，并优先保存相对坐标。
        </p>
        <button
          onClick={() => window.replymate.openRegionSelector()}
          className="px-5 py-2.5 bg-eq-primary hover:bg-eq-secondary rounded-lg text-sm transition font-medium"
        >
          📐 开始两步标定 / 重新标定
        </button>
      </Section>
      <HintBox type="info" text="新版标定会先保存联系人识别区域，再保存消息识别区域；旧配置仍可兼容使用，但为了自动切换联系人更稳定，建议重新标定一次。" />
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 5: 实时监听（Phase 1 新增）
 * ════════════════════════════════════════════ */
function TabRealtime({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const realtime = settings.realtime || { enableRealtimeWatch: false, enableIncrementalOCR: true, enableFastAnalysis: true }

  const update = (patch: Partial<AppSettings['realtime']>) =>
    onChange({ ...settings, realtime: { ...realtime, ...patch } })

  return (
    <div>
      <PageTitle title="实时监听" desc="配置聊天区域自动监测与增量分析功能" />

      <Section title="核心开关">
        <Toggle label="启用实时监听" checked={realtime.enableRealtimeWatch}
          desc="自动监测聊天区域变化，检测到新消息时自动触发分析"
          onChange={(v) => update({ enableRealtimeWatch: v })} />
      </Section>

      <Section title="增量分析">
        <div className={realtime.enableRealtimeWatch ? '' : 'opacity-40 pointer-events-none'}>
          <Toggle label="增量 OCR" checked={realtime.enableIncrementalOCR}
            desc="仅对变化区域进行 OCR，减少资源消耗"
            onChange={(v) => update({ enableIncrementalOCR: v })} />
          <div className="border-t border-gray-700/40 my-1" />
          <Toggle label="快速风险检测" checked={realtime.enableFastAnalysis}
            desc="新消息到达时先用本地规则快速判断风险等级，再触发 LLM 深度分析"
            onChange={(v) => update({ enableFastAnalysis: v })} />
        </div>
        {!realtime.enableRealtimeWatch && (
          <p className="text-[10px] text-eq-muted/60 mt-2">⬆ 需先开启「启用实时监听」才能配置以上选项</p>
        )}
      </Section>

      {!realtime.enableRealtimeWatch && (
        <HintBox type="info" text="实时监听关闭时，仅支持手动热键触发分析。开启后 ReplyMate 将在后台自动监测聊天区域并分析新消息。" />
      )}
      {realtime.enableRealtimeWatch && (
        <HintBox type="warning" text="实时监听会持续截取聊天区域画面。请确保已标定正确区域，并在不需要时关闭以节省资源。" />
      )}
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 6: 标签策略
 * ════════════════════════════════════════════ */
function TabTags({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const tags = settings.tags || []
  const contactTagMap = settings.contactTagMap || {}
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState<Partial<ContactTag>>({})
  const dragIdxRef = useRef<number | null>(null)
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null)
  const [confirmClearBindings, setConfirmClearBindings] = useState(false)

  const PRESET_COLORS = ['#6366f1', '#f59e0b', '#22c55e', '#ec4899', '#ef4444', '#0ea5e9', '#8b5cf6', '#14b8a6', '#f97316', '#64748b']
  const PRESET_ICONS = ['👔', '🤝', '👥', '👨‍👩‍👧', '💕', '🎓', '🏢', '👑', '🎯', '💼', '🧑‍💻', '🌟', '🤗', '😎', '🦊']

  const startEdit = (tag: ContactTag) => {
    setEditingId(tag.id)
    setEditDraft({ name: tag.name, icon: tag.icon, color: tag.color, promptDirective: tag.promptDirective })
  }

  const cancelEdit = () => {
    setEditingId(null)
    setEditDraft({})
  }

  const saveEdit = () => {
    if (!editingId || !editDraft.name?.trim()) return
    const newTags = tags.map(t =>
      t.id === editingId
        ? { ...t, name: editDraft.name!.trim(), icon: editDraft.icon || t.icon, color: editDraft.color || t.color, promptDirective: editDraft.promptDirective || t.promptDirective }
        : t
    )
    onChange({ ...settings, tags: newTags })
    cancelEdit()
  }

  const addTag = () => {
    const newTag: ContactTag = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: '新标签',
      icon: '🏷',
      color: PRESET_COLORS[tags.length % PRESET_COLORS.length],
      promptDirective: '当前对话对象是……（描述关系类型）\n沟通策略：……（描述语气和注意事项）\n三条回复风格要求：\n- 第1条"风格A"：……\n- 第2条"风格B"：……\n- 第3条"风格C"：……',
      isPreset: false,
      createdAt: Date.now(),
    }
    const newTags = [...tags, newTag]
    onChange({ ...settings, tags: newTags })
    startEdit(newTag)
  }

  const deleteTag = (id: string) => {
    const tag = tags.find(t => t.id === id)
    if (tag?.isPreset) return
    onChange({ ...settings, tags: tags.filter(t => t.id !== id) })
    if (editingId === id) cancelEdit()
  }

  /* ── 拖拽排序 ── */
  const handleDragEnd = () => { setDragOverIdx(null); dragIdxRef.current = null }

  const handleDrop = (toIdx: number) => {
    const fromIdx = dragIdxRef.current
    if (fromIdx !== null && fromIdx !== toIdx) {
      const newTags = [...tags]
      const [moved] = newTags.splice(fromIdx, 1)
      newTags.splice(toIdx, 0, moved)
      onChange({ ...settings, tags: newTags })
    }
    handleDragEnd()
  }

  /* ── 联系人绑定管理 ── */
  const removeBinding = (key: string) => {
    const newMap = { ...contactTagMap }
    delete newMap[key]
    onChange({ ...settings, contactTagMap: newMap })
  }

  const PROC_NAMES: Record<string, string> = {
    'WeChat.exe': '微信', 'wechat.exe': '微信',
    'QQ.exe': 'QQ', 'DingTalk.exe': '钉钉', 'dingtalk.exe': '钉钉',
    'Telegram.exe': 'TG', 'Lark.exe': '飞书', 'lark.exe': '飞书',
    'Feishu.exe': '飞书', 'feishu.exe': '飞书',
    'Teams.exe': 'Teams', 'Slack.exe': 'Slack', 'Discord.exe': 'Discord',
  }

  return (
    <div>
      <PageTitle title="标签策略" desc="为不同聊天对象设置沟通策略，拖拽可调整顺序" />

      {/* 标签列表（可拖拽排序） */}
      <div className="space-y-1 mb-4">
        {tags.map((tag, idx) => (
          <div key={tag.id}
            draggable={editingId !== tag.id}
            onDragStart={() => { dragIdxRef.current = idx }}
            onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOverIdx(idx) }}
            onDrop={() => handleDrop(idx)}
            onDragEnd={handleDragEnd}
          >
            {/* 拖拽放置指示线 */}
            {dragOverIdx === idx && dragIdxRef.current !== null && dragIdxRef.current !== idx && (
              <div className="h-0.5 bg-eq-primary rounded-full mx-2 mb-0.5" />
            )}

            {editingId === tag.id ? (
              /* ── 编辑态 ── */
              <div className="bg-gray-800/50 rounded-xl p-4 space-y-3 border border-eq-primary/30">
                <div className="flex gap-3 items-start">
                  <div className="flex-1">
                    <label className="text-xs text-eq-muted block mb-1">标签名</label>
                    <input
                      type="text"
                      value={editDraft.name || ''}
                      onChange={(e) => setEditDraft(d => ({ ...d, name: e.target.value }))}
                      maxLength={10}
                      className="w-full bg-gray-700/60 text-eq-text text-sm px-3 py-2 rounded-lg
                        border border-gray-600 focus:border-eq-primary outline-none transition"
                      autoFocus
                    />
                  </div>
                </div>

                <div>
                  <label className="text-xs text-eq-muted block mb-1.5">图标</label>
                  <div className="flex flex-wrap gap-1.5">
                    {PRESET_ICONS.map(icon => (
                      <button key={icon}
                        onClick={() => setEditDraft(d => ({ ...d, icon }))}
                        className={`w-8 h-8 rounded-lg flex items-center justify-center text-base transition
                          ${editDraft.icon === icon
                            ? 'bg-eq-primary/30 ring-2 ring-eq-primary'
                            : 'bg-gray-700/40 hover:bg-gray-700/60'}`}
                      >{icon}</button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-xs text-eq-muted block mb-1.5">颜色</label>
                  <div className="flex flex-wrap gap-1.5">
                    {PRESET_COLORS.map(color => (
                      <button key={color}
                        onClick={() => setEditDraft(d => ({ ...d, color }))}
                        className={`w-7 h-7 rounded-full transition border-2
                          ${editDraft.color === color ? 'border-white scale-110' : 'border-transparent hover:scale-105'}`}
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-xs text-eq-muted block mb-1">沟通策略提示词</label>
                  <textarea
                    value={editDraft.promptDirective || ''}
                    onChange={(e) => setEditDraft(d => ({ ...d, promptDirective: e.target.value }))}
                    rows={7}
                    placeholder="示例：&#10;当前对话对象是用户的好友。&#10;沟通策略：轻松随意，可以开玩笑……&#10;三条回复风格要求：&#10;- 第1条&quot;正经回复&quot;：认真回应对方……&#10;- 第2条&quot;抖机灵&quot;：幽默调侃……&#10;- 第3条&quot;怼回去&quot;：用玩笑反击……"
                    className="w-full bg-gray-700/60 text-eq-text text-xs px-3 py-2 rounded-lg
                      border border-gray-600 focus:border-eq-primary outline-none transition resize-none leading-relaxed"
                  />
                  <p className="text-[10px] text-eq-muted mt-0.5">此内容将作为【对象策略】注入到 AI 系统提示词中</p>
                </div>

                <div className="flex gap-2 pt-1">
                  <button onClick={saveEdit}
                    className="px-4 py-1.5 bg-eq-primary hover:bg-eq-secondary rounded-lg text-xs transition font-medium">
                    保存
                  </button>
                  <button onClick={cancelEdit}
                    className="px-4 py-1.5 bg-gray-700 hover:bg-gray-600 rounded-lg text-xs transition">
                    取消
                  </button>
                </div>
              </div>
            ) : (
              /* ── 展示态（含拖拽手柄） ── */
              <div className="bg-gray-800/50 rounded-xl px-3 py-3 flex items-center gap-2.5 group hover:bg-gray-800/70 transition cursor-grab active:cursor-grabbing">
                <span className="text-eq-muted/40 group-hover:text-eq-muted/70 text-sm select-none flex-shrink-0">⠿</span>
                <span className="text-xl w-7 text-center flex-shrink-0">{tag.icon}</span>
                <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: tag.color }} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-eq-text">{tag.name}</span>
                    {tag.isPreset && <span className="text-[9px] text-eq-muted bg-gray-700 px-1.5 py-0.5 rounded">预设</span>}
                  </div>
                  <p className="text-[11px] text-eq-muted truncate mt-0.5">{tag.promptDirective}</p>
                </div>
                <div className="flex gap-1.5 opacity-0 group-hover:opacity-100 transition flex-shrink-0">
                  <button onClick={(e) => { e.stopPropagation(); startEdit(tag) }}
                    className="text-eq-muted hover:text-eq-primary text-xs px-2 py-1 rounded transition">
                    ✏️ 编辑
                  </button>
                  {!tag.isPreset && (
                    pendingDeleteId === tag.id ? (
                      <div className="flex gap-1 items-center">
                        <button onClick={(e) => { e.stopPropagation(); deleteTag(tag.id); setPendingDeleteId(null) }}
                          className="text-eq-danger text-[10px] px-2 py-1 rounded bg-red-900/30 transition font-medium">
                          确认删除
                        </button>
                        <button onClick={(e) => { e.stopPropagation(); setPendingDeleteId(null) }}
                          className="text-eq-muted text-[10px] px-1.5 py-1 rounded transition">
                          取消
                        </button>
                      </div>
                    ) : (
                      <button onClick={(e) => { e.stopPropagation(); setPendingDeleteId(tag.id) }}
                        className="text-eq-muted hover:text-eq-danger text-xs px-2 py-1 rounded transition">
                        🗑 删除
                      </button>
                    )
                  )}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* 新增按钮 */}
      <button onClick={addTag}
        className="w-full py-2.5 border-2 border-dashed border-gray-600 hover:border-eq-primary
          rounded-xl text-sm text-eq-muted hover:text-eq-primary transition flex items-center justify-center gap-2">
        <span>＋</span> 添加自定义标签
      </button>

      <HintBox type="info" text="选择标签后，AI 分析时会自动根据对象策略调整回复风格。在悬浮球上右键可快速切换标签。预设标签可编辑策略但不可删除。" />

      {/* 联系人标签记忆（始终显示） */}
      <div className="mt-6 mb-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-xs font-medium text-eq-muted uppercase tracking-wider">联系人标签记忆</h3>
            <p className="text-[10px] text-eq-muted mt-0.5">在悬浮球上选择标签时自动记住，下次聊天自动匹配</p>
          </div>
          {Object.keys(contactTagMap).length > 0 && (
            confirmClearBindings ? (
              <div className="flex gap-1.5 items-center">
                <button
                  onClick={() => { onChange({ ...settings, contactTagMap: {} }); setConfirmClearBindings(false) }}
                  className="text-[10px] text-eq-danger bg-red-900/30 px-2 py-1 rounded font-medium transition">
                  确认清空
                </button>
                <button
                  onClick={() => setConfirmClearBindings(false)}
                  className="text-[10px] text-eq-muted px-1.5 py-1 rounded transition">
                  取消
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmClearBindings(true)}
                className="text-[10px] text-eq-muted hover:text-eq-danger transition px-2 py-1 rounded hover:bg-gray-700/30">
                清空全部
              </button>
            )
          )}
        </div>
      </div>

      {Object.keys(contactTagMap).length === 0 ? (
        <div className="bg-gray-800/50 rounded-xl p-4 text-center">
          <p className="text-[11px] text-eq-muted">暂无绑定记录</p>
          <p className="text-[10px] text-eq-muted/60 mt-1">
            使用方法：打开聊天窗口 → 右键悬浮球 → 选择标签，即可自动记住该联系人的标签
          </p>
        </div>
      ) : (
        <div className="bg-gray-800/50 rounded-xl p-3 space-y-1">
          {Object.entries(contactTagMap).map(([key, tagId]) => {
            const sepIdx = key.indexOf('|')
            const proc = sepIdx >= 0 ? key.slice(0, sepIdx) : ''
            const name = sepIdx >= 0 ? key.slice(sepIdx + 1) : key
            const tag = tags.find(t => t.id === tagId)
            return (
              <div key={key} className="flex items-center gap-2 py-1.5 px-1.5 group rounded-lg hover:bg-gray-700/30 transition">
                <span className="text-sm text-eq-text font-medium truncate">{name}</span>
                <span className="text-[10px] text-eq-muted flex-shrink-0">({PROC_NAMES[proc] || proc.replace(/\.exe$/i, '')})</span>
                {tag ? (
                  <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded-md ml-auto flex-shrink-0"
                    style={{ backgroundColor: tag.color + '25', color: tag.color }}>
                    {tag.icon} {tag.name}
                  </span>
                ) : (
                  <span className="text-[10px] text-eq-muted/50 ml-auto flex-shrink-0">标签已删除</span>
                )}
                <button onClick={() => removeBinding(key)}
                  className="text-eq-muted hover:text-eq-danger text-xs opacity-0 group-hover:opacity-100 transition flex-shrink-0">✕</button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 7: 悬浮面板设置
 * ════════════════════════════════════════════ */
function TabOverlay({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const overlay = settings.overlay
  // 使用本地 state 允许自由输入，失焦或回车时校验并提交
  const [widthDraft, setWidthDraft] = useState(String(overlay.width))
  const [heightDraft, setHeightDraft] = useState(String(overlay.height))

  // 当外部 settings 变化时同步草稿
  useEffect(() => { setWidthDraft(String(overlay.width)) }, [overlay.width])
  useEffect(() => { setHeightDraft(String(overlay.height)) }, [overlay.height])

  const commitWidth = () => {
    const v = parseInt(widthDraft, 10)
    if (!isNaN(v)) {
      const clamped = Math.max(300, Math.min(800, v))
      setWidthDraft(String(clamped))
      if (clamped !== overlay.width) onChange({ ...settings, overlay: { ...overlay, width: clamped } })
    } else {
      setWidthDraft(String(overlay.width))
    }
  }
  const commitHeight = () => {
    const v = parseInt(heightDraft, 10)
    if (!isNaN(v)) {
      const clamped = Math.max(300, Math.min(900, v))
      setHeightDraft(String(clamped))
      if (clamped !== overlay.height) onChange({ ...settings, overlay: { ...overlay, height: clamped } })
    } else {
      setHeightDraft(String(overlay.height))
    }
  }

  return (
    <div>
      <PageTitle title="悬浮面板" desc="自定义回复建议悬浮面板的大小与透明度" />
      <Section title="面板尺寸">
        <div>
          <label className="text-xs text-eq-muted block mb-1">宽度（px）<span className="text-eq-muted/60 ml-1">300–800</span></label>
          <input
            type="text" inputMode="numeric"
            value={widthDraft}
            onChange={(e) => setWidthDraft(e.target.value)}
            onBlur={commitWidth}
            onKeyDown={(e) => { if (e.key === 'Enter') commitWidth() }}
            className="w-full bg-gray-700/60 text-eq-text text-sm px-3 py-2 rounded-lg
              border border-gray-600 focus:border-eq-primary outline-none transition"
          />
        </div>
        <div>
          <label className="text-xs text-eq-muted block mb-1">高度（px）<span className="text-eq-muted/60 ml-1">300–900</span></label>
          <input
            type="text" inputMode="numeric"
            value={heightDraft}
            onChange={(e) => setHeightDraft(e.target.value)}
            onBlur={commitHeight}
            onKeyDown={(e) => { if (e.key === 'Enter') commitHeight() }}
            className="w-full bg-gray-700/60 text-eq-text text-sm px-3 py-2 rounded-lg
              border border-gray-600 focus:border-eq-primary outline-none transition"
          />
        </div>
      </Section>

      <Section title="透明度">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-xs text-eq-muted">面板不透明度</label>
            <span className="text-xs text-eq-text font-mono">{Math.round(overlay.opacity * 100)}%</span>
          </div>
          <input
            type="range" min={30} max={100} step={1}
            value={Math.round(overlay.opacity * 100)}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10)
              onChange({ ...settings, overlay: { ...overlay, opacity: v / 100 } })
            }}
            className="w-full accent-[var(--eq-primary)] cursor-pointer"
          />
          <div className="flex justify-between text-[10px] text-eq-muted mt-0.5">
            <span>30%</span><span>100%</span>
          </div>
        </div>
      </Section>

      <HintBox type="info" text="修改后下次弹出面板时生效。宽度建议 360–500，高度建议 400–700。" />
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 8: 应用管理
 * ════════════════════════════════════════════ */
function TabApps({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const customApps: CustomAppConfig[] = settings.customApps || []
  const [editIdx, setEditIdx] = useState<number | null>(null)
  const [draft, setDraft] = useState<Partial<CustomAppConfig>>({})

  /** 内置应用列表（只读展示） */
  const BUILTIN_APPS: { processName: string; displayName: string }[] = [
    { processName: 'wechat.exe / weixin.exe', displayName: '微信' },
    { processName: 'qq.exe',                  displayName: 'QQ' },
    { processName: 'tim.exe',                 displayName: 'TIM' },
    { processName: 'dingtalk.exe / aliim.exe', displayName: '钉钉' },
    { processName: 'wework.exe / wxwork.exe', displayName: '企业微信' },
    { processName: 'feishu.exe / lark.exe',   displayName: '飞书' },
  ]

  const startEdit = (idx: number) => {
    setEditIdx(idx)
    setDraft({ ...customApps[idx] })
  }

  const cancelEdit = () => {
    setEditIdx(null)
    setDraft({})
  }

  const saveEdit = () => {
    if (editIdx === null || !draft.processName?.trim()) return
    const procName = draft.processName.trim().toLowerCase()
    // 确保带 .exe 后缀
    const finalProc = procName.endsWith('.exe') ? procName : procName + '.exe'
    const newApps = [...customApps]
    newApps[editIdx] = {
      processName: finalProc,
      displayName: draft.displayName?.trim() || finalProc.replace(/\.exe$/i, ''),
      needsOcrName: draft.needsOcrName ?? false,
      enabled: draft.enabled ?? true,
    }
    onChange({ ...settings, customApps: newApps })
    cancelEdit()
  }

  const addApp = () => {
    const newApp: CustomAppConfig = {
      processName: '',
      displayName: '',
      needsOcrName: false,
      enabled: true,
    }
    const newApps = [...customApps, newApp]
    onChange({ ...settings, customApps: newApps })
    // 立即进入编辑模式
    setEditIdx(newApps.length - 1)
    setDraft({ ...newApp })
  }

  const deleteApp = (idx: number) => {
    const newApps = customApps.filter((_, i) => i !== idx)
    onChange({ ...settings, customApps: newApps })
    if (editIdx === idx) cancelEdit()
    else if (editIdx !== null && editIdx > idx) setEditIdx(editIdx - 1)
  }

  const toggleApp = (idx: number) => {
    const newApps = [...customApps]
    newApps[idx] = { ...newApps[idx], enabled: !newApps[idx].enabled }
    onChange({ ...settings, customApps: newApps })
  }

  return (
    <div>
      <PageTitle title="应用管理" desc="管理 ReplyMate 监测的聊天应用。内置应用始终生效，也可添加自定义应用。" />

      {/* 内置应用 */}
      <Section title="内置应用（始终启用）">
        <div className="space-y-1.5">
          {BUILTIN_APPS.map((app) => (
            <div key={app.displayName} className="flex items-center gap-3 py-1.5 px-2 rounded-lg bg-gray-700/20">
              <div className="w-2.5 h-2.5 rounded-full bg-eq-success flex-shrink-0" />
              <span className="text-sm font-medium text-eq-text">{app.displayName}</span>
              <span className="text-[10px] text-eq-muted ml-auto">{app.processName}</span>
            </div>
          ))}
        </div>
      </Section>

      {/* 自定义应用 */}
      <Section title="自定义应用">
        {customApps.length === 0 ? (
          <p className="text-eq-muted text-xs text-center py-2">
            暂无自定义应用。点击下方按钮添加其它聊天软件。
          </p>
        ) : (
          <div className="space-y-1.5">
            {customApps.map((app, idx) => (
              <div key={idx}>
                {editIdx === idx ? (
                  /* ── 编辑态 ── */
                  <div className="bg-gray-700/30 rounded-xl p-4 space-y-3 border border-eq-primary/30">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs text-eq-muted block mb-1">进程名 *</label>
                        <input
                          type="text"
                          value={draft.processName || ''}
                          onChange={(e) => setDraft(d => ({ ...d, processName: e.target.value }))}
                          placeholder="例如 telegram.exe"
                          className="w-full bg-gray-700/60 text-eq-text text-sm px-3 py-2 rounded-lg
                            border border-gray-600 focus:border-eq-primary outline-none transition
                            placeholder:text-gray-500"
                          autoFocus
                        />
                        <p className="text-[10px] text-eq-muted mt-0.5">
                          可在任务管理器中查看进程名
                        </p>
                      </div>
                      <div>
                        <label className="text-xs text-eq-muted block mb-1">显示名称</label>
                        <input
                          type="text"
                          value={draft.displayName || ''}
                          onChange={(e) => setDraft(d => ({ ...d, displayName: e.target.value }))}
                          placeholder="例如 Telegram"
                          className="w-full bg-gray-700/60 text-eq-text text-sm px-3 py-2 rounded-lg
                            border border-gray-600 focus:border-eq-primary outline-none transition
                            placeholder:text-gray-500"
                        />
                      </div>
                    </div>

                    <div className="flex items-start gap-3 cursor-pointer py-1 select-none"
                      onClick={() => setDraft(d => ({ ...d, needsOcrName: !d.needsOcrName }))}>
                      <div className={`w-9 h-5 rounded-full relative transition-colors flex-shrink-0 mt-0.5
                        ${draft.needsOcrName ? 'bg-eq-primary' : 'bg-gray-600'}`}>
                        <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform
                          ${draft.needsOcrName ? 'translate-x-4' : 'translate-x-0.5'}`} />
                      </div>
                      <div>
                        <span className="text-sm">OCR 识别联系人</span>
                        <p className="text-xs text-eq-muted mt-0.5">
                          当窗口标题不包含联系人名称时（如微信），需要通过 OCR 识别。若窗口标题已包含联系人名则无需开启。
                        </p>
                      </div>
                    </div>

                    <div className="flex gap-2 pt-1">
                      <button onClick={saveEdit}
                        disabled={!draft.processName?.trim()}
                        className="px-4 py-1.5 bg-eq-primary hover:bg-eq-secondary rounded-lg text-xs transition
                          font-medium disabled:opacity-40 disabled:cursor-not-allowed">
                        保存
                      </button>
                      <button onClick={() => {
                        // 如果是新增但未保存过，直接删除
                        if (!customApps[editIdx!]?.processName) deleteApp(editIdx!)
                        cancelEdit()
                      }}
                        className="px-4 py-1.5 bg-gray-700 hover:bg-gray-600 rounded-lg text-xs transition">
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  /* ── 展示态 ── */
                  <div className="flex items-center gap-2.5 py-2.5 px-3 rounded-xl bg-gray-700/20 group hover:bg-gray-700/30 transition">
                    <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 cursor-pointer
                      ${app.enabled ? 'bg-eq-success' : 'bg-gray-500'}`}
                      onClick={() => toggleApp(idx)}
                      title={app.enabled ? '点击停用' : '点击启用'}
                    />
                    <span className={`text-sm font-medium ${app.enabled ? 'text-eq-text' : 'text-eq-muted line-through'}`}>
                      {app.displayName || app.processName}
                    </span>
                    <span className="text-[10px] text-eq-muted">{app.processName}</span>
                    {app.needsOcrName && (
                      <span className="text-[9px] text-blue-400 bg-blue-900/20 px-1.5 py-0.5 rounded">OCR</span>
                    )}
                    <div className="flex gap-1.5 ml-auto opacity-0 group-hover:opacity-100 transition flex-shrink-0">
                      <button onClick={() => startEdit(idx)}
                        className="text-eq-muted hover:text-eq-primary text-xs px-2 py-1 rounded transition">
                        ✏️ 编辑
                      </button>
                      <button onClick={() => deleteApp(idx)}
                        className="text-eq-muted hover:text-eq-danger text-xs px-2 py-1 rounded transition">
                        🗑 删除
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* 新增按钮 */}
      <button onClick={addApp}
        className="w-full py-2.5 border-2 border-dashed border-gray-600 hover:border-eq-primary
          rounded-xl text-sm text-eq-muted hover:text-eq-primary transition flex items-center justify-center gap-2">
        <span>＋</span> 添加自定义应用
      </button>

      <HintBox type="info" text="添加自定义应用后，ReplyMate 将自动检测该应用窗口并支持标定与分析。进程名可在 Windows 任务管理器 → 详细信息 中找到。" />
      <HintBox type="warning" text="自定义应用需要完成区域标定后才能正常使用分析功能。添加后请切换到对应应用窗口并在「采集设置」中完成标定。" />
    </div>
  )
}

/* ════════════════════════════════════════════
 *  Tab 9: 高级设置
 * ════════════════════════════════════════════ */
function TabAdvanced({ settings, onChange }: { settings: AppSettings; onChange: (s: AppSettings) => void }) {
  const [appVersion, setAppVersion] = useState('...')
  const [logPath, setLogPath] = useState('')
  const [updateStatus, setUpdateStatus] = useState<'idle' | 'checking' | 'available' | 'uptodate' | 'error'>('idle')

  useEffect(() => {
    window.replymate.getAppVersion?.().then((v: string) => setAppVersion(v)).catch(() => {})
    window.replymate.getLogPath?.().then((p: string) => setLogPath(p)).catch(() => {})
  }, [])

  const handleCheckUpdate = async () => {
    setUpdateStatus('checking')
    try {
      const result = await window.replymate.checkForUpdates?.()
      if (result?.ok && result.updateInfo) {
        setUpdateStatus('available')
      } else {
        setUpdateStatus('uptodate')
      }
    } catch {
      setUpdateStatus('error')
    }
    setTimeout(() => setUpdateStatus('idle'), 5000)
  }

  return (
    <div>
      <PageTitle title="高级设置" desc="Python 环境、服务端口、版本管理" />

      <Section title="关于 ReplyMate">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-medium">ReplyMate</div>
            <div className="text-xs text-eq-muted mt-1">版本 {appVersion} · 实时对话辅助助手</div>
          </div>
          <button
            onClick={handleCheckUpdate}
            disabled={updateStatus === 'checking'}
            className="px-3 py-1.5 text-xs rounded-lg bg-gray-700 hover:bg-gray-600 transition disabled:opacity-50"
          >
            {updateStatus === 'checking' ? '检查中…' :
             updateStatus === 'available' ? '🎉 有新版本' :
             updateStatus === 'uptodate' ? '✓ 已是最新' :
             updateStatus === 'error' ? '检查失败' :
             '检查更新'}
          </button>
        </div>
        {logPath && (
          <div className="text-xs text-eq-muted mt-2">
            📁 日志目录：<span className="text-eq-text/70 select-all">{logPath}</span>
          </div>
        )}
      </Section>

      <Section title="Python 环境">
        <Field label="Python 路径" value={settings.pythonPath}
          placeholder="留空则自动检测 Conda 环境（推荐）"
          onChange={(v) => onChange({ ...settings, pythonPath: v })} />
        <Field label="Sidecar 端口" value={String(settings.sidecarPort)}
          placeholder="18960"
          onChange={(v) => {
            const port = parseInt(v, 10)
            if (!isNaN(port) && port > 0 && port < 65536) {
              onChange({ ...settings, sidecarPort: port })
            }
          }} />
      </Section>
      <HintBox type="warning" text="修改 Python 路径或端口后，需重启 ReplyMate 才能生效。" />
    </div>
  )
}

/* ════════════════════════════════════════════
 *  共用子组件
 * ════════════════════════════════════════════ */

function PageTitle({ title, desc }: { title: string; desc: string }) {
  return (
    <div className="mb-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-eq-muted text-xs mt-1">{desc}</p>
    </div>
  )
}

function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div className="mb-4">
      {title && <h3 className="text-xs font-medium text-eq-muted mb-2 uppercase tracking-wider">{title}</h3>}
      <div className="bg-gray-800/50 rounded-xl p-4 space-y-3">{children}</div>
    </div>
  )
}

function Field({ label, value, onChange, type = 'text', placeholder }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string
}) {
  return (
    <div>
      <label className="text-xs text-eq-muted block mb-1">{label}</label>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-gray-700/60 text-eq-text text-sm px-3 py-2 rounded-lg
          border border-gray-600 focus:border-eq-primary outline-none transition
          placeholder:text-gray-500"
      />
    </div>
  )
}

function Toggle({ label, desc, checked, onChange }: {
  label: string; desc?: string; checked: boolean; onChange: (v: boolean) => void
}) {
  return (
    <div className="flex items-start gap-3 cursor-pointer py-1 select-none" onClick={() => onChange(!checked)}>
      <div className={`w-9 h-5 rounded-full relative transition-colors flex-shrink-0 mt-0.5
        ${checked ? 'bg-eq-primary' : 'bg-gray-600'}`}>
        <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform
          ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
      </div>
      <div>
        <span className="text-sm">{label}</span>
        {desc && <p className="text-xs text-eq-muted mt-0.5">{desc}</p>}
      </div>
    </div>
  )
}

function HintBox({ type, text }: { type: 'info' | 'warning'; text: string }) {
  const styles = type === 'warning'
    ? 'bg-yellow-900/20 border-yellow-700/40 text-yellow-300'
    : 'bg-blue-900/20 border-blue-700/40 text-blue-300'
  return (
    <div className={`mt-3 rounded-lg border px-3 py-2.5 text-xs leading-relaxed ${styles}`}>
      {type === 'warning' ? '⚠ ' : 'ℹ '}{text}
    </div>
  )
}

