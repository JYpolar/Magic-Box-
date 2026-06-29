import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  screen,
  shell
} from "electron";
import type { MessageBoxOptions } from "electron";
import os from "node:os";
import path from "node:path";
import { loadAppSettings, saveAppSettings } from "../core/app-settings/appSettingsStore";
import { validateArchivePasswords } from "../core/archive/archiveService";
import { buildFeedbackUrl, type FeedbackUrlAppInfo } from "../core/feedback/feedbackUrl";
import { createFileEntriesFromPaths } from "../core/file-import/fileImportService";
import { runQuickAction } from "../core/task-router/taskRouter";
import {
  cleanupUninstallSession,
  createUninstallSession,
  getUninstallSession,
  runUninstallSession,
  scanInstalledSoftware
} from "../core/uninstall/uninstallService";
import { UpdateService } from "./update/updateService";
import type {
  AppInfo,
  AppSettings,
  ArchivePasswordRequiredFile,
  FeedbackOpenResult,
  QuickActionPayload,
  UninstallPrepareOptions
} from "../shared/types";

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
const APP_DISPLAY_NAME = "魔盒聚口";
const APP_USER_MODEL_ID = "com.electron.magic-box-hub";
const DEFAULT_FEEDBACK_FORM_URL = "https://faes3tcuaej.feishu.cn/share/base/form/shrcnOT3YAwoiIEEzQLXQ5VmDzh";
const activeTaskControllers = new Map<string, AbortController>();
const updateService = new UpdateService({
  hasActiveTasks: () => activeTaskControllers.size > 0
});
const normalWindowSize = { width: 560, height: 560 };
const normalWindowMinimumSize = { width: 520, height: 520 };
const minimalClosedSize = { width: 88, height: 88 };
const minimalPanelSize = { width: 352, height: 190 };
const minimalPanelToastSize = { width: 352, height: 286 };
const minimalContextMenuSize = { width: 292, height: 142 };
const minimalSettingsSize = normalWindowSize;
const minimalIconDragMoveThreshold = 4;
const WM_MOUSEMOVE = 0x0200;
const WM_LBUTTONUP = 0x0202;
const WM_CANCELMODE = 0x001f;
const WM_CAPTURECHANGED = 0x0215;
type MinimalWindowSurface = "closed" | "panel" | "panelToast" | "contextMenu" | "settings";
type MinimalPoint = {
  x: number;
  y: number;
};
type MinimalIconDragSession = {
  pressMouseGlobalX: number;
  pressMouseGlobalY: number;
  pressWindowX: number;
  pressWindowY: number;
  lastTargetX: number;
  lastTargetY: number;
  dragging: boolean;
};
const minimalModeByWindow = new WeakMap<BrowserWindow, boolean>();
const minimalSurfaceByWindow = new WeakMap<BrowserWindow, MinimalWindowSurface>();
const minimalIconDragByWindow = new WeakMap<BrowserWindow, MinimalIconDragSession>();
const minimalMousePassthroughByWindow = new WeakMap<BrowserWindow, boolean>();

function isFinitePoint(point?: Partial<MinimalPoint> | null): point is MinimalPoint {
  return Boolean(point && Number.isFinite(point.x) && Number.isFinite(point.y));
}

function roundPoint(point: MinimalPoint): MinimalPoint {
  return {
    x: Math.round(point.x),
    y: Math.round(point.y)
  };
}

function getWindowPositionDebug(ownerWindow: BrowserWindow) {
  const [positionX, positionY] = ownerWindow.getPosition();
  const bounds = ownerWindow.getBounds();
  const contentBounds = ownerWindow.getContentBounds();

  return {
    position: { x: positionX, y: positionY },
    bounds: {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height
    },
    contentBounds: {
      x: contentBounds.x,
      y: contentBounds.y,
      width: contentBounds.width,
      height: contentBounds.height
    }
  };
}

function getDisplayDebug(point: MinimalPoint) {
  const display = screen.getDisplayNearestPoint(roundPoint(point));

  return {
    id: display.id,
    scaleFactor: display.scaleFactor,
    bounds: display.bounds,
    workArea: display.workArea
  };
}

function debugMinimalDrag(label: string, data: Record<string, unknown>): void {
  console.info(`[minimal-drag] ${label}`, JSON.stringify(data));
}

