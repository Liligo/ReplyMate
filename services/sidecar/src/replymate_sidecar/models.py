"""
Pydantic 请求/响应模型（与 Electron 端数据契约对齐）
"""
from __future__ import annotations
from typing import Optional, List
from pydantic import BaseModel


class WindowTarget(BaseModel):
    hwnd: Optional[int] = None
    processName: Optional[str] = None
    windowClass: Optional[str] = None


class RegionCoords(BaseModel):
    type: str = "screen_absolute"
    # screen_absolute 模式（V0.1 默认）
    left: Optional[float] = None
    top: Optional[float] = None
    width: Optional[float] = None
    height: Optional[float] = None
    # relative_to_client 模式（后续版本）
    x: float = 0.0
    y: float = 0.0
    w: float = 1.0
    h: float = 1.0


class CaptureTarget(BaseModel):
    window: WindowTarget = WindowTarget()
    region: RegionCoords = RegionCoords()


class CaptureOptions(BaseModel):
    maxLinesHint: int = 40
    languageHint: str = "ch"
    returnImageDebug: bool = False


class CaptureRequest(BaseModel):
    mode: str = "capture_ocr"
    target: CaptureTarget = CaptureTarget()
    options: CaptureOptions = CaptureOptions()


class CaptureStats(BaseModel):
    elapsedMs: int = 0
    lines: int = 0


class CaptureData(BaseModel):
    text: str = ""
    annotatedText: str = ""  # 带发送者方向标记 [对方]/[我]
    confidence: float = 0.0
    imageBase64: Optional[str] = None  # 聊天截图 JPEG base64（供 VLM 模型理解图片/表情）
    stats: CaptureStats = CaptureStats()


class WindowInfo(BaseModel):
    hwnd: int = 0
    clientWidth: int = 0
    clientHeight: int = 0
    dpiScale: float = 1.0


class CaptureResponse(BaseModel):
    ok: bool = True
    capture: Optional[CaptureData] = None
    window: Optional[WindowInfo] = None
    error: Optional[str] = None
    message: Optional[str] = None


# ═══════════════════════════════════════════════
#  增量 OCR 相关模型（Phase 1 新增）
# ═══════════════════════════════════════════════

class IncrementalOCRRequest(BaseModel):
    """增量 OCR 请求"""
    region: RegionCoords = RegionCoords()
    window: WindowTarget = WindowTarget()
    lastImageHash: Optional[str] = None
    lastNormalizedText: Optional[str] = None
    lastAnnotatedText: Optional[str] = None  # 上次带方向标记的文本，用于 annotated diff
    useHotRegion: bool = True
    hotRegionRatio: float = 0.35


class IncrementalOCRResponse(BaseModel):
    """增量 OCR 响应"""
    ok: bool = True
    changed: bool = False
    fullText: Optional[str] = None
    annotatedText: Optional[str] = None  # 带发送者方向标记 [对方]/[我]
    normalizedText: Optional[str] = None
    addedText: Optional[str] = None
    annotatedAddedText: Optional[str] = None  # 带方向标记的新增文本
    removedText: Optional[str] = None
    addedLines: List[str] = []
    confidence: Optional[float] = None
    imageBase64: Optional[str] = None  # 聊天截图 JPEG base64（供 VLM 模型理解图片/表情）
    imageHash: Optional[str] = None
    changeRatio: float = 0.0
    capturedAt: float = 0.0
    stats: Optional[CaptureStats] = None
    error: Optional[str] = None
    message: Optional[str] = None


# ═══════════════════════════════════════════════
#  区域监听相关模型
# ═══════════════════════════════════════════════

class ContactNameRequest(BaseModel):
    """联系人名检测请求"""
    hwnd: int
    profileRegion: Optional[dict] = None   # {type, left, top, width, height} 或 {type, x, y, w, h}


class WatchStartRequest(BaseModel):
    """启动监听请求"""
    region: RegionCoords = RegionCoords()
    window: WindowTarget = WindowTarget()
    useHotRegion: bool = True
    hotRegionRatio: float = 0.35
    activeIntervalMs: int = 300
    idleIntervalMs: int = 1000
    backgroundIntervalMs: int = 3000


class WatchStatusResponse(BaseModel):
    """监听状态响应"""
    ok: bool = True
    state: str = "stopped"  # stopped / running / paused
    intervalMs: int = 0
    stats: dict = {}
    message: Optional[str] = None
