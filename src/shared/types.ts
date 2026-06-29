export type FileEntryType = "file" | "directory" | "unknown";

export interface FileEntry {
  id: string;
  name: string;
  path: string;
  extension: string;
  size: number;
  type: FileEntryType;
  importedAt: string;
}

export type ToolKind =
  | "archive"
  | "imageCompress"
  | "convert"
  | "uninstall";

export type ActionStatus = "ready" | "warning" | "error";

export type SizeUnit = "KB" | "MB";

export type ImageOutputFormat = "jpg" | "gif";

export type ConversionKind = "image" | "audio" | "document";

export type ImageConversionFormat = "png" | "jpg" | "gif";

export type AudioConversionFormat = "mp3" | "wav" | "flac" | "aiff";

export type DocumentConversionFormat = "pdf" | "word";

export type ArchiveMode = "extract" | "compress";

export type ArchiveFormat = "zip" | "7z" | "tar" | "tar.gz";

export interface ArchiveSettings {
  mode: ArchiveMode;
  format: ArchiveFormat;
  password?: string;
  passwords?: Record<string, string>;
}

export interface ImageCompressionSettings {
  targetSize: number;
  targetUnit: SizeUnit;
  keepResolution: boolean;
  outputFormat: ImageOutputFormat;
}

export interface ConversionSettings {
  kind: ConversionKind;
  imageFormat: ImageConversionFormat;
  audioFormat: AudioConversionFormat;
  documentFormat: DocumentConversionFormat;
}

export interface UninstallSettings {
  silentOfficialUninstaller: boolean;
}

export interface DocumentConversionSettings {
  outputFormat: DocumentConversionFormat;
}

export interface ToolSettings {
  archive?: ArchiveSettings;
  imageCompress?: ImageCompressionSettings;
  conversion?: ConversionSettings;
  uninstall?: UninstallSettings;
}

export interface QuickActionPayload {
  taskId?: string;
  tool: ToolKind;
  files: FileEntry[];
  exportDirectory: string;
  settings?: ToolSettings;
}

export type AppTheme = "dark" | "light";

export interface AppSettings {
  exportDirectory: string;
  confirmClearImport: boolean;
  keepWorkspaceAfterClear: boolean;
  minimalMode: boolean;
  theme: AppTheme;
  minimalWindowPosition?: {
    x: number;
    y: number;
  };
  updateReminder?: {
    version: string;
    remindAfter: string;
  };
}

export type TaskProgressStatus = "running" | "completed" | "error" | "waiting" | "cancelled";

export interface TaskProgressPayload {
  taskId?: string;
  tool: ToolKind;
  status: TaskProgressStatus;
  percent: number;
  current?: number;
  total?: number;
  label?: string;
  detail?: string;
}

export type TaskProgressHandler = (progress: TaskProgressPayload) => void;

export interface ArchivePasswordRequiredFile {
  id: string;
  name: string;
  path: string;
  extension: string;
}

export interface ArchivePasswordValidationResult {
  ok: boolean;
  invalidFiles: ArchivePasswordRequiredFile[];
  message: string;
}

export interface ActionResult {
  status: ActionStatus;
  title: string;
  message: string;
  nextStep: string;
  affectedFiles: number;
  code?: string;
  passwordRequiredFiles?: ArchivePasswordRequiredFile[];
}

export type UninstallResidualKind = "directory" | "file" | "registry" | "registryValue";

export interface UninstallResidualItem {
  id: string;
  kind: UninstallResidualKind;
  location: string;
  reason: string;
}

export interface UninstallSession {
  sessionId: string;
  appName: string;
  executablePath: string;
  installDirectory: string;
  officialUninstallerFound: boolean;
  officialUninstallerPath?: string;
  officialUninstallerSource?: string;
  officialUninstallerExecuted: boolean;
  residuals: UninstallResidualItem[];
  scanDetails?: string[];
  message: string;
}

export interface UninstallPrepareOptions {
  silentOfficialUninstaller?: boolean;
  userConfirmed?: boolean;
}

export interface InstalledSoftwareEntry {
  id: string;
  name: string;
  publisher?: string;
  version?: string;
  installLocation?: string;
  displayIcon?: string;
  uninstallString?: string;
  quietUninstallString?: string;
  source: "registry";
}

export interface UninstallCleanupResult {
  deleted: number;
  scheduledForReboot: number;
  failed: number;
  cancelled?: boolean;
  message: string;
}

export type UninstallCleanupProgressStatus = "running" | "completed";

export interface UninstallCleanupProgressPayload {
  sessionId: string;
  status: UninstallCleanupProgressStatus;
  current: number;
  total: number;
  percent: number;
  deleted: number;
  scheduledForReboot: number;
  failed: number;
  currentItem?: UninstallResidualItem;
  message?: string;
}

export type UninstallCleanupProgressHandler = (progress: UninstallCleanupProgressPayload) => void;

export interface AppInfo {
  name: string;
  version: string;
}

export type FeedbackOpenErrorCode =
  | "empty-base-url"
  | "invalid-base-url"
  | "unsupported-protocol"
  | "open-failed";

export interface FeedbackOpenResult {
  ok: boolean;
  message: string;
  url?: string;
  errorCode?: FeedbackOpenErrorCode;
  copiedToClipboard?: boolean;
}

export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error"
  | "unsupported";

export interface AppUpdateState {
  status: AppUpdateStatus;
  currentVersion: string;
  latestVersion?: string;
  message: string;
  checkedAt?: string;
  releaseNotes?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  automatic: boolean;
}

export type AppUpdateStateHandler = (state: AppUpdateState) => void;

/** @deprecated Use AppUpdateState. */
export type UpdateCheckResult = AppUpdateState;
