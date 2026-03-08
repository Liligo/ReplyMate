"""
SQLite 本地对话存储
表结构：
  - conversations: 每次 OCR 抓取的对话快照
  - chat_sessions: 按 应用+联系人 分组的会话
"""
from __future__ import annotations

import sqlite3
import hashlib
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

# 数据库文件放在用户数据目录
_DB_DIR = Path(os.environ.get("REPLYMATE_DATA_DIR", str(Path.home() / ".replymate")))
_DB_PATH = _DB_DIR / "conversations.db"

_conn: Optional[sqlite3.Connection] = None


def _get_conn() -> sqlite3.Connection:
    global _conn
    if _conn is not None:
        return _conn
    _DB_DIR.mkdir(parents=True, exist_ok=True)
    _conn = sqlite3.connect(str(_DB_PATH), check_same_thread=False)
    _conn.row_factory = sqlite3.Row
    _conn.execute("PRAGMA journal_mode=WAL")
    _conn.execute("PRAGMA foreign_keys=ON")
    _init_tables(_conn)
    logger.info("SQLite DB opened: %s", _DB_PATH)
    return _conn


def _init_tables(conn: sqlite3.Connection):
    # 第 1 步：建表（仅包含基础字段，避免旧库已存在时 CREATE TABLE IF NOT EXISTS 空操作）
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS chat_sessions (
            id          TEXT PRIMARY KEY,
            app_name    TEXT NOT NULL,
            app_process TEXT NOT NULL,
            contact     TEXT NOT NULL DEFAULT '',
            region_json TEXT,
            created_at  REAL NOT NULL,
            updated_at  REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS conversations (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id      TEXT NOT NULL REFERENCES chat_sessions(id),
            ocr_text        TEXT NOT NULL,
            text_hash       TEXT NOT NULL,
            confidence      REAL DEFAULT 0,
            llm_result      TEXT,
            captured_at     REAL NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_conv_session ON conversations(session_id);
        CREATE INDEX IF NOT EXISTS idx_conv_hash    ON conversations(text_hash);
        CREATE INDEX IF NOT EXISTS idx_session_app  ON chat_sessions(app_process);
    """)

    # 第 2 步：迁移——给 conversations 表添加 Phase 1 新列（忽略已存在的错误）
    for col_def in [
        "delta_text TEXT",
        "image_hash TEXT",
        "analysis_stage TEXT DEFAULT 'manual'",
        "task_id TEXT",
        "context_summary TEXT",
    ]:
        try:
            conn.execute(f"ALTER TABLE conversations ADD COLUMN {col_def}")
        except sqlite3.OperationalError:
            pass  # 列已存在

    # 第 3 步：建依赖新列的索引（列已确保存在）
    try:
        conn.execute("CREATE INDEX IF NOT EXISTS idx_conv_task ON conversations(task_id)")
    except sqlite3.OperationalError:
        pass
    conn.commit()


def _make_session_id(app_process: str, contact: str) -> str:
    raw = f"{app_process}|{contact}"
    return hashlib.md5(raw.encode()).hexdigest()[:12]


def _text_hash(text: str) -> str:
    """对文本取摘要，用于去重"""
    return hashlib.md5(text.strip().encode()).hexdigest()


# ─── Public API ───────────────────────────────────────


@dataclass
class SessionInfo:
    id: str
    app_name: str
    app_process: str
    contact: str
    updated_at: float
    msg_count: int


@dataclass
class ConversationRow:
    id: int
    session_id: str
    ocr_text: str
    confidence: float
    llm_result: Optional[str]
    captured_at: float


def upsert_session(
    app_name: str,
    app_process: str,
    contact: str = "",
    region_json: str = "",
) -> str:
    """创建或更新会话，返回 session_id"""
    conn = _get_conn()
    sid = _make_session_id(app_process, contact)
    now = time.time()
    conn.execute("""
        INSERT INTO chat_sessions (id, app_name, app_process, contact, region_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            region_json = excluded.region_json,
            updated_at  = excluded.updated_at
    """, (sid, app_name, app_process, contact, region_json, now, now))
    conn.commit()
    return sid


def save_conversation(
    session_id: str,
    ocr_text: str,
    confidence: float = 0,
    llm_result: Optional[str] = None,
    delta_text: Optional[str] = None,
    image_hash: Optional[str] = None,
    analysis_stage: str = "manual",
    task_id: Optional[str] = None,
    context_summary: Optional[str] = None,
) -> int:
    """保存一条对话快照，自动去重（相同文本不重复存）。返回 row id（去重时返回已有 id）"""
    conn = _get_conn()
    h = _text_hash(ocr_text)
    # 检查同 session 是否已有相同文本
    row = conn.execute(
        "SELECT id FROM conversations WHERE session_id=? AND text_hash=? ORDER BY id DESC LIMIT 1",
        (session_id, h),
    ).fetchone()
    if row:
        return row["id"]
    now = time.time()
    cur = conn.execute(
        """INSERT INTO conversations
           (session_id, ocr_text, text_hash, confidence, llm_result, captured_at,
            delta_text, image_hash, analysis_stage, task_id, context_summary)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (session_id, ocr_text, h, confidence, llm_result, now,
         delta_text, image_hash, analysis_stage, task_id, context_summary),
    )
    conn.commit()
    # 更新 session 时间
    conn.execute("UPDATE chat_sessions SET updated_at=? WHERE id=?", (now, session_id))
    conn.commit()
    return cur.lastrowid or 0


def update_llm_result(conv_id: int, llm_result: str):
    """分析完成后回填 LLM 结果"""
    conn = _get_conn()
    conn.execute("UPDATE conversations SET llm_result=? WHERE id=?", (llm_result, conv_id))
    conn.commit()


def list_sessions(limit: int = 50) -> list[SessionInfo]:
    """列出最近的会话"""
    conn = _get_conn()
    rows = conn.execute("""
        SELECT s.*, COUNT(c.id) as msg_count
        FROM chat_sessions s
        LEFT JOIN conversations c ON c.session_id = s.id
        GROUP BY s.id
        ORDER BY s.updated_at DESC
        LIMIT ?
    """, (limit,)).fetchall()
    return [
        SessionInfo(
            id=r["id"],
            app_name=r["app_name"],
            app_process=r["app_process"],
            contact=r["contact"],
            updated_at=r["updated_at"],
            msg_count=r["msg_count"],
        )
        for r in rows
    ]


def get_session_conversations(session_id: str, limit: int = 20) -> list[ConversationRow]:
    """获取某个会话的最近对话"""
    conn = _get_conn()
    rows = conn.execute(
        "SELECT * FROM conversations WHERE session_id=? ORDER BY captured_at DESC LIMIT ?",
        (session_id, limit),
    ).fetchall()
    return [
        ConversationRow(
            id=r["id"],
            session_id=r["session_id"],
            ocr_text=r["ocr_text"],
            confidence=r["confidence"],
            llm_result=r["llm_result"],
            captured_at=r["captured_at"],
        )
        for r in rows
    ]


def get_latest_conversation(session_id: str) -> Optional[ConversationRow]:
    """获取某个会话最近一条有 LLM 结果的对话"""
    conn = _get_conn()
    row = conn.execute(
        "SELECT * FROM conversations WHERE session_id=? AND llm_result IS NOT NULL ORDER BY captured_at DESC LIMIT 1",
        (session_id,),
    ).fetchone()
    if not row:
        return None
    return ConversationRow(
        id=row["id"],
        session_id=row["session_id"],
        ocr_text=row["ocr_text"],
        confidence=row["confidence"],
        llm_result=row["llm_result"],
        captured_at=row["captured_at"],
    )

