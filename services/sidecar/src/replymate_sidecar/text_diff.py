"""
文本归一化与增量 diff 模块
职责：
  - OCR 文本归一化（去抖动）
  - 行级 / 全文级 diff
  - 提取新增消息片段
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from typing import List, Optional


# ── 标点映射表（中文 → ASCII） ──
_PUNCT_MAP = {
    ord('，'): ',',
    ord('。'): '.',
    ord('！'): '!',
    ord('？'): '?',
    ord('；'): ';',
    ord('：'): ':',
    ord('（'): '(',
    ord('）'): ')',
    ord('\u201c'): '"',   # 左双引号 "
    ord('\u201d'): '"',   # 右双引号 "
    ord('\u2018'): "'",   # 左单引号 '
    ord('\u2019'): "'",   # 右单引号 '
}

# ── Emoji / 特殊 Unicode 字符正则 ──
_EMOJI_RE = re.compile(
    "["
    "\U0001F600-\U0001F64F"  # emoticons
    "\U0001F300-\U0001F5FF"  # symbols & pictographs
    "\U0001F680-\U0001F6FF"  # transport & map
    "\U0001F1E0-\U0001F1FF"  # flags
    "\U00002702-\U000027B0"
    "\U000024C2-\U0001F251"
    "]+",
    flags=re.UNICODE,
)

# ── 阈值常量 ──
LINE_SAME_THRESHOLD = 0.85       # 行级：ratio > 0.85 视为同一行（OCR 抖动）
FULLTEXT_CHANGE_THRESHOLD = 0.05 # 全文级：编辑距离 < 5% 视为无实质变化


@dataclass
class DiffResult:
    """增量 diff 结果"""
    changed: bool                       # 是否有实质性变化
    added_lines: List[str] = field(default_factory=list)   # 新增行
    removed_lines: List[str] = field(default_factory=list) # 移除行
    added_text: str = ""                # 新增文本（拼接后）
    merged_text: str = ""               # 合并后的全文
    change_ratio: float = 0.0           # 变化比例


def normalize_ocr_text(text: str, strip_emoji: bool = False) -> str:
    """
    OCR 文本归一化（按顺序执行）：
    1. 去除所有全角/半角空格和制表符
    2. 统一中英文标点
    3. 可选：去除 emoji
    4. 合并连续空行为单行
    5. NFKC 标准化
    6. 去除行首行尾空白
    """
    # 1. 去除空白字符（保留换行）
    text = re.sub(r'[^\S\n]+', '', text)

    # 2. 统一标点
    text = text.translate(_PUNCT_MAP)

    # 3. 可选去除 emoji
    if strip_emoji:
        text = _EMOJI_RE.sub('', text)

    # 4. NFKC 标准化
    text = unicodedata.normalize('NFKC', text)

    # 5. 合并连续空行
    text = re.sub(r'\n{3,}', '\n\n', text)

    # 6. 去除行首行尾空白
    lines = [line.strip() for line in text.split('\n')]
    text = '\n'.join(lines)

    return text.strip()


def lines_are_same(a: str, b: str, threshold: float = LINE_SAME_THRESHOLD) -> bool:
    """
    判断两行文本是否为 OCR 抖动导致的同一行。
    归一化后比较 SequenceMatcher ratio。
    """
    na = normalize_ocr_text(a)
    nb = normalize_ocr_text(b)
    if na == nb:
        return True
    if not na or not nb:
        return False
    return SequenceMatcher(None, na, nb).ratio() > threshold


def compute_change_ratio(old_text: str, new_text: str) -> float:
    """
    计算两段归一化文本的变化比例。
    返回 0.0 ~ 1.0，越大表示变化越多。
    """
    if not old_text and not new_text:
        return 0.0
    if not old_text or not new_text:
        return 1.0
    ratio = SequenceMatcher(None, old_text, new_text).ratio()
    return round(1.0 - ratio, 4)


def diff_texts(
    old_text: str,
    new_text: str,
    normalize: bool = True,
) -> DiffResult:
    """
    对 OCR 全文做行级 diff，提取新增/移除的消息行。

    Args:
        old_text: 上一次 OCR 归一化文本
        new_text: 本次 OCR 原文（或归一化文本）
        normalize: 是否先做归一化

    Returns:
        DiffResult 包含变化标志、新增行、移除行、合并文本
    """
    if normalize:
        old_norm = normalize_ocr_text(old_text)
        new_norm = normalize_ocr_text(new_text)
    else:
        old_norm = old_text
        new_norm = new_text

    # 全文级快速判断
    change_ratio = compute_change_ratio(old_norm, new_norm)
    if change_ratio < FULLTEXT_CHANGE_THRESHOLD:
        return DiffResult(
            changed=False,
            merged_text=new_norm,
            change_ratio=change_ratio,
        )

    # 行级 diff
    old_lines = old_norm.split('\n') if old_norm else []
    new_lines = new_norm.split('\n') if new_norm else []

    added: List[str] = []
    removed: List[str] = []

    # 使用 SequenceMatcher 的 get_opcodes 做精细 diff
    matcher = SequenceMatcher(None, old_lines, new_lines)
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == 'equal':
            continue
        elif tag == 'insert':
            added.extend(new_lines[j1:j2])
        elif tag == 'delete':
            removed.extend(old_lines[i1:i2])
        elif tag == 'replace':
            # 逐行比较，过滤 OCR 抖动
            old_chunk = old_lines[i1:i2]
            new_chunk = new_lines[j1:j2]
            for ol in old_chunk:
                # 检查是否在新块中有近似匹配
                found = False
                for nl in new_chunk:
                    if lines_are_same(ol, nl):
                        found = True
                        break
                if not found:
                    removed.append(ol)
            for nl in new_chunk:
                found = False
                for ol in old_chunk:
                    if lines_are_same(nl, ol):
                        found = True
                        break
                if not found:
                    added.append(nl)

    # 过滤空行
    added = [line for line in added if line.strip()]
    removed = [line for line in removed if line.strip()]

    has_change = len(added) > 0 or len(removed) > 0

    return DiffResult(
        changed=has_change,
        added_lines=added,
        removed_lines=removed,
        added_text='\n'.join(added),
        merged_text=new_norm,
        change_ratio=change_ratio,
    )


def extract_recent_messages(
    full_text: str,
    max_lines: int = 8,
    normalize: bool = True,
) -> List[str]:
    """
    从全文中提取最近 N 条消息（用于滑动窗口）。
    简单实现：取最后 max_lines 行非空文本。
    """
    text = normalize_ocr_text(full_text) if normalize else full_text
    lines = [line for line in text.split('\n') if line.strip()]
    return lines[-max_lines:] if len(lines) > max_lines else lines


# ── 方向标记感知 helpers ──

_DIRECTION_TAG_RE = re.compile(r'^\[(?:对方|我)\]\s*')


def _strip_direction_tag(line: str) -> str:
    """去除行首的 [对方]/[我] 标记，用于归一化比较。"""
    return _DIRECTION_TAG_RE.sub('', line)


def diff_annotated_texts(
    old_annotated: str,
    new_annotated: str,
) -> str:
    """
    对带 [对方]/[我] 方向标记的文本做行级 diff。

    比较时先去除方向标记再归一化，防止标记文本影响 diff 判断；
    输出新增行保留原始方向标记。

    Args:
        old_annotated: 上一次的 annotatedText
        new_annotated: 本次的 annotatedText

    Returns:
        新增行拼接后的带方向标记文本（annotatedAddedText）
    """
    if not old_annotated:
        # 首次：全部视为新增
        return new_annotated or ""

    if not new_annotated:
        return ""

    # 按行拆分
    old_lines = [l for l in old_annotated.split('\n') if l.strip()]
    new_lines = [l for l in new_annotated.split('\n') if l.strip()]

    # 归一化版本（用于比较）：去除方向标记 + normalize_ocr_text
    def norm(line: str) -> str:
        return normalize_ocr_text(_strip_direction_tag(line))

    old_norm = [norm(l) for l in old_lines]
    new_norm = [norm(l) for l in new_lines]

    # 行级 diff
    matcher = SequenceMatcher(None, old_norm, new_norm)
    added: List[str] = []

    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == 'equal':
            continue
        elif tag == 'insert':
            added.extend(new_lines[j1:j2])
        elif tag == 'replace':
            old_chunk_norm = old_norm[i1:i2]
            new_chunk_raw = new_lines[j1:j2]
            new_chunk_norm = new_norm[j1:j2]
            for idx, nl_norm in enumerate(new_chunk_norm):
                # 检查是否在旧块中有近似匹配（OCR 抖动）
                found = False
                for ol_norm in old_chunk_norm:
                    if nl_norm == ol_norm:
                        found = True
                        break
                    if nl_norm and ol_norm and SequenceMatcher(None, nl_norm, ol_norm).ratio() > LINE_SAME_THRESHOLD:
                        found = True
                        break
                if not found:
                    added.append(new_chunk_raw[idx])

    # 过滤空行
    added = [line for line in added if line.strip()]
    return '\n'.join(added)