function debugSavedMinimalPosition(label: string): void {
  void loadAppSettings()
    .then((settings) => {
      debugMinimalDrag(label, {
        savedPosition: settings.minimalWindowPosition ?? null
      });
    })
    .catch((error: unknown) => {
      debugMinimalDrag(label, {
        savedPosition: "unavailable",
        error: error instanceof Error ? error.message : String(error)
      });
    });
}

function saveMinimalWindowPosition(ownerWindow: BrowserWindow, reason: string): void {
  if (ownerWindow.isDestroyed()) {
    return;
  }

  const [x, y] = ownerWindow.getPosition();
  const position = { x, y };

  void saveAppSettings({ minimalWindowPosition: position })
    .then((settings) => {
      debugMinimalDrag("saved-window-position", {
        reason,
        savedPosition: settings.minimalWindowPosition ?? null
      });
    })
    .catch((error: unknown) => {
      debugMinimalDrag("save-window-position-failed", {
        reason,
        position,
        error: error instanceof Error ? error.message : String(error)
      });
    });
}

function createAppInfo(): AppInfo {
  return {
    name: APP_DISPLAY_NAME,
    version: app.getVersion()
  };
}

function getAppIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, "icons", "magic-box.ico")
    : path.join(app.getAppPath(), "resources", "icons", "magic-box.ico");
}

function getOperatingSystemLabel(): string {
  const platformName =
    process.platform === "win32"
      ? "Windows"
      : process.platform === "darwin"
        ? "macOS"
        : process.platform === "linux"
          ? "Linux"
          : os.type() || process.platform;
  const release = os.release();
  const version = typeof os.version === "function" ? os.version() : "";
  const versionDetail = version && version !== release ? ` (${version})` : "";

  return `${platformName} ${release}${versionDetail}`;
}

function createFeedbackAppInfo(): FeedbackUrlAppInfo {
  return {
    source: "client",
    version: app.getVersion(),
    os: getOperatingSystemLabel(),
    arch: process.arch
  };
}

function showMessageBoxForWindow(ownerWindow: BrowserWindow | null | undefined, options: MessageBoxOptions) {
  return ownerWindow && !ownerWindow.isDestroyed()
    ? dialog.showMessageBox(ownerWindow, options)
    : dialog.showMessageBox(options);
}

