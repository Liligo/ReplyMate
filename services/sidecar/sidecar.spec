# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec — 将 ReplyMate Sidecar 打包为单目录可执行程序
输出：dist/replymate-sidecar/replymate-sidecar.exe
"""
import sys
import os
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

block_cipher = None

# RapidOCR 需要携带 ONNX 模型文件
rapidocr_datas = collect_data_files('rapidocr_onnxruntime', include_py_files=False)
# onnxruntime 需要携带动态库
onnxruntime_datas = collect_data_files('onnxruntime', include_py_files=False)

a = Analysis(
    ['src/replymate_sidecar/__main__.py'],
    pathex=['src'],
    binaries=[],
    datas=[
        *rapidocr_datas,
        *onnxruntime_datas,
    ],
    hiddenimports=[
        'replymate_sidecar',
        'replymate_sidecar.api',
        'replymate_sidecar.config',
        'replymate_sidecar.db',
        'replymate_sidecar.models',
        'replymate_sidecar.ocr',
        'replymate_sidecar.region_watcher',
        'replymate_sidecar.screenshot',
        'replymate_sidecar.text_diff',
        'replymate_sidecar.window',
        'uvicorn',
        'uvicorn.logging',
        'uvicorn.loops',
        'uvicorn.loops.auto',
        'uvicorn.protocols',
        'uvicorn.protocols.http',
        'uvicorn.protocols.http.auto',
        'uvicorn.protocols.websockets',
        'uvicorn.protocols.websockets.auto',
        'uvicorn.lifespan',
        'uvicorn.lifespan.on',
        'uvicorn.lifespan.off',
        'fastapi',
        'starlette',
        'pydantic',
        'sse_starlette',
        'mss',
        'mss.windows',
        'PIL',
        'imagehash',
        'win32gui',
        'win32process',
        'win32api',
        'win32con',
        'ctypes',
        'ctypes.wintypes',
        'sqlite3',
        *collect_submodules('rapidocr_onnxruntime'),
        *collect_submodules('onnxruntime'),
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['tkinter', 'matplotlib', 'scipy', 'pandas', 'numpy.testing'],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='replymate-sidecar',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,   # 无控制台窗口
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon='../../apps/desktop-app/resources/icon.ico',
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=[],
    name='replymate-sidecar',
)

