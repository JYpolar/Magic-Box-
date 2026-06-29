import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  DragEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
  ReactNode,
  ButtonHTMLAttributes
} from "react";
import {
  Archive,
  ArrowLeft,
  ArrowRightLeft,
  CircleAlert,
  CircleCheck,
  Check,
  ChevronDown,
  Copy,
  FileBox,
  FolderOutput,
  Image as ImageIcon,
  Info,
  KeyRound,
  LoaderCircle,
  MessageSquare,
  Minus,
  Plus,
  Play,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Square,
  Trash2,
  UploadCloud,
  X
} from "lucide-react";
import { TOOL_DEFINITIONS } from "../shared/toolDefinitions";
import type {
  ActionResult,
  AppInfo,
  AppSettings,
  AppTheme,
  AppUpdateState,
  ArchivePasswordRequiredFile,
  ArchiveFormat,
  ArchiveMode,
  AudioConversionFormat,
  ConversionKind,
  DocumentConversionFormat,
  FileEntry,
  ImageConversionFormat,
  ImageOutputFormat,
  InstalledSoftwareEntry,
  SizeUnit,
  TaskProgressPayload,
  ToolKind,
  ToolSettings,
  UninstallCleanupProgressPayload,
  UninstallSession
} from "../shared/types";

type SoftwareScanStatus = "idle" | "scanning" | "ready" | "error";
type AppSettingsMenu = "general" | "theme" | "about";
type GlassSelectOption<T extends string> = {
  value: T;
  label: string;
};
type CustomScrollbarState = {
  visible: boolean;
  trackHeight: number;
  thumbHeight: number;
  thumbTop: number;
};

type FileTableViewportState = {
  scrollTop: number;
  clientHeight: number;
};

type PasswordVerificationStatus = "idle" | "verifying" | "success";
type ToastKind = "success" | "error" | "warning" | "info" | "loading";
type ToastPlacement = "default" | "mini-bottom";
type ToastAnchor = "viewport" | "mini-panel";
type ToastMessage = {
  id: string;
  kind: ToastKind;
  title: string;
  detail?: string;
};
const FILE_TABLE_ROW_HEIGHT = 30;
const FILE_TABLE_OVERSCAN = 8;
const ARCHIVE_PASSWORD_REQUIRED_CODE = "ARCHIVE_PASSWORD_REQUIRED";
const TASK_CANCELLED_CODE = "TASK_CANCELLED";
const UNINSTALL_CONFIRM_REQUIRED_MESSAGE = "请先确认是否卸载。";
const MINIMAL_ICON_CLICK_CANCEL_DISTANCE = 4;
const ARCHIVE_FILE_EXTENSIONS = new Set(["zip", "rar", "7z", "tar", "tar.gz", "gz", "tgz"]);
const CONVERTIBLE_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"]);
const CONVERTIBLE_AUDIO_EXTENSIONS = new Set(["wav", "flac", "aiff", "aif", "mp3", "m4a", "aac", "opus", "ncm"]);
const CONVERTIBLE_DOCUMENT_EXTENSIONS = new Set([
  "doc",
  "docx",
  "pdf",
  "ppt",
  "pptx",
  "html",
  "htm",
  "xls",
  "xlsx"
]);
const MINIMAL_BOX_HIT_AREA = {
  left: 0.08,
  right: 0.86,
  top: 0.2,
  bottom: 0.84
};
const FALLBACK_APP_INFO: AppInfo = {
  name: "魔盒聚口",
  version: "开发预览"
};

const toolIcons: Record<ToolKind, typeof Archive> = {
  archive: Archive,
  imageCompress: ImageIcon,
  convert: ArrowRightLeft,
  uninstall: Trash2
};

const ARCHIVE_MODE_OPTIONS: Array<GlassSelectOption<ArchiveMode>> = [
  { value: "extract", label: "解压" },
  { value: "compress", label: "压缩" }
];

const ARCHIVE_FORMAT_OPTIONS: Array<GlassSelectOption<ArchiveFormat>> = [
  { value: "zip", label: "ZIP" },
  { value: "7z", label: "7Z" },
  { value: "tar", label: "TAR" },
  { value: "tar.gz", label: "TAR.GZ" }
];

function archiveFormatSupportsPassword(format: ArchiveFormat): boolean {
  return format === "zip" || format === "7z";
}

const SIZE_UNIT_OPTIONS: Array<GlassSelectOption<SizeUnit>> = [
  { value: "KB", label: "KB" },
  { value: "MB", label: "MB" }
];

const IMAGE_OUTPUT_OPTIONS: Array<GlassSelectOption<ImageOutputFormat>> = [
  { value: "jpg", label: "JPG" },
  { value: "gif", label: "GIF" }
];

const CONVERSION_KIND_OPTIONS: Array<GlassSelectOption<ConversionKind>> = [
  { value: "image", label: "图片" },
  { value: "audio", label: "音频" },
  { value: "document", label: "文档" }
];

const IMAGE_CONVERSION_OPTIONS: Array<GlassSelectOption<ImageConversionFormat>> = [
  { value: "png", label: "PNG" },
  { value: "jpg", label: "JPG" },
  { value: "gif", label: "GIF" }
];

const AUDIO_CONVERSION_OPTIONS: Array<GlassSelectOption<AudioConversionFormat>> = [
  { value: "mp3", label: "MP3" },
  { value: "wav", label: "WAV" },
  { value: "flac", label: "FLAC" },
  { value: "aiff", label: "AIFF" }
];

const DOCUMENT_CONVERSION_OPTIONS: Array<GlassSelectOption<DocumentConversionFormat>> = [
  { value: "pdf", label: "PDF" },
  { value: "word", label: "WORD" }
];

const APP_THEME_OPTIONS: Array<GlassSelectOption<AppTheme>> = [
  { value: "dark", label: "深色玻璃" },
  { value: "light", label: "白色清爽" }
];

function createBrowserOnlyEntry(file: File): FileEntry {
  const extension = file.name.includes(".") ? file.name.split(".").pop()?.toLowerCase() ?? "" : "";

  return {
    id: `${file.name}-${file.size}-${file.lastModified}`,
    name: file.name,
    path: file.name,
    extension,
    size: file.size,
    type: "file",
    importedAt: new Date().toISOString()
  };
}

