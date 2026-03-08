"""
窗口信息模块（Windows）
获取前台窗口句柄、进程名、窗口类名、客户区尺寸、DPI
支持枚举已知聊天软件窗口
"""
from __future__ import annotations
import ctypes
import ctypes.wintypes
from dataclasses import dataclass
from typing import List

try:
    import win32gui
    import win32process
    import win32api
    HAS_WIN32 = True
except ImportError:
    HAS_WIN32 = False

# 默认只绑定国内常用 IM（QQ / 微信 / 企业微信 / 飞书 / 钉钉）
# 用户可通过"应用管理"设置页添加其它进程
KNOWN_CHAT_PROCESSES: dict[str, str] = {
    "wechat.exe":       "微信",
    "weixin.exe":       "微信",
    "qq.exe":           "QQ",
    "tim.exe":          "TIM",
    "dingtalk.exe":     "钉钉",
    "aliim.exe":        "钉钉",
    "wework.exe":       "企业微信",
    "wxwork.exe":       "企业微信",
    "feishu.exe":       "飞书",
    "lark.exe":         "飞书",
}


@dataclass
class WindowInfo:
    hwnd: int
    title: str
    class_name: str
    process_name: str
    client_width: int
    client_height: int
    client_left: int
    client_top: int
    dpi_scale: float

    @property
    def is_usable(self) -> bool:
        """窗口是否处于可用状态（非最小化、坐标正常）"""
        # 最小化窗口的 client 坐标通常是极大负数
        if self.client_left < -10000 or self.client_top < -10000:
            return False
        # 客户区尺寸太小（通常是最小化状态）
        if self.client_width < 100 or self.client_height < 50:
            return False
        return True


def get_foreground_window() -> WindowInfo | None:
    """获取当前前台窗口信息"""
    if not HAS_WIN32:
        return _get_foreground_ctypes()

    hwnd = win32gui.GetForegroundWindow()
    if not hwnd:
        return None

    title = win32gui.GetWindowText(hwnd)
    class_name = win32gui.GetClassName(hwnd)

    # 进程名
    _, pid = win32process.GetWindowThreadProcessId(hwnd)
    process_name = _get_process_name(pid)

    # 客户区
    rect = win32gui.GetClientRect(hwnd)
    client_width = rect[2] - rect[0]
    client_height = rect[3] - rect[1]

    # 客户区在屏幕上的位置
    pt = win32gui.ClientToScreen(hwnd, (0, 0))
    client_left, client_top = pt

    dpi_scale = _get_dpi_scale(hwnd)

    return WindowInfo(
        hwnd=hwnd,
        title=title,
        class_name=class_name,
        process_name=process_name,
        client_width=client_width,
        client_height=client_height,
        client_left=client_left,
        client_top=client_top,
        dpi_scale=dpi_scale,
    )


def get_window_by_hwnd(hwnd: int) -> WindowInfo | None:
    """根据 hwnd 获取窗口信息"""
    if not HAS_WIN32:
        return None
    if not win32gui.IsWindow(hwnd):
        return None

    title = win32gui.GetWindowText(hwnd)
    class_name = win32gui.GetClassName(hwnd)
    _, pid = win32process.GetWindowThreadProcessId(hwnd)
    process_name = _get_process_name(pid)

    rect = win32gui.GetClientRect(hwnd)
    client_width = rect[2] - rect[0]
    client_height = rect[3] - rect[1]

    pt = win32gui.ClientToScreen(hwnd, (0, 0))
    client_left, client_top = pt

    dpi_scale = _get_dpi_scale(hwnd)

    return WindowInfo(
        hwnd=hwnd,
        title=title,
        class_name=class_name,
        process_name=process_name,
        client_width=client_width,
        client_height=client_height,
        client_left=client_left,
        client_top=client_top,
        dpi_scale=dpi_scale,
    )


def is_window_usable(hwnd: int) -> bool:
    """检查窗口是否处于可用状态（非最小化、可见、坐标正常）"""
    if not HAS_WIN32:
        return False
    if not win32gui.IsWindow(hwnd):
        return False
    # IsIconic = 窗口已最小化
    if win32gui.IsIconic(hwnd):
        return False
    if not win32gui.IsWindowVisible(hwnd):
        return False
    info = get_window_by_hwnd(hwnd)
    return info is not None and info.is_usable


