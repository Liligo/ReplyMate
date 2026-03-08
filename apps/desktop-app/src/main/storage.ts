/**
 * 本地存储（electron-store）
 * 保存：用户设置、应用 Profile（区域标定）、对象档案
 */
import Store from 'electron-store'

interface ContactTag {
  id: string
  name: string
  color: string
  icon: string
  promptDirective: string
  isPreset: boolean
  createdAt: number
}

interface AppSettings {
  llm: {
    baseUrl: string
    apiKey: string
    model: string
  }
  privacy: {
    sanitizeEnabled: boolean
    transparentMode: boolean
  }
  hotkeys: {
    analyze: string
  }
  sidecarPort: number
  pythonPath: string
  // Phase 1 新增
  realtime: {
    enableRealtimeWatch: boolean
    enableIncrementalOCR: boolean
    enableFastAnalysis: boolean
  }
  overlay: {
    width: number
    height: number
    opacity: number
  }
  tags: ContactTag[]
  contactTagMap: Record<string, string>
  customApps: Array<{
    processName: string
    displayName: string
    needsOcrName: boolean
    enabled: boolean
  }>
}

/* ── 9 个预设标签 ── */
const PRESET_TAGS: ContactTag[] = [
  {
    id: 'preset-leader',
    name: '上级/领导',
    icon: '👔',
    color: '#6366f1',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的上级或领导。
沟通策略：语气恭敬但不卑微，体现执行力与担当，避免推诿。措辞用"收到""我来跟进""已安排"等正向承接。如需反馈问题，先肯定方向再委婉说明困难。
三条回复风格要求：
- 第1条"接受执行"：积极承接指令，展现可靠执行力
- 第2条"请示确认"：在执行前确认关键细节或资源需求，体现严谨
- 第3条"建设性反馈"：肯定大方向的同时，委婉提出补充建议或风险提示`
  },
  {
    id: 'preset-client',
    name: '甲方/客户',
    icon: '🤝',
    color: '#f59e0b',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的客户或甲方。
沟通策略：极度专业，强调价值交付和可控进度。使用"我们将确保…""已为您安排…"等服务型措辞。遇到不合理需求时不直接拒绝，而是给出替代方案并说明原因。
三条回复风格要求：
- 第1条"专业承接"：展示专业能力，让客户感到被重视和放心
- 第2条"管理预期"：温和地对齐期望、明确边界或时间节点
- 第3条"增值建议"：主动提供额外方案或优化建议，超出预期`
  },
  {
    id: 'preset-colleague',
    name: '同事/平级',
    icon: '👥',
    color: '#22c55e',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的同事或平级。
沟通策略：平等协商，就事论事。语气轻松但专业，可以直接表达不同意见但要给出理由。善用"我的想法是…""我们可以这样试试…"等协商式表达。
三条回复风格要求：
- 第1条"积极配合"：表达支持和协作意愿，推进事项落地
- 第2条"坦诚讨论"：直接表达自己的看法或疑虑，就事论事
- 第3条"轻松调侃"：适当幽默化解紧张气氛，拉近距离`
  },
  {
    id: 'preset-family',
    name: '家人/长辈',
    icon: '👨‍👩‍👧',
    color: '#ec4899',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的家人或长辈。
沟通策略：温和耐心，情感优先于逻辑。即使观点不同，也先表达理解再温和引导。多用"您说得对""我理解您的想法"等共情表达。避免说教或反驳口吻。
三条回复风格要求：
- 第1条"暖心回应"：表达关心和爱意，让家人感到温暖和被重视
- 第2条"温和引导"：不否定对方的同时，柔和地表达自己的想法或建议
- 第3条"撒娇卖萌"：用俏皮亲昵的语气化解分歧或表达态度，适当示弱`
  },
  {
    id: 'preset-partner',
    name: '伴侣/亲密',
    icon: '💕',
    color: '#ef4444',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的伴侣或亲密关系。
沟通策略：共情优先，先处理情绪再处理事情。感受到对方负面情绪时先认可情绪（"我能感受到你不开心"），再讨论具体事项。回复风格可以温暖、有安全感，也可以俏皮、有情趣。适当使用 emoji 和亲昵称呼。
三条回复风格要求：
- 第1条"甜蜜回应"：温柔体贴、充满爱意，让对方感到被在乎和珍惜
- 第2条"走心共情"：认真回应对方的情绪和感受，展现理解与陪伴
- 第3条"幽默化解"：用俏皮可爱的方式回应，活跃气氛或巧妙化解小矛盾`
  },
  {
    id: 'preset-junior',
    name: '下属/后辈',
    icon: '🎓',
    color: '#0ea5e9',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的下属或后辈。
沟通策略：给予指导但保持尊重，不居高临下。肯定对方付出后再提出改进建议。用"做得不错，如果能…会更好""我建议可以…"等鼓励式措辞。
三条回复风格要求：
- 第1条"肯定鼓励"：先看到对方的优点和努力，给予正向激励
- 第2条"指导建议"：基于经验给出具体可执行的改进方向
- 第3条"共同探讨"：以平等姿态邀请对方一起思考方案，激发主动性`
  },
  {
    id: 'preset-bestie',
    name: '好友/死党',
    icon: '🎉',
    color: '#f97316',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的好朋友或死党，关系亲密且默契，平时经常开玩笑。
沟通策略：真实自然，不需要客套。可以直说、互怼、抖机灵。朋友之间的"损"是亲近的表现，但遇到对方真正需要支持时要认真对待。语气随意口语化，适当使用网络梗、emoji、缩写。
三条回复风格要求：
- 第1条"正经回复"：认真、真诚地回应对方，该走心时走心
- 第2条"抖机灵"：用梗、段子、俏皮话回应，制造笑点和互动感
- 第3条"互怼模式"：用夸张或反讽的方式调侃回去，越损越亲的风格`
  },
  {
    id: 'preset-acquaintance',
    name: '普通朋友',
    icon: '😊',
    color: '#64748b',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的普通朋友或社交熟人，关系友好但没有特别亲密。
沟通策略：友善得体、保持分寸。比同事更轻松但比死党更克制，不宜过度亲昵也不需要太正式。表达善意和兴趣，但注意社交边界。适度回应，不过分热情也不冷淡。
三条回复风格要求：
- 第1条"友善回应"：礼貌热情地回应，展现亲和力和社交好感
- 第2条"适度关心"：表达恰到好处的关注和善意，不逾矩
- 第3条"轻松闲聊"：自然延续话题或引出新话题，保持愉快的对话氛围`
  },
  {
    id: 'preset-mentor',
    name: '老师/导师',
    icon: '📚',
    color: '#8b5cf6',
    isPreset: true,
    createdAt: 0,
    promptDirective: `当前对话对象是用户的老师、导师或学术前辈。
沟通策略：尊重但不畏惧，体现求知态度和独立思考。表达感谢和尊重的同时，展示自己的思考过程和进展。遇到不同观点时以"请教"姿态讨论而非直接反驳。善用"我的理解是…不知道是否准确""想请教一下…"等措辞。
三条回复风格要求：
- 第1条"虚心请教"：真诚表达感谢和求知态度，体现对老师的尊重
- 第2条"展示思考"：汇报自己的思路和进展，在请教的同时展现独立性
- 第3条"学术探讨"：以讨论的姿态提出自己的想法或不同观点，有理有据`
  },
]