function createTaskId(): string {
  return `task-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getArchiveExtension(file: FileEntry): string {
  const lowerName = file.name.toLowerCase();

  if (lowerName.endsWith(".tar.gz")) {
    return "tar.gz";
  }

  if (lowerName.endsWith(".tgz")) {
    return "tgz";
  }

  return file.extension.toLowerCase();
}

function isArchiveFile(file: FileEntry): boolean {
  return ARCHIVE_FILE_EXTENSIONS.has(getArchiveExtension(file));
}

function getConvertibleKind(file: FileEntry): ConversionKind | null {
  const extension = file.extension.toLowerCase();

  if (file.type !== "file") {
    return null;
  }

  if (CONVERTIBLE_IMAGE_EXTENSIONS.has(extension)) {
    return "image";
  }

  if (CONVERTIBLE_AUDIO_EXTENSIONS.has(extension)) {
    return "audio";
  }

  if (CONVERTIBLE_DOCUMENT_EXTENSIONS.has(extension)) {
    return "document";
  }

  return null;
}

function createPasswordRequiredFile(file: FileEntry): ArchivePasswordRequiredFile {
  return {
    id: file.id,
    name: file.name,
    path: file.path,
    extension: getArchiveExtension(file)
  };
}

function mergeEntries(current: FileEntry[], incoming: FileEntry[]): FileEntry[] {
  const entryMap = new Map<string, FileEntry>();

  [...current, ...incoming].forEach((entry) => {
    entryMap.set(entry.path || entry.id, entry);
  });

  return [...entryMap.values()];
}

function getFileTypeLabel(file: FileEntry): string {
  if (file.type === "directory") {
    return "文件夹";
  }

  const extension = file.extension.toLowerCase();

  if (!extension) {
    return "未知";
  }

  const readableTypes: Record<string, string> = {
    txt: "文本文档",
    md: "Markdown",
    jpg: "JPG 图片",
    jpeg: "JPEG 图片",
    png: "PNG 图片",
    gif: "GIF 图片",
    webp: "WEBP 图片",
    heic: "HEIC 图片",
    zip: "ZIP 压缩包",
    rar: "RAR 压缩包",
    "7z": "7Z 压缩包",
    tar: "TAR 压缩包",
    gz: "GZ 压缩包",
    exe: "应用程序",
    lnk: "快捷方式",
    pdf: "PDF 文档",
    doc: "Word 文档",
    docx: "Word 文档",
    xls: "Excel 表格",
    xlsx: "Excel 表格",
    ppt: "PPT 文档",
    pptx: "PPT 文档",
    mp3: "MP3 音频",
    wav: "WAV 音频",
    flac: "FLAC 音频",
    mp4: "MP4 视频",
    mov: "MOV 视频"
  };

  return readableTypes[extension] ?? `${extension.toUpperCase()} 文件`;
}

function formatSize(size: number): string {
  if (size === 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB"];
  const unitIndex = Math.min(Math.floor(Math.log(size) / Math.log(1024)), units.length - 1);
  const value = size / 1024 ** unitIndex;

  return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatDownloadSpeed(bytesPerSecond?: number): string {
  if (!Number.isFinite(bytesPerSecond) || !bytesPerSecond) {
    return "速度未知";
  }

  return `${formatSize(bytesPerSecond)}/s`;
}

function formatUpdateDownloadDetail(state: AppUpdateState | null): string | null {
  if (!state || state.status !== "downloading") {
    return null;
  }

  const transferred = Number.isFinite(state.transferred) ? formatSize(state.transferred ?? 0) : "未知";
  const total = Number.isFinite(state.total) && state.total ? formatSize(state.total) : "未知";

  return `已下载 ${transferred} / ${total}，${formatDownloadSpeed(state.bytesPerSecond)}`;
}

function formatDateTime(value?: string): string {
  if (!value) {
    return "未知";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "未知";
  }

  return date.toLocaleString("zh-CN", {
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function createSoftwareIndexLine(status: SoftwareScanStatus, softwareCount: number): string {
  if (status === "scanning") {
    return "已安装软件索引：正在扫描 Windows 软件安装数据...";
  }

  if (status === "ready") {
    return `已安装软件索引：已扫描 ${softwareCount} 个软件安装项`;
  }

  if (status === "error") {
    return "已安装软件索引：扫描异常，仍可通过导入 EXE 或快捷方式识别。";
  }

  return "已安装软件索引：等待扫描";
}

function getResidualKindLabel(kind: UninstallSession["residuals"][number]["kind"]): string {
  if (kind === "registry") {
    return "注册表";
  }

  if (kind === "registryValue") {
    return "注册表值";
  }

  if (kind === "directory") {
    return "文件夹";
  }

  return "文件";
}

function formatOperationError(error: unknown, fallback: string): string {
  const rawMessage = error instanceof Error ? error.message : String(error || "");
  const cleaned = rawMessage
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();

  if (!cleaned || cleaned.includes("#< CLIXML") || cleaned.startsWith("Command failed:")) {
    return fallback;
  }

  return cleaned;
}

function PandoraBoxArt({
  open = true,
  compact = false
}: {
  open?: boolean;
  compact?: boolean;
} = {}): ReactElement {
  const className = ["pandora-box", open ? "is-open" : "is-closed", compact ? "is-compact" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={className} aria-hidden="true">
      <span className="box-aura" />
      <span className="box-lid" />
      <span className="box-mouth" />
      <span className="box-body" />
      <span className="box-gem" />
      <span className="box-ray ray-one" />
      <span className="box-ray ray-two" />
      <span className="box-ray ray-three" />
    </div>
  );
}

function WindowChrome(): ReactElement {
  const minimizeWindow = () => {
    void window.magicBox?.minimizeWindow?.();
  };

  const toggleMaximizeWindow = () => {
    void window.magicBox?.toggleMaximizeWindow?.();
  };

  const closeWindow = () => {
    void window.magicBox?.closeWindow?.();
  };

  return (
    <div className="window-chrome" aria-label="窗口控制">
      <button type="button" title="最小化" onClick={minimizeWindow}>
        <Minus size={15} />
      </button>
      <button type="button" title="最大化" onClick={toggleMaximizeWindow}>
        <Square size={13} />
      </button>
      <button type="button" title="关闭" onClick={closeWindow}>
        <X size={16} />
      </button>
    </div>
  );
}

function GlassPanel({
  className = "",
  children,
  ariaLabel
}: {
  className?: string;
  children: ReactNode;
  ariaLabel?: string;
}): ReactElement {
  return (
    <section className={`glass-panel ${className}`.trim()} aria-label={ariaLabel}>
      {children}
    </section>
  );
}

function PrimaryButton({
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <button className={`primary-button ${className}`.trim()} type="button" {...props}>
      {children}
    </button>
  );
}

function DangerButton({
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <button className={`danger-button ${className}`.trim()} type="button" {...props}>
      {children}
    </button>
  );
}

function IconButton({
  className = "",
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  className?: string;
  children: ReactNode;
}): ReactElement {
  return (
    <button className={`icon-button ${className}`.trim()} type="button" {...props}>
      {children}
    </button>
  );
}

function FeatureTabs({
  activeTool,
  onSelect,
  className = ""
}: {
  activeTool: ToolKind | null;
  onSelect: (tool: ToolKind) => void;
  className?: string;
}): ReactElement {
  return (
    <section className={`feature-tabs ${className}`.trim()} aria-label="快捷功能面板">
      {TOOL_DEFINITIONS.map((tool) => {
        const Icon = toolIcons[tool.kind];
        const selected = activeTool === tool.kind;

        return (
          <button
            aria-expanded={selected}
            className={`feature-tab ${selected ? "is-selected" : ""}`}
            key={tool.kind}
            type="button"
            title={tool.description}
            onClick={() => onSelect(tool.kind)}
          >
            <Icon size={18} />
            <span>{tool.label}</span>
          </button>
        );
      })}
    </section>
  );
}

function FileListItem({
  file,
  onRemove
}: {
  file: FileEntry;
  onRemove: (file: FileEntry) => void;
}): ReactElement {
  return (
    <article className="file-list-item">
      <span className="file-list-item-icon">
        <FileBox size={17} />
      </span>
      <div className="file-info">
        <span className="file-name" title={file.path}>
          {file.name}
        </span>
        <span className="file-detail">
          {getFileTypeLabel(file)} / {formatSize(file.size)}
        </span>
      </div>
      <IconButton className="file-remove-button" onClick={() => onRemove(file)} title="删除" aria-label="删除导入文件">
        <X size={16} />
      </IconButton>
    </article>
  );
}

function EmptyState({
  isDragging,
  onSelectFiles
}: {
  isDragging: boolean;
  onSelectFiles: () => void;
}): ReactElement {
  return (
    <GlassPanel className={`empty-drop-card ${isDragging ? "is-dragging" : ""}`} ariaLabel="导入文件">
      <div className="empty-orbit" aria-hidden="true" />
      <div className="empty-box-frame">
        <PandoraBoxArt />
      </div>
      <div className="empty-card-copy">
        <strong>请导入文件</strong>
        <span>拖拽文件到窗口，或点击导入开始处理</span>
      </div>
      <PrimaryButton className="empty-primary-button" onClick={onSelectFiles}>
        <UploadCloud size={18} />
        <span>导入文件</span>
      </PrimaryButton>
      <small>支持单个导入 / 批量导入 / 文件夹导入</small>
    </GlassPanel>
  );
}

function ToastIcon({ kind }: { kind: ToastKind }): ReactElement {
  if (kind === "success") {
    return <CircleCheck size={18} />;
  }

  if (kind === "error") {
    return <CircleAlert size={18} />;
  }

  if (kind === "warning") {
    return <CircleAlert size={18} />;
  }

  if (kind === "loading") {
    return <LoaderCircle className="toast-spinner" size={18} />;
  }

  return <Info size={18} />;
}

function ToastViewport({
  toasts,
  onDismiss,
  placement = "default",
  anchor = "viewport"
}: {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
  placement?: ToastPlacement;
  anchor?: ToastAnchor;
}): ReactElement | null {
  const [closingToastIds, setClosingToastIds] = useState<Set<string>>(() => new Set());
  const useExitAnimation = placement === "mini-bottom";

  useEffect(() => {
    setClosingToastIds((current) => {
      if (current.size === 0) {
        return current;
      }

      const activeIds = new Set(toasts.map((toast) => toast.id));
      const next = new Set([...current].filter((id) => activeIds.has(id)));

      return next.size === current.size ? current : next;
    });
  }, [toasts]);

  if (toasts.length === 0) {
    return null;
  }

  const viewportClassName = ["toast-viewport", `is-${placement}`, `is-anchor-${anchor}`].join(" ");
  const handleDismiss = (id: string) => {
    if (!useExitAnimation) {
      onDismiss(id);
      return;
    }

    setClosingToastIds((current) => {
      if (current.has(id)) {
        return current;
      }

      return new Set(current).add(id);
    });

    window.setTimeout(() => onDismiss(id), 220);
  };

  return (
    <section className={viewportClassName} aria-live="polite" aria-label="操作提示">
      {toasts.map((toast) => (
        <article
          className={`toast-card is-${toast.kind} ${closingToastIds.has(toast.id) ? "is-exiting" : ""}`.trim()}
          key={toast.id}
        >
          <span className="toast-icon">
            <ToastIcon kind={toast.kind} />
          </span>
          <div className="toast-copy">
            <strong>{toast.title}</strong>
            {toast.detail ? <span>{toast.detail}</span> : null}
          </div>
          <button className="toast-close" type="button" onClick={() => handleDismiss(toast.id)} title="关闭提示">
            <X size={14} />
          </button>
        </article>
      ))}
    </section>
  );
}

export default function App(): ReactElement {
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [hasEnteredWorkspace, setHasEnteredWorkspace] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [showUninstallConfirm, setShowUninstallConfirm] = useState(false);
  const [openTool, setOpenTool] = useState<ToolKind | null>(null);
  const [runningTool, setRunningTool] = useState<ToolKind | null>(null);
  const [finishFeedbackTool, setFinishFeedbackTool] = useState<ToolKind | null>(null);
  const [archiveMode, setArchiveMode] = useState<ArchiveMode>("extract");
  const [archiveFormat, setArchiveFormat] = useState<ArchiveFormat>("zip");
  const [archivePassword, setArchivePassword] = useState("");
  const [extractPasswordPromptOpen, setExtractPasswordPromptOpen] = useState(false);
  const [extractPasswordFiles, setExtractPasswordFiles] = useState<ArchivePasswordRequiredFile[]>([]);
  const [extractPasswords, setExtractPasswords] = useState<Record<string, string>>({});
  const [extractPasswordError, setExtractPasswordError] = useState("");
  const [extractPasswordBusy, setExtractPasswordBusy] = useState(false);
  const [extractPasswordVerificationStatus, setExtractPasswordVerificationStatus] =
    useState<PasswordVerificationStatus>("idle");
  const [taskProgress, setTaskProgress] = useState<TaskProgressPayload | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [imageTargetSize, setImageTargetSize] = useState(500);
  const [imageTargetUnit, setImageTargetUnit] = useState<SizeUnit>("KB");
  const [imageOutputFormat, setImageOutputFormat] = useState<ImageOutputFormat>("jpg");
  const [conversionKind, setConversionKind] = useState<ConversionKind>("image");
  const [imageConversionFormat, setImageConversionFormat] = useState<ImageConversionFormat>("png");
  const [audioConversionFormat, setAudioConversionFormat] = useState<AudioConversionFormat>("mp3");
  const [documentConversionFormat, setDocumentConversionFormat] =
    useState<DocumentConversionFormat>("pdf");
  const [uninstallWorkflowActive, setUninstallWorkflowActive] = useState(false);
  const [uninstallSession, setUninstallSession] = useState<UninstallSession | null>(null);
  const [uninstallMessage, setUninstallMessage] = useState("请导入单个软件启动文件后再点击卸载。");
  const [uninstallCleanupProgress, setUninstallCleanupProgress] =
    useState<UninstallCleanupProgressPayload | null>(null);
  const [installedSoftware, setInstalledSoftware] = useState<InstalledSoftwareEntry[]>([]);
  const [softwareScanStatus, setSoftwareScanStatus] = useState<SoftwareScanStatus>("idle");
  const [exportDirectory, setExportDirectory] = useState("桌面");
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMenu, setSettingsMenu] = useState<AppSettingsMenu>("general");
  const [appInfo, setAppInfo] = useState<AppInfo>(FALLBACK_APP_INFO);
  const [updateCheck, setUpdateCheck] = useState<AppUpdateState | null>(null);
  const [updateCheckBusy, setUpdateCheckBusy] = useState(false);
  const [feedbackMessage, setFeedbackMessage] = useState("");
  const [feedbackFallbackUrl, setFeedbackFallbackUrl] = useState("");
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [minimalPanelOpen, setMinimalPanelOpen] = useState(false);
  const [minimalActiveTool, setMinimalActiveTool] = useState<ToolKind | null>(null);
  const [minimalContextMenuOpen, setMinimalContextMenuOpen] = useState(false);
  const [minimalFileDragActive, setMinimalFileDragActive] = useState(false);
  const [openSelectId, setOpenSelectId] = useState<string | null>(null);
  const [customScrollbar, setCustomScrollbar] = useState<CustomScrollbarState>({
    visible: false,
    trackHeight: 0,
    thumbHeight: 0,
    thumbTop: 0
  });
  const [fileTableScrollbar, setFileTableScrollbar] = useState<CustomScrollbarState>({
    visible: false,
    trackHeight: 0,
    thumbHeight: 0,
    thumbTop: 0
  });
  const [minimalResidualScrollbar, setMinimalResidualScrollbar] = useState<CustomScrollbarState>({
    visible: false,
    trackHeight: 0,
    thumbHeight: 0,
    thumbTop: 0
  });
  const [fileTableViewport, setFileTableViewport] = useState<FileTableViewportState>({
    scrollTop: 0,
    clientHeight: 0
  });

  const browserInputRef = useRef<HTMLInputElement>(null);
  const minimalBoxRef = useRef<HTMLDivElement>(null);
  const scrollShellRef = useRef<HTMLDivElement>(null);
  const fileTableBodyRef = useRef<HTMLDivElement>(null);
  const minimalResidualListRef = useRef<HTMLDivElement>(null);
  const scrollbarDragRef = useRef<{
    startY: number;
    startScrollTop: number;
    trackHeight: number;
    thumbHeight: number;
  } | null>(null);
  const fileTableScrollbarDragRef = useRef<{
    startY: number;
    startScrollTop: number;
    trackHeight: number;
    thumbHeight: number;
  } | null>(null);
  const minimalResidualScrollbarDragRef = useRef<{
    startY: number;
    startScrollTop: number;
    trackHeight: number;
    thumbHeight: number;
  } | null>(null);
  const activeTaskIdRef = useRef<string | null>(null);
  const activeUninstallCleanupSessionRef = useRef<string | null>(null);
  const finishFeedbackTimerRef = useRef<number | null>(null);
  const minimalDragResetTimerRef = useRef<number | null>(null);
  const minimalIconPressRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const minimalIconSuppressClickRef = useRef(false);
  const minimalMousePassthroughRef = useRef<boolean | null>(null);
  const selectFilesInFlightRef = useRef(false);
  const toastIdRef = useRef(0);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  const totalSize = useMemo(() => files.reduce((sum, file) => sum + file.size, 0), [files]);
  const minimalMode = appSettings?.minimalMode ?? false;
  const appTheme = appSettings?.theme ?? "dark";
  const appThemeClass = `theme-${appTheme}`;
  const confirmClearImport = true;

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimersRef.current.get(id);

    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }

    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastMessage, "id"> & { duration?: number }) => {
      const id = `toast-${Date.now()}-${toastIdRef.current++}`;
      const nextToast: ToastMessage = {
        id,
        kind: toast.kind,
        title: toast.title,
        detail: toast.detail
      };

      setToasts((current) => [...current.slice(-3), nextToast]);

      if (toast.duration !== 0) {
        const timer = window.setTimeout(() => dismissToast(id), toast.duration ?? 3200);
        toastTimersRef.current.set(id, timer);
      }

      return id;
    },
    [dismissToast]
  );

  useEffect(
    () => () => {
      toastTimersRef.current.forEach((timer) => window.clearTimeout(timer));
      toastTimersRef.current.clear();
    },
    []
  );

  useEffect(() => {
    document.documentElement.dataset.theme = appTheme;
  }, [appTheme]);

  const setMinimalMousePassthrough = useCallback((passthrough: boolean) => {
    if (minimalMousePassthroughRef.current === passthrough) {
      return;
    }

    minimalMousePassthroughRef.current = passthrough;
    window.magicBox?.setMinimalMousePassthrough?.(passthrough);
  }, []);

  const isMinimalInteractiveElement = useCallback((element: Element | null) => {
    return Boolean(
      element?.closest(
        [
          ".minimal-box-button",
          ".minimal-action-panel",
          ".minimal-context-menu",
          ".app-settings-card",
          ".clear-confirm-card",
          ".archive-password-card",
          ".glass-select-menu"
        ].join(", ")
      )
    );
  }, []);

  const syncMinimalMousePassthrough = useCallback(
    (clientX: number, clientY: number) => {
      if (!minimalMode) {
        setMinimalMousePassthrough(false);
        return;
      }

      if (minimalIconPressRef.current || isDragging || minimalFileDragActive) {
        setMinimalMousePassthrough(false);
        return;
      }

      const element = document.elementFromPoint(clientX, clientY);
      setMinimalMousePassthrough(!isMinimalInteractiveElement(element));
    },
    [
      isDragging,
      isMinimalInteractiveElement,
      minimalFileDragActive,
      minimalMode,
      setMinimalMousePassthrough
    ]
  );
  const logMinimalIconDebug = useCallback(
    (label: string, extra: Record<string, unknown> = {}) => {
      const box = minimalBoxRef.current;
      const boxRect = box?.getBoundingClientRect();
      const artRect = box?.querySelector(".pandora-box")?.getBoundingClientRect();
      const toPlainRect = (rect?: DOMRect) =>
        rect
          ? {
              x: Math.round(rect.x),
              y: Math.round(rect.y),
              left: Math.round(rect.left),
              top: Math.round(rect.top),
              right: Math.round(rect.right),
              bottom: Math.round(rect.bottom),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            }
          : null;

      window.magicBox?.debugMinimalIcon?.(label, {
        ...extra,
        boxRect: toPlainRect(boxRect),
        artRect: toPlainRect(artRect),
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
          devicePixelRatio: window.devicePixelRatio
        },
        state: {
          minimalMode,
          minimalPanelOpen,
          minimalContextMenuOpen,
          settingsOpen,
          isDragging,
          minimalFileDragActive
        }
      });
    },
    [isDragging, minimalContextMenuOpen, minimalFileDragActive, minimalMode, minimalPanelOpen, settingsOpen]
  );
  const keepWorkspaceAfterClear = true;
  const uninstallTargetName = files.length === 1 ? files[0].name : "该软件";
  const shouldUseFileTable = files.length > 8;
  const visibleFileTable = useMemo(() => {
    if (!shouldUseFileTable) {
      return {
        topSpacer: 0,
        bottomSpacer: 0,
        items: files
      };
    }

    const visibleCount = Math.ceil(fileTableViewport.clientHeight / FILE_TABLE_ROW_HEIGHT) + FILE_TABLE_OVERSCAN * 2;
    const startIndex = Math.max(
      0,
      Math.floor(fileTableViewport.scrollTop / FILE_TABLE_ROW_HEIGHT) - FILE_TABLE_OVERSCAN
    );
    const endIndex = Math.min(files.length, startIndex + Math.max(visibleCount, FILE_TABLE_OVERSCAN * 2));

    return {
      topSpacer: startIndex * FILE_TABLE_ROW_HEIGHT,
      bottomSpacer: Math.max(0, (files.length - endIndex) * FILE_TABLE_ROW_HEIGHT),
      items: files.slice(startIndex, endIndex)
    };
  }, [files, fileTableViewport.clientHeight, fileTableViewport.scrollTop, shouldUseFileTable]);
  const detectedConversionKindOptions = useMemo(() => {
    const detectedKinds = new Set<ConversionKind>();

    files.forEach((file) => {
      const kind = getConvertibleKind(file);

      if (kind) {
        detectedKinds.add(kind);
      }
    });

    return CONVERSION_KIND_OPTIONS.filter((option) => detectedKinds.has(option.value));
  }, [files]);

  const updateCustomScrollbar = useCallback(() => {
    const element = scrollShellRef.current;

    if (!element) {
      return;
    }

    const scrollableHeight = element.scrollHeight - element.clientHeight;

    if (scrollableHeight <= 2) {
      setCustomScrollbar((current) =>
        current.visible ? { visible: false, trackHeight: 0, thumbHeight: 0, thumbTop: 0 } : current
      );
      return;
    }

    const viewportHeight = window.innerHeight || element.clientHeight;
    const trackHeight = Math.round(Math.max(150, Math.min(260, viewportHeight * 0.38)));
    const proportionalHeight = (element.clientHeight / element.scrollHeight) * trackHeight;
    const thumbHeight = Math.round(Math.max(58, Math.min(trackHeight * 0.56, proportionalHeight)));
    const thumbTop = Math.round(
      ((trackHeight - thumbHeight) * element.scrollTop) / Math.max(1, scrollableHeight)
    );

    setCustomScrollbar({
      visible: true,
      trackHeight,
      thumbHeight,
      thumbTop
    });
  }, []);

  const updateFileTableScrollbar = useCallback(() => {
    const element = fileTableBodyRef.current;

    if (!element) {
      return;
    }

    const scrollableHeight = element.scrollHeight - element.clientHeight;

    if (scrollableHeight <= 2) {
      setFileTableScrollbar((current) =>
        current.visible ? { visible: false, trackHeight: 0, thumbHeight: 0, thumbTop: 0 } : current
      );
      return;
    }

    const trackHeight = Math.round(
      Math.max(86, Math.min(152, element.clientHeight * 0.56))
    );
    const proportionalHeight = (element.clientHeight / element.scrollHeight) * trackHeight;
    const thumbHeight = Math.round(Math.max(34, Math.min(trackHeight * 0.66, proportionalHeight)));
    const thumbTop = Math.round(
      ((trackHeight - thumbHeight) * element.scrollTop) / Math.max(1, scrollableHeight)
    );

    setFileTableScrollbar({
      visible: true,
      trackHeight,
      thumbHeight,
      thumbTop
    });
  }, []);

  const updateFileTableViewport = useCallback(() => {
    const element = fileTableBodyRef.current;

    if (!element) {
      return;
    }

    const nextViewport = {
      scrollTop: Math.round(element.scrollTop),
      clientHeight: Math.round(element.clientHeight)
    };

    setFileTableViewport((current) =>
      current.scrollTop === nextViewport.scrollTop && current.clientHeight === nextViewport.clientHeight
        ? current
        : nextViewport
    );
  }, []);

  const updateMinimalResidualScrollbar = useCallback(() => {
    const element = minimalResidualListRef.current;

    if (!element) {
      setMinimalResidualScrollbar((current) =>
        current.visible ? { visible: false, trackHeight: 0, thumbHeight: 0, thumbTop: 0 } : current
      );
      return;
    }

    const scrollableHeight = element.scrollHeight - element.clientHeight;

    if (scrollableHeight <= 2) {
      setMinimalResidualScrollbar((current) =>
        current.visible ? { visible: false, trackHeight: 0, thumbHeight: 0, thumbTop: 0 } : current
      );
      return;
    }

    const trackHeight = Math.max(34, element.clientHeight);
    const proportionalHeight = (element.clientHeight / element.scrollHeight) * trackHeight;
    const thumbHeight = Math.round(Math.max(18, Math.min(trackHeight * 0.72, proportionalHeight)));
    const thumbTop = Math.round(
      ((trackHeight - thumbHeight) * element.scrollTop) / Math.max(1, scrollableHeight)
    );

    setMinimalResidualScrollbar({
      visible: true,
      trackHeight,
      thumbHeight,
      thumbTop
    });
  }, []);

  const addFiles = (incoming: FileEntry[]) => {
    if (incoming.length > 0) {
      setHasEnteredWorkspace(true);
    }
    setFiles((current) => mergeEntries(current, incoming));
  };

  const importDroppedFiles = async (droppedFiles: File[]) => {
    if (droppedFiles.length === 0) {
      return;
    }

    let importedFiles: FileEntry[] = [];

    try {
      importedFiles = window.magicBox
        ? await window.magicBox.resolveDroppedFiles(droppedFiles)
        : droppedFiles.map(createBrowserOnlyEntry);
    } catch (error) {
      pushToast({
        kind: "error",
        title: "文件导入失败",
        detail: formatOperationError(error, "请确认文件仍然存在且可访问。")
      });
      return;
    }

    if (importedFiles.length === 0) {
      pushToast({
        kind: "warning",
        title: "没有可导入的文件",
        detail: "请拖入可访问的文件或文件夹。"
      });
      return;
    }

    if (importedFiles.length < droppedFiles.length) {
      pushToast({
        kind: "warning",
        title: "部分文件未导入",
        detail: `已导入 ${importedFiles.length} / ${droppedFiles.length} 个文件。`
      });
    }

    addFiles(importedFiles);

    if (minimalMode && importedFiles.length > 0) {
      setMinimalPanelOpen(true);
    }
  };

  const createToolSettings = (
    options: { extractPassword?: string; extractPasswords?: Record<string, string> } = {}
  ): ToolSettings => ({
    archive: {
      mode: archiveMode,
      format: archiveFormat,
      password:
        archiveMode === "compress"
          ? archiveFormatSupportsPassword(archiveFormat)
            ? archivePassword.trim()
            : ""
          : (options.extractPassword ?? "").trim(),
      passwords: archiveMode === "extract" ? options.extractPasswords : undefined
    },
    imageCompress: {
      targetSize: imageTargetSize,
      targetUnit: imageTargetUnit,
      keepResolution: true,
      outputFormat: imageOutputFormat
    },
    conversion: {
      kind: conversionKind,
      imageFormat: imageConversionFormat,
      audioFormat: audioConversionFormat,
      documentFormat: documentConversionFormat
    }
  });

  useEffect(() => {
    void window.magicBox?.getAppInfo?.().then(setAppInfo);
  }, []);

  useEffect(() => {
    const magicBox = window.magicBox;
    let disposed = false;

    if (!magicBox) {
      return;
    }

    void magicBox.getUpdateState?.().then((state) => {
      if (!disposed) {
        setUpdateCheck(state);
      }
    });

    const unsubscribe = magicBox.onUpdateState?.((state) => {
      setUpdateCheck(state);
    });

    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (
      detectedConversionKindOptions.length > 0 &&
      !detectedConversionKindOptions.some((option) => option.value === conversionKind)
    ) {
      setConversionKind(detectedConversionKindOptions[0].value);
    }
  }, [conversionKind, detectedConversionKindOptions]);

  useEffect(() => {
    const magicBox = window.magicBox;

    if (!magicBox) {
      return;
    }

    void (async () => {
      if (magicBox.getAppSettings) {
        const settings = await magicBox.getAppSettings();
        setAppSettings(settings);
        setExportDirectory(settings.exportDirectory);
        return;
      }

      const directory = await magicBox.getDefaultExportDirectory();
      setExportDirectory(directory);
    })();

    let disposed = false;
    setSoftwareScanStatus("scanning");
    void magicBox
      .scanInstalledSoftware()
      .then((software) => {
        if (disposed) {
          return;
        }

        setInstalledSoftware(software);
        setSoftwareScanStatus("ready");
      })
      .catch(() => {
        if (!disposed) {
          setSoftwareScanStatus("error");
        }
      });

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!minimalMode || files.length > 0) {
      return;
    }

    setMinimalPanelOpen(false);
    setMinimalActiveTool(null);
  }, [files.length, minimalMode]);

  useLayoutEffect(() => {
    if (!minimalMode) {
      setMinimalPanelOpen(false);
      setMinimalActiveTool(null);
      setMinimalContextMenuOpen(false);
      setMinimalMousePassthrough(false);
      return;
    }

    const hasMiniPanelToast = toasts.length > 0 && (minimalPanelOpen || minimalActiveTool !== null);

    if (settingsOpen) {
      const openSettingsSurface =
        window.magicBox?.setMinimalSettingsOpen ?? window.magicBox?.setMinimalPanelOpen;
      void openSettingsSurface?.(true);
      return;
    }

    if (minimalContextMenuOpen) {
      const openContextMenuSurface =
        window.magicBox?.setMinimalContextMenuOpen ?? window.magicBox?.setMinimalPanelOpen;
      void openContextMenuSurface?.(true);
      return;
    }

    if (hasMiniPanelToast && minimalPanelOpen) {
      const openToastSurface =
        window.magicBox?.setMinimalPanelToastOpen ?? window.magicBox?.setMinimalPanelOpen;
      void openToastSurface?.(true);
      return;
    }

    void window.magicBox?.setMinimalPanelOpen?.(minimalPanelOpen);
  }, [
    minimalMode,
    minimalPanelOpen,
    minimalActiveTool,
    minimalContextMenuOpen,
    settingsOpen,
    setMinimalMousePassthrough,
    toasts.length
  ]);

  useEffect(() => {
    if (!minimalMode) {
      setMinimalMousePassthrough(false);
      return;
    }

    const handleMouseMove = (event: globalThis.MouseEvent) => {
      syncMinimalMousePassthrough(event.clientX, event.clientY);
    };
    const handleDragMove = (event: globalThis.DragEvent) => {
      syncMinimalMousePassthrough(event.clientX, event.clientY);
    };

    setMinimalMousePassthrough(false);
    window.addEventListener("mousemove", handleMouseMove, true);
    window.addEventListener("dragenter", handleDragMove, true);
    window.addEventListener("dragover", handleDragMove, true);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove, true);
      window.removeEventListener("dragenter", handleDragMove, true);
      window.removeEventListener("dragover", handleDragMove, true);
      setMinimalMousePassthrough(false);
    };
  }, [minimalMode, setMinimalMousePassthrough, syncMinimalMousePassthrough]);

  const isPointInMinimalIcon = useCallback((point: { x: number; y: number }) => {
    const box = minimalBoxRef.current;

    if (!box) {
      return false;
    }

    const rect = box.getBoundingClientRect();

    return (
      point.x >= rect.left &&
      point.x <= rect.right &&
      point.y >= rect.top &&
      point.y <= rect.bottom
    );
  }, []);

  useEffect(() => {
    if (!window.magicBox?.onMinimalContextMenuRequested) {
      return;
    }

    return window.magicBox.onMinimalContextMenuRequested((point) => {
      if (!minimalMode || settingsOpen || !isPointInMinimalIcon(point)) {
        return;
      }

      logMinimalIconDebug("native-context-menu-request", { point });
      void window.magicBox?.setMinimalContextMenuOpen?.(true);
      setMinimalContextMenuOpen(true);
    });
  }, [isPointInMinimalIcon, logMinimalIconDebug, minimalMode, settingsOpen]);

  useEffect(() => {
    if (!window.magicBox?.onMinimalContextMenuCloseRequested) {
      return;
    }

    return window.magicBox.onMinimalContextMenuCloseRequested(() => {
      setMinimalContextMenuOpen(false);
    });
  }, []);

  useEffect(() => {
    if (!minimalContextMenuOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMinimalContextMenuOpen(false);
      }
    };

    const handlePointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target;

      if (target instanceof Element && target.closest(".minimal-context-menu")) {
        return;
      }

      setMinimalContextMenuOpen(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pointerdown", handlePointerDown, true);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [minimalContextMenuOpen]);

  useEffect(() => {
    if (!minimalMode) {
      if (minimalDragResetTimerRef.current !== null) {
        window.clearTimeout(minimalDragResetTimerRef.current);
        minimalDragResetTimerRef.current = null;
      }
      setMinimalFileDragActive(false);
      return;
    }

    const hasDraggedFiles = (event: globalThis.DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");

    const isInMinimalBoxBody = (event: globalThis.DragEvent) => {
      const box = minimalBoxRef.current;

      if (!box) {
        return false;
      }

      const rect = box.getBoundingClientRect();
      const hitLeft = rect.left + rect.width * MINIMAL_BOX_HIT_AREA.left;
      const hitRight = rect.left + rect.width * MINIMAL_BOX_HIT_AREA.right;
      const hitTop = rect.top + rect.height * MINIMAL_BOX_HIT_AREA.top;
      const hitBottom = rect.top + rect.height * MINIMAL_BOX_HIT_AREA.bottom;

      return (
        event.clientX >= hitLeft &&
        event.clientX <= hitRight &&
        event.clientY >= hitTop &&
        event.clientY <= hitBottom
      );
    };

    const isInMinimalBoxDropArea = (event: globalThis.DragEvent) => {
      const box = minimalBoxRef.current;

      if (!box) {
        return false;
      }

      const rect = box.getBoundingClientRect();

      return (
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom
      );
    };

    const resetMinimalFileDrag = () => {
      if (minimalDragResetTimerRef.current !== null) {
        window.clearTimeout(minimalDragResetTimerRef.current);
        minimalDragResetTimerRef.current = null;
      }

      setIsDragging(false);
      setMinimalFileDragActive(false);
    };

    const keepMinimalFileDragActive = () => {
      if (minimalDragResetTimerRef.current !== null) {
        window.clearTimeout(minimalDragResetTimerRef.current);
      }

      setMinimalFileDragActive(true);
      minimalDragResetTimerRef.current = window.setTimeout(() => {
        setIsDragging(false);
        setMinimalFileDragActive(false);
        minimalDragResetTimerRef.current = null;
      }, 180);
    };

    const keepMinimalBoxOpen = () => {
      keepMinimalFileDragActive();
      setIsDragging(true);
    };

    const handleMinimalFileDrag = (event: globalThis.DragEvent) => {
      if (!hasDraggedFiles(event)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      keepMinimalFileDragActive();

      if (!isInMinimalBoxDropArea(event)) {
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect = "none";
        }
        setIsDragging(false);
        return;
      }

      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }

      if (isInMinimalBoxBody(event)) {
        keepMinimalBoxOpen();
      } else {
        setIsDragging(false);
      }
    };

    const handleMinimalFileDrop = (event: globalThis.DragEvent) => {
      if (!hasDraggedFiles(event)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (!isInMinimalBoxDropArea(event)) {
        resetMinimalFileDrag();
        return;
      }

      if (minimalDragResetTimerRef.current !== null) {
        window.clearTimeout(minimalDragResetTimerRef.current);
        minimalDragResetTimerRef.current = null;
      }

      setIsDragging(false);
      setMinimalFileDragActive(false);
      void importDroppedFiles(Array.from(event.dataTransfer?.files ?? []));
    };

    const handleMinimalDragEnd = () => {
      resetMinimalFileDrag();
    };

    window.addEventListener("dragenter", handleMinimalFileDrag, true);
    window.addEventListener("dragover", handleMinimalFileDrag, true);
    window.addEventListener("drop", handleMinimalFileDrop, true);
    window.addEventListener("dragend", handleMinimalDragEnd, true);

    return () => {
      window.removeEventListener("dragenter", handleMinimalFileDrag, true);
      window.removeEventListener("dragover", handleMinimalFileDrag, true);
      window.removeEventListener("drop", handleMinimalFileDrop, true);
      window.removeEventListener("dragend", handleMinimalDragEnd, true);

      if (minimalDragResetTimerRef.current !== null) {
        window.clearTimeout(minimalDragResetTimerRef.current);
        minimalDragResetTimerRef.current = null;
      }
      setMinimalFileDragActive(false);
    };
  }, [minimalMode]);

  useEffect(() => {
    const element = scrollShellRef.current;

    if (!element) {
      return;
    }

    updateCustomScrollbar();
    const frame = window.requestAnimationFrame(updateCustomScrollbar);
    const handleScrollOrResize = () => updateCustomScrollbar();

    element.addEventListener("scroll", handleScrollOrResize, { passive: true });
    window.addEventListener("resize", handleScrollOrResize);

    return () => {
      window.cancelAnimationFrame(frame);
      element.removeEventListener("scroll", handleScrollOrResize);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [updateCustomScrollbar, files.length, openTool, exportDirectory, uninstallSession]);

  useEffect(() => {
    if (!shouldUseFileTable) {
      setFileTableScrollbar((current) =>
        current.visible ? { visible: false, trackHeight: 0, thumbHeight: 0, thumbTop: 0 } : current
      );
      setFileTableViewport((current) =>
        current.scrollTop === 0 && current.clientHeight === 0 ? current : { scrollTop: 0, clientHeight: 0 }
      );
      return;
    }

    const element = fileTableBodyRef.current;

    if (!element) {
      return;
    }

    updateFileTableViewport();
    updateFileTableScrollbar();
    const frame = window.requestAnimationFrame(() => {
      updateFileTableViewport();
      updateFileTableScrollbar();
    });
    const handleScrollOrResize = () => {
      updateFileTableViewport();
      updateFileTableScrollbar();
    };

    element.addEventListener("scroll", handleScrollOrResize, { passive: true });
    window.addEventListener("resize", handleScrollOrResize);

    return () => {
      window.cancelAnimationFrame(frame);
      element.removeEventListener("scroll", handleScrollOrResize);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [shouldUseFileTable, files.length, updateFileTableScrollbar, updateFileTableViewport]);

  useLayoutEffect(() => {
    const hasMinimalResidualList =
      minimalMode &&
      minimalActiveTool === "uninstall" &&
      Boolean(uninstallSession?.residuals.length);

    if (!hasMinimalResidualList) {
      setMinimalResidualScrollbar((current) =>
        current.visible ? { visible: false, trackHeight: 0, thumbHeight: 0, thumbTop: 0 } : current
      );
      return;
    }

    const element = minimalResidualListRef.current;

    if (!element) {
      return;
    }

    updateMinimalResidualScrollbar();
    const frame = window.requestAnimationFrame(updateMinimalResidualScrollbar);
    const handleScrollOrResize = () => updateMinimalResidualScrollbar();

    element.addEventListener("scroll", handleScrollOrResize, { passive: true });
    window.addEventListener("resize", handleScrollOrResize);

    return () => {
      window.cancelAnimationFrame(frame);
      element.removeEventListener("scroll", handleScrollOrResize);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [minimalActiveTool, minimalMode, uninstallSession, updateMinimalResidualScrollbar]);

  useEffect(() => {
    if (!window.magicBox?.onTaskProgress) {
      return;
    }

    return window.magicBox.onTaskProgress((progress) => {
      if (progress.taskId && activeTaskIdRef.current && progress.taskId !== activeTaskIdRef.current) {
        return;
      }

      setTaskProgress((current) => {
        if (
          current &&
          current.taskId === progress.taskId &&
          current.status === progress.status &&
          Math.round(current.percent) === Math.round(progress.percent) &&
          current.label === progress.label &&
          current.detail === progress.detail
        ) {
          return current;
        }

        return progress;
      });
    });
  }, []);

  useEffect(() => {
    if (!window.magicBox?.onUninstallCleanupProgress) {
      return;
    }

    return window.magicBox.onUninstallCleanupProgress((progress) => {
      if (
        activeUninstallCleanupSessionRef.current &&
        progress.sessionId !== activeUninstallCleanupSessionRef.current
      ) {
        return;
      }

      setUninstallCleanupProgress(progress);

      if (progress.message) {
        setUninstallMessage(progress.message);
      }
    });
  }, []);

  useEffect(() => {
    if (
      !taskProgress ||
      taskProgress.status === "running" ||
      taskProgress.status === "waiting"
    ) {
      return;
    }

    const clearDelay = taskProgress.status === "error" ? 4200 : 1600;
    const timeout = window.setTimeout(() => {
      setTaskProgress((current) => {
        if (!current) {
          return current;
        }

        return current.taskId === taskProgress.taskId && current.status === taskProgress.status ? null : current;
      });
    }, clearDelay);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [taskProgress?.taskId, taskProgress?.status]);

  const clearFinishFeedbackTimer = useCallback(() => {
    if (finishFeedbackTimerRef.current === null) {
      return;
    }

    window.clearTimeout(finishFeedbackTimerRef.current);
    finishFeedbackTimerRef.current = null;
  }, []);

  useEffect(() => clearFinishFeedbackTimer, [clearFinishFeedbackTimer]);

  const scheduleFinishFeedback = useCallback(
    (tool: ToolKind) => {
      clearFinishFeedbackTimer();
      setFinishFeedbackTool(tool);

      finishFeedbackTimerRef.current = window.setTimeout(() => {
        setFinishFeedbackTool((current) => (current === tool ? null : current));
        setOpenSelectId(null);
        setOpenTool((current) => (current === tool ? null : current));
        finishFeedbackTimerRef.current = null;
      }, 1500);
    },
    [clearFinishFeedbackTimer]
  );

  const clearProgressForTool = useCallback((tool?: ToolKind | null) => {
    setTaskProgress((current) => {
      if (!current) {
        return current;
      }

      if (!tool || current.tool === tool) {
        return null;
      }

      return current;
    });
  }, []);

  const closeToolPanel = useCallback(() => {
    clearFinishFeedbackTimer();
    setFinishFeedbackTool(null);
    clearProgressForTool(openTool);
    setOpenSelectId(null);
    setShowUninstallConfirm(false);
    setUninstallWorkflowActive(false);
    setUninstallCleanupProgress(null);
    activeUninstallCleanupSessionRef.current = null;
    setOpenTool(null);
  }, [clearFinishFeedbackTimer, clearProgressForTool, openTool]);

  const renderGlassSelect = <T extends string>(
    id: string,
    value: T,
    options: Array<GlassSelectOption<T>>,
    onChange: (nextValue: T) => void,
    variant: "default" | "compact" = "default"
  ) => {
    const selectedOption = options.find((option) => option.value === value) ?? options[0];
    const isOpen = openSelectId === id;
    const selectOption = (nextValue: T) => {
      onChange(nextValue);
      setOpenSelectId(null);
    };

    return (
      <div
        className={`glass-select ${variant === "compact" ? "is-compact" : ""} ${isOpen ? "is-open" : ""}`}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setOpenSelectId((current) => (current === id ? null : current));
          }
        }}
      >
        <button
          className="glass-select-trigger"
          type="button"
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          onClick={() => setOpenSelectId((current) => (current === id ? null : id))}
        >
          <span>{selectedOption.label}</span>
          <ChevronDown size={16} />
        </button>
        {isOpen ? (
          <div className="glass-select-menu" role="listbox">
            {options.map((option) => (
              <button
                className={`glass-select-option ${option.value === value ? "is-selected" : ""}`}
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                onPointerDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  selectOption(option.value);
                }}
                onClick={() => {
                  selectOption(option.value);
                }}
              >
                <span>{option.label}</span>
                {option.value === value ? <Check size={15} /> : null}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  const renderImageTargetSizeControl = () => (
    <div className="number-stepper">
      <input
        min="1"
        type="number"
        value={imageTargetSize}
        onChange={(event) => setImageTargetSize(Math.max(1, Number(event.target.value) || 1))}
      />
    </div>
  );

  const scrollFromCustomScrollbar = (clientY: number, trackElement: HTMLElement) => {
    const element = scrollShellRef.current;

    if (!element || customScrollbar.trackHeight <= customScrollbar.thumbHeight) {
      return;
    }

    const rect = trackElement.getBoundingClientRect();
    const scrollableHeight = element.scrollHeight - element.clientHeight;
    const trackScrollableHeight = customScrollbar.trackHeight - customScrollbar.thumbHeight;
    const nextThumbTop = Math.max(
      0,
      Math.min(trackScrollableHeight, clientY - rect.top - customScrollbar.thumbHeight / 2)
    );

    element.scrollTop = (nextThumbTop / trackScrollableHeight) * scrollableHeight;
  };

  const handleCustomScrollbarTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    scrollFromCustomScrollbar(event.clientY, event.currentTarget);
  };

  const handleCustomScrollbarThumbPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = scrollShellRef.current;

    if (!element) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    scrollbarDragRef.current = {
      startY: event.clientY,
      startScrollTop: element.scrollTop,
      trackHeight: customScrollbar.trackHeight,
      thumbHeight: customScrollbar.thumbHeight
    };
  };

  const handleCustomScrollbarThumbPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = scrollShellRef.current;
    const drag = scrollbarDragRef.current;

    if (!element || !drag) {
      return;
    }

    const scrollableHeight = element.scrollHeight - element.clientHeight;
    const trackScrollableHeight = Math.max(1, drag.trackHeight - drag.thumbHeight);
    const nextScrollTop =
      drag.startScrollTop + ((event.clientY - drag.startY) / trackScrollableHeight) * scrollableHeight;

    element.scrollTop = Math.max(0, Math.min(scrollableHeight, nextScrollTop));
  };

  const handleCustomScrollbarThumbPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    scrollbarDragRef.current = null;
  };

  const scrollFileTableFromCustomScrollbar = (clientY: number, trackElement: HTMLElement) => {
    const element = fileTableBodyRef.current;

    if (!element || fileTableScrollbar.trackHeight <= fileTableScrollbar.thumbHeight) {
      return;
    }

    const rect = trackElement.getBoundingClientRect();
    const scrollableHeight = element.scrollHeight - element.clientHeight;
    const trackScrollableHeight = fileTableScrollbar.trackHeight - fileTableScrollbar.thumbHeight;
    const nextThumbTop = Math.max(
      0,
      Math.min(trackScrollableHeight, clientY - rect.top - fileTableScrollbar.thumbHeight / 2)
    );

    element.scrollTop = (nextThumbTop / trackScrollableHeight) * scrollableHeight;
  };

  const handleFileTableScrollbarTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    scrollFileTableFromCustomScrollbar(event.clientY, event.currentTarget);
  };

  const handleFileTableScrollbarThumbPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = fileTableBodyRef.current;

    if (!element) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    fileTableScrollbarDragRef.current = {
      startY: event.clientY,
      startScrollTop: element.scrollTop,
      trackHeight: fileTableScrollbar.trackHeight,
      thumbHeight: fileTableScrollbar.thumbHeight
    };
  };

  const handleFileTableScrollbarThumbPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = fileTableBodyRef.current;
    const drag = fileTableScrollbarDragRef.current;

    if (!element || !drag) {
      return;
    }

    const scrollableHeight = element.scrollHeight - element.clientHeight;
    const trackScrollableHeight = Math.max(1, drag.trackHeight - drag.thumbHeight);
    const nextScrollTop =
      drag.startScrollTop + ((event.clientY - drag.startY) / trackScrollableHeight) * scrollableHeight;

    element.scrollTop = Math.max(0, Math.min(scrollableHeight, nextScrollTop));
  };

  const handleFileTableScrollbarThumbPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    fileTableScrollbarDragRef.current = null;
  };

  const scrollMinimalResidualFromCustomScrollbar = (clientY: number, trackElement: HTMLElement) => {
    const element = minimalResidualListRef.current;

    if (!element || minimalResidualScrollbar.trackHeight <= minimalResidualScrollbar.thumbHeight) {
      return;
    }

    const rect = trackElement.getBoundingClientRect();
    const scrollableHeight = element.scrollHeight - element.clientHeight;
    const trackScrollableHeight = minimalResidualScrollbar.trackHeight - minimalResidualScrollbar.thumbHeight;
    const nextThumbTop = Math.max(
      0,
      Math.min(trackScrollableHeight, clientY - rect.top - minimalResidualScrollbar.thumbHeight / 2)
    );

    element.scrollTop = (nextThumbTop / trackScrollableHeight) * scrollableHeight;
  };

  const handleMinimalResidualScrollbarTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    scrollMinimalResidualFromCustomScrollbar(event.clientY, event.currentTarget);
  };

  const handleMinimalResidualScrollbarThumbPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = minimalResidualListRef.current;

    if (!element) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    minimalResidualScrollbarDragRef.current = {
      startY: event.clientY,
      startScrollTop: element.scrollTop,
      trackHeight: minimalResidualScrollbar.trackHeight,
      thumbHeight: minimalResidualScrollbar.thumbHeight
    };
  };

  const handleMinimalResidualScrollbarThumbPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const element = minimalResidualListRef.current;
    const drag = minimalResidualScrollbarDragRef.current;

    if (!element || !drag) {
      return;
    }

    const scrollableHeight = element.scrollHeight - element.clientHeight;
    const trackScrollableHeight = Math.max(1, drag.trackHeight - drag.thumbHeight);
    const nextScrollTop =
      drag.startScrollTop + ((event.clientY - drag.startY) / trackScrollableHeight) * scrollableHeight;

    element.scrollTop = Math.max(0, Math.min(scrollableHeight, nextScrollTop));
  };

  const handleMinimalResidualScrollbarThumbPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    minimalResidualScrollbarDragRef.current = null;
  };

  const handleSelectFiles = async () => {
    if (window.magicBox) {
      if (selectFilesInFlightRef.current) {
        return;
      }

      selectFilesInFlightRef.current = true;

      try {
        const selectedFiles = await window.magicBox.selectFiles();
        addFiles(selectedFiles);
        if (minimalMode && selectedFiles.length > 0) {
          setMinimalPanelOpen(true);
        }
      } finally {
        selectFilesInFlightRef.current = false;
      }

      return;
    }

    browserInputRef.current?.click();
  };

  const handleBrowserInput = (fileList: FileList | null) => {
    if (!fileList) {
      return;
    }

    const selectedFiles = Array.from(fileList).map(createBrowserOnlyEntry);
    addFiles(selectedFiles);

    if (minimalMode && selectedFiles.length > 0) {
      setMinimalPanelOpen(true);
    }
  };

  const handleDrop = async (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragging(false);

    const droppedFiles = Array.from(event.dataTransfer.files);

    if (droppedFiles.length === 0) {
      return;
    }

    await importDroppedFiles(droppedFiles);
  };

  const clearFile = (file: FileEntry) => {
    setFiles((current) => current.filter((entry) => entry.id !== file.id));
    pushToast({
      kind: "info",
      title: "已从导入列表移除",
      detail: file.name
    });
  };

  const requestClearImportedFiles = () => {
    if (files.length === 0) {
      return;
    }

    if (!confirmClearImport) {
      confirmClearImportedFiles();
      return;
    }

    setShowClearConfirm(true);
  };

  const cancelClearImportedFiles = () => {
    setShowClearConfirm(false);
  };

  const confirmClearImportedFiles = (showFeedbackToast = true) => {
    const clearedCount = files.length;
    setFiles([]);
    setShowClearConfirm(false);
    setShowUninstallConfirm(false);
    setUninstallWorkflowActive(false);
    setMinimalPanelOpen(false);
    setMinimalActiveTool(null);
    setMinimalContextMenuOpen(false);
    setOpenTool(null);
    setOpenSelectId(null);
    setTaskProgress(null);
    setActiveTaskId(null);
    setFinishFeedbackTool(null);
    clearFinishFeedbackTimer();
    activeTaskIdRef.current = null;
    setUninstallSession(null);
    setUninstallCleanupProgress(null);
    activeUninstallCleanupSessionRef.current = null;
    setUninstallMessage("请导入单个软件启动文件后再点击卸载。");

    if (!keepWorkspaceAfterClear) {
      setHasEnteredWorkspace(false);
    }

    if (browserInputRef.current) {
      browserInputRef.current.value = "";
    }

    if (!showFeedbackToast) {
      return;
    }

    pushToast({
      kind: "success",
      title: "已清空导入列表",
      detail: clearedCount > 0 ? `已移除 ${clearedCount} 个导入项，未删除真实文件。` : undefined
    });
  };

  const handleMinimalClearImportedFiles = () => {
    if (runningTool) {
      return;
    }

    confirmClearImportedFiles(false);
  };

  const handleSelectExportDirectory = async () => {
    if (!window.magicBox) {
      return;
    }

    try {
      const selectedDirectory = await window.magicBox.selectExportDirectory(exportDirectory);
      setExportDirectory(selectedDirectory);
      setAppSettings((current) => (current ? { ...current, exportDirectory: selectedDirectory } : current));
      pushToast({
        kind: "success",
        title: "导出位置已更新",
        detail: selectedDirectory
      });
    } catch (error) {
      pushToast({
        kind: "error",
        title: "修改导出位置失败",
        detail: formatOperationError(error, "请选择一个可访问的导出目录。")
      });
    }
  };

  const updateAppSetting = async (nextSettings: Partial<AppSettings>) => {
    const optimisticSettings: AppSettings = {
      exportDirectory,
      confirmClearImport: true,
      keepWorkspaceAfterClear: true,
      minimalMode: false,
      theme: "dark",
      ...(appSettings ?? {}),
      ...nextSettings
    };

    setAppSettings(optimisticSettings);

    if (!window.magicBox?.updateAppSettings) {
      return;
    }

    const savedSettings = await window.magicBox.updateAppSettings(nextSettings);
    setAppSettings(savedSettings);
    setExportDirectory(savedSettings.exportDirectory);
  };

  const handleReturnNormalMode = async () => {
    setSettingsOpen(false);
    setMinimalContextMenuOpen(false);
    setMinimalPanelOpen(false);
    setMinimalActiveTool(null);
    await updateAppSetting({ minimalMode: false });
  };

  const handleEnterMinimalMode = async () => {
    setSettingsOpen(false);
    setMinimalPanelOpen(false);
    setMinimalActiveTool(null);
    setMinimalContextMenuOpen(false);
    await updateAppSetting({ minimalMode: true });
  };

  const openMinimalContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();

    if (!minimalMode || settingsOpen) {
      return;
    }

    setMinimalMousePassthrough(false);
    logMinimalIconDebug("context-menu-open-request", {
      pointer: {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY
      }
    });
    void window.magicBox?.setMinimalContextMenuOpen?.(true);
    setMinimalContextMenuOpen(true);
  };

  const handleMinimalIconPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || settingsOpen || minimalContextMenuOpen) {
      return;
    }

    setMinimalMousePassthrough(false);
    minimalIconSuppressClickRef.current = false;
    minimalIconPressRef.current = {
      pointerId: event.pointerId,
      startX: event.screenX,
      startY: event.screenY,
      moved: false
    };

    event.currentTarget.setPointerCapture(event.pointerId);
    logMinimalIconDebug("pointer-down", {
      pointer: {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY
      }
    });
    window.magicBox?.minimalIconPointerDown?.();
  };

  const handleMinimalIconPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pressState = minimalIconPressRef.current;

    if (!pressState || pressState.pointerId !== event.pointerId) {
      return;
    }

    const deltaX = event.screenX - pressState.startX;
    const deltaY = event.screenY - pressState.startY;

    if (Math.hypot(deltaX, deltaY) >= MINIMAL_ICON_CLICK_CANCEL_DISTANCE) {
      pressState.moved = true;
      minimalIconSuppressClickRef.current = true;
    }

    window.magicBox?.minimalIconPointerMove?.();
  };

  const finishMinimalIconPress = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pressState = minimalIconPressRef.current;

    if (!pressState || pressState.pointerId !== event.pointerId) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (pressState.moved) {
      minimalIconSuppressClickRef.current = true;
      window.setTimeout(() => {
        minimalIconSuppressClickRef.current = false;
      }, 0);
    }

    minimalIconPressRef.current = null;
    logMinimalIconDebug("pointer-up", {
      moved: pressState.moved,
      pointer: {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY
      }
    });
    window.magicBox?.minimalIconPointerUp?.();
    window.setTimeout(() => {
      syncMinimalMousePassthrough(event.clientX, event.clientY);
    }, 0);
  };

  const cancelMinimalIconPress = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pressState = minimalIconPressRef.current;

    if (!pressState || pressState.pointerId !== event.pointerId) {
      return;
    }

    minimalIconPressRef.current = null;
    minimalIconSuppressClickRef.current = false;
    logMinimalIconDebug("pointer-cancel", {
      pointer: {
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY
      }
    });
    window.magicBox?.minimalIconPointerUp?.();
    setMinimalMousePassthrough(false);
  };

  const handleMinimalIconClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (minimalIconSuppressClickRef.current) {
      event.preventDefault();
      event.stopPropagation();
      minimalIconSuppressClickRef.current = false;
      return;
    }

    void handleSelectFiles();
  };

  const handleMinimalIconKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }

    event.preventDefault();
    void handleSelectFiles();
  };

  const handleShowStandardInterface = async () => {
    setMinimalContextMenuOpen(false);
    setMinimalPanelOpen(false);
    setMinimalActiveTool(null);
    setSettingsOpen(false);
    await updateAppSetting({ minimalMode: false });
  };

  const handleQuitFromMinimalMenu = () => {
    setMinimalContextMenuOpen(false);
    void window.magicBox?.closeWindow?.();
  };

  const handleQuickAction = async (
    tool: ToolKind,
    settings?: ToolSettings,
    targetFiles: FileEntry[] = files
  ): Promise<ActionResult | null> => {
    if (!window.magicBox) {
      return null;
    }

    const taskId = createTaskId();
    activeTaskIdRef.current = taskId;
    setActiveTaskId(taskId);
    setTaskProgress({
      taskId,
      tool,
      status: "running",
      percent: 1,
      label: "准备处理",
      detail: "正在启动任务"
    });

    let result: ActionResult;
    const toolLabel = TOOL_DEFINITIONS.find((definition) => definition.kind === tool)?.label ?? "任务";

    try {
      result = await window.magicBox.runQuickAction({
        taskId,
        tool,
        files: targetFiles,
        exportDirectory,
        settings: settings ?? createToolSettings()
      });
    } catch (error) {
      const message = formatOperationError(error, "任务处理失败，请稍后重试。");
      result = {
        status: "error",
        title: `${toolLabel}失败`,
        message,
        nextStep: "请检查文件后重试。",
        affectedFiles: 0
      };
    } finally {
      activeTaskIdRef.current = null;
      setActiveTaskId(null);
    }

    if (result.status !== "error" || result.code !== ARCHIVE_PASSWORD_REQUIRED_CODE) {
      setTaskProgress((current) =>
        current?.taskId === taskId
          ? {
              taskId,
              tool,
              status:
                result.code === TASK_CANCELLED_CODE
                  ? "cancelled"
                  : result.status === "error"
                    ? "error"
                    : "completed",
              percent:
                result.status === "error" || result.code === TASK_CANCELLED_CODE
                  ? current.percent
                  : 100,
              label: result.title,
              detail: result.message
            }
          : current
      );
    }

    const passwordRequired =
      tool === "archive" &&
      archiveMode === "extract" &&
      result.status === "error" &&
      result.code === ARCHIVE_PASSWORD_REQUIRED_CODE;

    if (passwordRequired) {
      pushToast({
        kind: "warning",
        title: "需要解压密码",
        detail: result.message
      });
    } else if (result.code === TASK_CANCELLED_CODE) {
      pushToast({
        kind: "warning",
        title: `${toolLabel}已取消`,
        detail: result.message
      });
    } else if (result.status === "error") {
      pushToast({
        kind: "error",
        title: result.title || `${toolLabel}失败`,
        detail: result.message
      });
    } else {
      pushToast({
        kind: result.status === "warning" ? "warning" : "success",
        title: result.title || `${toolLabel}完成`,
        detail: result.message
      });
    }

    return result;
  };

  const needsExtractPassword = (tool: ToolKind, result: ActionResult | null) =>
    tool === "archive" &&
    archiveMode === "extract" &&
    result?.status === "error" &&
    result.code === ARCHIVE_PASSWORD_REQUIRED_CODE;

  const getPasswordPromptFiles = (
    result: ActionResult | null,
    targetFiles: FileEntry[] = files
  ): ArchivePasswordRequiredFile[] => {
    if (result?.passwordRequiredFiles?.length) {
      return result.passwordRequiredFiles;
    }

    return targetFiles.filter(isArchiveFile).map(createPasswordRequiredFile);
  };

  const handlePrepareDeepUninstall = async (confirmed = false) => {
    if (!window.magicBox || runningTool) {
      return;
    }

    if (!confirmed) {
      requestDeepUninstallConfirmation();
      return;
    }

    if (files.length !== 1 || !["exe", "lnk"].includes(files[0]?.extension || "")) {
      setUninstallWorkflowActive(false);
      setUninstallSession(null);
      setUninstallCleanupProgress(null);
      activeUninstallCleanupSessionRef.current = null;
      setOpenTool(null);
      setUninstallMessage("请先导入一个 .exe 或 .lnk 文件。");
      pushToast({
        kind: "warning",
        title: "无法开始深度卸载",
        detail: "请先导入一个 .exe 或 .lnk 文件。"
      });
      return;
    }

    setShowUninstallConfirm(false);
    setUninstallWorkflowActive(true);
    setUninstallCleanupProgress(null);
    activeUninstallCleanupSessionRef.current = null;
    setOpenTool(null);
    setRunningTool("uninstall");
    setUninstallMessage("正在运行官方卸载工具，完成后将扫描残留文件和注册表。");

    try {
      const session = await window.magicBox.prepareDeepUninstall(files, { userConfirmed: true });

      if (!session) {
        setUninstallWorkflowActive(false);
        setUninstallSession(null);
        setUninstallCleanupProgress(null);
        activeUninstallCleanupSessionRef.current = null;
        setOpenTool(null);
        return;
      }

      setUninstallSession(session);
      setUninstallCleanupProgress(null);
      activeUninstallCleanupSessionRef.current = null;
      setUninstallMessage(session.message);
      pushToast({
        kind: "success",
        title: "深度卸载准备完成",
        detail: session.message
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes(UNINSTALL_CONFIRM_REQUIRED_MESSAGE)) {
        setUninstallWorkflowActive(false);
        setUninstallSession(null);
        setUninstallCleanupProgress(null);
        activeUninstallCleanupSessionRef.current = null;
        setOpenTool(null);
        setShowUninstallConfirm(true);
        return;
      }

      setUninstallSession(null);
      setUninstallWorkflowActive(true);
      setUninstallCleanupProgress(null);
      activeUninstallCleanupSessionRef.current = null;
      setOpenTool(null);
      setUninstallMessage(
        formatOperationError(error, "官方卸载工具未能启动，请确认导入文件是否指向真实应用程序。")
      );
      pushToast({
        kind: "error",
        title: "深度卸载失败",
        detail: formatOperationError(error, "官方卸载工具未能启动，请确认导入文件是否指向真实应用程序。")
      });
    } finally {
      setRunningTool(null);
    }
  };

  const requestDeepUninstallConfirmation = () => {
    if (runningTool) {
      return;
    }

    if (files.length !== 1 || !["exe", "lnk"].includes(files[0]?.extension || "")) {
      setUninstallWorkflowActive(false);
      setUninstallSession(null);
      setUninstallCleanupProgress(null);
      activeUninstallCleanupSessionRef.current = null;
      setOpenTool(null);
      setUninstallMessage("请先导入一个 .exe 或 .lnk 文件。");
      setShowUninstallConfirm(false);
      return;
    }

    setUninstallWorkflowActive(false);
    setUninstallSession(null);
    setUninstallCleanupProgress(null);
    activeUninstallCleanupSessionRef.current = null;
    setOpenTool(null);
    setShowUninstallConfirm(true);
  };

  const cancelDeepUninstallConfirmation = () => {
    setShowUninstallConfirm(false);
    setUninstallWorkflowActive(false);
    setUninstallSession(null);
    setUninstallCleanupProgress(null);
    activeUninstallCleanupSessionRef.current = null;
    setOpenTool(null);
    setUninstallMessage("请导入单个软件启动文件后再点击卸载。");
  };

  useEffect(() => {
    if (
      openTool !== "uninstall" ||
      runningTool === "uninstall" ||
      uninstallSession ||
      showUninstallConfirm
    ) {
      return;
    }

    setUninstallWorkflowActive(false);
    setOpenTool(null);

    if (files.length === 1 && ["exe", "lnk"].includes(files[0]?.extension || "")) {
      setShowUninstallConfirm(true);
    }
  }, [files, openTool, runningTool, showUninstallConfirm, uninstallSession, uninstallWorkflowActive]);

  useEffect(() => {
    const handleUninstallConfirmRequired = (event: MessageEvent) => {
      if (event.source !== window || event.data?.type !== "magicBox:uninstall-confirm-required") {
        return;
      }

      setUninstallWorkflowActive(false);
      setUninstallSession(null);
      setUninstallCleanupProgress(null);
      activeUninstallCleanupSessionRef.current = null;
      setOpenTool(null);

      if (files.length === 1 && ["exe", "lnk"].includes(files[0]?.extension || "")) {
        setShowUninstallConfirm(true);
      }
    };

    window.addEventListener("message", handleUninstallConfirmRequired);

    return () => {
      window.removeEventListener("message", handleUninstallConfirmRequired);
    };
  }, [files]);

  const handleCleanupUninstallResiduals = async () => {
    if (!window.magicBox || !uninstallSession || runningTool) {
      return;
    }

    const cleanupSessionId = uninstallSession.sessionId;
    activeUninstallCleanupSessionRef.current = cleanupSessionId;
    setUninstallCleanupProgress({
      sessionId: cleanupSessionId,
      status: "running",
      current: 0,
      total: uninstallSession.residuals.length,
      percent: 0,
      deleted: 0,
      scheduledForReboot: 0,
      failed: 0,
      message: "正在准备清理环境..."
    });
    setUninstallMessage("正在准备清理环境...");
    setRunningTool("uninstall");

    try {
      const result = await window.magicBox.cleanupDeepUninstall(cleanupSessionId);
      setUninstallMessage(result.cancelled ? result.message : "清理成功。");

      if (!result.cancelled) {
        setUninstallSession(null);
        setUninstallWorkflowActive(true);
        setUninstallCleanupProgress((current) =>
          current?.sessionId === cleanupSessionId
            ? {
                ...current,
                status: "completed",
                current: current.total,
                percent: 100,
                message: "清理成功。"
              }
            : current
        );
        setOpenTool(null);
        setFiles([]);
        pushToast({
          kind: "success",
          title: "残留清理完成",
          detail: result.message || "已完成残留项清理。"
        });
      } else {
        pushToast({
          kind: "warning",
          title: "残留清理已取消",
          detail: result.message
        });
      }
    } catch (error) {
      const message = formatOperationError(error, "残留清理失败，请关闭占用程序后重试。");

      setUninstallSession(null);
      setUninstallWorkflowActive(true);
      setUninstallMessage(message);
      setUninstallCleanupProgress((current) =>
        current?.sessionId === cleanupSessionId
          ? {
              ...current,
              status: "completed",
              message
            }
          : {
              sessionId: cleanupSessionId,
              status: "completed",
              current: 0,
              total: uninstallSession.residuals.length,
              percent: 0,
              deleted: 0,
              scheduledForReboot: 0,
              failed: uninstallSession.residuals.length,
              message
            }
      );
      pushToast({
        kind: "error",
        title: "残留清理失败",
        detail: message
      });
    } finally {
      activeUninstallCleanupSessionRef.current = null;
      setRunningTool(null);
    }
  };

  const handleOpenToolMenu = async (tool: ToolKind) => {
    if (tool === "uninstall") {
      clearFinishFeedbackTimer();
      setFinishFeedbackTool(null);
      clearProgressForTool(openTool);
      setOpenSelectId(null);
      requestDeepUninstallConfirmation();
      return;
    }

    if (openTool === tool) {
      closeToolPanel();
      return;
    }

    clearFinishFeedbackTimer();
    setFinishFeedbackTool(null);
    clearProgressForTool(openTool);
    setOpenSelectId(null);

    setOpenTool(tool);
  };

  const openExtractPasswordPrompt = (
    message = "检测到加密压缩包，请输入密码后继续解压。",
    passwordFiles = getPasswordPromptFiles(null)
  ) => {
    if (minimalMode) {
      void updateAppSetting({ minimalMode: false });
    }

    const nextFiles = passwordFiles.length > 0 ? passwordFiles : files.filter(isArchiveFile).map(createPasswordRequiredFile);

    setExtractPasswordFiles(nextFiles);
    setExtractPasswords((current) =>
      Object.fromEntries(nextFiles.map((file) => [file.id, current[file.id] ?? ""]))
    );
    setExtractPasswordError(message);
    setExtractPasswordVerificationStatus("idle");
    setExtractPasswordPromptOpen(true);
  };

  const closeExtractPasswordPrompt = () => {
    if (extractPasswordBusy) {
      return;
    }

    setExtractPasswordPromptOpen(false);
    setExtractPasswordFiles([]);
    setExtractPasswords({});
    setExtractPasswordError("");
    setExtractPasswordVerificationStatus("idle");
  };

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }

      if (extractPasswordPromptOpen && !extractPasswordBusy) {
        closeExtractPasswordPrompt();
        return;
      }

      if (showClearConfirm) {
        cancelClearImportedFiles();
        return;
      }

      if (showUninstallConfirm) {
        cancelDeepUninstallConfirmation();
        return;
      }

      if (settingsOpen) {
        setSettingsOpen(false);
        return;
      }

      if (openSelectId) {
        setOpenSelectId(null);
      }
    };

    window.addEventListener("keydown", handleEscape);

    return () => window.removeEventListener("keydown", handleEscape);
  }, [
    extractPasswordBusy,
    extractPasswordPromptOpen,
    openSelectId,
    settingsOpen,
    showClearConfirm,
    showUninstallConfirm
  ]);

  const submitExtractPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const normalizedPasswords = Object.fromEntries(
      extractPasswordFiles.map((file) => [file.id, (extractPasswords[file.id] ?? "").trim()])
    );
    const missingPassword = extractPasswordFiles.some((file) => !normalizedPasswords[file.id]);

    if (missingPassword) {
      setExtractPasswordError("请为列表中的压缩包输入密码。");
      return;
    }

    if (extractPasswordBusy || runningTool) {
      return;
    }

    const retryFiles = files.filter((file) =>
      extractPasswordFiles.some((passwordFile) => passwordFile.id === file.id || passwordFile.path === file.path)
    );

    setExtractPasswordBusy(true);
    setExtractPasswordVerificationStatus("verifying");
    setExtractPasswordError("正在验证密码...");

    try {
      const validationResult = window.magicBox?.validateArchivePasswords
        ? await window.magicBox.validateArchivePasswords(extractPasswordFiles, normalizedPasswords)
        : { ok: true, invalidFiles: [], message: "验证成功" };

      if (!validationResult.ok) {
        const nextFiles = validationResult.invalidFiles.length > 0 ? validationResult.invalidFiles : extractPasswordFiles;

        setExtractPasswordFiles(nextFiles);
        setExtractPasswords((current) =>
          Object.fromEntries(nextFiles.map((file) => [file.id, normalizedPasswords[file.id] ?? current[file.id] ?? ""]))
        );
        setExtractPasswordError(validationResult.message || "仍有压缩包密码不正确，请重新输入。");
        setExtractPasswordVerificationStatus("idle");
        return;
      }

      setExtractPasswordVerificationStatus("success");
      setExtractPasswordError("验证成功，正在继续解压。");
      await new Promise((resolve) => window.setTimeout(resolve, 650));

      setExtractPasswordPromptOpen(false);
      setExtractPasswordFiles([]);
      setExtractPasswords({});
      setExtractPasswordError("");
      setExtractPasswordBusy(false);
      setExtractPasswordVerificationStatus("idle");
      setRunningTool("archive");

      const result = await handleQuickAction(
        "archive",
        createToolSettings({ extractPasswords: normalizedPasswords }),
        retryFiles.length > 0 ? retryFiles : files
      );

      if (needsExtractPassword("archive", result)) {
        const nextFiles = getPasswordPromptFiles(result, retryFiles.length > 0 ? retryFiles : files);

        setExtractPasswordFiles(nextFiles);
        setExtractPasswords((current) =>
          Object.fromEntries(nextFiles.map((file) => [file.id, normalizedPasswords[file.id] ?? current[file.id] ?? ""]))
        );
        setExtractPasswordError("仍有压缩包密码不正确，请重新输入。");
        return;
      }

      if (result?.code !== TASK_CANCELLED_CODE) {
        setOpenTool(null);
      }
    } catch (error) {
      setExtractPasswordError(formatOperationError(error, "密码验证失败，请检查压缩包或重新输入密码。"));
      setExtractPasswordVerificationStatus("idle");
    } finally {
      setRunningTool(null);
      setExtractPasswordBusy(false);
      setExtractPasswordVerificationStatus("idle");
    }
  };

  const handleStartTool = async (tool: ToolKind) => {
    if (runningTool) {
      return;
    }

    clearFinishFeedbackTimer();
    setFinishFeedbackTool(null);

    if (tool === "uninstall") {
      requestDeepUninstallConfirmation();
      return;
    }

    setRunningTool(tool);

    try {
      const result = await handleQuickAction(tool);

      if (needsExtractPassword(tool, result)) {
        openExtractPasswordPrompt(result?.message, getPasswordPromptFiles(result));
        return;
      }

      if (result?.code !== TASK_CANCELLED_CODE) {
        const completedWithOutput =
          result?.status === "ready" ||
          (result?.status === "warning" && (result.affectedFiles ?? 0) > 0);

        if (completedWithOutput) {
          scheduleFinishFeedback(tool);
        }
      }
    } finally {
      setRunningTool(null);
    }
  };

  const handleMinimalToolAction = async (tool: ToolKind) => {
    if (runningTool) {
      return;
    }

    if (files.length === 0) {
      await handleSelectFiles();
      return;
    }

    clearFinishFeedbackTimer();
    setFinishFeedbackTool(null);
    clearProgressForTool(openTool);
    setOpenTool(tool);
    setMinimalActiveTool(tool);
    setMinimalPanelOpen(true);
    setMinimalContextMenuOpen(false);
  };

  const handleMinimalStartTool = async (tool: ToolKind) => {
    if (runningTool) {
      return;
    }

    setOpenTool(tool);

    if (tool === "uninstall") {
      if (files.length !== 1 || !["exe", "lnk"].includes(files[0]?.extension || "")) {
        setUninstallMessage("请先导入一个 .exe 或 .lnk 文件。");
        return;
      }

      requestDeepUninstallConfirmation();
      return;
    }

    await handleStartTool(tool);
  };

  const handleCancelArchiveTask = async () => {
    if (!activeTaskId || !window.magicBox?.cancelTask) {
      return;
    }

    const taskId = activeTaskId;
    const cancelled = await window.magicBox.cancelTask(taskId);

    if (cancelled) {
      setTaskProgress((current) =>
        current?.taskId === taskId
          ? {
              ...current,
              status: "running",
              label: "正在取消解压",
              detail: "正在停止当前解压任务。"
            }
          : current
      );
    }
  };

  const handleCheckForUpdates = async () => {
    if (!window.magicBox?.checkForUpdates || updateCheckBusy) {
      return;
    }

    setUpdateCheckBusy(true);
    try {
      const result = await window.magicBox.checkForUpdates();
      setUpdateCheck(result);
    } finally {
      setUpdateCheckBusy(false);
    }
  };

  const handleDownloadUpdate = async () => {
    if (
      !window.magicBox?.downloadUpdate ||
      updateCheckBusy ||
      updateCheck?.status === "downloading"
    ) {
      return;
    }

    setUpdateCheckBusy(true);
    try {
      const result = await window.magicBox.downloadUpdate();
      setUpdateCheck(result);
    } finally {
      setUpdateCheckBusy(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!window.magicBox?.installUpdate || updateCheckBusy) {
      return;
    }

    setUpdateCheckBusy(true);
    try {
      const result = await window.magicBox.installUpdate();
      setUpdateCheck(result);
    } finally {
      setUpdateCheckBusy(false);
    }
  };

  const handleOpenFeedback = async () => {
    if (!window.magicBox?.openFeedback) {
      setFeedbackMessage("当前预览环境无法打开反馈入口。");
      setFeedbackFallbackUrl("");
      return;
    }

    const result = await window.magicBox.openFeedback();
    setFeedbackFallbackUrl(!result.ok && result.url ? result.url : "");
    setFeedbackMessage(result.message);
  };

  const handleCopyFeedbackLink = async () => {
    if (!feedbackFallbackUrl) {
      return;
    }

    try {
      await navigator.clipboard.writeText(feedbackFallbackUrl);
      setFeedbackMessage("已复制反馈链接，可粘贴到浏览器打开。");
    } catch {
      setFeedbackMessage("复制失败，请手动选择并复制反馈链接。");
    }
  };

  const renderExportPanel = (className = "export-panel") => (
    <section className={className} aria-label="导出位置">
      <div className="export-copy">
        <span className="export-label">导出位置</span>
        <span className="export-path" title={exportDirectory}>
          {exportDirectory}
        </span>
      </div>
      <button className="export-button" type="button" onClick={handleSelectExportDirectory} title="选择导出位置">
        <FolderOutput size={17} />
        <span>修改</span>
      </button>
    </section>
  );

  const renderCornerSettingsButton = (className = "") => (
    <button
      className={`corner-settings-button ${className}`.trim()}
      type="button"
      onClick={() => setSettingsOpen(true)}
      title="打开设置"
      aria-label="打开设置"
    >
      <Settings size={18} />
    </button>
  );

  const renderSettingsSwitch = (
    enabled: boolean,
    label: string,
    description: string,
    onToggle: () => void
  ) => (
    <div className="app-settings-toggle">
      <div>
        <strong>{label}</strong>
        <span>{description}</span>
      </div>
      <button
        className={`settings-switch ${enabled ? "is-on" : ""}`}
        type="button"
        role="switch"
        aria-checked={enabled}
        onClick={onToggle}
      >
        <span />
      </button>
    </div>
  );

  const renderAppSettingsPanel = () => {
    if (!settingsOpen) {
      return null;
    }

    const updatePercent =
      typeof updateCheck?.percent === "number" ? `${updateCheck.percent.toFixed(1)}%` : "";
    const updateMessage =
      updateCheck?.status === "idle"
        ? "尚未检查更新。"
        : updateCheck?.status === "checking"
          ? "正在检查更新..."
          : updateCheck?.status === "available"
            ? `发现新版本 v${updateCheck.latestVersion || appInfo.version}`
            : updateCheck?.status === "downloading"
              ? `正在下载 v${updateCheck.latestVersion || ""}${updatePercent ? `：${updatePercent}` : ""}`
              : updateCheck?.status === "downloaded"
                ? "新版本已下载，等待安装。"
                : updateCheck?.status === "not-available"
                  ? `当前已是最新版 v${updateCheck.currentVersion || appInfo.version}`
                  : updateCheck?.status === "error"
                    ? updateCheck.message
                    : updateCheck?.status === "unsupported"
                      ? updateCheck.message
                      : "检查当前安装版本是否为最新版。";
    const updateDownloadDetail = formatUpdateDownloadDetail(updateCheck);
    const updatePrimaryAction =
      updateCheck?.status === "available"
        ? handleDownloadUpdate
        : updateCheck?.status === "downloaded"
          ? handleInstallUpdate
          : handleCheckForUpdates;
    const updatePrimaryLabel =
      updateCheck?.status === "available"
        ? "立即更新"
        : updateCheck?.status === "downloaded"
          ? "重启并安装"
          : updateCheck?.status === "downloading"
            ? "下载中"
            : updateCheck?.status === "checking" || updateCheckBusy
              ? "检查中"
              : updateCheck?.status === "error"
                ? "重新检查"
                : "检查更新";
    const updatePrimaryDisabled =
      updateCheckBusy || updateCheck?.status === "checking" || updateCheck?.status === "downloading";
    const renderSettingsMenuButton = (menu: AppSettingsMenu, label: string, Icon: typeof Settings) => (
      <button
        className={`app-settings-menu-button ${settingsMenu === menu ? "is-active" : ""}`}
        type="button"
        onClick={() => setSettingsMenu(menu)}
      >
        <Icon size={16} />
        <span>{label}</span>
      </button>
    );
    const generalPanel = (
      <>
        <section className="app-settings-section">
          <div className="app-settings-section-copy">
            <span>导出位置</span>
            <strong title={exportDirectory}>{exportDirectory}</strong>
          </div>
          <button className="settings-mini-button" type="button" onClick={handleSelectExportDirectory}>
            <FolderOutput size={16} />
            <span>修改</span>
          </button>
        </section>

        {minimalMode ? (
          <section className="app-settings-section">
            <div className="app-settings-section-copy">
              <span>显示模式</span>
              <strong>极小模式</strong>
              <small>返回正常窗口后继续使用完整工作台。</small>
            </div>
            <button
              className="settings-mini-button"
              type="button"
              onClick={() => void handleReturnNormalMode()}
            >
              <Square size={15} />
              <span>返回正常模式</span>
            </button>
          </section>
        ) : (
          renderSettingsSwitch(
            minimalMode,
            "极小模式",
            "以桌面魔盒图标显示，拖入文件后展开核心功能。",
            () => void handleEnterMinimalMode()
          )
        )}
      </>
    );
    const themePanel = (
      <>
        <section className="app-settings-section theme-settings-section">
          <div className="app-settings-section-copy">
            <span>主题设置</span>
            <strong>系统预设</strong>
            <small>选择软件界面的整体视觉风格。</small>
          </div>
          <div className="theme-preset-list" aria-label="系统预设主题">
            {APP_THEME_OPTIONS.map((option) => (
              <button
                className={`theme-preset-button ${appTheme === option.value ? "is-active" : ""}`}
                key={option.value}
                type="button"
                aria-pressed={appTheme === option.value}
                onClick={() => void updateAppSetting({ theme: option.value })}
              >
                <span className={`theme-preset-swatch is-${option.value}`} aria-hidden="true" />
                <span>{option.label}</span>
              </button>
            ))}
          </div>
        </section>
      </>
    );
    const aboutPanel = (
      <>
        <section className="app-about-hero">
          <div className="app-about-icon" aria-hidden="true">
            <FileBox size={31} />
            <Info size={15} />
          </div>
          <div className="app-about-title">
            <span>软件名称</span>
            <strong>{appInfo.name}</strong>
            <small>当前版本 v{appInfo.version}</small>
          </div>
          <button
            className="settings-mini-button"
            type="button"
            onClick={updatePrimaryAction}
            disabled={updatePrimaryDisabled}
          >
            <RefreshCw size={15} />
            <span>{updatePrimaryLabel}</span>
          </button>
        </section>

        <section className={`app-update-result ${updateCheck?.status || "idle"}`} aria-live="polite">
          <span>{updateMessage}</span>
          {updateDownloadDetail ? <small>{updateDownloadDetail}</small> : null}
          {updateCheck ? <small>最近检查：{formatDateTime(updateCheck.checkedAt)}</small> : null}
        </section>

        <section className="app-settings-section app-feedback-section">
          <div className="app-settings-section-copy">
            <span>用户反馈</span>
            <strong>问题与建议</strong>
            <small>{feedbackMessage || "打开飞书反馈表单，向我们发送使用问题或改进建议。"}</small>
          </div>
          <div className="app-feedback-actions">
            <button
              className="settings-mini-button"
              type="button"
              onClick={() => void handleOpenFeedback()}
            >
              <MessageSquare size={15} />
              <span>提交反馈</span>
            </button>
            {feedbackFallbackUrl ? (
              <button
                className="settings-mini-button muted"
                type="button"
                onClick={() => void handleCopyFeedbackLink()}
              >
                <Copy size={15} />
                <span>复制链接</span>
              </button>
            ) : null}
          </div>
        </section>
      </>
    );
    const currentPanel =
      settingsMenu === "theme"
        ? themePanel
        : settingsMenu === "about"
          ? aboutPanel
          : generalPanel;

    return (
      <section className="clear-confirm-backdrop app-settings-backdrop" role="dialog" aria-modal="true" aria-label="设置">
        <div className={`app-settings-card ${appThemeClass}`}>
          <header className="app-settings-head">
            <div>
              <Settings size={19} />
              <strong>设置</strong>
            </div>
            <button className="settings-close" type="button" onClick={() => setSettingsOpen(false)} title="关闭设置">
              <X size={17} />
            </button>
          </header>

          <div className="app-settings-body">
            <nav className="app-settings-menu" aria-label="设置菜单">
              {renderSettingsMenuButton("general", "通用", Settings)}
              {renderSettingsMenuButton("about", "关于", FileBox)}
            </nav>
            <div className="app-settings-content">
              {currentPanel}
            </div>
          </div>
        </div>
      </section>
    );
  };

  const renderQuickPanel = () => (
    <FeatureTabs
      activeTool={openTool}
      className="import-quick-panel"
      onSelect={(tool) => void handleOpenToolMenu(tool)}
    />
  );

  const renderTaskProgress = () => {
    if (!taskProgress || taskProgress.tool !== openTool) {
      return null;
    }

    const percent = Math.max(0, Math.min(100, Math.round(taskProgress.percent)));
    const canCancelArchive =
      openTool === "archive" &&
      archiveMode === "extract" &&
      taskProgress.status === "running" &&
      Boolean(activeTaskId);

    return (
      <section className={`task-progress is-${taskProgress.status}`} aria-label="任务进度">
        <div className="task-progress-copy">
          <span>{taskProgress.label || "正在处理"}</span>
          <div className="task-progress-side">
            <strong>{percent}%</strong>
            {canCancelArchive ? (
              <button className="task-progress-cancel" type="button" onClick={handleCancelArchiveTask}>
                取消解压
              </button>
            ) : null}
          </div>
        </div>
        <div className="task-progress-track">
          <span className="task-progress-fill" style={{ width: `${Math.max(4, percent)}%` }} />
        </div>
        {taskProgress.detail ? <p>{taskProgress.detail}</p> : null}
      </section>
    );
  };

  const updateMinimalScrollIndicator = (element: HTMLElement | null) => {
    if (!element) {
      return;
    }

    const wrapper = element.parentElement;

    if (!wrapper) {
      return;
    }

    const scrollableHeight = element.scrollHeight - element.clientHeight;

    if (scrollableHeight <= 1) {
      wrapper.style.setProperty("--minimal-scroll-visible", "0");
      wrapper.style.setProperty("--minimal-scroll-thumb-height", "0px");
      wrapper.style.setProperty("--minimal-scroll-thumb-top", "0px");
      return;
    }

    const trackHeight = element.clientHeight;
    const thumbHeight = Math.max(18, Math.round((element.clientHeight / element.scrollHeight) * trackHeight));
    const thumbTop = Math.round((element.scrollTop / scrollableHeight) * Math.max(0, trackHeight - thumbHeight));

    wrapper.style.setProperty("--minimal-scroll-visible", "1");
    wrapper.style.setProperty("--minimal-scroll-thumb-height", `${thumbHeight}px`);
    wrapper.style.setProperty("--minimal-scroll-thumb-top", `${thumbTop}px`);
  };

  const renderMinimalOptionGroup = <T extends string,>(
    options: Array<GlassSelectOption<T>>,
    value: T,
    onChange: (nextValue: T) => void,
    className = ""
  ) => {
    const shouldUseMinimalScrollbar =
      className.includes("is-convert-kind") || className.includes("is-convert-output");
    const optionGroup = (
      <div
        className={`minimal-option-group ${className}`.trim()}
        ref={
          shouldUseMinimalScrollbar
            ? (element) => {
                if (element) {
                  window.requestAnimationFrame(() => updateMinimalScrollIndicator(element));
                }
              }
            : undefined
        }
        onScroll={
          shouldUseMinimalScrollbar
            ? (event) => updateMinimalScrollIndicator(event.currentTarget)
            : undefined
        }
      >
        {options.map((option) => (
          <button
            className={option.value === value ? "is-active" : ""}
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    );

    if (!shouldUseMinimalScrollbar) {
      return optionGroup;
    }

    return (
      <div className="minimal-scroll-wrap">
        {optionGroup}
        <span className="minimal-scrollbar" aria-hidden="true">
          <span />
        </span>
      </div>
    );
  };

  const renderMinimalToolPanel = () => {
    if (!minimalActiveTool) {
      return null;
    }

    const selectedTool = TOOL_DEFINITIONS.find((tool) => tool.kind === minimalActiveTool);
    const Icon = toolIcons[minimalActiveTool];
    const isComplete = finishFeedbackTool === minimalActiveTool;
    const isRunning = runningTool === minimalActiveTool;
    const archiveSupportsPassword = archiveFormatSupportsPassword(archiveFormat);
    const minimalArchiveFiles = minimalActiveTool === "archive" ? files.filter(isArchiveFile) : [];
    const archiveExtractReady = archiveMode !== "extract" || minimalArchiveFiles.length > 0;
    const conversionReady = minimalActiveTool !== "convert" || detectedConversionKindOptions.length > 0;
    const uninstallReady =
      files.length === 1 && ["exe", "lnk"].includes(files[0]?.extension || "");
    const runDisabled =
      runningTool !== null ||
      isComplete ||
      (minimalActiveTool === "archive" && !archiveExtractReady) ||
      (minimalActiveTool === "convert" && !conversionReady) ||
      (minimalActiveTool === "uninstall" && !uninstallReady);

    if (minimalActiveTool === "uninstall" && uninstallCleanupProgress?.status === "running") {
      const percent = Math.max(0, Math.min(100, Math.round(uninstallCleanupProgress.percent)));
      const currentItem = uninstallCleanupProgress.currentItem;

      return (
        <section
          className="minimal-action-panel minimal-tool-panel minimal-uninstall-status-panel"
          aria-label="极小模式清理残留"
        >
          <header className="minimal-tool-head">
            <div className="minimal-tool-title">
              <Trash2 size={15} />
              <strong>清理残留</strong>
            </div>
            <strong className="minimal-uninstall-percent">{percent}%</strong>
          </header>

          <div className="minimal-uninstall-status-body">
            <div className="minimal-uninstall-progress">
              <div className="minimal-uninstall-progress-copy">
                <strong>{uninstallCleanupProgress.message || "正在清理..."}</strong>
                <span>
                  已处理 {uninstallCleanupProgress.current}/{uninstallCleanupProgress.total} 项，
                  已清理 {uninstallCleanupProgress.deleted + uninstallCleanupProgress.scheduledForReboot} 项。
                </span>
              </div>
              <div className="minimal-uninstall-progress-track">
                <span style={{ width: `${Math.max(3, percent)}%` }} />
              </div>
              {currentItem ? (
                <p title={currentItem.location}>
                  <span>{getResidualKindLabel(currentItem.kind)}</span>
                  <strong>{currentItem.location}</strong>
                </p>
              ) : null}
            </div>
          </div>

          <button className="minimal-tool-run" type="button" disabled>
            清理中...
          </button>
        </section>
      );
    }

    if (minimalActiveTool === "uninstall" && runningTool === "uninstall" && uninstallWorkflowActive) {
      return (
        <section
          className="minimal-action-panel minimal-tool-panel minimal-uninstall-status-panel"
          aria-label="极小模式正在卸载"
        >
          <header className="minimal-tool-head">
            <div className="minimal-tool-title">
              <Trash2 size={15} />
              <strong>正在卸载</strong>
            </div>
          </header>

          <div className="minimal-uninstall-status-body">
            <div className="minimal-uninstall-status-card">
              <div className="minimal-uninstall-confirm-icon">
                <Trash2 size={18} />
              </div>
              <div className="minimal-uninstall-confirm-copy">
                <strong>{uninstallMessage}</strong>
                <span>请在弹出的官方卸载器中完成操作，软件随后会继续扫描残留数据。</span>
              </div>
            </div>
          </div>

          <button className="minimal-tool-run" type="button" disabled>
            等待官方卸载器
          </button>
        </section>
      );
    }

    if (minimalActiveTool === "uninstall" && uninstallSession) {
      const hasResiduals = uninstallSession.residuals.length > 0;

      return (
        <section
          className="minimal-action-panel minimal-tool-panel minimal-uninstall-status-panel"
          aria-label="极小模式清除残留"
        >
          <header className="minimal-tool-head">
            <button
              className="minimal-tool-back"
              type="button"
              onClick={cancelDeepUninstallConfirmation}
              title="返回"
            >
              <ArrowLeft size={15} />
            </button>
            <div className="minimal-tool-title">
              <Trash2 size={15} />
              <strong>{hasResiduals ? "清除残留" : "扫描完成"}</strong>
            </div>
            <button
              className="minimal-tool-close"
              type="button"
              onClick={cancelDeepUninstallConfirmation}
              title="关闭"
            >
              <X size={14} />
            </button>
          </header>

          <div className="minimal-uninstall-status-body">
            <div className={`minimal-uninstall-residual-card ${hasResiduals ? "has-residuals" : "is-empty"}`.trim()}>
              <strong>
                {hasResiduals ? `发现 ${uninstallSession.residuals.length} 项残留，是否清除？` : "未发现需要清理的残留"}
              </strong>
              {hasResiduals ? null : <span>{uninstallMessage}</span>}
              {hasResiduals ? (
                <div className="minimal-uninstall-residual-list-shell">
                  <div
                    ref={minimalResidualListRef}
                    className="minimal-uninstall-residual-list"
                    aria-label="残留预览"
                    onScroll={updateMinimalResidualScrollbar}
                  >
                    {uninstallSession.residuals.map((residual, index) => (
                      <p key={residual.id} title={residual.location}>
                        <span>{index + 1}. {getResidualKindLabel(residual.kind)}</span>
                        <strong>{residual.location}</strong>
                      </p>
                    ))}
                  </div>
                  {minimalResidualScrollbar.visible ? (
                    <div
                      className="minimal-residual-scrollbar"
                      style={{ height: minimalResidualScrollbar.trackHeight }}
                      onPointerDown={handleMinimalResidualScrollbarTrackPointerDown}
                    >
                      <button
                        className="minimal-residual-scrollbar-thumb"
                        type="button"
                        aria-label="滚动残留列表"
                        style={{
                          height: minimalResidualScrollbar.thumbHeight,
                          transform: `translateY(${minimalResidualScrollbar.thumbTop}px)`
                        }}
                        onPointerDown={handleMinimalResidualScrollbarThumbPointerDown}
                        onPointerMove={handleMinimalResidualScrollbarThumbPointerMove}
                        onPointerUp={handleMinimalResidualScrollbarThumbPointerUp}
                        onPointerCancel={handleMinimalResidualScrollbarThumbPointerUp}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {hasResiduals ? (
            <div className="minimal-uninstall-confirm-actions">
              <button type="button" onClick={cancelDeepUninstallConfirmation}>
                取消
              </button>
              <button type="button" onClick={() => void handleCleanupUninstallResiduals()}>
                清除
              </button>
            </div>
          ) : (
            <button className="minimal-tool-run" type="button" onClick={cancelDeepUninstallConfirmation}>
              完成
            </button>
          )}
        </section>
      );
    }

    if (minimalActiveTool === "uninstall" && uninstallWorkflowActive && !uninstallSession) {
      const cleanupCompleted = uninstallCleanupProgress?.message === "清理成功。";

      return (
        <section
          className="minimal-action-panel minimal-tool-panel minimal-uninstall-status-panel"
          aria-label="极小模式深度卸载结果"
        >
          <header className="minimal-tool-head">
            <div className="minimal-tool-title">
              <Trash2 size={15} />
              <strong>深度卸载</strong>
            </div>
            <button
              className="minimal-tool-close"
              type="button"
              onClick={cancelDeepUninstallConfirmation}
              title="关闭"
            >
              <X size={14} />
            </button>
          </header>

          <div className="minimal-uninstall-status-body">
            <div className="minimal-uninstall-status-card">
              <div className="minimal-uninstall-confirm-icon">
                <Trash2 size={18} />
              </div>
              <div className="minimal-uninstall-confirm-copy">
                <strong>{cleanupCompleted ? "清理成功" : "处理结果"}</strong>
                {cleanupCompleted ? null : <span>{uninstallMessage}</span>}
              </div>
            </div>
          </div>

          <button className="minimal-tool-run" type="button" onClick={cancelDeepUninstallConfirmation}>
            完成
          </button>
        </section>
      );
    }

    if (minimalActiveTool === "uninstall" && showUninstallConfirm) {
      return (
        <section
          className="minimal-action-panel minimal-tool-panel minimal-uninstall-confirm-panel"
          aria-label="极小模式确认卸载"
        >
          <header className="minimal-tool-head">
            <button
              className="minimal-tool-back"
              type="button"
              onClick={cancelDeepUninstallConfirmation}
              title="返回"
            >
              <ArrowLeft size={15} />
            </button>
            <div className="minimal-tool-title">
              <Trash2 size={15} />
              <strong>确认卸载</strong>
            </div>
            <button
              className="minimal-tool-close"
              type="button"
              onClick={cancelDeepUninstallConfirmation}
              title="关闭"
            >
              <X size={14} />
            </button>
          </header>

          <div className="minimal-uninstall-confirm-body">
            <div className="minimal-uninstall-confirm-icon">
              <Trash2 size={18} />
            </div>
            <div className="minimal-uninstall-confirm-copy">
              <strong title={uninstallTargetName}>卸载“{uninstallTargetName}”？</strong>
              <span>将先运行官方卸载工具，完成后扫描残留文件和注册表。</span>
            </div>
          </div>

          <div className="minimal-uninstall-confirm-actions">
            <button type="button" onClick={cancelDeepUninstallConfirmation}>
              取消
            </button>
            <button type="button" onClick={() => void handlePrepareDeepUninstall(true)}>
              卸载
            </button>
          </div>
        </section>
      );
    }

    return (
      <section className="minimal-action-panel minimal-tool-panel" aria-label="极小模式功能设置">
        <header className="minimal-tool-head">
          <button
            className="minimal-tool-back"
            type="button"
            onClick={() => setMinimalActiveTool(null)}
            title="返回"
          >
            <ArrowLeft size={15} />
          </button>
          <div className="minimal-tool-title">
            <Icon size={15} />
            <strong>{selectedTool?.label}</strong>
          </div>
          {minimalActiveTool === "archive" ? (
            <div className="minimal-archive-mode-switch" aria-label="解压缩操作">
              {ARCHIVE_MODE_OPTIONS.map((option) => (
                <button
                  className={archiveMode === option.value ? "is-active" : ""}
                  key={option.value}
                  type="button"
                  onClick={() => setArchiveMode(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ) : null}
        </header>

        <div className="minimal-tool-body">
          {minimalActiveTool === "archive" ? (
            <>
              {archiveMode === "compress" ? (
                <>
                  <label className="minimal-tool-field minimal-archive-format-field">
                    <span>格式</span>
                    {renderMinimalOptionGroup(
                      ARCHIVE_FORMAT_OPTIONS,
                      archiveFormat,
                      setArchiveFormat,
                      "is-four is-archive-format"
                    )}
                  </label>
                  <label className={`minimal-password-field ${archiveSupportsPassword ? "" : "is-disabled"}`.trim()}>
                    <span>
                      <KeyRound size={12} />
                      加密
                    </span>
                    <input
                      type="password"
                      value={archiveSupportsPassword ? archivePassword : ""}
                      onChange={(event) => setArchivePassword(event.target.value)}
                      placeholder={archiveSupportsPassword ? "可选密码" : "当前格式不支持加密"}
                      disabled={!archiveSupportsPassword}
                    />
                  </label>
                </>
              ) : minimalArchiveFiles.length > 0 ? (
                <div className="minimal-archive-files" aria-label="已导入压缩包">
                  <div className="minimal-archive-files-head">
                    <span>已导入</span>
                    <strong>{minimalArchiveFiles.length} 个压缩包</strong>
                  </div>
                  <div className="minimal-archive-file-list">
                    {minimalArchiveFiles.map((archiveFile) => (
                      <div className="minimal-archive-file-item" key={`${archiveFile.id}-${archiveFile.path}`}>
                        <Archive size={12} />
                        <span title={archiveFile.path}>{archiveFile.name}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="minimal-archive-empty" role="status">请导入压缩包</div>
              )}
            </>
          ) : null}

          {minimalActiveTool === "imageCompress" ? (
            <div className="minimal-image-panel">
              <label className="minimal-image-card">
                <span>目标大小</span>
                <div className="minimal-image-size-control">
                  <div className="minimal-image-number">
                    <input
                      type="number"
                      min={1}
                      value={imageTargetSize}
                      onChange={(event) => setImageTargetSize(Math.max(1, Number(event.target.value) || 1))}
                    />
                    <div className="minimal-image-number-actions" aria-label="调整目标大小">
                      <button type="button" onClick={() => setImageTargetSize((current) => current + 1)} title="增加">
                        <Plus size={10} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setImageTargetSize((current) => Math.max(1, current - 1))}
                        title="减少"
                      >
                        <Minus size={10} />
                      </button>
                    </div>
                  </div>
                  {renderMinimalOptionGroup(SIZE_UNIT_OPTIONS, imageTargetUnit, setImageTargetUnit, "is-image-unit")}
                </div>
              </label>
              <label className="minimal-image-card">
                <span>输出</span>
                {renderMinimalOptionGroup(IMAGE_OUTPUT_OPTIONS, imageOutputFormat, setImageOutputFormat, "is-image-output")}
              </label>
            </div>
          ) : null}

          {minimalActiveTool === "convert" ? (
            detectedConversionKindOptions.length > 0 ? (
              <div className="minimal-image-panel minimal-convert-panel">
                <label className="minimal-image-card">
                  <span>类型</span>
                  {renderMinimalOptionGroup(detectedConversionKindOptions, conversionKind, setConversionKind, "is-convert-kind")}
                </label>
                <label className="minimal-image-card">
                  <span>输出</span>
                  {conversionKind === "image"
                    ? renderMinimalOptionGroup(IMAGE_CONVERSION_OPTIONS, imageConversionFormat, setImageConversionFormat, "is-convert-output")
                    : null}
                  {conversionKind === "audio"
                    ? renderMinimalOptionGroup(AUDIO_CONVERSION_OPTIONS, audioConversionFormat, setAudioConversionFormat, "is-convert-output")
                    : null}
                  {conversionKind === "document"
                    ? renderMinimalOptionGroup(DOCUMENT_CONVERSION_OPTIONS, documentConversionFormat, setDocumentConversionFormat, "is-convert-output")
                    : null}
                </label>
              </div>
            ) : (
              <div className="minimal-archive-empty minimal-convert-empty" role="status">
                <span>未检测到可转换文件</span>
                <small>支持图片/文档/音频转换</small>
              </div>
            )
          ) : null}

          {minimalActiveTool === "uninstall" ? (
            <div className={`minimal-uninstall-card ${uninstallReady ? "" : "is-blocked"}`.trim()}>
              <strong>{uninstallReady ? files[0].name : "需要单个 EXE / LNK"}</strong>
              <span>
                {uninstallReady
                  ? "将先运行官方卸载程序，再扫描残留文件和注册表。"
                  : "请只保留一个软件启动文件或快捷方式。"}
              </span>
            </div>
          ) : null}
        </div>

        {taskProgress && taskProgress.tool === minimalActiveTool && minimalActiveTool !== "imageCompress" ? (
          <div className="minimal-task-progress">{renderTaskProgress()}</div>
        ) : null}

        <button
          className={`minimal-tool-run ${isComplete ? "is-complete" : ""}`}
          type="button"
          onClick={() => void handleMinimalStartTool(minimalActiveTool)}
          disabled={runDisabled}
        >
          {isComplete ? <Check size={16} /> : <Play size={15} />}
          <span>
            {isComplete
              ? "已完成"
              : isRunning
                ? "处理中..."
                : minimalActiveTool === "uninstall"
                  ? "确认卸载"
                  : "开始处理"}
          </span>
        </button>
      </section>
    );
  };

  const renderSettingsPanel = () => {
    if (!openTool) {
      return null;
    }

    if (openTool === "uninstall") {
      return null;
    }

    const selectedTool = TOOL_DEFINITIONS.find((tool) => tool.kind === openTool);
    const archiveSupportsPassword = archiveFormatSupportsPassword(archiveFormat);

    return (
      <section
        className={`settings-popover ${openTool === "imageCompress" ? "is-image-compress" : ""}`.trim()}
        aria-label="功能设置面板"
      >
        <header className="settings-head">
          <div className="settings-title">
            <SlidersHorizontal size={18} />
            <span>{selectedTool?.label}</span>
          </div>
          <button className="settings-close" type="button" onClick={closeToolPanel} title="关闭设置">
            <X size={17} />
          </button>
        </header>

        {openTool === "archive" ? (
          <div className="settings-grid">
            <label className="setting-field">
              <span>操作类型</span>
              {renderGlassSelect("archive-mode", archiveMode, ARCHIVE_MODE_OPTIONS, setArchiveMode)}
            </label>
            {archiveMode === "compress" ? (
              <label className="setting-field">
                <span>压缩格式</span>
                {renderGlassSelect("archive-format", archiveFormat, ARCHIVE_FORMAT_OPTIONS, setArchiveFormat)}
              </label>
            ) : null}
            {archiveMode === "compress" ? (
              <label className="setting-field wide-field">
                <span>自定义压缩密码</span>
                <div className={`password-row ${archiveSupportsPassword ? "" : "is-disabled"}`.trim()}>
                  <KeyRound size={16} />
                  <input
                    type="password"
                    value={archiveSupportsPassword ? archivePassword : ""}
                    onChange={(event) => setArchivePassword(event.target.value)}
                    placeholder={archiveSupportsPassword ? "可选，留空则不设置密码" : "当前格式不支持加密"}
                    disabled={!archiveSupportsPassword}
                  />
                </div>
              </label>
            ) : null}
          </div>
        ) : null}

        {openTool === "imageCompress" ? (
          <div className="settings-grid image-compress-grid">
            <label className="setting-field image-size-field">
              <span>压缩后的图片大小</span>
              <div className="target-size-row">
                {renderImageTargetSizeControl()}
                <div className="standard-image-option-group is-unit" aria-label="图片大小单位">
                  {SIZE_UNIT_OPTIONS.map((option) => (
                    <button
                      className={imageTargetUnit === option.value ? "is-active" : ""}
                      key={option.value}
                      type="button"
                      aria-pressed={imageTargetUnit === option.value}
                      onClick={() => setImageTargetUnit(option.value)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>
            </label>
            <label className="setting-field image-output-field">
              <span>输出图片格式</span>
              <div className="standard-image-option-group is-output" aria-label="输出图片格式">
                {IMAGE_OUTPUT_OPTIONS.map((option) => (
                  <button
                    className={imageOutputFormat === option.value ? "is-active" : ""}
                    key={option.value}
                    type="button"
                    aria-pressed={imageOutputFormat === option.value}
                    onClick={() => setImageOutputFormat(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </label>
          </div>
        ) : null}

        {openTool === "convert" ? (
          <div className="settings-grid">
            <label className="setting-field">
              <span>转换类型</span>
              {renderGlassSelect("conversion-kind", conversionKind, CONVERSION_KIND_OPTIONS, setConversionKind)}
            </label>
            {conversionKind === "image" ? (
              <label className="setting-field">
                <span>输出格式</span>
                {renderGlassSelect("image-conversion-format", imageConversionFormat, IMAGE_CONVERSION_OPTIONS, setImageConversionFormat)}
              </label>
            ) : null}
            {conversionKind === "audio" ? (
              <label className="setting-field">
                <span>输出格式</span>
                {renderGlassSelect("audio-conversion-format", audioConversionFormat, AUDIO_CONVERSION_OPTIONS, setAudioConversionFormat)}
              </label>
            ) : null}
            {conversionKind === "document" ? (
              <label className="setting-field">
                <span>输出格式</span>
                {renderGlassSelect("document-conversion-format", documentConversionFormat, DOCUMENT_CONVERSION_OPTIONS, setDocumentConversionFormat)}
              </label>
            ) : null}
          </div>
        ) : null}

        {renderTaskProgress()}

        <footer className="settings-actions">
          <button
            className={`settings-run ${finishFeedbackTool === openTool ? "is-complete" : ""}`}
            type="button"
            onClick={() => void handleStartTool(openTool)}
            disabled={runningTool !== null || finishFeedbackTool === openTool}
          >
            {finishFeedbackTool === openTool ? <Check size={18} /> : <Play size={17} />}
            <span>{finishFeedbackTool === openTool ? "已完成" : runningTool === openTool ? "处理中..." : "开始处理"}</span>
          </button>
        </footer>
      </section>
    );
  };

  const renderUninstallConfirmDialog = () =>
    showUninstallConfirm ? (
      <section
        className="clear-confirm-backdrop uninstall-confirm-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="确认卸载"
      >
        <div className="clear-confirm-card uninstall-confirm-card">
          <header className="uninstall-confirm-titlebar">
            <span>确认卸载</span>
            <button type="button" onClick={cancelDeepUninstallConfirmation} title="关闭">
              <X size={15} />
            </button>
          </header>
          <div className="uninstall-confirm-body">
            <div className="clear-confirm-icon uninstall-confirm-icon">
              <Trash2 size={22} />
            </div>
            <div className="clear-confirm-copy uninstall-confirm-copy">
              <strong>卸载“{uninstallTargetName}”？</strong>
              <span>将先运行官方卸载工具，完成后再扫描残留文件和注册表。</span>
            </div>
          </div>
          <div className="clear-confirm-actions uninstall-confirm-actions">
            <button className="clear-confirm-secondary" type="button" onClick={cancelDeepUninstallConfirmation}>
              取消
            </button>
            <button className="clear-confirm-primary" type="button" onClick={() => void handlePrepareDeepUninstall(true)}>
              卸载
            </button>
          </div>
        </div>
      </section>
    ) : null;

  const renderUninstallWorkflowDialog = () => {
    if (showUninstallConfirm) {
      return null;
    }

    if (uninstallCleanupProgress?.status === "running") {
      const percent = Math.max(0, Math.min(100, Math.round(uninstallCleanupProgress.percent)));
      const currentItem = uninstallCleanupProgress.currentItem;

      return (
        <section
          className="clear-confirm-backdrop uninstall-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="正在清理残留"
        >
          <div className="clear-confirm-card uninstall-confirm-card">
            <header className="uninstall-confirm-titlebar">
              <span>清理残留</span>
            </header>
            <div className="uninstall-confirm-body">
              <div className="clear-confirm-icon uninstall-confirm-icon">
                <Trash2 size={22} />
              </div>
              <div className="clear-confirm-copy uninstall-confirm-copy">
                <strong>正在清理残留</strong>
                <span>
                  已处理 {uninstallCleanupProgress.current}/{uninstallCleanupProgress.total} 项，
                  已清理 {uninstallCleanupProgress.deleted + uninstallCleanupProgress.scheduledForReboot} 项。
                </span>
              </div>
            </div>
            <section className="uninstall-cleanup-progress" aria-label="残留清理进度">
              <div className="uninstall-cleanup-progress-head">
                <span>{uninstallCleanupProgress.message || "正在清理..."}</span>
                <strong>{percent}%</strong>
              </div>
              <div className="uninstall-cleanup-progress-track">
                <span style={{ width: `${Math.max(3, percent)}%` }} />
              </div>
              {currentItem ? (
                <p title={currentItem.location}>
                  <span>{getResidualKindLabel(currentItem.kind)}</span>
                  <strong>{currentItem.location}</strong>
                </p>
              ) : null}
            </section>
          </div>
        </section>
      );
    }

    if (runningTool === "uninstall" && uninstallWorkflowActive) {
      return (
        <section
          className="clear-confirm-backdrop uninstall-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="正在卸载"
        >
          <div className="clear-confirm-card uninstall-confirm-card">
            <header className="uninstall-confirm-titlebar">
              <span>正在卸载</span>
            </header>
            <div className="uninstall-confirm-body">
              <div className="clear-confirm-icon uninstall-confirm-icon">
                <Trash2 size={22} />
              </div>
              <div className="clear-confirm-copy uninstall-confirm-copy">
                <strong>{uninstallMessage}</strong>
                <span>请在弹出的官方卸载器中完成操作，软件随后会继续扫描残留数据。</span>
              </div>
            </div>
          </div>
        </section>
      );
    }

    if (!uninstallSession) {
      if (!uninstallWorkflowActive) {
        return null;
      }

      const cleanupCompleted = uninstallCleanupProgress?.message === "清理成功。";

      return (
        <section
          className="clear-confirm-backdrop uninstall-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="深度卸载结果"
        >
          <div className="clear-confirm-card uninstall-confirm-card">
            <header className="uninstall-confirm-titlebar">
              <span>深度卸载</span>
              <button type="button" onClick={cancelDeepUninstallConfirmation} title="关闭">
                <X size={15} />
              </button>
            </header>
            <div className="uninstall-confirm-body">
              <div className="clear-confirm-icon uninstall-confirm-icon">
                <Trash2 size={22} />
              </div>
              <div className="clear-confirm-copy uninstall-confirm-copy">
                <strong>{cleanupCompleted ? "清理成功" : "处理结果"}</strong>
                {cleanupCompleted ? null : <span>{uninstallMessage}</span>}
              </div>
            </div>
            <div className="clear-confirm-actions uninstall-confirm-actions">
              <button className="clear-confirm-primary" type="button" onClick={cancelDeepUninstallConfirmation}>
                完成
              </button>
            </div>
          </div>
        </section>
      );
    }

    if (uninstallSession.residuals.length === 0) {
      return (
        <section
          className="clear-confirm-backdrop uninstall-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="残留扫描完成"
        >
          <div className="clear-confirm-card uninstall-confirm-card">
            <header className="uninstall-confirm-titlebar">
              <span>扫描完成</span>
              <button type="button" onClick={cancelDeepUninstallConfirmation} title="关闭">
                <X size={15} />
              </button>
            </header>
            <div className="uninstall-confirm-body">
              <div className="clear-confirm-icon uninstall-confirm-icon">
                <Trash2 size={22} />
              </div>
              <div className="clear-confirm-copy uninstall-confirm-copy">
                <strong>未发现需要清理的残留</strong>
                <span>{uninstallMessage}</span>
              </div>
            </div>
            <div className="clear-confirm-actions uninstall-confirm-actions">
              <button className="clear-confirm-primary" type="button" onClick={cancelDeepUninstallConfirmation}>
                完成
              </button>
            </div>
          </div>
        </section>
      );
    }

    return (
      <section
        className="clear-confirm-backdrop uninstall-confirm-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="确认清除残留"
      >
        <div className="clear-confirm-card uninstall-confirm-card">
          <header className="uninstall-confirm-titlebar">
            <span>清除残留</span>
            <button type="button" onClick={cancelDeepUninstallConfirmation} title="关闭">
              <X size={15} />
            </button>
          </header>
          <div className="uninstall-confirm-body">
            <div className="clear-confirm-icon uninstall-confirm-icon">
              <Trash2 size={22} />
            </div>
            <div className="clear-confirm-copy uninstall-confirm-copy">
              <strong>发现 {uninstallSession.residuals.length} 项残留，是否清除？</strong>
              <span>{uninstallMessage}</span>
            </div>
          </div>
          <div className="uninstall-residual-preview" aria-label="残留预览">
            {uninstallSession.residuals.map((residual, index) => (
              <p key={residual.id}>
                <span>{index + 1}. {getResidualKindLabel(residual.kind)}</span>
                <strong title={residual.location}>{residual.location}</strong>
              </p>
            ))}
          </div>
          <div className="clear-confirm-actions uninstall-confirm-actions">
            <button className="clear-confirm-secondary" type="button" onClick={cancelDeepUninstallConfirmation}>
              取消
            </button>
            <button className="clear-confirm-primary" type="button" onClick={() => void handleCleanupUninstallResiduals()}>
              清除
            </button>
          </div>
        </div>
      </section>
    );
  };

  const renderMinimalActionPanel = () => (
    <section className="minimal-action-panel" aria-label="极小模式功能">
      <div className="minimal-panel-meta">
        <strong>{files.length > 0 ? `${files.length} 个文件` : "未导入文件"}</strong>
        <button
          className="minimal-clear-import-button"
          type="button"
          onClick={handleMinimalClearImportedFiles}
          disabled={runningTool !== null || files.length === 0}
        >
          清空导入
        </button>
      </div>
      <div className="minimal-action-grid">
        {TOOL_DEFINITIONS.map((tool) => {
          const Icon = toolIcons[tool.kind];

          return (
            <button
              className="minimal-action-button"
              key={tool.kind}
              type="button"
              title={tool.description}
              onClick={() => void handleMinimalToolAction(tool.kind)}
              disabled={runningTool !== null}
            >
              <Icon size={16} />
              <span>{tool.label}</span>
            </button>
          );
        })}
      </div>
      <button
        className="minimal-settings-button"
        type="button"
        onClick={() => setSettingsOpen(true)}
      >
        <Settings size={16} />
        <span>设置</span>
      </button>
      {taskProgress && taskProgress.tool !== "imageCompress" ? (
        <div className="minimal-task-progress">{renderTaskProgress()}</div>
      ) : null}
    </section>
  );

  const renderMinimalPanelStack = () => {
    if (!minimalActiveTool && !minimalPanelOpen) {
      return null;
    }

    return (
      <div className={`minimal-panel-stack ${toasts.length > 0 ? "has-mini-toast" : ""}`.trim()}>
        {minimalActiveTool ? renderMinimalToolPanel() : renderMinimalActionPanel()}
        <ToastViewport
          toasts={toasts}
          onDismiss={dismissToast}
          placement="mini-bottom"
          anchor="mini-panel"
        />
      </div>
    );
  };

  const renderMinimalMode = () => {
    const useMiniToastPlacement = Boolean((minimalActiveTool || minimalPanelOpen) && !minimalContextMenuOpen);

    return (
      <>
      <main
        className={`minimal-shell ${appThemeClass} ${isDragging ? "is-dragging" : ""} ${
          minimalFileDragActive ? "is-file-dragging" : ""
        } ${minimalPanelOpen ? "has-panel" : ""} ${minimalContextMenuOpen ? "has-context-menu" : ""}`}
      >
        <input
          ref={browserInputRef}
          className="hidden-input"
          type="file"
          multiple
          onChange={(event) => handleBrowserInput(event.target.files)}
        />
        <section
          className="minimal-drop-target"
          aria-label="极小模式导入"
          onDrop={handleDrop}
        >
          {/* Movement lock: keep window positioning in main-process movement functions.
              Upload may attach click/drop handlers, but must not attach renderer-driven window dragging. */}
          <div
            ref={minimalBoxRef}
            className={`minimal-box-button ${isDragging ? "is-open" : ""}`}
            title="导入文件"
            aria-label="导入文件"
            role="button"
            tabIndex={0}
            onContextMenu={openMinimalContextMenu}
            onPointerDown={handleMinimalIconPointerDown}
            onPointerMove={handleMinimalIconPointerMove}
            onPointerUp={finishMinimalIconPress}
            onPointerCancel={cancelMinimalIconPress}
            onClick={handleMinimalIconClick}
            onDragEnter={(event) => {
              event.preventDefault();
              setMinimalMousePassthrough(false);
              setMinimalFileDragActive(true);
              setIsDragging(true);
            }}
            onDragOver={(event) => {
              event.preventDefault();
              if (event.dataTransfer) {
                event.dataTransfer.dropEffect = "copy";
              }
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onKeyDown={handleMinimalIconKeyDown}
          >
            <PandoraBoxArt open={isDragging || minimalPanelOpen} compact />
          </div>

          {minimalContextMenuOpen ? (
            <section
              className="minimal-context-menu"
              role="menu"
              aria-label="极小模式快捷菜单"
              onContextMenu={(event) => event.preventDefault()}
            >
              <button
                className="minimal-context-item"
                type="button"
                role="menuitem"
                onClick={() => void handleShowStandardInterface()}
              >
                <Square size={15} />
                <span>显示标准界面</span>
              </button>
              <button
                className="minimal-context-item is-danger"
                type="button"
                role="menuitem"
                onClick={handleQuitFromMinimalMenu}
              >
                <X size={15} />
                <span>退出</span>
              </button>
            </section>
          ) : minimalActiveTool ? (
            renderMinimalPanelStack()
          ) : minimalPanelOpen ? (
            renderMinimalPanelStack()
          ) : null}
        </section>
      </main>
      {renderAppSettingsPanel()}
      {useMiniToastPlacement ? null : <ToastViewport toasts={toasts} onDismiss={dismissToast} />}
      {extractPasswordPromptOpen ? (
        <section className="clear-confirm-backdrop" role="dialog" aria-modal="true" aria-label="输入解压密码">
          <form
            className={`clear-confirm-card archive-password-card is-${extractPasswordVerificationStatus}`}
            onSubmit={submitExtractPassword}
          >
            <div className="clear-confirm-icon">
              <KeyRound size={24} />
            </div>
            <div className="clear-confirm-copy">
              <strong>需要解压密码</strong>
              <span>
                {extractPasswordError ||
                  `检测到 ${extractPasswordFiles.length} 个加密压缩包，请输入密码后继续。`}
              </span>
            </div>
            <div className="archive-password-list">
              {extractPasswordFiles.map((archiveFile, index) => (
                <label className="archive-password-field archive-password-item" key={`${archiveFile.id}-${archiveFile.path}`}>
                  <span title={archiveFile.path}>{archiveFile.name}</span>
                  <div className="password-row">
                    <KeyRound size={16} />
                    <input
                      autoFocus={index === 0}
                      type="password"
                      value={extractPasswords[archiveFile.id] ?? ""}
                      onChange={(event) => {
                        setExtractPasswords((current) => ({
                          ...current,
                          [archiveFile.id]: event.target.value
                        }));
                        setExtractPasswordError("");
                      }}
                      placeholder="输入该压缩包密码"
                    />
                  </div>
                </label>
              ))}
            </div>
            <div className="clear-confirm-actions">
              <button className="clear-confirm-secondary" type="button" onClick={closeExtractPasswordPrompt}>
                取消
              </button>
              <button
                className={`clear-confirm-primary ${
                  extractPasswordVerificationStatus === "success" ? "is-success" : ""
                }`}
                type="submit"
                disabled={
                  extractPasswordBusy ||
                  extractPasswordFiles.length === 0 ||
                  extractPasswordFiles.some((file) => !(extractPasswords[file.id] ?? "").trim())
                }
              >
                {extractPasswordVerificationStatus === "success"
                  ? "验证成功"
                  : extractPasswordBusy
                    ? "验证中..."
                    : "继续解压"}
              </button>
            </div>
          </form>
        </section>
      ) : null}
    </>
    );
  };

  if (minimalMode) {
    return renderMinimalMode();
  }

  if (files.length === 0 && !hasEnteredWorkspace) {
    return (
      <main className={`app-shell is-empty ${appThemeClass}`}>
        <div className="app-content-frame is-empty">
          <WindowChrome />
          {renderCornerSettingsButton("empty-settings-trigger")}
          <section
            className={`empty-import-stage ${isDragging ? "is-dragging" : ""}`}
            onDragEnter={(event) => {
              event.preventDefault();
              setIsDragging(true);
            }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <input
              ref={browserInputRef}
              className="hidden-input"
              type="file"
              multiple
              onChange={(event) => handleBrowserInput(event.target.files)}
            />
            <EmptyState isDragging={isDragging} onSelectFiles={handleSelectFiles} />
          </section>
        </div>
        {renderAppSettingsPanel()}
        <ToastViewport toasts={toasts} onDismiss={dismissToast} />
        {renderUninstallConfirmDialog()}
        {renderUninstallWorkflowDialog()}
      </main>
    );
  }

  return (
    <>
      <main className={`app-shell has-files ${appThemeClass}`}>
      <div className="app-content-frame has-files" ref={scrollShellRef}>
      <WindowChrome />
      {renderCornerSettingsButton("workspace-settings-trigger")}
      {customScrollbar.visible ? (
        <div
          className="custom-scrollbar"
          style={{ height: customScrollbar.trackHeight }}
          onPointerDown={handleCustomScrollbarTrackPointerDown}
        >
          <button
            className="custom-scrollbar-thumb"
            type="button"
            aria-label="滚动内容"
            style={{
              height: customScrollbar.thumbHeight,
              transform: `translate3d(0, ${customScrollbar.thumbTop}px, 0)`
            }}
            onPointerDown={handleCustomScrollbarThumbPointerDown}
            onPointerMove={handleCustomScrollbarThumbPointerMove}
            onPointerUp={handleCustomScrollbarThumbPointerUp}
            onPointerCancel={handleCustomScrollbarThumbPointerUp}
          />
        </div>
      ) : null}

      <section
        className={`import-zone ${isDragging ? "is-dragging" : ""}`}
        onDragEnter={(event) => {
          event.preventDefault();
          setIsDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
      >
        <input
          ref={browserInputRef}
          className="hidden-input"
          type="file"
          multiple
          onChange={(event) => handleBrowserInput(event.target.files)}
        />

        <header className="top-line">
          {renderExportPanel("export-panel top-export-panel")}
          <div className="top-actions">
            <DangerButton
              className="clear-import-button"
              onClick={requestClearImportedFiles}
              disabled={files.length === 0}
              title="清空导入"
            >
              <Trash2 size={18} />
              <span>清空导入</span>
            </DangerButton>
          </div>
        </header>

        <div className={`drop-center ${files.length === 0 ? "is-empty-workspace" : ""}`.trim()}>
          <button className="drop-icon" type="button" onClick={handleSelectFiles} title="选择文件" aria-label="选择文件">
            <UploadCloud size={42} strokeWidth={1.8} />
          </button>
          {files.length > 0 ? (
            <>
              <div className="drop-status-copy">
                <div className="drop-title">已导入 {files.length} 个文件</div>
                <div className="drop-meta">总大小 {formatSize(totalSize)} / 可继续拖拽添加文件</div>
              </div>
              <div className="drop-status-pill">
                <Check size={14} />
                <span>Ready</span>
              </div>
            </>
          ) : null}
        </div>

        {renderQuickPanel()}

        {files.length > 0 ? (
          <div className={`file-list ${shouldUseFileTable ? "is-table" : ""}`} aria-label="文件清单区域">
            {shouldUseFileTable ? (
              <div className="file-table-shell">
                <div className="file-table-body" ref={fileTableBodyRef}>
                  {visibleFileTable.topSpacer > 0 ? (
                    <div
                      className="file-table-spacer"
                      style={{ height: visibleFileTable.topSpacer }}
                      aria-hidden="true"
                    />
                  ) : null}
                  {visibleFileTable.items.map((file) => (
                    <div className="file-table-row" key={file.id}>
                      <div className="file-table-name">
                        <FileBox size={15} />
                        <span title={file.path}>{file.name}</span>
                      </div>
                      <span className="file-table-type">{getFileTypeLabel(file)}</span>
                      <span className="file-table-size">{formatSize(file.size)}</span>
                      <button
                        className="ghost-icon-button file-table-remove"
                        type="button"
                        onClick={() => clearFile(file)}
                        title="删除"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                  {visibleFileTable.bottomSpacer > 0 ? (
                    <div
                      className="file-table-spacer"
                      style={{ height: visibleFileTable.bottomSpacer }}
                      aria-hidden="true"
                    />
                  ) : null}
                </div>
                {fileTableScrollbar.visible ? (
                  <div
                    className="file-table-scrollbar"
                    style={{ height: fileTableScrollbar.trackHeight }}
                    onPointerDown={handleFileTableScrollbarTrackPointerDown}
                  >
                    <button
                      className="file-table-scrollbar-thumb"
                      type="button"
                      aria-label="滚动文件列表"
                      style={{
                        height: fileTableScrollbar.thumbHeight,
                        transform: `translateY(${fileTableScrollbar.thumbTop}px)`
                      }}
                      onPointerDown={handleFileTableScrollbarThumbPointerDown}
                      onPointerMove={handleFileTableScrollbarThumbPointerMove}
                      onPointerUp={handleFileTableScrollbarThumbPointerUp}
                      onPointerCancel={handleFileTableScrollbarThumbPointerUp}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              files.slice(0, 8).map((file) => (
                <FileListItem file={file} key={file.id} onRemove={clearFile} />
              ))
            )}
          </div>
        ) : null}
      </section>

      <section className="quick-area settings-area">
        <FeatureTabs activeTool={openTool} onSelect={(tool) => void handleOpenToolMenu(tool)} />
        {renderSettingsPanel()}
      </section>

      </div>

      {extractPasswordPromptOpen ? (
        <section className="clear-confirm-backdrop" role="dialog" aria-modal="true" aria-label="输入解压密码">
          <form
            className={`clear-confirm-card archive-password-card is-${extractPasswordVerificationStatus}`}
            onSubmit={submitExtractPassword}
          >
            <div className="clear-confirm-icon">
              <KeyRound size={24} />
            </div>
            <div className="clear-confirm-copy">
              <strong>需要解压密码</strong>
              <span>
                {extractPasswordError ||
                  `检测到 ${extractPasswordFiles.length} 个加密压缩包，请输入密码后继续。`}
              </span>
            </div>
            <div className="archive-password-list">
              {extractPasswordFiles.map((archiveFile, index) => (
                <label className="archive-password-field archive-password-item" key={`${archiveFile.id}-${archiveFile.path}`}>
                  <span title={archiveFile.path}>{archiveFile.name}</span>
                  <div className="password-row">
                    <KeyRound size={16} />
                    <input
                      autoFocus={index === 0}
                      type="password"
                      value={extractPasswords[archiveFile.id] ?? ""}
                      onChange={(event) => {
                        setExtractPasswords((current) => ({
                          ...current,
                          [archiveFile.id]: event.target.value
                        }));
                        if (
                          extractPasswordError === "请为列表中的压缩包输入密码。" ||
                          extractPasswordError === "仍有压缩包密码不正确，请重新输入。"
                        ) {
                          setExtractPasswordError("");
                        }
                      }}
                      placeholder="输入该压缩包密码"
                    />
                  </div>
                </label>
              ))}
            </div>
            <div className="clear-confirm-actions">
              <button className="clear-confirm-secondary" type="button" onClick={closeExtractPasswordPrompt}>
                取消
              </button>
              <button
                className={`clear-confirm-primary ${
                  extractPasswordVerificationStatus === "success" ? "is-success" : ""
                }`}
                type="submit"
                disabled={
                  extractPasswordBusy ||
                  extractPasswordFiles.length === 0 ||
                  extractPasswordFiles.some((file) => !(extractPasswords[file.id] ?? "").trim())
                }
              >
                {extractPasswordVerificationStatus === "success"
                  ? "验证成功"
                  : extractPasswordBusy
                    ? "验证中..."
                    : "继续解压"}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {showClearConfirm ? (
        <section className="clear-confirm-backdrop" role="dialog" aria-modal="true" aria-label="确认清空导入">
          <div className="clear-confirm-card">
            <div className="clear-confirm-icon">
              <Trash2 size={24} />
            </div>
            <div className="clear-confirm-copy">
              <strong>清空导入文件？</strong>
              <span>将移除当前导入列表中的所有文件，功能设置和导出位置会保留。</span>
            </div>
            <div className="clear-confirm-actions">
              <button className="clear-confirm-secondary" type="button" onClick={cancelClearImportedFiles}>
                取消
              </button>
              <button className="clear-confirm-primary" type="button" onClick={() => confirmClearImportedFiles()}>
                确认清空
              </button>
            </div>
          </div>
        </section>
      ) : null}
      {renderAppSettingsPanel()}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
      {renderUninstallConfirmDialog()}
      {renderUninstallWorkflowDialog()}
      </main>
    </>
    );
}
