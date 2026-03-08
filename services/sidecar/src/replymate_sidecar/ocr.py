"""
OCR 模块 — RapidOCR (ONNX Runtime 后端)
单例初始化，复用推理对象。
比 PaddleOCR 原生更轻量、Windows 兼容性更好。
"""
from __future__ import annotations

import time
import logging
from dataclasses import dataclass
from PIL import Image
import numpy as np

logger = logging.getLogger(__name__)

# 全局单例
_ocr_instance = None


@dataclass
class OCRResult:
    text: str
    confidence: float
    lines: int
    elapsed_ms: int
    annotated_text: str = ""  # 带发送者方向标记的文本（[对方]/[我]）


def _annotate_direction(result: list, img_width: int) -> str:
    """根据 bbox x 坐标标注每行消息的发送者方向。

    IM 聊天布局规则：
    - 对方消息: 气泡靠左，文本区域 x_center 通常 < 40% 图片宽度
    - 我的消息: 气泡靠右，文本区域 x_center 通常 > 60% 图片宽度
    - 居中区域: 时间戳、系统通知等

    **每行都标注方向标记**，确保 diff/slice 后单行仍保留发送者信息。
    """
    if not result or img_width <= 0:
        return ""

    threshold_left = img_width * 0.40
    threshold_right = img_width * 0.60
    annotated_lines = []
    prev_tag = None

    for bbox, text, _conf in result:
        xs = [p[0] for p in bbox]
        x_left = min(xs)
        x_right = max(xs)
        x_center = (x_left + x_right) / 2

        # 判断方向
        if x_center < threshold_left:
            tag = "[对方]"
        elif x_center > threshold_right:
            tag = "[我]"
        else:
            # 居中区域 — 可能是时间戳或系统消息，不标注方向
            tag = None

        if tag:
            # 每行都带完整标记，方便 diff/slice 后独立使用
            annotated_lines.append(f"{tag} {text}")
        else:
            # 居中内容（时间戳/系统消息）继承上一个方向标记
            if prev_tag:
                annotated_lines.append(f"{prev_tag} {text}")
            else:
                annotated_lines.append(text)
        prev_tag = tag if tag else prev_tag

    return "\n".join(annotated_lines)


def _get_ocr():
    """懒加载 RapidOCR 单例"""
    global _ocr_instance
    if _ocr_instance is not None:
        return _ocr_instance

    from rapidocr_onnxruntime import RapidOCR

    logger.info("Initializing RapidOCR (ONNX Runtime backend)")
    _ocr_instance = RapidOCR()
    return _ocr_instance


def ocr_image(img: Image.Image) -> OCRResult:
    """
    对 PIL Image 执行 OCR。

    Returns:
        OCRResult 包含识别文本、平均置信度、行数、耗时、
        以及带发送者方向标记的 annotated_text
    """
    ocr = _get_ocr()
    img_array = np.array(img)

    start = time.perf_counter()
    # RapidOCR 返回 (result, elapse)
    # result: [[bbox, text, confidence], ...] 或 None
    result, _elapse = ocr(img_array)
    elapsed_ms = int((time.perf_counter() - start) * 1000)

    if not result:
        return OCRResult(text="", confidence=0.0, lines=0, elapsed_ms=elapsed_ms)

    lines = []
    confidences = []
    for item in result:
        # item: [bbox, text, confidence]
        _bbox, text, conf = item
        lines.append(text)
        confidences.append(conf)

    full_text = "\n".join(lines)
    avg_conf = sum(confidences) / len(confidences) if confidences else 0.0

    # 利用 bbox 坐标标注发送者方向
    annotated = _annotate_direction(result, img.size[0])

    return OCRResult(
        text=full_text,
        confidence=round(avg_conf, 3),
        lines=len(lines),
        elapsed_ms=elapsed_ms,
        annotated_text=annotated,
    )
