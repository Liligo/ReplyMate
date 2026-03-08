"""
区域监听器（Region Watcher）
职责：
  - 使用 pHash 检测聊天区底部是否出现像素变化
  - 只负责"有没有变化"，不直接做完整 OCR
  - 支持自适应轮询频率 + CPU 保护
"""
from __future__ import annotations

import asyncio
import logging
import threading
import time
from dataclasses import dataclass, field
from enum import Enum
from typing import Callable, Optional

import imagehash
from PIL import Image

from .screenshot import capture_screen_absolute, get_mss_instance
from .config import (
    PHASH_NO_CHANGE_THRESHOLD,
    PHASH_MAYBE_CHANGE_THRESHOLD,
    PHASH_HASH_SIZE,
    WATCH_ACTIVE_INTERVAL_MS,
    WATCH_IDLE_INTERVAL_MS,
    WATCH_BACKGROUND_INTERVAL_MS,
    WATCH_CPU_PROTECTION_PERCENT,
    WATCH_HOT_REGION_RATIO,
)

logger = logging.getLogger(__name__)


class WatcherState(str, Enum):
    STOPPED = "stopped"
    RUNNING = "running"
    PAUSED = "paused"


@dataclass
class WatchEvent:
    """监听事件（推送给前端）"""
    changed: bool
    image_hash: str = ""
    hamming_distance: int = 0
    captured_at: float = 0.0
    elapsed_ms: int = 0
    interval_ms: int = 0


@dataclass
class WatcherConfig:
    """监听器配置"""
    # 区域坐标（screen_absolute）
    left: int = 0
    top: int = 0
    width: int = 800
    height: int = 600
    # 是否只监听底部热点区
    use_hot_region: bool = True
    hot_region_ratio: float = WATCH_HOT_REGION_RATIO
    # 自适应间隔
    active_interval_ms: int = WATCH_ACTIVE_INTERVAL_MS
    idle_interval_ms: int = WATCH_IDLE_INTERVAL_MS
    background_interval_ms: int = WATCH_BACKGROUND_INTERVAL_MS


def compute_phash(img: Image.Image, hash_size: int = PHASH_HASH_SIZE) -> imagehash.ImageHash:
    """计算图像的感知哈希"""
    return imagehash.phash(img, hash_size=hash_size)


def has_region_changed(
    current_img: Image.Image,
    last_hash: Optional[imagehash.ImageHash],
) -> tuple[bool, imagehash.ImageHash, int]:
    """
    使用 pHash 判断区域是否变化。

    Returns:
        (changed, current_hash, hamming_distance)
    """
    current_hash = compute_phash(current_img)

    if last_hash is None:
        return True, current_hash, 999

    distance = current_hash - last_hash

    if distance <= PHASH_NO_CHANGE_THRESHOLD:
        return False, current_hash, distance
    elif distance <= PHASH_MAYBE_CHANGE_THRESHOLD:
        # 疑似变化，标记待确认
        return False, current_hash, distance
    else:
        return True, current_hash, distance


