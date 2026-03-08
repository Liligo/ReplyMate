"""
Sidecar 配置
"""
import os
from pathlib import Path

# 模型目录（RapidOCR 自带模型，此目录已不再需要）
SIDECAR_ROOT = Path(__file__).resolve().parent.parent.parent  # services/sidecar/

# 截图：ROI 最大宽度（超过此值会缩放）
MAX_ROI_WIDTH = 1600

# 服务端口
PORT = int(os.getenv("EQ_SIDECAR_PORT", "18960"))

# ── pHash 区域变化检测 ──
PHASH_HASH_SIZE = 16            # hash_size 参数（16 → 256 bit hash）
PHASH_NO_CHANGE_THRESHOLD = 4   # 汉明距离 ≤ 4：判定无变化
PHASH_MAYBE_CHANGE_THRESHOLD = 8  # 距离 5~8：疑似变化，待确认
# 距离 > 8：确定变化
# 注意：以上阈值为首版经验值，建议在微信/飞书/企业微信上分别采样校准

# ── 区域监听器 ──
WATCH_ACTIVE_INTERVAL_MS = 300    # 窗口活跃时轮询间隔
WATCH_IDLE_INTERVAL_MS = 1000     # 无操作 >10s 降频
WATCH_BACKGROUND_INTERVAL_MS = 3000  # 窗口最小化/后台时
WATCH_CPU_PROTECTION_PERCENT = 15    # CPU 保护阈值（%）
WATCH_HOT_REGION_RATIO = 0.35       # 热点区裁剪：底部 35%

# ── 文本缓存 ──
TEXT_CACHE_MAX_BYTES = 50 * 1024    # 文本缓存上限 50KB
