<div align="center">
  <h1>为 Aster Notes 贡献代码 / Contributing to Aster Notes</h1>
  <p>
    <a href="#中文贡献指南"><strong>🇨🇳 中文贡献指南</strong></a>
    &nbsp;|&nbsp;
    <a href="#english-contribution-guide"><strong>🇬🇧 English Guide</strong></a>
  </p>
</div>

---

## 中文贡献指南

感谢你对 **Aster Notes** 的关注与支持！我们致力于打造一款面向 Windows 与 Android 的本地优先、**TextPack-First** 笔记软件，让图文封装与跨端同步变得简单可靠。无论是反馈 Bug、提出功能建议，还是直接提交代码，都非常欢迎。

### 1. 开源协议约定（GPL-3.0）

- 本项目主协议采用 **GNU General Public License v3.0 (GPL-3.0)**，上游基础代码保留 **Apache-2.0** 声明（详见根目录 `LICENSE`、`LICENSE-APACHE-UPSTREAM.txt` 与 `NOTICE.txt`）。
- 向本仓库提交 Pull Request，即表示你同意你的贡献代码在 **GPL-3.0** 协议下公开分发，以保证所有改进永远回馈开源社区。

### 2. 核心开发原则

在编写新功能或修复问题时，请尽量遵循以下约定：

- **坚持 TextPack-First 设计**：笔记内容与图片应优先封装在 `.textpack`（TextBundle v2 ZIP 容器）中，元数据（如 `noteId`、标签、置顶状态）写入 `info.json`，避免向用户正文插入冗余 YAML Frontmatter。
- **双端兼容意识**：涉及文件读写、路径处理或交互细节时，请同时考虑 **Windows（Rust 原生文件系统）** 与 **Android（SAF `content://` URI 与触屏窄屏布局）**。
- **模块化拆分**：新增独立功能模块请优先在 `src/` 或 `src-tauri/src/` 下新建独立文件，避免继续扩大 `src/renderer.js` 的体积。
- **严禁提交敏感或构建产物**：切勿提交 `*.keystore`、`keystore.properties`、`release-dist/`、`src-tauri/target/` 或 `node_modules/`。

### 3. 本地开发环境搭建

#### 环境要求
- **Node.js** 18+
- **Rust**（stable 工具链）与 C++ 构建工具（Windows 需安装 Visual Studio C++ Build Tools）
- **Android SDK / NDK** 与 `aarch64-linux-android` Rust 目标（仅调试/构建 Android 时需要）

#### 启动与构建命令
```bash
# 1. Fork 本仓库并克隆到本地
git clone [https://github.com/你的用户名/AsterNotes.git](https://github.com/你的用户名/AsterNotes.git)
cd AsterNotes

# 2. 安装前端依赖（postinstall 会自动应用 patches/ 补丁）
npm install

# 3. 启动桌面端开发调试
npm run dev

# 4. 构建验证
npm run build:renderer   # 验证前端构建
npm run dist:win         # 打包 Windows 单文件 EXE
npm run dist:android     # 打包 Android APK（需先配置 rustup target add aarch64-linux-android）
```

### 4. 提交 Issue 与 Pull Request 规范

#### 反馈 Bug 或建议功能
请前往 [GitHub Issues](https://github.com/astersupport/AsterNotes/issues) 新建问题，并尽量附带：
1. **运行平台与版本**（例如：`Windows 11 / Aster Notes v1.0.0` 或 `Android 14 / 小米澎湃 OS`）。
2. **复现步骤**与**实际表现 / 预期表现**（如涉及界面或 Android SAF 文件命名问题，附上截图会大幅加快排查）。

#### 提交代码（Pull Request）
1. 从 `main` 分支切出语义化的功能/修复分支（如 `feat/backlinks-panel` 或 `fix/android-saf-rename`）。
2. 保持单次 PR 聚焦单一目标，提交前请确保 `npm run build:renderer` 与 `cargo check`（在 `src-tauri/` 下）均无报错。
3. 建议使用简洁的 Conventional Commits 提交信息：
   - `feat:` 新增功能
   - `fix:` 修复问题
   - `docs:` 文档与说明更新
   - `refactor:` 代码重构与精简

---

## English Contribution Guide

Thank you for your interest in contributing to **Aster Notes**! Our goal is to build a reliable, local-first, **TextPack-first** note-taking app for Windows and Android. Bug reports, feature ideas, documentation improvements, and Pull Requests are all warmly welcome.

### 1. License Agreement (GPL-3.0)

- Aster Notes is licensed under **GNU General Public License v3.0 (GPL-3.0)**, while upstream portions retain their **Apache-2.0** notice (see `LICENSE`, `LICENSE-APACHE-UPSTREAM.txt`, and `NOTICE.txt`).
- By submitting a Pull Request, you agree that your contributions will be licensed under **GPL-3.0** so that improvements remain open to the community.

### 2. Architectural Principles

Please keep these core design principles in mind when contributing:

- **TextPack-First**: Bundle Markdown text and images inside self-contained `.textpack` archives (TextBundle v2). Store metadata (`noteId`, tags, pinned status) inside `info.json` rather than injecting YAML frontmatter into user Markdown.
- **Cross-Platform Parity**: When modifying storage or UI logic, account for both **Windows** (native Rust filesystem paths) and **Android** (SAF `content://` URIs and mobile touch layouts).
- **Modular Structure**: Place new self-contained features in dedicated modules under `src/` or `src-tauri/src/` rather than growing `src/renderer.js`.
- **Keep Secrets & Build Artifacts Out**: Never commit `*.keystore`, `keystore.properties`, `release-dist/`, `src-tauri/target/`, or `node_modules/`.

### 3. Local Development Setup

#### Prerequisites
- **Node.js** 18+
- **Rust** (stable toolchain) and platform C++ build tools (Visual Studio C++ Build Tools on Windows)
- **Android SDK / NDK** and the `aarch64-linux-android` Rust target (only required for Android builds)

#### Common Commands
```bash
# 1. Fork and clone your repository
git clone [https://github.com/YOUR_USERNAME/AsterNotes.git](https://github.com/YOUR_USERNAME/AsterNotes.git)
cd AsterNotes

# 2. Install dependencies (postinstall automatically applies patches/)
npm install

# 3. Start desktop dev mode
npm run dev

# 4. Build checks
npm run build:renderer   # Verify frontend bundle
npm run dist:win         # Build portable Windows EXE
npm run dist:android     # Build Android APK (requires rustup target add aarch64-linux-android)
```

### 4. Issues & Pull Requests

#### Reporting Bugs or Suggesting Features
Open an issue on [GitHub Issues](https://github.com/astersupport/AsterNotes/issues) and include:
1. **OS & App Version** (e.g., `Windows 11 / v1.0.0` or `Android 14`).
2. **Steps to reproduce**, expected vs. actual behavior, and screenshots if applicable.

#### Submitting a Pull Request
1. Create a focused branch from `main` (e.g., `feat/backlinks-panel` or `fix/android-saf-rename`).
2. Ensure `npm run build:renderer` and `cargo check` (inside `src-tauri/`) pass without errors before submitting.
3. Follow Conventional Commits for commit messages (`feat:`, `fix:`, `docs:`, `refactor:`).