const defaultSettings: AppSettings = {
  llm: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    supportsVision: undefined,
  },
  privacy: {
    sanitizeEnabled: true,
    transparentMode: false
  },
  hotkeys: {
    analyze: 'Alt+S',
  },
  sidecarPort: 18960,
  pythonPath: '',
  realtime: {
    enableRealtimeWatch: false,
    enableIncrementalOCR: true,
    enableFastAnalysis: true,
  },
  overlay: {
    width: 420,
    height: 560,
    opacity: 0.95,
  },
  tags: [...PRESET_TAGS],
  contactTagMap: {},
  customApps: [],
}

export const store = new Store({
  name: 'replymate-config',
  defaults: {
    settings: defaultSettings,
    activeProfile: null as any,
    profiles: [] as any[]
  }
})

export function getSettings(): AppSettings {
  const raw = store.get('settings') as Partial<AppSettings> | undefined
  // 始终与默认值深合并 — 防止旧版 store 缺少字段导致运行时 undefined
  // tags 特殊处理：保留用户排序和编辑，仅补充新增的预设标签
  const rawTags = Array.isArray(raw?.tags) ? raw!.tags : []
  const storedIds = new Set(rawTags.map(t => t.id))
  const missingPresets = PRESET_TAGS.filter(p => !storedIds.has(p.id))
  const mergedTags = rawTags.length > 0 ? [...rawTags, ...missingPresets] : [...PRESET_TAGS]

  return {
    llm: { ...defaultSettings.llm, ...(raw?.llm || {}) },
    privacy: { ...defaultSettings.privacy, ...(raw?.privacy || {}) },
    hotkeys: { ...defaultSettings.hotkeys, ...(raw?.hotkeys || {}) },
    sidecarPort: raw?.sidecarPort ?? defaultSettings.sidecarPort,
    pythonPath: raw?.pythonPath ?? defaultSettings.pythonPath,
    realtime: { ...defaultSettings.realtime, ...(raw?.realtime || {}) },
    overlay: { ...defaultSettings.overlay, ...(raw?.overlay || {}) },
    tags: mergedTags,
    contactTagMap: raw?.contactTagMap ?? {},
    customApps: Array.isArray(raw?.customApps) ? raw!.customApps : [],
  }
}

export function saveSettings(partial: Partial<AppSettings>): void {
  const current = getSettings()
  const merged: AppSettings = {
    llm: { ...current.llm, ...(partial.llm || {}) },
    privacy: { ...current.privacy, ...(partial.privacy || {}) },
    hotkeys: { ...current.hotkeys, ...(partial.hotkeys || {}) },
    sidecarPort: partial.sidecarPort ?? current.sidecarPort,
    pythonPath: partial.pythonPath ?? current.pythonPath,
    realtime: { ...current.realtime, ...(partial.realtime || {}) },
    overlay: { ...current.overlay, ...(partial.overlay || {}) },
    // tags 直接替换（Settings UI 管理完整数组）
    tags: partial.tags ?? current.tags,
    contactTagMap: partial.contactTagMap ?? current.contactTagMap,
    customApps: partial.customApps ?? current.customApps,
  }
  store.set('settings', merged)
}