async function openFeedback(ownerWindow?: BrowserWindow | null): Promise<FeedbackOpenResult> {
  const buildResult = buildFeedbackUrl(
    process.env.MAGIC_BOX_FEEDBACK_URL?.trim() || DEFAULT_FEEDBACK_FORM_URL,
    createFeedbackAppInfo()
  );

  if (!buildResult.ok) {
    await showMessageBoxForWindow(ownerWindow, {
      type: "warning",
      title: "反馈入口不可用",
      message: "暂时无法打开反馈入口",
      detail: buildResult.message
    });

    return {
      ok: false,
      errorCode: buildResult.error,
      message: buildResult.message
    };
  }

  try {
    await shell.openExternal(buildResult.url);

    return {
      ok: true,
      url: buildResult.url,
      message: "已打开默认浏览器，请在飞书表单中提交反馈。"
    };
  } catch {
    const result = await showMessageBoxForWindow(ownerWindow, {
      type: "warning",
      title: "反馈入口打开失败",
      message: "未能打开默认浏览器",
      detail: "可以复制反馈链接后，手动粘贴到浏览器中打开。",
      buttons: ["复制反馈链接", "关闭"],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    const copiedToClipboard = result.response === 0;

    if (copiedToClipboard) {
      clipboard.writeText(buildResult.url);
    }

    return {
      ok: false,
      errorCode: "open-failed",
      url: buildResult.url,
      copiedToClipboard,
      message: copiedToClipboard
        ? "打开浏览器失败，已复制反馈链接。"
        : "打开浏览器失败，可复制反馈链接后粘贴到浏览器。"
    };
  }
}

function keepBoundsOnScreen(x: number, y: number, width: number, height: number) {
  const display = screen.getDisplayMatching({ x, y, width, height });
  const { workArea } = display;

  return {
    x: Math.min(Math.max(workArea.x, x), workArea.x + Math.max(0, workArea.width - width)),
    y: Math.min(Math.max(workArea.y, y), workArea.y + Math.max(0, workArea.height - height)),
    width,
    height
  };
}

function resizeWindowNearCurrentPosition(ownerWindow: BrowserWindow, width: number, height: number): void {
  const [x, y] = ownerWindow.getPosition();
  ownerWindow.setBounds(keepBoundsOnScreen(x, y, width, height));
}

function getMinimalSurfaceSize(surface: MinimalWindowSurface) {
  return surface === "settings"
    ? minimalSettingsSize
    : surface === "contextMenu"
      ? minimalContextMenuSize
      : surface === "panelToast"
        ? minimalPanelToastSize
        : surface === "panel"
          ? minimalPanelSize
          : minimalClosedSize;
}

function resizeMinimalWindow(ownerWindow: BrowserWindow, surface: MinimalWindowSurface): void {
  const size = getMinimalSurfaceSize(surface);
  const previousSurface = minimalSurfaceByWindow.get(ownerWindow) ?? "closed";

  if (surface === "settings" || previousSurface === "settings") {
    resizeWindowNearCurrentPosition(ownerWindow, size.width, size.height);
    minimalSurfaceByWindow.set(ownerWindow, surface);
    return;
  }

  if (surface !== "contextMenu" && previousSurface !== "contextMenu") {
    resizeWindowNearCurrentPosition(ownerWindow, size.width, size.height);
    minimalSurfaceByWindow.set(ownerWindow, surface);
    return;
  }

  const currentBounds = ownerWindow.getBounds();
  ownerWindow.setBounds({
    x: currentBounds.x,
    y: currentBounds.y,
    width: size.width,
    height: size.height
  });
  minimalSurfaceByWindow.set(ownerWindow, surface);
}

function syncMinimalAlwaysOnTop(ownerWindow: BrowserWindow, focused = ownerWindow.isFocused()): void {
  if (ownerWindow.isDestroyed()) {
    return;
  }

  if (minimalModeByWindow.get(ownerWindow) !== true) {
    ownerWindow.setAlwaysOnTop(false);
    return;
  }

  if (focused) {
    ownerWindow.setAlwaysOnTop(true, "floating");
    return;
  }

  ownerWindow.setAlwaysOnTop(false);
}

function applyWindowDisplayMode(
  ownerWindow: BrowserWindow,
  minimalMode: boolean,
  surface: MinimalWindowSurface = "closed"
): void {
  minimalModeByWindow.set(ownerWindow, minimalMode);
  setMinimalMousePassthrough(ownerWindow, false);
  stopMinimalIconDrag(ownerWindow, "display-mode-change");

  if (minimalMode) {
    if (ownerWindow.isMaximized()) {
      ownerWindow.unmaximize();
    }

    ownerWindow.setResizable(false);
    ownerWindow.setMinimumSize(minimalClosedSize.width, minimalClosedSize.height);
    syncMinimalAlwaysOnTop(ownerWindow);
    ownerWindow.setHasShadow(false);
    resizeMinimalWindow(ownerWindow, surface);
    return;
  }

  minimalSurfaceByWindow.set(ownerWindow, "closed");
  ownerWindow.setAlwaysOnTop(false);
  ownerWindow.setHasShadow(true);
  ownerWindow.setResizable(true);
  ownerWindow.setMinimumSize(normalWindowMinimumSize.width, normalWindowMinimumSize.height);
  ownerWindow.setSize(normalWindowSize.width, normalWindowSize.height);
  ownerWindow.center();
}

function canDragMinimalIcon(ownerWindow: BrowserWindow): boolean {
  const surface = minimalSurfaceByWindow.get(ownerWindow) ?? "closed";

  return minimalModeByWindow.get(ownerWindow) === true && (surface === "closed" || surface === "panel");
}

function stopMinimalIconDrag(ownerWindow: BrowserWindow, reason = "stop"): void {
  const session = minimalIconDragByWindow.get(ownerWindow);

  if (!session) {
    return;
  }

  const windowPosition = ownerWindow.isDestroyed() ? null : getWindowPositionDebug(ownerWindow);

  debugMinimalDrag("pointer-up", {
    reason,
    dragging: session.dragging,
    actualWindow: windowPosition,
    lastTarget: {
      x: session.lastTargetX,
      y: session.lastTargetY
    }
  });

  minimalIconDragByWindow.delete(ownerWindow);

  if (session.dragging && !ownerWindow.isDestroyed()) {
    saveMinimalWindowPosition(ownerWindow, reason);
  }
}

function setMinimalMousePassthrough(ownerWindow: BrowserWindow, passthrough: boolean): void {
  if (ownerWindow.isDestroyed()) {
    return;
  }

  const shouldPassthrough = passthrough && minimalModeByWindow.get(ownerWindow) === true;

  if (minimalMousePassthroughByWindow.get(ownerWindow) === shouldPassthrough) {
    return;
  }

  minimalMousePassthroughByWindow.set(ownerWindow, shouldPassthrough);
  ownerWindow.setIgnoreMouseEvents(shouldPassthrough, shouldPassthrough ? { forward: true } : undefined);
}

function startMinimalIconDrag(ownerWindow: BrowserWindow): void {
  if (!canDragMinimalIcon(ownerWindow)) {
    stopMinimalIconDrag(ownerWindow, "cannot-drag");
    return;
  }

  const [pressWindowX, pressWindowY] = ownerWindow.getPosition();
  const pressMouseGlobal = screen.getCursorScreenPoint();

  if (
    !Number.isFinite(pressWindowX) ||
    !Number.isFinite(pressWindowY) ||
    !isFinitePoint(pressMouseGlobal)
  ) {
    stopMinimalIconDrag(ownerWindow, "invalid-pointer-down");
    return;
  }

  setMinimalMousePassthrough(ownerWindow, false);

  minimalIconDragByWindow.set(ownerWindow, {
    pressMouseGlobalX: pressMouseGlobal.x,
    pressMouseGlobalY: pressMouseGlobal.y,
    pressWindowX,
    pressWindowY,
    lastTargetX: pressWindowX,
    lastTargetY: pressWindowY,
    dragging: false
  });

  debugMinimalDrag("pointer-down", {
    pressMouseGlobal,
    pressWindowPos: { x: pressWindowX, y: pressWindowY },
    window: getWindowPositionDebug(ownerWindow),
    display: getDisplayDebug(pressMouseGlobal)
  });
  debugSavedMinimalPosition("pointer-down-saved-position");
}

// Movement lock: keep minimal icon movement isolated here. Do not use renderer
// offsets, child element coordinates, CSS left/top, transforms, or margins here.
// Upload changes may call this path, but must not move renderer children.
function updateMinimalIconDrag(ownerWindow: BrowserWindow): void {
  const session = minimalIconDragByWindow.get(ownerWindow);

  if (!session || ownerWindow.isDestroyed() || !canDragMinimalIcon(ownerWindow)) {
    return;
  }

  const cursorPoint = screen.getCursorScreenPoint();
  const deltaX = cursorPoint.x - session.pressMouseGlobalX;
  const deltaY = cursorPoint.y - session.pressMouseGlobalY;

  if (
    !isFinitePoint(cursorPoint) ||
    !Number.isFinite(deltaX) ||
    !Number.isFinite(deltaY)
  ) {
    stopMinimalIconDrag(ownerWindow, "invalid-pointer-move");
    return;
  }

  if (!session.dragging && Math.hypot(deltaX, deltaY) < minimalIconDragMoveThreshold) {
    return;
  }

  const nextWindowX = Math.round(session.pressWindowX + deltaX);
  const nextWindowY = Math.round(session.pressWindowY + deltaY);

  if (!Number.isFinite(nextWindowX) || !Number.isFinite(nextWindowY)) {
    stopMinimalIconDrag(ownerWindow, "invalid-target-position");
    return;
  }

  if (nextWindowX === session.lastTargetX && nextWindowY === session.lastTargetY) {
    return;
  }

  session.dragging = true;
  session.lastTargetX = nextWindowX;
  session.lastTargetY = nextWindowY;

  debugMinimalDrag("move-target", {
    currentMouseGlobal: cursorPoint,
    delta: { x: deltaX, y: deltaY },
    targetWindowPos: { x: nextWindowX, y: nextWindowY },
    pressMouseGlobal: {
      x: session.pressMouseGlobalX,
      y: session.pressMouseGlobalY
    },
    pressWindowPos: {
      x: session.pressWindowX,
      y: session.pressWindowY
    },
    display: getDisplayDebug(cursorPoint)
  });

  const currentSurface = minimalSurfaceByWindow.get(ownerWindow) ?? "closed";
  const dragWindowSize = getMinimalSurfaceSize(currentSurface);

  ownerWindow.setBounds(
    {
      x: nextWindowX,
      y: nextWindowY,
      width: dragWindowSize.width,
      height: dragWindowSize.height
    },
    false
  );
}

async function createMainWindow(): Promise<void> {
  const initialSettings = await loadAppSettings();
  const initialSize = initialSettings.minimalMode ? minimalClosedSize : normalWindowSize;
  const initialMinimalPosition =
    initialSettings.minimalMode && isFinitePoint(initialSettings.minimalWindowPosition)
      ? keepBoundsOnScreen(
          initialSettings.minimalWindowPosition.x,
          initialSettings.minimalWindowPosition.y,
          minimalClosedSize.width,
          minimalClosedSize.height
        )
      : undefined;
  const mainWindow = new BrowserWindow({
    width: initialSize.width,
    height: initialSize.height,
    ...(initialMinimalPosition
      ? {
          x: initialMinimalPosition.x,
          y: initialMinimalPosition.y
        }
      : {}),
    minWidth: initialSettings.minimalMode ? minimalClosedSize.width : normalWindowMinimumSize.width,
    minHeight: initialSettings.minimalMode ? minimalClosedSize.height : normalWindowMinimumSize.height,
    frame: false,
    titleBarStyle: "hidden",
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: !initialSettings.minimalMode,
    title: "魔盒聚口",
    icon: getAppIconPath(),
    resizable: !initialSettings.minimalMode,
    alwaysOnTop: initialSettings.minimalMode,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  minimalModeByWindow.set(mainWindow, initialSettings.minimalMode);
  minimalSurfaceByWindow.set(mainWindow, "closed");

  const requestMinimalContextMenu = (point: { x: number; y: number }) => {
    if (!minimalModeByWindow.get(mainWindow)) {
      return;
    }

    mainWindow.webContents.send("window:minimalContextMenuRequested", point);
  };

  mainWindow.webContents.on("context-menu", (event, params) => {
    if (!minimalModeByWindow.get(mainWindow)) {
      return;
    }

    event.preventDefault();
    requestMinimalContextMenu({
      x: params.x,
      y: params.y
    });
  });

  mainWindow.on("system-context-menu", (event, point) => {
    if (!minimalModeByWindow.get(mainWindow)) {
      return;
    }

    const bounds = mainWindow.getBounds();

    event.preventDefault();
    requestMinimalContextMenu({
      x: point.x - bounds.x,
      y: point.y - bounds.y
    });
  });

  mainWindow.on("focus", () => {
    syncMinimalAlwaysOnTop(mainWindow, true);
  });

  mainWindow.on("blur", () => {
    if (!minimalModeByWindow.get(mainWindow)) {
      return;
    }

    syncMinimalAlwaysOnTop(mainWindow, false);
    stopMinimalIconDrag(mainWindow, "window-blur");
    mainWindow.webContents.send("window:minimalContextMenuCloseRequested");
  });

  mainWindow.on("closed", () => {
    stopMinimalIconDrag(mainWindow, "window-closed");
    minimalMousePassthroughByWindow.delete(mainWindow);
  });

  mainWindow.hookWindowMessage(WM_MOUSEMOVE, () => {
    updateMinimalIconDrag(mainWindow);
  });
  mainWindow.hookWindowMessage(WM_LBUTTONUP, () => {
    stopMinimalIconDrag(mainWindow, "native-left-button-up");
  });
  mainWindow.hookWindowMessage(WM_CANCELMODE, () => {
    stopMinimalIconDrag(mainWindow, "native-cancel-mode");
  });
  mainWindow.hookWindowMessage(WM_CAPTURECHANGED, () => {
    stopMinimalIconDrag(mainWindow, "native-capture-changed");
  });

  if (initialSettings.minimalMode) {
    applyWindowDisplayMode(mainWindow, true, "closed");
  }

  mainWindow.webContents.once("did-finish-load", () => {
    updateService.initialize(mainWindow);
  });

  if (isDevelopment) {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL as string;
    const cacheBustedUrl = `${devServerUrl}${devServerUrl.includes("?") ? "&" : "?"}t=${Date.now()}`;

    void mainWindow.webContents.session.clearCache().finally(() => {
      void mainWindow.loadURL(cacheBustedUrl);
    });
    return;
  }

  void mainWindow.loadFile(path.join(__dirname, "../../dist/index.html"));
}

function ensureNoIpcArgs(channel: string, args: unknown[]): void {
  if (args.length > 0) {
    throw new Error(`${channel} does not accept arguments.`);
  }
}

function registerIpcHandlers(): void {
  // 主进程统一处理系统能力，渲染层不直接接触 Node API，方便后续跨平台替换实现。
  ipcMain.handle("app:getInfo", async () => {
    return createAppInfo();
  });

  ipcMain.handle("app:getUpdateState", async (_event, ...args: unknown[]) => {
    ensureNoIpcArgs("app:getUpdateState", args);
    return updateService.getState();
  });

  ipcMain.handle("app:checkForUpdates", async (_event, ...args: unknown[]) => {
    ensureNoIpcArgs("app:checkForUpdates", args);
    return updateService.manualCheck();
  });

  ipcMain.handle("app:downloadUpdate", async (_event, ...args: unknown[]) => {
    ensureNoIpcArgs("app:downloadUpdate", args);
    return updateService.downloadUpdate(true);
  });

  ipcMain.handle("app:installUpdate", async (_event, ...args: unknown[]) => {
    ensureNoIpcArgs("app:installUpdate", args);
    return updateService.installUpdate(true);
  });

  ipcMain.handle("app:openFeedback", async (event, ...args: unknown[]) => {
    ensureNoIpcArgs("app:openFeedback", args);
    return openFeedback(BrowserWindow.fromWebContents(event.sender));
  });

  ipcMain.handle("files:select", async () => {
    const result = await dialog.showOpenDialog({
      title: "选择要导入的文件",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "所有文件",
          extensions: ["*"]
        }
      ]
    });

    if (result.canceled) {
      return [];
    }

    return createFileEntriesFromPaths(result.filePaths);
  });

  // 拖拽文件路径统一回到导入服务生成 FileEntry，保证点击选择和拖拽导入的数据结构一致。
  ipcMain.handle("files:fromPaths", async (_event, filePaths: string[]) => {
    return createFileEntriesFromPaths(filePaths);
  });

  ipcMain.handle("settings:get", async () => {
    return loadAppSettings();
  });

  ipcMain.handle("settings:update", async (event, settings: Partial<AppSettings>) => {
    const savedSettings = await saveAppSettings(settings);
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (ownerWindow && typeof settings.minimalMode === "boolean") {
      applyWindowDisplayMode(ownerWindow, savedSettings.minimalMode, "closed");
    }

    return savedSettings;
  });

  // 默认导出目录由主进程统一提供，并优先读取用户上次保存的位置。
  ipcMain.handle("output:getDefaultDirectory", async () => {
    const settings = await loadAppSettings();
    return settings.exportDirectory;
  });

  // 导出目录只允许选择文件夹，避免不同功能模块各自实现路径选择造成行为不一致。
  ipcMain.handle("output:selectDirectory", async (_event, currentDirectory?: string) => {
    const settings = await loadAppSettings();
    const result = await dialog.showOpenDialog({
      title: "选择导出位置",
      defaultPath: currentDirectory || settings.exportDirectory || app.getPath("desktop"),
      properties: ["openDirectory", "createDirectory"]
    });

    if (result.canceled) {
      return currentDirectory || settings.exportDirectory || app.getPath("desktop");
    }

    const selectedDirectory =
      result.filePaths[0] || currentDirectory || settings.exportDirectory || app.getPath("desktop");
    const nextSettings = await saveAppSettings({ exportDirectory: selectedDirectory });

    return nextSettings.exportDirectory;
  });

  // 快捷功能统一走任务路由，避免界面直接耦合压缩、转换、卸载模块。
  ipcMain.handle("task:quick", async (event, payload: QuickActionPayload) => {
    const taskId = payload.taskId ?? `task-${Date.now()}`;
    const controller = new AbortController();
    activeTaskControllers.set(taskId, controller);

    try {
      return await runQuickAction(
        {
          ...payload,
          taskId
        },
        (progress) => {
          event.sender.send("task:progress", {
            ...progress,
            taskId: progress.taskId ?? taskId
          });
        },
        controller.signal
      );
    } finally {
      activeTaskControllers.delete(taskId);
    }
  });

  ipcMain.handle("task:cancel", (_event, taskId: string) => {
    const controller = activeTaskControllers.get(taskId);

    if (!controller) {
      return false;
    }

    controller.abort();
    return true;
  });

  ipcMain.handle(
    "archive:validate-passwords",
    async (
      _event,
      payload: { files: ArchivePasswordRequiredFile[]; passwords: Record<string, string> }
    ) => validateArchivePasswords(payload.files, payload.passwords)
  );

  ipcMain.handle("software:scanInstalled", async () => {
    return scanInstalledSoftware();
  });

  ipcMain.handle("window:minimize", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipcMain.handle("window:toggleMaximize", (event) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    if (ownerWindow.isMaximized()) {
      ownerWindow.unmaximize();
      return;
    }

    ownerWindow.maximize();
  });

  ipcMain.handle("window:close", (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipcMain.on("window:minimalIconPointerDown", (event) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    startMinimalIconDrag(ownerWindow);
  });

  ipcMain.on("window:minimalIconPointerMove", (event) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    updateMinimalIconDrag(ownerWindow);
  });

  ipcMain.on("window:minimalIconPointerUp", (event) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    stopMinimalIconDrag(ownerWindow, "renderer-pointer-up");
  });

  ipcMain.on("window:minimalIconDebug", (event, label: string, payload: Record<string, unknown>) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    debugMinimalDrag(`renderer-${label}`, {
      payload,
      window: ownerWindow && !ownerWindow.isDestroyed() ? getWindowPositionDebug(ownerWindow) : null,
      cursorGlobal: screen.getCursorScreenPoint()
    });
  });

  ipcMain.on("window:setMinimalMousePassthrough", (event, passthrough: boolean) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow || typeof passthrough !== "boolean") {
      return;
    }

    setMinimalMousePassthrough(ownerWindow, passthrough);
  });

  ipcMain.handle("window:setMinimalPanelOpen", (event, panelOpen: boolean) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    applyWindowDisplayMode(ownerWindow, true, panelOpen ? "panel" : "closed");
  });

  ipcMain.handle("window:setMinimalPanelToastOpen", (event, open: boolean) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    applyWindowDisplayMode(ownerWindow, true, open ? "panelToast" : "panel");
  });

  ipcMain.handle("window:setMinimalContextMenuOpen", (event, open: boolean) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    const cursorPoint = screen.getCursorScreenPoint();
    debugMinimalDrag("context-menu-before", {
      open,
      cursorGlobal: cursorPoint,
      window: getWindowPositionDebug(ownerWindow),
      display: isFinitePoint(cursorPoint) ? getDisplayDebug(cursorPoint) : null
    });
    debugSavedMinimalPosition("context-menu-saved-position");
    applyWindowDisplayMode(ownerWindow, true, open ? "contextMenu" : "closed");
    debugMinimalDrag("context-menu-after", {
      open,
      window: getWindowPositionDebug(ownerWindow)
    });
  });

  ipcMain.handle("window:setMinimalSettingsOpen", (event, open: boolean) => {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);

    if (!ownerWindow) {
      return;
    }

    applyWindowDisplayMode(ownerWindow, true, open ? "settings" : "closed");
  });

  ipcMain.handle(
    "uninstall:prepare",
    async (_event, files: QuickActionPayload["files"], options?: UninstallPrepareOptions) => {
      if (!options?.userConfirmed) {
        throw new Error("请先确认是否卸载。");
      }

      if (files.length !== 1) {
        throw new Error("深度卸载一次只能处理一个软件，请只保留一个 EXE 或快捷方式。");
      }

      const session = await createUninstallSession(files[0], {
        silentOfficialUninstaller: false
      });

      return runUninstallSession(session.sessionId, {
        silentOfficialUninstaller: false
      });
    }
  );

  ipcMain.handle("uninstall:cleanup", async (event, sessionId: string) => {
    const session = getUninstallSession(sessionId);

    if (!session) {
      throw new Error("卸载会话已失效，请重新扫描软件。");
    }

    if (session.residuals.length === 0) {
      return {
        deleted: 0,
        scheduledForReboot: 0,
        failed: 0,
        message: "当前没有需要删除的残留数据。"
      };
    }

    return cleanupUninstallSession(sessionId, (progress) => {
      event.sender.send("uninstall:cleanupProgress", progress);
    });
  });
}

app.whenReady().then(() => {
  if (process.platform === "win32") {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }

  Menu.setApplicationMenu(null);
  registerIpcHandlers();
  void createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
