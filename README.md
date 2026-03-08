# ReplyMate

PC 端对话辅助助手 / 潜台词翻译器。基于大语言模型，为微信、QQ 等任意桌面聊天软件提供实时对话分析、潜台词翻译及高情商话术建议。

## ✨ 功能亮点

- 🎯 **实时对话分析** — 截图 → OCR → AI 分析，一键获取对方潜台词
- 💬 **高情商回复建议** — 根据关系标签（上级/客户/伴侣等）生成 3 条风格各异的回复
- 🏷 **9 种关系标签** — 上级/客户/同事/家人/伴侣/下属/好友/普通朋友/老师，支持自定义
- 👁 **VLM 视觉模型** — 支持传入对话截图，理解表情包、图片等非文字内容
- 🔒 **隐私保护** — 本地处理，敏感信息自动脱敏
- 📡 **实时监听** — 自动检测新消息，增量 OCR + 快速分析

## 📦 安装使用

### 普通用户

从 [Releases](https://github.com/replymate/ReplyMate/releases) 下载最新安装包，运行即可。

首次使用：
1. 打开设置（托盘右键 → 设置），填写 AI 模型 API Key
2. 打开聊天软件，点击「标定聊天区域」框选消息区域
3. 按 `Alt+S` 分析当前对话

### 快捷键

| 快捷键 | 功能 |
|--------|------|
| `Alt+S` | 分析当前对话 |
| `Alt+1/2/3` | 复制第 1/2/3 条建议 |
| `Esc` | 关闭面板 |

---

## 🛠 开发指南

### 1. 启动 Python Sidecar（截图 + OCR 服务）

```bash
cd services/sidecar
pip install -r requirements.txt
python -m uvicorn replymate_sidecar.api:app --host 127.0.0.1 --port 18960
```

### 2. 启动 Electron 客户端

```bash
cd apps/desktop-app
npm install
npm run dev
```

### 3. 构建安装包

```bash
# 完整构建（含 Sidecar 打包）
./build.bat

# 仅构建 Electron 应用（开发调试用）
cd apps/desktop-app
npm run dist:win
```

## 项目结构

```
apps/desktop-app/    # Electron + React 主应用
  src/main/          # Electron 主进程（sidecar管理、IPC、托盘、窗口）
  src/preload/       # 预加载脚本（contextBridge IPC 桥接）
  src/renderer/      # React 渲染进程（FloatingDot、ResultCard、Settings）
  resources/         # 应用图标、sidecar 打包输出
services/sidecar/    # Python FastAPI sidecar（截图、OCR、窗口信息）
doc/                 # 产品文档与工程设计
```

## 📄 License

MIT License — 详见 [LICENSE](LICENSE)

