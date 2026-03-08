"""
ReplyMate Sidecar — FastAPI 路由
提供 /health、/capture/ocr、/capture/incremental-ocr、
/watch/*、/window/*、/conversations/* 端点
"""
from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import time
from typing import Optional
from fastapi import FastAPI, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from sse_starlette.sse import EventSourceResponse

from .models import (
    CaptureRequest,
    CaptureResponse,
    CaptureData,
    CaptureStats,
    WindowInfo as WindowInfoModel,
    IncrementalOCRRequest,
    IncrementalOCRResponse,
    ContactNameRequest,
    WatchStartRequest,
    WatchStatusResponse,
)
from .window import get_foreground_window, get_window_by_hwnd, list_chat_windows, is_window_usable
from .screenshot import capture_region, capture_screen_absolute, capture_hot_region
from .ocr import ocr_image
from .text_diff import normalize_ocr_text, diff_texts, diff_annotated_texts, extract_recent_messages
from .region_watcher import get_watcher, WatcherConfig, WatcherState
from . import db

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# ── 确保进程 DPI 感知在所有 Win32 API 调用之前设置 ──
# mss 库会在首次使用时调用 SetProcessDPIAware()，导致 ClientToScreen 等 API
# 从返回逻辑坐标变为返回物理坐标。在启动时显式设置，确保所有坐标一致。
try:
    import ctypes
    ctypes.windll.user32.SetProcessDPIAware()
    logger.info("[DPI] SetProcessDPIAware called at startup")
except Exception:
    pass

app = FastAPI(title="ReplyMate Sidecar", version="0.1.0")

# 允许来自 Electron renderer 的跨域请求
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health():
    return {"status": "ok", "version": "0.1.0"}


def _encode_image_base64(img, quality: int = 70, max_long_edge: int = 1200) -> str:
    """将 PIL Image 压缩为 JPEG base64 字符串（控制体积≤200KB）。"""
    from PIL import Image
    w, h = img.size
    # 限制长边
    if max(w, h) > max_long_edge:
        scale = max_long_edge / max(w, h)
        img = img.resize((int(w * scale), int(h * scale)), Image.LANCZOS)
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _resolve_window_target(window_target):
    """优先用 hwnd，失效时按 process/class 重新定位当前窗口。"""
    if window_target is None:
        return None

    hwnd = getattr(window_target, "hwnd", None)
    if hwnd:
        win = get_window_by_hwnd(int(hwnd))
        if win:
            return win

    process_name = (getattr(window_target, "processName", None) or "").lower().strip()
    class_name = (getattr(window_target, "windowClass", None) or "").strip()

    candidates = list_chat_windows()
    for win in candidates:
        if process_name and win.process_name.lower() != process_name:
            continue
        if class_name and win.class_name != class_name:
            continue
        return win

    fg = get_foreground_window()
    if fg:
        if process_name and fg.process_name.lower() != process_name:
            return None
        if class_name and fg.class_name != class_name:
            return None
        return fg

    return None


def _proportional_scale(region, win):
    """当窗口尺寸与标定时不同，按比例缩放偏移和尺寸。

    region 中的 refW/refH 记录标定时的客户区逻辑尺寸。
    当前客户区逻辑尺寸 = win.client_width / scale, win.client_height / scale
    (client_width/height 是物理像素，除以 scale 得逻辑像素)
    """
    ref_w = region.get("refW") if hasattr(region, "get") else getattr(region, "refW", None)
    ref_h = region.get("refH") if hasattr(region, "get") else getattr(region, "refH", None)
    if not ref_w or not ref_h or ref_w <= 0 or ref_h <= 0:
        return None  # 旧数据无参考尺寸，不做缩放
    scale = win.dpi_scale or 1.0
    cur_logical_w = win.client_width / scale
    cur_logical_h = win.client_height / scale
    sx = cur_logical_w / ref_w
    sy = cur_logical_h / ref_h
    return sx, sy


