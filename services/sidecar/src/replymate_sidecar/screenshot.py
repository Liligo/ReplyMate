"""
截图模块 — 支持屏幕绝对坐标和窗口相对坐标两种模式
新增：mss 单例复用、热点区裁剪
"""
from __future__ import annotations

import threading
from io import BytesIO
from typing import Optional
from PIL import Image
import mss

from .window import get_foreground_window, get_window_by_hwnd, WindowInfo
from .config import MAX_ROI_WIDTH, WATCH_HOT_REGION_RATIO


# ── mss 线程本地实例（mss 内部使用 _thread._local 存储 GDI DC，不可跨线程共享） ──
_mss_thread_local = threading.local()


def get_mss_instance() -> mss.mss:
    """获取当前线程的 mss 实例（每个线程独立，避免 srcdc 跨线程错误）"""
    inst = getattr(_mss_thread_local, 'instance', None)
    if inst is None:
        inst = mss.mss()
        _mss_thread_local.instance = inst
    return inst


def capture_screen_absolute(
    left: int,
    top: int,
    width: int,
    height: int,
) -> Image.Image | None:
    """
    截取屏幕上指定绝对坐标区域（V0.1 默认模式）。

    Args:
        left, top, width, height: 屏幕像素坐标
    """
    width = max(width, 10)
    height = max(height, 10)

    sct = get_mss_instance()
    monitor = {
        "left": left,
        "top": top,
        "width": width,
        "height": height,
    }
    screenshot = sct.grab(monitor)
    img = Image.frombytes("RGB", screenshot.size, screenshot.bgra, "raw", "BGRX")

    # 限制宽度
    if img.width > MAX_ROI_WIDTH:
        ratio = MAX_ROI_WIDTH / img.width
        new_h = int(img.height * ratio)
        img = img.resize((MAX_ROI_WIDTH, new_h), Image.LANCZOS)

    return img


def capture_region(
    hwnd: int | None = None,
    region_x: float = 0.0,
    region_y: float = 0.0,
    region_w: float = 1.0,
    region_h: float = 1.0,
    dpi_scale: float | None = None,
) -> Image.Image | None:
    """
    截取窗口客户区内的 ROI（relative_to_client 模式）。

    Args:
        hwnd: 窗口句柄（None 则取前台窗口）
        region_x/y/w/h: 相对于客户区的比例坐标 (0-1)
        dpi_scale: DPI 缩放比例（None 自动获取）

    Returns:
        PIL Image 或 None
    """
    # 获取窗口信息
    if hwnd:
        win = get_window_by_hwnd(hwnd)
    else:
        win = get_foreground_window()

    if not win:
        return None

    scale = dpi_scale or win.dpi_scale or 1.0

    # 计算屏幕上的绝对像素坐标
    abs_x = int(win.client_left + region_x * win.client_width)
    abs_y = int(win.client_top + region_y * win.client_height)
    abs_w = int(region_w * win.client_width)
    abs_h = int(region_h * win.client_height)

    return capture_screen_absolute(abs_x, abs_y, abs_w, abs_h)


def capture_to_bytes(img: Image.Image, fmt: str = "PNG") -> bytes:
    """将 PIL Image 转为 bytes"""
    buf = BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


def capture_hot_region(
    left: int,
    top: int,
    width: int,
    height: int,
    ratio: float = WATCH_HOT_REGION_RATIO,
) -> Optional[Image.Image]:
    """
    截取区域底部热点区（默认底部 35%）。
    用于增量 OCR 优先识别最新消息。
    """
    hot_height = max(int(height * ratio), 10)
    hot_top = top + height - hot_height
    return capture_screen_absolute(left, hot_top, width, hot_height)