def list_chat_windows(extra_processes: dict[str, str] | None = None) -> List[WindowInfo]:
    """枚举所有已知聊天软件的可见窗口。

    extra_processes: 用户自定义进程名映射，格式同 KNOWN_CHAT_PROCESSES
                     如 {"other.exe": "其他应用"}，会与内置列表合并
    """
    results: List[WindowInfo] = []
    seen_hwnd: set[int] = set()

    if not HAS_WIN32:
        return results

    # 合并内置 + 自定义进程名集合
    allowed = dict(KNOWN_CHAT_PROCESSES)
    if extra_processes:
        allowed.update(extra_processes)

    def _enum_callback(hwnd: int, _extra):
        if hwnd in seen_hwnd:
            return True
        if not win32gui.IsWindowVisible(hwnd):
            return True
        # 忽略无尺寸的窗口
        rect = win32gui.GetWindowRect(hwnd)
        if (rect[2] - rect[0]) < 100 or (rect[3] - rect[1]) < 100:
            return True
        _, pid = win32process.GetWindowThreadProcessId(hwnd)
        pname = _get_process_name(pid).lower()
        if pname in allowed:
            seen_hwnd.add(hwnd)
            info = get_window_by_hwnd(hwnd)
            if info:
                results.append(info)
        return True

    win32gui.EnumWindows(_enum_callback, None)
    return results


def _get_process_name(pid: int) -> str:
    """通过 PID 获取进程名"""
    try:
        # 优先使用 win32 API
        import win32api
        import win32process
        import win32con
        handle = win32api.OpenProcess(win32con.PROCESS_QUERY_INFORMATION | win32con.PROCESS_VM_READ, False, pid)
        name = win32process.GetModuleFileNameEx(handle, 0)
        win32api.CloseHandle(handle)
        return name.split("\\")[-1] if name else ""
    except Exception:
        pass
    try:
        import psutil
        p = psutil.Process(pid)
        return p.name()
    except Exception:
        # ctypes fallback
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            PROCESS_QUERY_INFORMATION = 0x0400
            PROCESS_VM_READ = 0x0010
            handle = kernel32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, False, pid)
            if handle:
                buf = ctypes.create_unicode_buffer(512)
                size = ctypes.c_ulong(512)
                ctypes.windll.kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size))
                kernel32.CloseHandle(handle)
                return buf.value.split("\\")[-1] if buf.value else ""
        except Exception:
            pass
    return ""


def _get_dpi_scale(hwnd: int) -> float:
    """获取窗口所在显示器的 DPI 缩放"""
    try:
        # Windows 10+ per-monitor DPI
        dpi = ctypes.windll.user32.GetDpiForWindow(hwnd)
        return dpi / 96.0
    except Exception:
        return 1.0


def _get_foreground_ctypes() -> WindowInfo | None:
    """不依赖 pywin32 的兜底实现"""
    user32 = ctypes.windll.user32
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return None

    # 窗口标题
    length = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(length + 1)
    user32.GetWindowTextW(hwnd, buf, length + 1)
    title = buf.value

    # 窗口类名
    cls_buf = ctypes.create_unicode_buffer(256)
    user32.GetClassNameW(hwnd, cls_buf, 256)
    class_name = cls_buf.value

    # 客户区
    rect = ctypes.wintypes.RECT()
    user32.GetClientRect(hwnd, ctypes.byref(rect))
    client_width = rect.right - rect.left
    client_height = rect.bottom - rect.top

    pt = ctypes.wintypes.POINT(0, 0)
    user32.ClientToScreen(hwnd, ctypes.byref(pt))

    dpi_scale = 1.0
    try:
        dpi = user32.GetDpiForWindow(hwnd)
        dpi_scale = dpi / 96.0
    except Exception:
        pass

    return WindowInfo(
        hwnd=hwnd,
        title=title,
        class_name=class_name,
        process_name="",
        client_width=client_width,
        client_height=client_height,
        client_left=pt.x,
        client_top=pt.y,
        dpi_scale=dpi_scale,
    )