def _resolve_absolute_region(region, window_target):
    """把 screen_absolute / relative_to_client 统一转换为屏幕绝对坐标（物理像素）。

    坐标关系（API 返回逻辑坐标后）：
    - client_left/top: ClientToScreen 返回值（DPI-aware 后是物理像素）
    - region.x/y: Electron 标定的纯逻辑偏移 = logical_screen - logical_client
    - 公式: physical_client + logical_offset * scale
      → 无论窗口怎么移动都能正确追踪区域位置
    - 窗口缩放: 如果有 refW/refH，按比例调整 offset 和 size
    """
    if region.type == "screen_absolute":
        # screen_absolute 存的是 Electron 逻辑屏幕坐标，需乘以 scale 转物理
        win = _resolve_window_target(window_target)
        scale = (win.dpi_scale if win else 1.0) or 1.0
        return (
            int((region.left or 0) * scale),
            int((region.top or 0) * scale),
            int((region.width or 800) * scale),
            int((region.height or 600) * scale),
            win,
        )

    win = _resolve_window_target(window_target)
    if not win:
        raise RuntimeError("无法定位已绑定的聊天窗口，请重新标定")

    scale = win.dpi_scale or 1.0
    ox = region.x or 0
    oy = region.y or 0
    ow = region.w or 800
    oh = region.h or 600

    ps = _proportional_scale(region, win)
    if ps:
        sx, sy = ps
        ox = ox * sx
        oy = oy * sy
        ow = ow * sx
        oh = oh * sy

    return (
        int(win.client_left + ox * scale),
        int(win.client_top + oy * scale),
        int(ow * scale),
        int(oh * scale),
        win,
    )


def _client_to_screen_px(win, x: int, y: int, width: int, height: int,
                         ref_w=None, ref_h=None):
    """将相对客户区的逻辑偏移转为屏幕物理像素坐标。

    API 返回逻辑坐标后，偏移量 = logical_screen - logical_client（纯逻辑）。
    公式: physical_screen = physical_client + logical_offset * scale
    如果提供了 ref_w/ref_h，先按比例缩放。
    """
    scale = win.dpi_scale or 1.0
    ox, oy, ow, oh = float(x), float(y), float(width), float(height)
    if ref_w and ref_h and ref_w > 0 and ref_h > 0:
        cur_lw = win.client_width / scale
        cur_lh = win.client_height / scale
        sx = cur_lw / ref_w
        sy = cur_lh / ref_h
        ox *= sx; oy *= sy; ow *= sx; oh *= sy
    return (
        int(win.client_left + ox * scale),
        int(win.client_top + oy * scale),
        int(ow * scale),
        int(oh * scale),
    )


@app.post("/capture/ocr", response_model=CaptureResponse)
def capture_ocr(req: CaptureRequest):
    """截图 + OCR 端点"""
    try:
        region = req.target.region
        left, top, width, height, win_info = _resolve_absolute_region(region, req.target.window)
        hwnd = win_info.hwnd if win_info else req.target.window.hwnd

        # 根据区域类型选择截图模式
        if region.type == "screen_absolute":
            logger.info("Capture screen_absolute: left=%d, top=%d, %dx%d", left, top, width, height)
            img = capture_screen_absolute(left, top, width, height)
        else:
            logger.info("Capture relative_to_client -> screen_absolute: left=%d, top=%d, %dx%d", left, top, width, height)
            img = capture_screen_absolute(left, top, width, height)

        # 获取窗口信息（可选，用于调试）
        if not win_info:
            try:
                if hwnd:
                    win_info = get_window_by_hwnd(hwnd)
                else:
                    win_info = get_foreground_window()
            except Exception:
                pass

        if img is None:
            return CaptureResponse(
                ok=False,
                error="CAPTURE_FAILED",
                message="无法截取窗口区域，请确认窗口可见",
            )

        # OCR
        ocr_result = ocr_image(img)

        logger.info(
            "OCR complete: %d lines, conf=%.2f, %dms",
            ocr_result.lines,
            ocr_result.confidence,
            ocr_result.elapsed_ms,
        )

        # 构建响应
        window_model = None
        if win_info:
            window_model = WindowInfoModel(
                hwnd=win_info.hwnd,
                clientWidth=win_info.client_width,
                clientHeight=win_info.client_height,
                dpiScale=win_info.dpi_scale,
            )

        # 编码截图为 base64（供 VLM 模型使用）
        image_b64 = _encode_image_base64(img)

        return CaptureResponse(
            ok=True,
            capture=CaptureData(
                text=ocr_result.text,
                annotatedText=ocr_result.annotated_text,
                confidence=ocr_result.confidence,
                imageBase64=image_b64,
                stats=CaptureStats(
                    elapsedMs=ocr_result.elapsed_ms,
                    lines=ocr_result.lines,
                ),
            ),
            window=window_model,
        )

    except Exception as e:
        logger.exception("capture/ocr error")
        return CaptureResponse(
            ok=False,
            error="INTERNAL_ERROR",
            message=str(e),
        )


