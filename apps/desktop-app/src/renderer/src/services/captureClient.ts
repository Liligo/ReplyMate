/**
 * captureClient — 调用 sidecar 截图 + OCR
 */
const SIDECAR_BASE = 'http://127.0.0.1:18960'

export async function captureOCR(region?: any, windowTarget?: any): Promise<{
  ok: boolean
  text?: string
  annotatedText?: string
  confidence?: number
  imageBase64?: string
  error?: string
}> {
  try {
    // 构建请求体，支持两种区域类型
    const regionData = region || { type: 'screen_absolute', left: 0, top: 0, width: 800, height: 600 }

    const resp = await fetch(`${SIDECAR_BASE}/capture/ocr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'capture_ocr',
        target: {
          window: windowTarget || {},
          region: regionData
        },
        options: { maxLinesHint: 40, languageHint: 'ch' }
      }),
      signal: AbortSignal.timeout(15_000)
    })

    const data = await resp.json()
    if (data.ok && data.capture) {
      return {
        ok: true,
        text: data.capture.text,
        annotatedText: data.capture.annotatedText,
        confidence: data.capture.confidence,
        imageBase64: data.capture.imageBase64,
      }
    }
    return { ok: false, error: data.message || 'OCR 失败' }
  } catch (err: any) {
    return { ok: false, error: `Sidecar 连接失败: ${err.message}` }
  }
}

export async function checkSidecarHealth(): Promise<boolean> {
  try {
    const resp = await fetch(`${SIDECAR_BASE}/health`, { signal: AbortSignal.timeout(3000) })
    return resp.ok
  } catch {
    return false
  }
}

/**
 * 调用 sidecar 专用端点检测联系人名
 * 利用窗口实时位置 + 用户标定区域锚点，精准 OCR 头部横带
 */
export async function detectContactName(
  hwnd: number,
  profileRegion?: any,
): Promise<{ ok: boolean; name: string | null; rawText?: string; error?: string }> {
  try {
    const resp = await fetch(`${SIDECAR_BASE}/window/contact-name`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hwnd, profileRegion: profileRegion || null }),
      signal: AbortSignal.timeout(8_000),
    })
    return await resp.json()
  } catch (err: any) {
    return { ok: false, name: null, error: `Sidecar 连接失败: ${err.message}` }
  }
}

/**
 * 轻量级 pHash 检测联系人区域是否有像素变化（~5ms，不做 OCR）
 * 用于替代盲目 OCR 轮询，仅在变化时才触发完整 OCR
 */
export async function checkContactNameChanged(
  hwnd: number,
  profileRegion?: any,
): Promise<{ ok: boolean; changed: boolean; distance?: number; error?: string }> {
  try {
    const resp = await fetch(`${SIDECAR_BASE}/window/contact-name-changed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hwnd, profileRegion: profileRegion || null }),
      signal: AbortSignal.timeout(3_000),
    })
    return await resp.json()
  } catch (err: any) {
    return { ok: false, changed: false, error: `Sidecar 连接失败: ${err.message}` }
  }
}