class RegionWatcher:
    """
    后台区域监听器。
    在 Sidecar 内部的 Python 后台线程中运行监听循环。
    """

    def __init__(self):
        self._state = WatcherState.STOPPED
        self._config: Optional[WatcherConfig] = None
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self._last_hash: Optional[imagehash.ImageHash] = None
        self._last_activity_time: float = time.time()
        self._current_interval_ms: int = WATCH_ACTIVE_INTERVAL_MS
        self._maybe_changed_count: int = 0  # 连续疑似变化计数
        self._event_callbacks: list[Callable[[WatchEvent], None]] = []
        self._events_queue: list[WatchEvent] = []
        self._events_lock = threading.Lock()
        self._stats = {
            "total_checks": 0,
            "changes_detected": 0,
            "avg_check_ms": 0.0,
        }

    @property
    def state(self) -> WatcherState:
        return self._state

    @property
    def current_interval_ms(self) -> int:
        return self._current_interval_ms

    @property
    def stats(self) -> dict:
        return self._stats.copy()

    def start(self, config: WatcherConfig) -> bool:
        """启动监听"""
        if self._state == WatcherState.RUNNING:
            logger.warning("Watcher already running")
            return False

        self._config = config
        self._stop_event.clear()
        self._last_hash = None
        self._maybe_changed_count = 0
        self._state = WatcherState.RUNNING
        self._current_interval_ms = config.active_interval_ms

        self._thread = threading.Thread(target=self._watch_loop, daemon=True)
        self._thread.start()
        logger.info("RegionWatcher started: %dx%d at (%d,%d)",
                     config.width, config.height, config.left, config.top)
        return True

    def stop(self) -> bool:
        """停止监听"""
        if self._state == WatcherState.STOPPED:
            return False
        self._stop_event.set()
        self._state = WatcherState.STOPPED
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=3.0)
        self._thread = None
        self._last_hash = None
        logger.info("RegionWatcher stopped")
        return True

    def pause(self) -> bool:
        """暂停监听"""
        if self._state != WatcherState.RUNNING:
            return False
        self._state = WatcherState.PAUSED
        logger.info("RegionWatcher paused")
        return True

    def resume(self) -> bool:
        """恢复监听"""
        if self._state != WatcherState.PAUSED:
            return False
        self._state = WatcherState.RUNNING
        self._last_activity_time = time.time()
        logger.info("RegionWatcher resumed")
        return True

    def update_config(self, config: WatcherConfig):
        """热更新配置（不停止监听）"""
        self._config = config
        logger.info("RegionWatcher config updated")

    def pop_events(self) -> list[WatchEvent]:
        """取出并清空事件队列（供 API 轮询使用）"""
        with self._events_lock:
            events = self._events_queue.copy()
            self._events_queue.clear()
        return events

    def on_event(self, callback: Callable[[WatchEvent], None]):
        """注册事件回调"""
        self._event_callbacks.append(callback)

    def notify_activity(self):
        """外部通知"用户有活动"，切回高频模式"""
        self._last_activity_time = time.time()
        if self._state == WatcherState.RUNNING:
            self._current_interval_ms = self._config.active_interval_ms if self._config else WATCH_ACTIVE_INTERVAL_MS

    def _watch_loop(self):
        """后台监听主循环"""
        config = self._config
        if not config:
            return

        check_times: list[float] = []

        while not self._stop_event.is_set():
            # 暂停状态下 sleep 后重试
            if self._state == WatcherState.PAUSED:
                self._stop_event.wait(0.5)
                continue

            start_t = time.perf_counter()

            try:
                # 自适应频率
                self._adjust_interval()

                # 截取监听区域
                img = self._capture_watch_region(config)
                if img is None:
                    self._stop_event.wait(1.0)
                    continue

                # pHash 比较
                changed, current_hash, distance = has_region_changed(img, self._last_hash)

                # 疑似变化处理
                if not changed and distance > PHASH_NO_CHANGE_THRESHOLD:
                    self._maybe_changed_count += 1
                    if self._maybe_changed_count >= 2:
                        # 连续 2 次疑似 → 确认变化
                        changed = True
                        self._maybe_changed_count = 0
                else:
                    self._maybe_changed_count = 0

                elapsed_ms = int((time.perf_counter() - start_t) * 1000)

                # 更新统计
                self._stats["total_checks"] += 1
                check_times.append(elapsed_ms)
                if len(check_times) > 100:
                    check_times = check_times[-50:]
                self._stats["avg_check_ms"] = round(sum(check_times) / len(check_times), 1)

                if changed:
                    self._stats["changes_detected"] += 1
                    self._last_hash = current_hash

                    event = WatchEvent(
                        changed=True,
                        image_hash=str(current_hash),
                        hamming_distance=distance,
                        captured_at=time.time(),
                        elapsed_ms=elapsed_ms,
                        interval_ms=self._current_interval_ms,
                    )
                    self._emit_event(event)
                    logger.debug("Region changed: distance=%d, elapsed=%dms", distance, elapsed_ms)
                else:
                    if self._last_hash is None:
                        self._last_hash = current_hash

            except Exception:
                logger.exception("Watch loop error")

            # 等待下一次检测
            wait_sec = self._current_interval_ms / 1000.0
            self._stop_event.wait(wait_sec)

    def _capture_watch_region(self, config: WatcherConfig) -> Optional[Image.Image]:
        """截取监听区域（支持热点区裁剪）"""
        left = config.left
        top = config.top
        width = config.width
        height = config.height

        if config.use_hot_region:
            # 只截取底部热点区域
            hot_height = int(height * config.hot_region_ratio)
            top = top + height - hot_height
            height = hot_height

        return capture_screen_absolute(left, top, width, height)

    def _adjust_interval(self):
        """自适应轮询频率"""
        if not self._config:
            return
        elapsed_since_activity = time.time() - self._last_activity_time
        if elapsed_since_activity < 10:
            self._current_interval_ms = self._config.active_interval_ms
        elif elapsed_since_activity < 60:
            self._current_interval_ms = self._config.idle_interval_ms
        else:
            self._current_interval_ms = self._config.background_interval_ms

    def _emit_event(self, event: WatchEvent):
        """分发事件"""
        with self._events_lock:
            self._events_queue.append(event)
            # 限制队列长度
            if len(self._events_queue) > 50:
                self._events_queue = self._events_queue[-25:]

        for cb in self._event_callbacks:
            try:
                cb(event)
            except Exception:
                logger.exception("Event callback error")


# ── 全局单例 ──
_watcher: Optional[RegionWatcher] = None


def get_watcher() -> RegionWatcher:
    """获取全局 RegionWatcher 单例"""
    global _watcher
    if _watcher is None:
        _watcher = RegionWatcher()
    return _watcher