@app.get("/window/foreground")
def get_foreground():
    """获取前台窗口信息（调试用）"""
    win = get_foreground_window()
    if not win:
        return {"ok": False, "message": "无法获取前台窗口"}
    return {
        "ok": True,
        "window": {
            "hwnd": win.hwnd,
            "title": win.title,
            "className": win.class_name,
            "processName": win.process_name,
            "clientWidth": win.client_width,
            "clientHeight": win.client_height,
            "dpiScale": win.dpi_scale,
        },
    }


# ═══════════════════════════════════════════════
#  联系人名检测
# ═══════════════════════════════════════════════

# 不应被当作联系人名的 UI 干扰词
_UI_NOISE_WORDS = frozenset({
    '搜索', '消息', '通讯录', '收藏', '朋友圈', '设置', '文件', '更多',
    '群聊', '全部', '未读', '最近', '联系人', '好友', '群', '请输入',
    '微信', 'wechat', 'qq', 'tim', '钉钉', '飞书', '发现', '我',
    '聊天', '视频', '语音', '对话', '新建', '表情', '窗口', '关闭',
    '最小化', '最大化', '置顶', '分享', '小程序', '看一看', '转发',
    '文件传输助手', '订阅号', '公众号', '服务通知', '腾讯新闻',
    '朋友', '搜一搜', '扫一扫',
})

_CONTENT_NOISE_WORDS = frozenset({
    '兼容性', '更好', '更新', '版本', '功能', '使用', '说明', '支持', '问题',
    '设置项', '教程', '链接', '文档', '下载', '安装', '优化', '修复', '图片',
    '视频', '文件', '文章', '内容', '消息记录', '聊天记录', '查看更多',
    # 常见短消息 — 易被误识别为联系人名
    '好的', '收到', '谢谢', '在吗', '你好', '是的', '明白', '嗯嗯',
    '哈哈', '呵呵', '没有', '可以', '不了', '好吧', '知道了', '行吧',
    '请问', '已读', '正在输入', '对方', '撤回了一条消息', '拍了拍',
})

# 单字 UI 噪声 — 仅在标定区域放宽单字过滤时使用
# 这些字频繁出现在 IM 窗口 UI 中，即便标定区域也不应被视为联系人名
_SINGLE_CHAR_UI_NOISE = frozenset({
    '更', '微', '搜', '群', '聊', '设', '发', '我', '的', '你', '他', '她',
    '是', '有', '在', '了', '和', '与', '或', '不', '人', '大', '小', '中',
    '上', '下', '左', '右', '前', '后', '新', '旧', '好', '多', '少', '全',
    '回', '看', '收', '找', '加', '删', '改', '关', '开', '换', '选', '定',
    '×', 'X', 'x', '…', '>', '<', '+', '-', '·',
})


def _extract_contact_name_from_text(raw_text: str, allow_single_char: bool = False) -> str | None:
    """从 OCR 头部文本中提取联系人名"""
    import re

    lines = [l.strip() for l in raw_text.split('\n') if l.strip()]
    if not lines:
        return None

    for line in lines:
        name = line
        # 去除括号内数字计数: (3) [5] （2）
        name = re.sub(r'\s*[\(（\[]\s*\d+\s*[\)）\]]\s*', '', name)
        # 去除状态图标
        name = re.sub(r'[●○◆◇▪▫•·\u2022\u25cf\u25cb]', '', name)
        # 去除在线状态文字
        name = re.sub(
            r'在线|离线|忙碌|对方正在输入|对方正在讲话|正在输入|手机在线|电脑在线',
            '', name,
        )
        # 去除尾部 / 头部标点和常见 UI 符号
        name = re.sub(r'[.…\s:：、，。！？!?,;；×✕☰⋮─\-_=+<>]+$', '', name).strip()
        name = re.sub(r'^[.…\s:：、，。！？!?,;；×✕☰⋮─\-_=+<>]+', '', name).strip()

        if not name or len(name) > 20:
            continue
        # 单字处理：标定区域信任单个 CJK 字符（如昵称"嫂""哥"），仅过滤 UI 噪声字
        if len(name) == 1:
            if not allow_single_char:
                continue
            # 标定区域放宽：允许单个 CJK 字符，但过滤已知 UI 噪声
            if name in _SINGLE_CHAR_UI_NOISE:
                continue
            # 非 CJK 单字仍然拒绝（按钮、符号等）
            if not ('\u4e00' <= name <= '\u9fff'
                    or '\u3040' <= name <= '\u30ff'
                    or '\uac00' <= name <= '\ud7a3'):
                continue
        # 过滤编码错误导致的典型乱码模式
        if re.search(r'[锟斤拷烫屯]{2,}', name):
            continue
        if name.lower() in _UI_NOISE_WORDS:
            continue
        if name in _CONTENT_NOISE_WORDS:
            continue
        # 过滤纯数字、纯符号
        if re.match(r'^[\d\s\-+()\[\]{}]+$', name):
            continue
        if re.match(r'^[^\w\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7a3]+$', name):
            continue
        # 过滤极短的纯英文（通常是按钮: X, OK...）
        if len(name) <= 2 and re.match(r'^[a-zA-Z]+$', name):
            continue
        # 过滤明显像正文/短语而不是联系人名的词
        if any(word in name for word in _CONTENT_NOISE_WORDS):
            continue
        return name
    return None


