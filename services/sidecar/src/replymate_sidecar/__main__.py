"""
Sidecar 启动入口 — PyInstaller 打包后的入口点
直接启动 uvicorn，监听 127.0.0.1:18960
"""
import sys
import os
import uvicorn

def main():
    # 确保打包后的 sys.path 包含 sidecar 模块
    if getattr(sys, 'frozen', False):
        base = sys._MEIPASS
        if base not in sys.path:
            sys.path.insert(0, base)

    port = int(os.environ.get('REPLYMATE_SIDECAR_PORT', '18960'))
    uvicorn.run(
        'replymate_sidecar.api:app',
        host='127.0.0.1',
        port=port,
        log_level='info',
        workers=1,
    )

if __name__ == '__main__':
    main()

