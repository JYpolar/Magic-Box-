import type {
  ActionResult,
  AppInfo,
  AppSettings,
  AppUpdateState,
  AppUpdateStateHandler,
  ArchivePasswordRequiredFile,
  ArchivePasswordValidationResult,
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

declare global {
  interface Window {
    magicBox?: {
      getAppInfo: () => Promise<AppInfo>;
      getUpdateState: () => Promise<AppUpdateState>;
      checkForUpdates: () => Promise<AppUpdateState>;
      downloadUpdate: () => Promise<AppUpdateState>;
      installUpdate: () => Promise<AppUpdateState>;
      onUpdateState: (handler: AppUpdateStateHandler) => () => void;
      openFeedback: () => Promise<FeedbackOpenResult>;
      selectFiles: () => Promise<FileEntry[]>;
      getAppSettings: () => Promise<AppSettings>;
      updateAppSettings: (settings: Partial<AppSettings>) => Promise<AppSettings>;
      getDefaultExportDirectory: () => Promise<string>;
      selectExportDirectory: (currentDirectory: string) => Promise<string>;
      resolveDroppedFiles: (files: File[]) => Promise<FileEntry[]>;
      runQuickAction: (payload: QuickActionPayload) => Promise<ActionResult>;
      cancelTask: (taskId: string) => Promise<boolean>;
      validateArchivePasswords: (
        files: ArchivePasswordRequiredFile[],
        passwords: Record<string, string>
      ) => Promise<ArchivePasswordValidationResult>;
      onTaskProgress: (handler: TaskProgressHandler) => () => void;
      scanInstalledSoftware: () => Promise<InstalledSoftwareEntry[]>;
      minimizeWindow: () => Promise<void>;
      toggleMaximizeWindow: () => Promise<void>;
      closeWindow: () => Promise<void>;
      minimalIconPointerDown: () => void;
      minimalIconPointerMove: () => void;
      minimalIconPointerUp: () => void;
      debugMinimalIcon: (label: string, payload: Record<string, unknown>) => void;
      setMinimalMousePassthrough: (passthrough: boolean) => void;
      setMinimalPanelOpen: (open: boolean) => Promise<void>;
      setMinimalPanelToastOpen: (open: boolean) => Promise<void>;
      setMinimalContextMenuOpen: (open: boolean) => Promise<void>;
      setMinimalSettingsOpen: (open: boolean) => Promise<void>;
      onMinimalContextMenuRequested: (handler: (point: { x: number; y: number }) => void) => () => void;
      onMinimalContextMenuCloseRequested: (handler: () => void) => () => void;
      prepareDeepUninstall: (
        files: FileEntry[],
        options?: UninstallPrepareOptions
      ) => Promise<UninstallSession | null>;
      cleanupDeepUninstall: (sessionId: string) => Promise<UninstallCleanupResult>;
      onUninstallCleanupProgress: (handler: UninstallCleanupProgressHandler) => () => void;
    };
  }
}

export {};