def _score_contact_name(name: str, raw_text: str, source: str) -> int:
    score = 0
    if len(name) == 1:
        # 单字名：若为 CJK 则给予适度正分（来自标定区域才能到达这里）
        if any('\u4e00' <= ch <= '\u9fff' for ch in name):
            score += 3
    elif 2 <= len(name) <= 8:
        score += 5
    elif len(name) <= 12:
        score += 2

    if any('\u4e00' <= ch <= '\u9fff' for ch in name):
        score += 4
    if '老师' in name or '总' in name or '哥' in name or '姐' in name:
        score += 2
    if source == 'exact-profile':
        score += 6
    elif source == 'padded-profile':
        score += 5
    if source == 'inside-profile-top':
        score += 3
    elif source == 'above-profile':
        score += 2
    if '\n' not in raw_text.strip():
        score += 1
    if name in _CONTENT_NOISE_WORDS:
        score -= 6
    return score


def _candidate_regions(win, profile_region):
    """生成候选 OCR 区域列表。

    有标定区域时只使用 exact-profile 和 padded-profile，
    避免回退到启发式区域将消息内容误识别为联系人名。
    """
    candidates = []

    if profile_region and profile_region.get("type") == "relative_to_client":
        rel_x = int(profile_region.get("x", 0))
        rel_y = int(profile_region.get("y", 0))
        rel_w = int(profile_region.get("w", 400))
        rel_h = int(profile_region.get("h", 300))
        ref_w = profile_region.get("refW")
        ref_h = profile_region.get("refH")

        exact = _client_to_screen_px(win, rel_x, rel_y, rel_w, rel_h, ref_w, ref_h)
        candidates.append((*exact, 'exact-profile'))

        padded = _client_to_screen_px(win, rel_x - 8, rel_y - 4, rel_w + 16, rel_h + 8, ref_w, ref_h)
        candidates.append((*padded, 'padded-profile'))

        return candidates

    if profile_region and profile_region.get("type") == "screen_absolute":
        scale = (win.dpi_scale or 1.0)
        pr_left = int((profile_region.get("left", 0)) * scale)
        pr_top = int((profile_region.get("top", 0)) * scale)
        pr_width = int((profile_region.get("width", 400)) * scale)
        pr_height = int((profile_region.get("height", 300)) * scale)

        candidates.append((pr_left, pr_top, pr_width, pr_height, 'exact-profile'))
        candidates.append((max(0, pr_left - 12), max(0, pr_top - 6),
                          pr_width + 24, pr_height + 12, 'padded-profile'))
        return candidates

    # 无标定区域 — 启发式猜测（仅作为最后手段）
    h_left, h_top, h_width, h_height = _heuristic_region(win)
    candidates.append((h_left, h_top, h_width, h_height, 'heuristic'))
    return candidates


from .models import ContactNameRequest          # noqa: E402


