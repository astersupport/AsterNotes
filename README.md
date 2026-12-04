# Aster Notes

**Aster Notes** 是一款面向 **Windows** 与 **Android** 的本地优先、**TextPack-First** Markdown 笔记管理应用，基于 Tauri v2 + Rust + 原生前端构建。

相比传统分散存放图片附件的 Markdown 笔记工具，Aster Notes 以自包含的 `.textpack`（TextBundle v2 ZIP 容器）作为核心格式——单文件内置正文、图片与元数据，结合 **Syncthing** 等本地同步工具即可在电脑与手机之间实现零图床、不断图、高可靠的跨端同步。

> **致谢与来源声明**：本项目基于开源项目 [sonicacd/rollcatmd](https://github.com/sonicacd/rollcatmd) 进行深度二次开发，完整保留原项目开源协议，并在此基础上重构为本地仓库（Vault）架构与双端笔记管理工作流。

---

## 核心特性

### 1. 本地仓库与 TextPack-First 架构
- **双端一致的本地仓库（Vault）**：Windows 端采用 Rust 原生文件系统与后台监听，Android 端基于 SAF（Storage Access Framework）实现持久化目录授权与原生树扫描。
- **独立文档标题与自动保存**：文档名称与正文 Markdown 分离，修改名称实时同步文件与页签；编辑后 800ms 自动静默落盘，支持多页签与右键菜单操作。
- **防断链跨文档笔记内链**：为每篇 `.textpack` 在 `info.json` 中写入永久 `noteId`，通过 `aster://note/<id>` 协议链接实现跨笔记直跳，重命名文件或移动目录永不断链；配套工具栏前进/后退历史导航（`Alt+←` / `Alt+→`）。
- **仓库内 `.trash` 回收站**：软删除的笔记与文件夹统一移入仓库根目录隐藏目录 `.trash` 并记录原相对路径，支持跨端原位恢复、同名自动避让、单条彻底删除与一键清空。

### 2. 千篇级检索与无污染元数据
- **毫秒级全局全文搜索（`Ctrl+K`）**：前端基于 `IndexedDB` 维护增量索引（解析 `.textpack` 时仅解压 `info.json` 与 `text.md`，跳过 `assets/` 图片），同时兼容检索 `.textpack` 与外部 `.md` 正文，支持多关键词分词、片段高亮与 `#标签` 检索。
- **纯净元数据管理**：笔记置顶（可折叠置顶分组）与多标签均写入 `info.json`，不往正文插入 YAML Frontmatter；支持侧栏按名称（A-Z / Z-A）与修改时间（最新/最早）四态排序。
- **孤儿图片自动清理**：保存 `.textpack` 时自动剔除 `assets/` 中已从正文删除的冗余图片，防止体积膨胀；当前会话内存中保留撤回缓冲，按 `Ctrl+Z` 不裂图。
- **Obsidian 平滑迁移工具**：支持单篇或按文件夹/全仓库批量将旧 `.md` 升级为 `.textpack`，自动兼容标准 Markdown 与 Obsidian `![[图片.png]]` 及同级 `附件/` 目录查找；保留原外部图片，旧 `.md` 全部安全移入 `.trash`。

### 3. 跨端同步与高频读写体验
- **Syncthing 外部修改热重载与冲突保护**：基于内容双哈希指纹精准识别外部同步变更；无未保存编辑时静默原位刷新并保留滚动位置，存在本地修改时暂停自动保存并弹出冲突保护条（支持加载外部版本、覆盖保存或另存冲突副本）。
- **正文图片全屏灯箱**：点击正文图片全屏预览，支持光标中心滚轮缩放、拖拽平移、旋转 90°、`1:1` 原始像素查看、多图切换、一键复制图片，以及 Android 双指捏合缩放手势。
- **收集箱速记（`Ctrl+Shift+N`）**：随时唤起轻量速记框（支持文字与直接 `Ctrl+V` 贴图，`Ctrl+Enter` 秒存），自动带时间戳追加至仓库根目录 `收集箱.textpack`；手机端提供右下角单手悬浮速记按钮。
- **本地非图片附件直开**：点击笔记中的 PDF、DOCX、XLSX、ZIP 等本地附件链接（兼容 Obsidian `![[文件.pdf]]`），自动在仓库及同级 `附件/` 目录定位并调用系统默认程序打开。
- **高保真导出与多视图**：支持所见即所得、源码模式、阅读模式切换，支持浅色/深色/护眼主题、大文档流畅模式、全文长图导出与直接生成带图 PDF。

---

## 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Ctrl + K` | 打开全局全文搜索与快速跳转 |
| `Ctrl + Shift + N` | 打开收集箱速记（弹窗内 `Ctrl + Enter` 写入） |
| `Ctrl + N` | 在当前仓库新建 `.textpack` 笔记 |
| `Ctrl + S` / `Ctrl + Shift + S` | 手动保存 / 另存为 |
| `Ctrl + F` / `Ctrl + G` | 当前文档查找替换 / 跳转到行 |
| `Alt + ←` / `Alt + →` | 浏览历史后退 / 前进 |
| `Ctrl + 1` / `2` / `3` | 切换所见即所得 / 源码 / 阅读模式 |

---

## 跨端同步建议（Syncthing）

Aster Notes 不绑定任何私有云服务，推荐配合开源的 **Syncthing** 同步本地仓库文件夹：

1. 在电脑与手机的 Syncthing 中共享同一个本地笔记仓库目录。
2. 在 Windows 版与 Android 版 Aster Notes 左侧栏点击 `📂` 选择该同步目录即可。
3. 仓库内 `.trash` 隐藏目录默认随仓库同步，电脑误删的笔记在手机上也能直接恢复；如不希望同步回收站，可在仓库根目录的 `.stignore` 中添加 `.trash`。

---

## 开发与构建指南

### 环境依赖
- **Node.js** 18+
- **Rust**（stable 工具链）与 Visual Studio C++ Build Tools（Windows）
- **Android SDK / NDK** 与 `aarch64-linux-android` Rust 目标（仅构建 Android APK 时需要）

### 安装依赖与桌面调试
```bash
npm install
npm run dev