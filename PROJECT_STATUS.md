# 魔盒聚口项目状态

## 当前项目目标

魔盒聚口是一款面向 Windows 的开源桌面工具 MVP，核心目标是提供文件解压缩、图片压缩、格式转换、深度卸载等功能。当前阶段重点是桌面端体验迭代、安装包交付和后续上线前整理。

## 已完成功能

- Windows 桌面端 Electron + React 图形界面。
- 文件导入：支持选择文件、拖拽导入、批量导入、清空导入。
- 导出位置：支持用户选择导出目录，并保存上次关闭时的导出位置。
- 文件解压缩：支持 ZIP、RAR、7Z、TAR、TAR.GZ 相关处理；压缩支持密码输入，TAR/TAR.GZ 不支持加密提示。
- 加密压缩包解压：检测到密码后弹出密码输入框，支持验证后继续解压。
- 解压缩任务进度：已有实时进度条、取消按钮、完成状态动画逻辑。
- 图片压缩：支持 JPG、PNG、WEBP、HEIC、GIF 输入，输出 JPG/GIF；支持目标大小压缩。
- 格式转换：支持图片、音频、文档等格式转换框架。
- 深度卸载：支持导入 EXE/LNK 后扫描官方卸载程序和残留数据，并提供清理流程。
- 开源化：已移除桌面端激活/授权校验、授权后端、授权配置脚本和免激活专用打包分支，项目使用 MIT License。
- 打包流程：已有 Windows 安装包打包脚本。

## 尚未完成功能

- 桌面端 UI 仍在细节迭代中，尤其是设置面板、功能弹窗、进度状态和小窗口布局。
- 格式转换、图片压缩等任务的进度反馈还需要继续统一成真实可感知进度。
- 深度卸载能力仍需更多真实软件样本验证，特别是注册表残留和占用文件处理。
- macOS 和 Linux 兼容尚未实现。

## 当前主要架构

- 桌面端：
  - Electron 主进程：`src/main/index.ts`
  - Electron preload：`src/preload/index.ts`
  - React 渲染层：`src/renderer/App.tsx`
  - 渲染层样式：`src/renderer/styles.css`
  - 共享类型：`src/shared/types.ts`
  - 核心能力分层位于 `src/core/`，包括归档、图片、转换、卸载、设置等模块。

## 最近修改的核心文件

- `src/shared/types.ts`
- `src/core/app-settings/appSettingsStore.ts`
- `src/main/index.ts`
- `src/preload/index.ts`
- `src/renderer/global.d.ts`
- `src/renderer/App.tsx`
- `src/renderer/styles.css`
- `package.json`
- `LICENSE`

## 已知问题

- 用户多次反馈 Codex 桌面端出现 `{"detail":"Bad Request"}`，这是协作工具通信错误，不是项目业务代码错误。
- 部分历史文件存在编码乱码风险，后续修改中文字符串时应确认 UTF-8。
- 当前 git 工作区包含大量历史未跟踪文件和生成物，提交前必须谨慎区分业务范围。

## 已验证通过的命令

- `npm.cmd run build`
  - 结果：通过。完成 TypeScript 主进程/渲染层检查和 Vite 构建。
- `Invoke-WebRequest -Uri http://127.0.0.1:5173 -UseBasicParsing -TimeoutSec 3`
  - 结果：曾返回 `200`，表示预览服务当时可访问。
- Electron 预览进程曾成功启动。

## 正确的开发、构建和打包命令

- 开发预览：
  ```powershell
  npm.cmd run dev
  ```
  注意：这是 watch/常驻开发模式，只应在明确需要预览时启动。

- 构建检查：
  ```powershell
  npm.cmd run build
  ```

- 打包 Windows 安装包：
  ```powershell
  npm.cmd run dist:win
  ```

## 下一步最优先的三个任务

1. 完成桌面端设置入口和设置持久化的 UI 验收，确认导出位置重启后保持一致。
2. 统一图片压缩和格式转换的任务进度反馈，避免停留在“准备处理”后突然完成。
3. 梳理开源发布材料，确认 README、更新日志和安装包说明均不再提及旧授权流程。