@app.post("/window/contact-name")
def detect_contact_name(req: ContactNameRequest):
    """
    检测聊天窗口的当前联系人名称。
    结合窗口实时位置 + 用户标定区域，精准 OCR 头部横带来提取联系人名。

    策略优先级：
      1. 有 profileRegion(screen_absolute) → header = [clientTop, region.top)
      2. 有 profileRegion(relative_to_client) → header 用 y 偏移换算
      3. 无 profileRegion → 基于窗口尺寸的启发式区域
    """
    win = get_window_by_hwnd(req.hwnd)
    if not win:
        return {"ok": False, "name": None, "error": "窗口不存在或已关闭"}

    # 检查窗口是否处于可用状态（非最小化、坐标正常）
    if not win.is_usable:
        logger.warning(
            "[ContactName] window not usable: hwnd=%d client_pos=(%d,%d) client_size=(%d,%d)",
            req.hwnd, win.client_left, win.client_top, win.client_width, win.client_height,
        )
        return {"ok": False, "name": None, "error": "窗口最小化或不可见"}

    pr = req.profileRegion
    best = None
    candidates = _candidate_regions(win, pr)

    dpi = win.dpi_scale or 1.0

    for ocr_left, ocr_top, ocr_width, ocr_height, source in candidates:
        # 验证屏幕坐标有效性
        if ocr_left < -100 or ocr_top < -100:
            logger.debug("[ContactName] skip invalid region(%s): left=%d top=%d", source, ocr_left, ocr_top)
            continue
        ocr_left = max(0, ocr_left)
        ocr_top = max(0, ocr_top)

        # 用户标定区域信任校准尺寸；非标定区域施加 DPI 自适应上限
        is_profile = source in ('exact-profile', 'padded-profile')
        if not is_profile:
            ocr_width = min(ocr_width, int(500 * dpi))
            ocr_height = min(ocr_height, int(80 * dpi))
        ocr_width = max(80, ocr_width)
        ocr_height = max(28, ocr_height)

        logger.info(
            "[ContactName] OCR region(%s): left=%d top=%d %dx%d  (hwnd=%d proc=%s)",
            source, ocr_left, ocr_top, ocr_width, ocr_height, req.hwnd, win.process_name,
        )

        img = capture_screen_absolute(ocr_left, ocr_top, ocr_width, ocr_height)
        if img is None:
            continue

        ocr_result = ocr_image(img)
        if not ocr_result or not ocr_result.text:
            continue

        # 低置信度通常意味着截图区域偏移导致的乱码
        if ocr_result.confidence < 0.4:
            logger.info(
                "[ContactName] skip low-conf OCR(%s): conf=%.2f text=%r",
                source, ocr_result.confidence, ocr_result.text[:50],
            )
            continue

        logger.info(
            "[ContactName] OCR raw text(%s): %r  (conf=%.2f)",
            source, ocr_result.text, ocr_result.confidence,
        )

        # 标定区域信任度高，允许单字 CJK 结果（如昵称"嫂""哥"等）
        is_profile = source in ('exact-profile', 'padded-profile')
        name = _extract_contact_name_from_text(ocr_result.text, allow_single_char=is_profile)
        if not name:
            continue

        score = _score_contact_name(name, ocr_result.text, source)
        if best is None or score > best['score']:
            best = {
                'score': score,
                'name': name,
                'rawText': ocr_result.text,
                'confidence': ocr_result.confidence,
                'region': {'left': ocr_left, 'top': ocr_top, 'width': ocr_width, 'height': ocr_height},
                'source': source,
            }
        # 标定区域检测到有效结果即停止 — 最高优先级
        if is_profile and name:
            break

    if not best:
        return {"ok": False, "name": None, "rawText": "", "error": "未识别到可靠联系人名"}

    return {
        "ok": True,
        "name": best['name'],
        "rawText": best['rawText'],
        "confidence": best['confidence'],
        "region": best['region'],
        "source": best['source'],
    }


def _heuristic_region(win) -> tuple[int, int, int, int]:
    """无 profile 时的启发式 OCR 区域（跳过左侧边栏，DPI 自适应）"""
    dpi = win.dpi_scale or 1.0
    skip_left = int(win.client_width * 0.22)
    return (
        win.client_left + skip_left,
        win.client_top + int(3 * dpi),
        min(int(win.client_width * 0.42), int(420 * dpi)),
        int(55 * dpi),
    )


# ═══════════════════════════════════════════════
#  联系人区域 pHash 变化检测（轻量级，~5ms）
# ═══════════════════════════════════════════════

# 每个 hwnd 缓存上次 pHash — 用于快速比较是否有像素级变化
_contact_hash_cache: dict[int, "imagehash.ImageHash"] = {}


