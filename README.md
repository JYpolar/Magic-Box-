# 魔盒聚口

Unzip? Compress? Convert format and Uninstall? So easy!

魔盒聚口是一款面向 Windows 桌面的工具聚合软件 MVP，目标功能包括文件解/压缩、格式转换、程序深度卸载，以及未来接入 AI 的自然语言需求输入。

## 技术选型

- Electron：优先满足 Windows 图形界面和 EXE/安装包交付，后续可继续扩展 macOS/Linux。
- Vite + React + TypeScript：界面开发快，类型约束清晰。
- 模块化核心目录：各功能拆在 `src/core/*`，通过 `src/core/task-router` 统一调度，避免功能之间互相耦合。

## 开发命令

```bash
npm install
npm run dev
```

## 构建命令

```bash
npm run build
npm run dist:win
```

`npm run dist:win` 会在 `release/魔盒聚口-x.x.x/` 下生成 Windows NSIS 安装包，并复制同版本更新日志。

## 发布规则

- 每次发布前更新 `package.json` 中的版本号。
- 每个新版本必须在 `release-notes/` 下新增对应版本的 Markdown 更新日志，例如 `0.1.4.md`。
- 每个版本独立输出到 `release/魔盒聚口-x.x.x/`，不覆盖旧版本安装包。

## 当前 MVP 范围

- 支持点击选择单个或多个文件/文件夹。
- 支持将文件拖拽到顶部导入区域。
- 支持快捷入口：文件解/压缩、图片/视频压缩、格式转换、深度卸载。
- 支持底部需求输入框，并预留未来 AI 解析入口。
- 核心功能以独立服务形式隔离，MVP 阶段先返回任务意图和状态，不直接执行破坏性操作。
