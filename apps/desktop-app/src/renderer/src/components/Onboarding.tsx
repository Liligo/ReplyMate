/**
 * Onboarding — 首次使用引导向导
 * 仅在 API Key 未配置时在设置页顶部显示
 * 三步引导：① 配置 API → ② 选择聊天软件 → ③ 标定区域
 */
import React, { useState } from 'react'

interface OnboardingProps {
  apiKeySet: boolean
  regionSet: boolean
  onDismiss: () => void
}

export default function Onboarding({ apiKeySet, regionSet, onDismiss }: OnboardingProps) {
  const [dismissed, setDismissed] = useState(false)

  if (dismissed) return null

  // 计算当前步骤
  const currentStep = !apiKeySet ? 1 : !regionSet ? 2 : 3

  // 都完成了，自动消失
  if (apiKeySet && regionSet) {
    return null
  }

  const steps = [
    { num: 1, title: '配置 AI 模型', desc: '在"模型配置"中填写 API 地址和密钥', done: apiKeySet },
    { num: 2, title: '标定聊天区域', desc: '打开聊天软件后，点击"标定聊天区域"框选消息区', done: regionSet },
    { num: 3, title: '开始使用', desc: '按 Alt+S 分析对话，获取回复建议', done: false },
  ]

  return (
    <div className="mb-4 bg-gradient-to-r from-blue-900/40 to-purple-900/30 border border-blue-700/40 rounded-xl p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="text-lg">🎉</span>
          <span className="text-sm font-medium">欢迎使用 ReplyMate！</span>
          <span className="text-xs text-eq-muted">完成以下设置即可开始</span>
        </div>
        <button
          onClick={() => { setDismissed(true); onDismiss() }}
          className="text-eq-muted hover:text-eq-text text-xs transition px-2 py-1 rounded hover:bg-gray-700/50"
          title="关闭引导"
        >
          跳过 ✕
        </button>
      </div>

      <div className="flex gap-3">
        {steps.map((step) => (
          <div
            key={step.num}
            className={`flex-1 rounded-lg p-3 border transition-all ${
              step.done
                ? 'bg-green-900/20 border-green-700/40'
                : step.num === currentStep
                  ? 'bg-blue-900/30 border-blue-500/50 ring-1 ring-blue-500/30'
                  : 'bg-gray-800/30 border-gray-700/30 opacity-60'
            }`}
          >
            <div className="flex items-center gap-2 mb-1">
              <span className={`w-5 h-5 rounded-full text-xs flex items-center justify-center font-bold ${
                step.done ? 'bg-green-500 text-white' : step.num === currentStep ? 'bg-blue-500 text-white' : 'bg-gray-600 text-gray-300'
              }`}>
                {step.done ? '✓' : step.num}
              </span>
              <span className={`text-xs font-medium ${step.done ? 'text-green-400' : ''}`}>
                {step.title}
              </span>
            </div>
            <p className="text-[11px] text-eq-muted leading-relaxed ml-7">
              {step.done ? '已完成' : step.desc}
            </p>
          </div>
        ))}
      </div>

      {/* 进度条 */}
      <div className="mt-3 h-1 bg-gray-700 rounded-full overflow-hidden">
        <div
          className="h-full bg-gradient-to-r from-blue-500 to-purple-500 rounded-full transition-all duration-500"
          style={{ width: `${((steps.filter(s => s.done).length) / steps.length) * 100}%` }}
        />
      </div>
    </div>
  )
}