@app.post("/window/contact-name-changed")
def check_contact_name_changed(req: ContactNameRequest):
    """
    轻量级检测联系人区域是否发生像素级变化（仅 pHash，不做 OCR）。
    典型耗时 ~5ms（vs OCR ~200ms+），用于前端高频轮询判断是否需要触发完整 OCR。

    Returns:
        changed: bool  — 联系人区域是否变化
        hash: str      — 当前 pHash（供调试）
        distance: int  — 汉明距离
    """
    win = get_window_by_hwnd(req.hwnd)
    if not win:
        return {"ok": False, "changed": False, "error": "窗口不存在或已关闭"}
    if not win.is_usable:
        return {"ok": False, "changed": False, "error": "窗口最小化或不可见"}

    pr = req.profileRegion
    candidates = _candidate_regions(win, pr)
    if not candidates:
        return {"ok": False, "changed": False, "error": "无有效检测区域"}

    # 取第一个有效候选区域（exact-profile 优先）
    ocr_left, ocr_top, ocr_width, ocr_height, source = candidates[0]
    ocr_left = max(0, ocr_left)
    ocr_top = max(0, ocr_top)
    ocr_width = max(80, ocr_width)
    ocr_height = max(28, ocr_height)

    img = capture_screen_absolute(ocr_left, ocr_top, ocr_width, ocr_height)
    if img is None:
        return {"ok": False, "changed": False, "error": "截图失败"}

    from .region_watcher import compute_phash
    current_hash = compute_phash(img, hash_size=8)  # 用较小 hash_size 加速

    last_hash = _contact_hash_cache.get(req.hwnd)
    if last_hash is None:
        # 首次检测 → 视为"已变化"，让前端执行一次完整 OCR
        _contact_hash_cache[req.hwnd] = current_hash
        return {"ok": True, "changed": True, "hash": str(current_hash), "distance": 999}

    distance = int(current_hash - last_hash)  # numpy.int_ → int
    # 联系人名区域较小，阈值设宽松一点（≤3 视为无变化）
    changed = distance > 3
    if changed:
        _contact_hash_cache[req.hwnd] = current_hash

    return {"ok": True, "changed": bool(changed), "hash": str(current_hash), "distance": distance}


# ═══════════════════════════════════════════════
#  增量 OCR — Phase 1 核心接口
# ═══════════════════════════════════════════════

@app.post("/capture/incremental-ocr", response_model=IncrementalOCRResponse)
def incremental_ocr(req: IncrementalOCRRequest):
    """
    增量 OCR 端点：
    1. 截取区域（支持热点区裁剪）
    2. pHash 检测是否变化
    3. 若变化则 OCR + 文本 diff
    4. 返回新增消息片段
    """
    try:
        start_t = time.perf_counter()
        region = req.region
        left, top_coord, width, height, _win = _resolve_absolute_region(region, req.window)

        from .region_watcher import has_region_changed
        import imagehash

        # 先截全图，再裁出 hotRegion 做 pHash（避免双重截图）
        full_img = capture_screen_absolute(left, top_coord, width, height)
        if full_img is None:
            return IncrementalOCRResponse(
                ok=False, error="CAPTURE_FAILED",
                message="无法截取区域，请确认窗口可见"
            )

        if req.useHotRegion and req.hotRegionRatio < 1.0:
            # 从全图裁出底部热点区用于变化检测
            w, h = full_img.size
            crop_top = int(h * (1.0 - req.hotRegionRatio))
            detect_img = full_img.crop((0, crop_top, w, h))
        else:
            detect_img = full_img

        # pHash 变化检测
        last_hash = None
        if req.lastImageHash:
            try:
                last_hash = imagehash.hex_to_hash(req.lastImageHash)
            except Exception:
                pass

        changed, current_hash, distance = has_region_changed(detect_img, last_hash)
        hash_str = str(current_hash)

        if not changed:
            elapsed_ms = int((time.perf_counter() - start_t) * 1000)
            return IncrementalOCRResponse(
                ok=True, changed=False,
                imageHash=hash_str,
                capturedAt=time.time(),
                stats=CaptureStats(elapsedMs=elapsed_ms, lines=0),
            )

        # 有变化 → 直接用已截取的全图做 OCR（无需再次截图）
        ocr_result = ocr_image(full_img)

        if not ocr_result.text:
            elapsed_ms = int((time.perf_counter() - start_t) * 1000)
            return IncrementalOCRResponse(
                ok=True, changed=True,
                imageHash=hash_str,
                capturedAt=time.time(),
                stats=CaptureStats(elapsedMs=elapsed_ms, lines=0),
            )

        # 文本归一化 + diff
        new_normalized = normalize_ocr_text(ocr_result.text)

        if req.lastNormalizedText:
            diff_result = diff_texts(req.lastNormalizedText, new_normalized, normalize=False)
        else:
            # 首次：全部视为新增
            diff_result = diff_texts("", new_normalized, normalize=False)

        # 带方向标记的增量 diff（解决 addedText 丢失方向信息的问题）
        annotated_added = diff_annotated_texts(
            req.lastAnnotatedText or "",
            ocr_result.annotated_text or "",
        )

        # 编码截图为 base64（供 VLM 模型使用）
        image_b64 = _encode_image_base64(full_img)

        elapsed_ms = int((time.perf_counter() - start_t) * 1000)

        logger.info(
            "Incremental OCR: changed=%s, added=%d lines, removed=%d lines, "
            "ratio=%.3f, conf=%.2f, %dms",
            diff_result.changed, len(diff_result.added_lines),
            len(diff_result.removed_lines), diff_result.change_ratio,
            ocr_result.confidence, elapsed_ms,
        )

        return IncrementalOCRResponse(
            ok=True,
            changed=diff_result.changed or changed,
            fullText=ocr_result.text,
            annotatedText=ocr_result.annotated_text,
            normalizedText=new_normalized,
            addedText=diff_result.added_text,
            annotatedAddedText=annotated_added or None,
            removedText='\n'.join(diff_result.removed_lines) if diff_result.removed_lines else None,
            addedLines=diff_result.added_lines,
            confidence=ocr_result.confidence,
            imageBase64=image_b64,
            imageHash=hash_str,
            changeRatio=diff_result.change_ratio,
            capturedAt=time.time(),
            stats=CaptureStats(elapsedMs=elapsed_ms, lines=ocr_result.lines),
        )

    except Exception as e:
        logger.exception("incremental-ocr error")
        return IncrementalOCRResponse(
            ok=False, error="INTERNAL_ERROR", message=str(e)
        )


