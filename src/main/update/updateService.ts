import {
  app,
  BrowserWindow,
  dialog,
  powerMonitor,
  type MessageBoxOptions,
  type MessageBoxReturnValue
} from "electron";
import electronLog from "electron-log/main";
import {
  autoUpdater,
  type AppUpdater,
  type ProgressInfo,
  type UpdateDownloadedEvent,
  type UpdateInfo
} from "electron-updater";
import { loadAppSettings, saveAppSettings } from "../../core/app-settings/appSettingsStore";
import type { AppUpdateState } from "../../shared/types";

const appUpdater: AppUpdater = autoUpdater;

const AUTO_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const INITIAL_AUTO_CHECK_DELAY_MS = 10 * 1000;
const RESUME_CHECK_MIN_INTERVAL_MS = 5 * 60 * 1000;
const REMIND_LATER_DELAY_MS = 6 * 60 * 60 * 1000;
const PROGRESS_LOG_INTERVAL_MS = 5000;
const MAX_RELEASE_NOTES_LENGTH = 1800;

type UpdateActionKind = "auto-check" | "manual-check" | "manual-download" | "install";

interface UpdateServiceOptions {
  hasActiveTasks: () => boolean;
}

function stripHtml(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeReleaseNotes(notes: unknown): string | undefined {
  if (!notes) {
    return undefined;
  }

  const normalized =
    typeof notes === "string"
      ? stripHtml(notes)
      : Array.isArray(notes)
        ? notes
            .map((item) => {
              if (typeof item === "string") {
                return stripHtml(item);
              }

              if (item && typeof item === "object" && "note" in item) {
                const note = (item as { note?: unknown }).note;
                return typeof note === "string" ? stripHtml(note) : "";
              }

              return "";
            })
            .filter(Boolean)
            .join("\n")
        : "";

  if (!normalized) {
    return undefined;
  }

  return normalized.length > MAX_RELEASE_NOTES_LENGTH
    ? `${normalized.slice(0, MAX_RELEASE_NOTES_LENGTH)}...`
    : normalized;
}

function createSafeErrorMessage(action: UpdateActionKind): string {
  if (action === "manual-download") {
    return "更新下载失败，请检查网络连接后重试。";
  }

  if (action === "install") {
    return "暂时无法安装更新，请稍后重试。";
  }

  return "更新检查失败，请稍后重试或确认更新服务是否可访问。";
}

function roundPercent(percent?: number): number | undefined {
  if (!Number.isFinite(percent)) {
    return undefined;
  }

  return Math.max(0, Math.min(100, Math.round((percent ?? 0) * 10) / 10));
}

export class UpdateService {
  private readonly hasActiveTasks: () => boolean;

  private state: AppUpdateState = {
    status: "idle",
    currentVersion: app.getVersion(),
    message: "尚未检查更新。",
    automatic: false
  };

  private mainWindow: BrowserWindow | null = null;
  private initialized = false;
  private disposed = false;
  private checkingPromise: Promise<AppUpdateState> | null = null;
  private downloading = false;
  private downloaded = false;
  private currentCheckAutomatic = true;
  private lastCheckAt = 0;
  private initialCheckTimer: NodeJS.Timeout | null = null;
  private intervalTimer: NodeJS.Timeout | null = null;
  private availablePromptShowing = false;
  private downloadedPromptShowing = false;
  private postponedVersionsThisSession = new Set<string>();
  private lastProgressLogAt = 0;
  private lastProgressLogPercent = -1;
  private lastHandledErrorAt = 0;
  private lastHandledErrorText = "";

  private readonly handleBeforeQuit = () => {
    this.dispose();
  };

  private readonly handlePowerResume = () => {
    if (!this.canUseUpdater()) {
      return;
    }

    if (Date.now() - this.lastCheckAt < RESUME_CHECK_MIN_INTERVAL_MS) {
      return;
    }

    void this.autoCheck();
  };

  private readonly handleCheckingForUpdate = () => {
    this.setState({
      status: "checking",
      currentVersion: app.getVersion(),
      latestVersion: this.state.latestVersion,
      message: "正在检查更新...",
      checkedAt: new Date().toISOString(),
      automatic: this.currentCheckAutomatic
    });
  };

  private readonly handleUpdateAvailable = (info: UpdateInfo) => {
    const latestVersion = info.version || this.state.latestVersion || app.getVersion();
    const releaseNotes = normalizeReleaseNotes(info.releaseNotes);
    const automatic = this.currentCheckAutomatic;

    this.setState({
      status: "available",
      currentVersion: app.getVersion(),
      latestVersion,
      message: `发现新版本 v${latestVersion}。`,
      checkedAt: new Date().toISOString(),
      releaseNotes,
      automatic
    });

    void this.showAvailablePrompt(info, automatic);
  };

  private readonly handleUpdateNotAvailable = (info: UpdateInfo) => {
    const currentVersion = app.getVersion();
    const automatic = this.currentCheckAutomatic;

    this.setState({
      status: "not-available",
      currentVersion,
      latestVersion: info.version || currentVersion,
      message: `当前已是最新版 v${currentVersion}。`,
      checkedAt: new Date().toISOString(),
      automatic
    });

    if (!automatic) {
      void this.showMessageBox({
        type: "info",
        title: "检查更新",
        message: `当前已是最新版 v${currentVersion}。`,
        buttons: ["知道了"]
      });
    }
  };

  private readonly handleDownloadProgress = (progress: ProgressInfo) => {
    const percent = roundPercent(progress.percent) ?? 0;

    this.mainWindow?.setProgressBar(percent / 100);
    this.setState({
      status: "downloading",
      currentVersion: app.getVersion(),
      latestVersion: this.state.latestVersion,
      message: this.state.latestVersion
        ? `正在下载 v${this.state.latestVersion}：${percent.toFixed(1)}%`
        : `正在下载更新：${percent.toFixed(1)}%`,
      checkedAt: this.state.checkedAt,
      releaseNotes: this.state.releaseNotes,
      percent,
      transferred: progress.transferred,
      total: progress.total,
      bytesPerSecond: progress.bytesPerSecond,
      automatic: this.state.automatic
    });

    const now = Date.now();
    if (
      now - this.lastProgressLogAt >= PROGRESS_LOG_INTERVAL_MS ||
      Math.abs(percent - this.lastProgressLogPercent) >= 10
    ) {
      this.lastProgressLogAt = now;
      this.lastProgressLogPercent = percent;
      electronLog.info(`[update] download progress ${percent.toFixed(1)}%`);
    }
  };

  private readonly handleUpdateDownloaded = (event: UpdateDownloadedEvent) => {
    const latestVersion = event.version || this.state.latestVersion;
    const releaseNotes = normalizeReleaseNotes(event.releaseNotes) ?? this.state.releaseNotes;

    this.downloading = false;
    this.downloaded = true;
    this.mainWindow?.setProgressBar(-1);
    this.setState({
      status: "downloaded",
      currentVersion: app.getVersion(),
      latestVersion,
      message: "新版本已下载，等待安装。",
      checkedAt: this.state.checkedAt,
      releaseNotes,
      percent: 100,
      transferred: this.state.total,
      total: this.state.total,
      bytesPerSecond: undefined,
      automatic: this.state.automatic
    });

    void this.showDownloadedPrompt();
  };

  private readonly handleUpdaterError = (error: Error) => {
    this.failWithError(error, this.currentCheckAutomatic ? "auto-check" : "manual-check");
  };

  constructor(options: UpdateServiceOptions) {
    this.hasActiveTasks = options.hasActiveTasks;
  }

  initialize(mainWindow: BrowserWindow): void {
    this.mainWindow = mainWindow;

    if (this.disposed) {
      return;
    }

    if (!this.canUseUpdater()) {
      this.setUnsupportedState(false);
      return;
    }

    if (this.initialized) {
      this.emitState();
      return;
    }

    this.initialized = true;
    electronLog.initialize({ preload: false });
    electronLog.transports.file.level = "info";
    appUpdater.autoDownload = false;
    appUpdater.autoInstallOnAppQuit = true;
    appUpdater.allowPrerelease = false;
    appUpdater.allowDowngrade = false;
    appUpdater.forceDevUpdateConfig = false;
    appUpdater.logger = electronLog;

    appUpdater.on("checking-for-update", this.handleCheckingForUpdate);
    appUpdater.on("update-available", this.handleUpdateAvailable);
    appUpdater.on("update-not-available", this.handleUpdateNotAvailable);
    appUpdater.on("download-progress", this.handleDownloadProgress);
    appUpdater.on("update-downloaded", this.handleUpdateDownloaded);
    appUpdater.on("error", this.handleUpdaterError);
    powerMonitor.on("resume", this.handlePowerResume);
    app.on("before-quit", this.handleBeforeQuit);

    this.initialCheckTimer = setTimeout(() => {
      void this.autoCheck();
    }, INITIAL_AUTO_CHECK_DELAY_MS);
    this.intervalTimer = setInterval(() => {
      void this.autoCheck();
    }, AUTO_CHECK_INTERVAL_MS);

    this.emitState();
  }

  getState(): AppUpdateState {
    return { ...this.state };
  }

  async manualCheck(): Promise<AppUpdateState> {
    return this.checkForUpdates(false);
  }

  async downloadUpdate(userInitiated = true): Promise<AppUpdateState> {
    if (!this.canUseUpdater()) {
      this.setUnsupportedState(false);
      return this.getState();
    }

    if (this.downloading || this.downloaded) {
      return this.getState();
    }

    if (this.state.status !== "available") {
      if (userInitiated) {
        await this.showMessageBox({
          type: "info",
          title: "下载更新",
          message: "当前没有可下载的更新，请先检查更新。",
          buttons: ["知道了"]
        });
      }

      return this.getState();
    }

    this.downloading = true;
    this.setState({
      ...this.state,
      status: "downloading",
      message: this.state.latestVersion
        ? `正在下载 v${this.state.latestVersion}：0.0%`
        : "正在下载更新：0.0%",
      percent: 0,
      transferred: 0,
      total: undefined,
      bytesPerSecond: undefined,
      automatic: !userInitiated
    });

    try {
      await appUpdater.downloadUpdate();
    } catch (error) {
      this.downloading = false;
      this.mainWindow?.setProgressBar(-1);
      this.failWithError(error, userInitiated ? "manual-download" : "auto-check");
    }

    return this.getState();
  }

  async installUpdate(userInitiated = true): Promise<AppUpdateState> {
    if (!this.canUseUpdater()) {
      this.setUnsupportedState(false);
      return this.getState();
    }

    if (!this.downloaded && this.state.status !== "downloaded") {
      if (userInitiated) {
        await this.showMessageBox({
          type: "info",
          title: "安装更新",
          message: "更新尚未下载完成，请下载完成后再安装。",
          buttons: ["知道了"]
        });
      }

      return this.getState();
    }

    if (this.hasActiveTasks()) {
      await this.showMessageBox({
        type: "warning",
        title: "暂时不能安装更新",
        message: "当前仍有任务正在执行，请等待任务完成后再安装更新。",
        buttons: ["稍后安装"]
      });
      return this.getState();
    }

    appUpdater.quitAndInstall(false, true);
    return this.getState();
  }

  dispose(): void {
    if (this.initialCheckTimer) {
      clearTimeout(this.initialCheckTimer);
      this.initialCheckTimer = null;
    }

    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }

    if (this.initialized) {
      appUpdater.removeListener("checking-for-update", this.handleCheckingForUpdate);
      appUpdater.removeListener("update-available", this.handleUpdateAvailable);
      appUpdater.removeListener("update-not-available", this.handleUpdateNotAvailable);
      appUpdater.removeListener("download-progress", this.handleDownloadProgress);
      appUpdater.removeListener("update-downloaded", this.handleUpdateDownloaded);
      appUpdater.removeListener("error", this.handleUpdaterError);
      powerMonitor.removeListener("resume", this.handlePowerResume);
      app.removeListener("before-quit", this.handleBeforeQuit);
    }

    this.initialized = false;
    this.disposed = true;
  }

  private async autoCheck(): Promise<AppUpdateState> {
    return this.checkForUpdates(true);
  }

  private async checkForUpdates(automatic: boolean): Promise<AppUpdateState> {
    if (!this.canUseUpdater()) {
      this.setUnsupportedState(automatic);
      return this.getState();
    }

    if (this.checkingPromise) {
      return this.checkingPromise;
    }

    this.currentCheckAutomatic = automatic;
    this.lastCheckAt = Date.now();
    this.checkingPromise = appUpdater
      .checkForUpdates()
      .then(() => this.getState())
      .catch((error: unknown) => {
        this.failWithError(error, automatic ? "auto-check" : "manual-check");
        return this.getState();
      })
      .finally(() => {
        this.checkingPromise = null;
      });

    return this.checkingPromise;
  }

  private canUseUpdater(): boolean {
    return process.platform === "win32" && app.isPackaged && app.isReady();
  }

  private setUnsupportedState(automatic: boolean): void {
    this.setState({
      status: "unsupported",
      currentVersion: app.getVersion(),
      message: "自动更新仅在 Windows 正式安装包中启用，开发预览不会连接更新服务。",
      checkedAt: new Date().toISOString(),
      automatic
    });
  }

  private setState(nextState: AppUpdateState): void {
    this.state = {
      ...nextState,
      currentVersion: nextState.currentVersion || app.getVersion(),
      automatic: Boolean(nextState.automatic)
    };
    this.emitState();
  }

  private emitState(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return;
    }

    this.mainWindow.webContents.send("app:updateState", this.getState());
  }

  private async showAvailablePrompt(info: UpdateInfo, automatic: boolean): Promise<void> {
    const latestVersion = info.version || this.state.latestVersion || app.getVersion();

    if (!(await this.shouldShowAvailablePrompt(latestVersion, automatic))) {
      return;
    }

    if (this.availablePromptShowing) {
      return;
    }

    this.availablePromptShowing = true;
    try {
      const releaseNotes = normalizeReleaseNotes(info.releaseNotes) || "暂无更新说明。";
      const result = await this.showMessageBox({
        type: "info",
        title: "发现新版本",
        message: `发现新版本 v${latestVersion}`,
        detail: `当前版本：v${app.getVersion()}\n最新版本：v${latestVersion}\n\n更新内容：\n${releaseNotes}`,
        buttons: ["立即更新", "稍后提醒"],
        cancelId: 1,
        defaultId: 0,
        noLink: true
      });

      if (result.response === 0) {
        void this.downloadUpdate(true);
        return;
      }

      await this.postponeVersion(latestVersion);
    } finally {
      this.availablePromptShowing = false;
    }
  }

  private async shouldShowAvailablePrompt(version: string, automatic: boolean): Promise<boolean> {
    if (!automatic) {
      return true;
    }

    if (this.postponedVersionsThisSession.has(version)) {
      return false;
    }

    const settings = await loadAppSettings();
    const reminder = settings.updateReminder;

    if (
      reminder?.version === version &&
      Number.isFinite(Date.parse(reminder.remindAfter)) &&
      Date.parse(reminder.remindAfter) > Date.now()
    ) {
      return false;
    }

    return true;
  }

  private async postponeVersion(version: string): Promise<void> {
    this.postponedVersionsThisSession.add(version);
    await saveAppSettings({
      updateReminder: {
        version,
        remindAfter: new Date(Date.now() + REMIND_LATER_DELAY_MS).toISOString()
      }
    });
  }

  private async showDownloadedPrompt(): Promise<void> {
    if (this.downloadedPromptShowing) {
      return;
    }

    this.downloadedPromptShowing = true;
    try {
      const result = await this.showMessageBox({
        type: "info",
        title: "更新已下载",
        message: "新版本已下载，是否立即重启安装？",
        detail: "安装更新会关闭当前窗口。请先确认没有正在处理的文件或卸载任务。",
        buttons: ["立即重启安装", "稍后安装"],
        cancelId: 1,
        defaultId: 0,
        noLink: true
      });

      if (result.response === 0) {
        await this.installUpdate(true);
      }
    } finally {
      this.downloadedPromptShowing = false;
    }
  }

  private failWithError(error: unknown, action: UpdateActionKind): void {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const now = Date.now();

    if (rawMessage === this.lastHandledErrorText && now - this.lastHandledErrorAt < 1500) {
      return;
    }

    this.lastHandledErrorText = rawMessage;
    this.lastHandledErrorAt = now;
    this.downloading = false;
    this.mainWindow?.setProgressBar(-1);
    electronLog.error("[update] updater error", error);

    const safeMessage = createSafeErrorMessage(action);
    this.setState({
      status: "error",
      currentVersion: app.getVersion(),
      latestVersion: this.state.latestVersion,
      message: safeMessage,
      checkedAt: new Date().toISOString(),
      releaseNotes: this.state.releaseNotes,
      automatic: action === "auto-check"
    });

    if (action !== "auto-check") {
      void this.showMessageBox({
        type: "error",
        title: "更新失败",
        message: safeMessage,
        buttons: ["知道了"]
      });
    }
  }

  private showMessageBox(options: MessageBoxOptions): Promise<MessageBoxReturnValue> {
    const ownerWindow = this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow : undefined;
    return ownerWindow ? dialog.showMessageBox(ownerWindow, options) : dialog.showMessageBox(options);
  }
}
