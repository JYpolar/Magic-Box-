import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type {
  AppInfo,
  ArchivePasswordRequiredFile,
  ArchivePasswordValidationResult,
  AppSettings,
  AppUpdateState,
  AppUpdateStateHandler,
  FileEntry,
  FeedbackOpenResult,
  InstalledSoftwareEntry,
  QuickActionPayload,
  TaskProgressHandler,
  UninstallCleanupProgressHandler,
  UninstallCleanupResult,
  UninstallPrepareOptions,
  UninstallSession
} from "../shared/types";

const APP_UPDATE_STATUSES = new Set([
  "idle",
  "checking",
  "available",
  "not-available",
  "downloading",
  "downloaded",
  "error",
  "unsupported"
]);

function isAppUpdateState(value: unknown): value is AppUpdateState {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const state = value as Partial<AppUpdateState>;

  return (
    typeof state.status === "string" &&
    APP_UPDATE_STATUSES.has(state.status) &&
    typeof state.currentVersion === "string" &&
    typeof state.message === "string" &&
    typeof state.automatic === "boolean"
  );
}

const api = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke("app:getInfo"),
  getUpdateState: (): Promise<AppUpdateState> => ipcRenderer.invoke("app:getUpdateState"),
  checkForUpdates: (): Promise<AppUpdateState> => ipcRenderer.invoke("app:checkForUpdates"),
  downloadUpdate: (): Promise<AppUpdateState> => ipcRenderer.invoke("app:downloadUpdate"),
  installUpdate: (): Promise<AppUpdateState> => ipcRenderer.invoke("app:installUpdate"),
  onUpdateState: (handler: AppUpdateStateHandler): (() => void) => {
    const listener = (_event: IpcRendererEvent, state: unknown) => {
      if (isAppUpdateState(state)) {
        handler(state);
      }
    };

    ipcRenderer.on("app:updateState", listener);

    return () => {
      ipcRenderer.removeListener("app:updateState", listener);
    };
  },
  openFeedback: (): Promise<FeedbackOpenResult> => ipcRenderer.invoke("app:openFeedback"),
  selectFiles: (): Promise<FileEntry[]> => ipcRenderer.invoke("files:select"),
  getAppSettings: (): Promise<AppSettings> => ipcRenderer.invoke("settings:get"),
  updateAppSettings: (settings: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke("settings:update", settings),
  getDefaultExportDirectory: (): Promise<string> => ipcRenderer.invoke("output:getDefaultDirectory"),
  selectExportDirectory: (currentDirectory: string): Promise<string> =>
    ipcRenderer.invoke("output:selectDirectory", currentDirectory),
  resolveDroppedFiles: (files: File[]): Promise<FileEntry[]> => {
    // preload 只暴露最小 API 面，负责把拖拽文件转换成主进程可识别的真实路径。
    const filePaths = files
      .map((file) => webUtils.getPathForFile(file))
      .filter((filePath): filePath is string => Boolean(filePath));

    return ipcRenderer.invoke("files:fromPaths", filePaths);
  },
  runQuickAction: (payload: QuickActionPayload) => ipcRenderer.invoke("task:quick", payload),
  cancelTask: (taskId: string): Promise<boolean> => ipcRenderer.invoke("task:cancel", taskId),
  validateArchivePasswords: (
    files: ArchivePasswordRequiredFile[],
    passwords: Record<string, string>
  ): Promise<ArchivePasswordValidationResult> =>
    ipcRenderer.invoke("archive:validate-passwords", { files, passwords }),
  onTaskProgress: (handler: TaskProgressHandler): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: Parameters<TaskProgressHandler>[0]) => {
      handler(progress);
    };

    ipcRenderer.on("task:progress", listener);

    return () => {
      ipcRenderer.removeListener("task:progress", listener);
    };
  },
  scanInstalledSoftware: (): Promise<InstalledSoftwareEntry[]> =>
    ipcRenderer.invoke("software:scanInstalled"),
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke("window:minimize"),
  toggleMaximizeWindow: (): Promise<void> => ipcRenderer.invoke("window:toggleMaximize"),
  closeWindow: (): Promise<void> => ipcRenderer.invoke("window:close"),
  minimalIconPointerDown: (): void => {
    ipcRenderer.send("window:minimalIconPointerDown");
  },
  minimalIconPointerMove: (): void => {
    ipcRenderer.send("window:minimalIconPointerMove");
  },
  minimalIconPointerUp: (): void => {
    ipcRenderer.send("window:minimalIconPointerUp");
  },
  debugMinimalIcon: (label: string, payload: Record<string, unknown>): void => {
    ipcRenderer.send("window:minimalIconDebug", label, payload);
  },
  setMinimalMousePassthrough: (passthrough: boolean): void => {
    ipcRenderer.send("window:setMinimalMousePassthrough", passthrough);
  },
  setMinimalPanelOpen: (open: boolean): Promise<void> =>
    ipcRenderer.invoke("window:setMinimalPanelOpen", open),
  setMinimalPanelToastOpen: (open: boolean): Promise<void> =>
    ipcRenderer.invoke("window:setMinimalPanelToastOpen", open),
  setMinimalContextMenuOpen: (open: boolean): Promise<void> =>
    ipcRenderer.invoke("window:setMinimalContextMenuOpen", open),
  setMinimalSettingsOpen: (open: boolean): Promise<void> =>
    ipcRenderer.invoke("window:setMinimalSettingsOpen", open),
  onMinimalContextMenuRequested: (handler: (point: { x: number; y: number }) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, point: { x: number; y: number }) => {
      handler(point);
    };

    ipcRenderer.on("window:minimalContextMenuRequested", listener);

    return () => {
      ipcRenderer.removeListener("window:minimalContextMenuRequested", listener);
    };
  },
  onMinimalContextMenuCloseRequested: (handler: () => void): (() => void) => {
    const listener = () => {
      handler();
    };

    ipcRenderer.on("window:minimalContextMenuCloseRequested", listener);

    return () => {
      ipcRenderer.removeListener("window:minimalContextMenuCloseRequested", listener);
    };
  },
  prepareDeepUninstall: (
    files: FileEntry[],
    options?: UninstallPrepareOptions
  ): Promise<UninstallSession | null> => {
    if (!options?.userConfirmed) {
      window.postMessage({ type: "magicBox:uninstall-confirm-required" }, "*");
      return Promise.resolve(null);
    }

    return ipcRenderer.invoke("uninstall:prepare", files, options);
  },
  cleanupDeepUninstall: (sessionId: string): Promise<UninstallCleanupResult> =>
    ipcRenderer.invoke("uninstall:cleanup", sessionId),
  onUninstallCleanupProgress: (handler: UninstallCleanupProgressHandler): (() => void) => {
    const listener = (
      _event: IpcRendererEvent,
      progress: Parameters<UninstallCleanupProgressHandler>[0]
    ) => {
      handler(progress);
    };

    ipcRenderer.on("uninstall:cleanupProgress", listener);

    return () => {
      ipcRenderer.removeListener("uninstall:cleanupProgress", listener);
    };
  }
};

contextBridge.exposeInMainWorld("magicBox", api);