# ═══════════════════════════════════════════════
#  区域监听 — Phase 1 / Phase 2
# ═══════════════════════════════════════════════

@app.post("/watch/start")
def watch_start(req: WatchStartRequest):
    """启动后台区域监听"""
    try:
        watcher = get_watcher()
        region = req.region
        left, top_coord, width, height, _win = _resolve_absolute_region(region, req.window)
        config = WatcherConfig(
            left=left,
            top=top_coord,
            width=width,
            height=height,
            use_hot_region=req.useHotRegion,
            hot_region_ratio=req.hotRegionRatio,
            active_interval_ms=req.activeIntervalMs,
            idle_interval_ms=req.idleIntervalMs,
            background_interval_ms=req.backgroundIntervalMs,
        )
        ok = watcher.start(config)
        return {"ok": ok, "state": watcher.state.value}
    except Exception as e:
        logger.exception("watch/start error")
        return {"ok": False, "message": str(e)}


@app.post("/watch/stop")
def watch_stop():
    """停止后台区域监听"""
    try:
        watcher = get_watcher()
        ok = watcher.stop()
        return {"ok": ok, "state": watcher.state.value}
    except Exception as e:
        return {"ok": False, "message": str(e)}


@app.post("/watch/pause")
def watch_pause():
    """暂停监听"""
    watcher = get_watcher()
    ok = watcher.pause()
    return {"ok": ok, "state": watcher.state.value}


@app.post("/watch/resume")
def watch_resume():
    """恢复监听"""
    watcher = get_watcher()
    ok = watcher.resume()
    return {"ok": ok, "state": watcher.state.value}


@app.get("/watch/status", response_model=WatchStatusResponse)
def watch_status():
    """获取监听状态"""
    watcher = get_watcher()
    return WatchStatusResponse(
        ok=True,
        state=watcher.state.value,
        intervalMs=watcher.current_interval_ms,
        stats=watcher.stats,
    )


@app.get("/watch/events")
def watch_events():
    """轮询获取监听事件（Phase 1 轻量方式）"""
    watcher = get_watcher()
    events = watcher.pop_events()
    return {
        "ok": True,
        "events": [
            {
                "changed": e.changed,
                "imageHash": e.image_hash,
                "hammingDistance": e.hamming_distance,
                "capturedAt": e.captured_at,
                "elapsedMs": e.elapsed_ms,
                "intervalMs": e.interval_ms,
            }
            for e in events
        ],
    }


@app.get("/watch/sse")
async def watch_sse(request: Request):
    """
    SSE 推送监听事件（Phase 2 推荐方式）。
    前端建立 EventSource 连接，Sidecar 在检测到变化时推送事件。
    """
    watcher = get_watcher()

    async def event_generator():
        while True:
            if await request.is_disconnected():
                break
            events = watcher.pop_events()
            for e in events:
                yield {
                    "event": "region-change",
                    "data": json.dumps({
                        "changed": e.changed,
                        "imageHash": e.image_hash,
                        "hammingDistance": e.hamming_distance,
                        "capturedAt": e.captured_at,
                        "elapsedMs": e.elapsed_ms,
                    }),
                }
            # 即使没有事件也定期发送心跳
            if not events:
                yield {"event": "heartbeat", "data": json.dumps({"ts": time.time()})}
            await asyncio.sleep(0.3)

    return EventSourceResponse(event_generator())


# ═══════════════════════════════════════════════
#  窗口检测 — 自动发现聊天软件
# ═══════════════════════════════════════════════

@app.get("/window/chat-apps")
def detect_chat_apps(extra: str = Query(default="", description="逗号分隔的额外进程名，如 other.exe,app2.exe")):
    """检测当前正在运行的聊天软件窗口

    支持通过 ?extra=proc1.exe,proc2.exe 传入用户自定义进程名
    """
    try:
        extra_map: dict[str, str] | None = None
        if extra:
            extra_map = {p.strip().lower(): p.strip() for p in extra.split(',') if p.strip()}
        windows = list_chat_windows(extra_processes=extra_map)
        return {
            "ok": True,
            "windows": [
                {
                    "hwnd": w.hwnd,
                    "title": w.title,
                    "className": w.class_name,
                    "processName": w.process_name,
                    # 返回逻辑像素坐标给 Electron（Electron 使用 DIP 坐标）
                    # 标定时 offset = logical_screen - logical_client（纯逻辑，单位一致）
                    # 捕获时 physical_screen = physical_client + offset * scale
                    # 窗口移动后依然能正确追踪区域位置
                    "clientWidth": int(w.client_width / (w.dpi_scale or 1.0)),
                    "clientHeight": int(w.client_height / (w.dpi_scale or 1.0)),
                    "clientLeft": int(w.client_left / (w.dpi_scale or 1.0)),
                    "clientTop": int(w.client_top / (w.dpi_scale or 1.0)),
                }
                for w in windows
            ],
        }
    except Exception as e:
        logger.exception("detect_chat_apps error")
        return {"ok": False, "windows": [], "message": str(e)}


# ═══════════════════════════════════════════════
#  对话存储 API
# ═══════════════════════════════════════════════

@app.post("/conversations/save")
def save_conversation(body: dict):
    """保存一条 OCR 对话快照"""
    try:
        session_id = db.upsert_session(
            app_name=body.get("appName", ""),
            app_process=body.get("appProcess", ""),
            contact=body.get("contact", ""),
            region_json=json.dumps(body.get("region", {})),
        )
        conv_id = db.save_conversation(
            session_id=session_id,
            ocr_text=body.get("ocrText", ""),
            confidence=body.get("confidence", 0),
            llm_result=json.dumps(body["llmResult"]) if body.get("llmResult") else None,
        )
        return {"ok": True, "sessionId": session_id, "conversationId": conv_id}
    except Exception as e:
        logger.exception("save_conversation error")
        return {"ok": False, "message": str(e)}


@app.put("/conversations/{conv_id}/result")
def update_conv_result(conv_id: int, body: dict):
    """分析完成后回填 LLM 结果"""
    try:
        db.update_llm_result(conv_id, json.dumps(body.get("llmResult", {})))
        return {"ok": True}
    except Exception as e:
        return {"ok": False, "message": str(e)}


@app.get("/conversations/sessions")
def list_sessions(limit: int = Query(default=50)):
    """列出最近会话（按 应用+联系人 分组）"""
    try:
        sessions = db.list_sessions(limit)
        return {
            "ok": True,
            "sessions": [
                {
                    "id": s.id,
                    "appName": s.app_name,
                    "appProcess": s.app_process,
                    "contact": s.contact,
                    "updatedAt": s.updated_at,
                    "msgCount": s.msg_count,
                }
                for s in sessions
            ],
        }
    except Exception as e:
        return {"ok": False, "sessions": [], "message": str(e)}


@app.get("/conversations/session/{session_id}")
def get_session_conversations(session_id: str, limit: int = Query(default=20)):
    """获取某会话的对话历史"""
    try:
        convs = db.get_session_conversations(session_id, limit)
        return {
            "ok": True,
            "conversations": [
                {
                    "id": c.id,
                    "ocrText": c.ocr_text,
                    "confidence": c.confidence,
                    "llmResult": json.loads(c.llm_result) if c.llm_result else None,
                    "capturedAt": c.captured_at,
                }
                for c in convs
            ],
        }
    except Exception as e:
        return {"ok": False, "conversations": [], "message": str(e)}


@app.get("/conversations/latest/{session_id}")
def get_latest_result(session_id: str):
    """获取某会话最近一条有分析结果的对话"""
    try:
        conv = db.get_latest_conversation(session_id)
        if not conv:
            return {"ok": True, "conversation": None}
        return {
            "ok": True,
            "conversation": {
                "id": conv.id,
                "ocrText": conv.ocr_text,
                "confidence": conv.confidence,
                "llmResult": json.loads(conv.llm_result) if conv.llm_result else None,
                "capturedAt": conv.captured_at,
            },
        }
    except Exception as e:
        return {"ok": False, "conversation": None, "message": str(e)}
