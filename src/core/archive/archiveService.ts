import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { path7za } from "7zip-bin";
import { createExtractorFromFile } from "node-unrar-js";
import type {
  ActionResult,
  ArchiveFormat,
  ArchivePasswordRequiredFile,
  ArchivePasswordValidationResult,
  ArchiveSettings,
  FileEntry,
  TaskProgressHandler
} from "../../shared/types";

const ARCHIVE_EXTENSIONS = new Set(["zip", "rar", "7z", "tar", "tar.gz", "gz", "tgz"]);
const COMPRESSIBLE_FORMATS = new Set<ArchiveFormat>(["zip", "7z", "tar", "tar.gz"]);
const SEVEN_ZIP_TIMEOUT_MS = 1000 * 60 * 2;
const SEVEN_ZIP_INSPECT_TIMEOUT_MS = 1000 * 20;
const ARCHIVE_PASSWORD_REQUIRED_CODE = "ARCHIVE_PASSWORD_REQUIRED";
const TASK_CANCELLED_CODE = "TASK_CANCELLED";
const SEVEN_ZIP_OUTPUT_LIMIT = 1024 * 1024 * 4;

interface SevenZipOutput {
  stdout: string;
  stderr: string;
}

interface SevenZipRunOptions {
  timeout?: number;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
}

interface ExtractArchiveResult {
  outputDirectories: string[];
  passwordRequiredFiles: ArchivePasswordRequiredFile[];
}

interface ArchiveProgressScope {
  startPercent: number;
  endPercent: number;
  current?: number;
  total?: number;
  label: string;
  detail: string;
}

function getSevenZipExecutable(): string {
  // Electron asar 中的可执行文件无法直接运行，打包后会从 app.asar.unpacked 目录执行 7za。
  return path7za.replace("app.asar", "app.asar.unpacked");
}

class ArchiveOperationCancelledError extends Error {
  constructor() {
    super("任务已取消。");
    this.name = "ArchiveOperationCancelledError";
  }
}

function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ArchiveOperationCancelledError();
  }
}

function isCancellationError(error: unknown): boolean {
  return (
    error instanceof ArchiveOperationCancelledError ||
    (error instanceof Error && (error.name === "AbortError" || error.message === "任务已取消。"))
  );
}

function normalizeSevenZipOptions(options?: number | SevenZipRunOptions): SevenZipRunOptions & { timeout: number } {
  if (typeof options === "number") {
    return {
      timeout: options,
      signal: undefined,
      onOutput: undefined
    };
  }

  return {
    timeout: options?.timeout ?? SEVEN_ZIP_TIMEOUT_MS,
    signal: options?.signal,
    onOutput: options?.onOutput
  };
}

function appendLimitedOutput(current: string, chunk: string): string {
  const next = `${current}${chunk}`;

  return next.length > SEVEN_ZIP_OUTPUT_LIMIT ? next.slice(-SEVEN_ZIP_OUTPUT_LIMIT) : next;
}

function runSevenZipWithOutput(
  args: string[],
  options?: number | SevenZipRunOptions
): Promise<SevenZipOutput> {
  return new Promise((resolve, reject) => {
    const { timeout, signal, onOutput } = normalizeSevenZipOptions(options);

    if (signal?.aborted) {
      reject(new ArchiveOperationCancelledError());
      return;
    }

    const childProcess = spawn(getSevenZipExecutable(), args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortHandler);
    };

    const finishReject = (error: Error) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      reject(error);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      childProcess.kill();
    }, timeout);

    const abortHandler = () => {
      childProcess.kill();
      finishReject(new ArchiveOperationCancelledError());
    };

    signal?.addEventListener("abort", abortHandler, { once: true });

    // 部分加密压缩包会等待 stdin 输入密码；关闭 stdin 可避免界面长时间假死。
    childProcess.stdin?.end();

    childProcess.stdout.on("data", (data: Buffer) => {
      const text = data.toString("utf8");
      stdout = appendLimitedOutput(stdout, text);
      onOutput?.(text);
    });

    childProcess.stderr.on("data", (data: Buffer) => {
      const text = data.toString("utf8");
      stderr = appendLimitedOutput(stderr, text);
      onOutput?.(text);
    });

    childProcess.on("error", (error) => {
      finishReject(error instanceof Error ? error : new Error(String(error)));
    });

    childProcess.on("close", (code) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();

      if (signal?.aborted) {
        reject(new ArchiveOperationCancelledError());
        return;
      }

      if (timedOut) {
        reject(new Error("解压超时，若压缩包已加密，请输入解压密码后重试。"));
        return;
      }

      if (code !== 0) {
        const detail = stderr.trim() || stdout.trim() || `7-Zip 退出码：${code ?? "未知"}`;

        reject(new Error(detail));
        return;
      }

      resolve({ stdout, stderr });
    });
  });
}

async function runSevenZip(args: string[], options?: SevenZipRunOptions): Promise<void> {
  await runSevenZipWithOutput(args, options);
}

function emitProgress(
  onProgress: TaskProgressHandler | undefined,
  progress: Omit<Parameters<TaskProgressHandler>[0], "tool">
): void {
  onProgress?.({
    tool: "archive",
    ...progress
  });
}

function clampPercent(percent: number): number {
  return Math.max(0, Math.min(100, Math.round(percent)));
}

function createSevenZipProgressReporter(
  onProgress: TaskProgressHandler | undefined,
  scope: ArchiveProgressScope
): (chunk: string) => void {
  let buffer = "";
  let lastPercent = -1;
  let lastEmitAt = 0;

  return (chunk: string) => {
    if (!onProgress) {
      return;
    }

    buffer = `${buffer}${chunk}`.slice(-320);
    const matches = [...buffer.matchAll(/(\d{1,3})\s*%/g)];
    const rawPercent = Number(matches.at(-1)?.[1]);

    if (!Number.isFinite(rawPercent)) {
      return;
    }

    const innerPercent = Math.max(0, Math.min(100, rawPercent));
    const nextPercent = clampPercent(
      scope.startPercent + ((scope.endPercent - scope.startPercent) * innerPercent) / 100
    );
    const now = Date.now();

    if (nextPercent <= lastPercent && now - lastEmitAt < 300) {
      return;
    }

    lastPercent = nextPercent;
    lastEmitAt = now;
    emitProgress(onProgress, {
      status: "running",
      percent: nextPercent,
      current: scope.current,
      total: scope.total,
      label: scope.label,
      detail: scope.detail
    });
  };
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

function trimArchiveExtension(fileName: string): string {
  const lowerName = fileName.toLowerCase();

  if (lowerName.endsWith(".tar.gz")) {
    return fileName.slice(0, -7);
  }

  if (lowerName.endsWith(".tgz")) {
    return fileName.slice(0, -4);
  }

  return fileName.replace(/\.[^/.]+$/, "");
}

function createSafeFolderName(name: string): string {
  return trimArchiveExtension(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || `archive_${randomUUID()}`;
}

function createArchiveName(files: FileEntry[], format: ArchiveFormat): string {
  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "_");
  const baseName = files.length === 1 ? path.parse(files[0].name).name : `魔盒聚口_${timestamp}`;
  const safeBaseName = baseName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || `archive_${timestamp}`;

  return `${safeBaseName}.${format}`;
}

async function createPathListFile(files: FileEntry[]): Promise<{ listPath: string; tempDir: string }> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "magicbox-archive-list-"));
  const listPath = path.join(tempDir, "files.txt");
  const listContent = files.map((file) => file.path).join("\n");

  // 7-Zip 通过列表文件读取批量路径，避免大量文件时命令行过长。
  await writeFile(listPath, listContent, "utf8");

  return { listPath, tempDir };
}

function createPasswordArgs(format: ArchiveFormat, password?: string): string[] {
  const trimmedPassword = password?.trim();

  if (!trimmedPassword) {
    return [];
  }

  if (format !== "zip" && format !== "7z") {
    throw new Error("TAR 和 TAR.GZ 不支持压缩密码，请选择 ZIP 或 7Z。");
  }

  const passwordArgs = [`-p${trimmedPassword}`];

  if (format === "7z") {
    passwordArgs.push("-mhe=on");
  }

  return passwordArgs;
}

function createExtractPasswordArgs(password?: string): string[] {
  const trimmedPassword = password?.trim();

  return trimmedPassword ? [`-p${trimmedPassword}`] : [];
}

function getArchivePassword(file: FileEntry, settings?: ArchiveSettings): string {
  return (
    settings?.passwords?.[file.id] ??
    settings?.passwords?.[file.path] ??
    settings?.password ??
    ""
  );
}

function createPasswordRequiredFile(file: FileEntry): ArchivePasswordRequiredFile {
  return {
    id: file.id,
    name: file.name,
    path: file.path,
    extension: getArchiveExtension(file)
  };
}

function isArchivePasswordIssue(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const lowerMessage = message.toLowerCase();

  return (
    lowerMessage.includes("password") ||
    lowerMessage.includes("encrypted") ||
    lowerMessage.includes("data error") ||
    lowerMessage.includes("headers error") ||
    lowerMessage.includes("crc failed") ||
    lowerMessage.includes("wrong password") ||
    lowerMessage.includes("break signaled") ||
    lowerMessage.includes("timed out") ||
    lowerMessage.includes("timeout") ||
    message.includes("解压超时") ||
    message.includes("密码")
  );
}

function normalizeArchiveError(error: unknown): string {
  const message = error instanceof Error ? error.message : "执行失败。";

  if (isArchivePasswordIssue(error)) {
    return "压缩包已加密或密码错误，请输入正确密码后重试。";
  }

  return message;
}

async function archiveRequiresPassword(file: FileEntry): Promise<boolean> {
  try {
    const { stdout, stderr } = await runSevenZipWithOutput(
      ["l", "-slt", file.path, "-y"],
      SEVEN_ZIP_INSPECT_TIMEOUT_MS
    );
    const detail = `${stdout}\n${stderr}`;

    return /Encrypted\s*=\s*\+/i.test(detail) || /Headers\s+Encrypted\s*=\s*\+/i.test(detail);
  } catch (error) {
    if (isArchivePasswordIssue(error)) {
      return true;
    }

    return false;
  }
}

async function createTarGzArchive(
  files: FileEntry[],
  outputPath: string,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<void> {
  throwIfCancelled(signal);
  const { listPath, tempDir } = await createPathListFile(files);
  const tempTarPath = path.join(tempDir, "payload.tar");

  try {
    throwIfCancelled(signal);
    emitProgress(onProgress, {
      status: "running",
      percent: 32,
      label: "正在生成 TAR 数据包",
      detail: "TAR.GZ 会先生成 TAR，再压缩为 GZ。"
    });
    await runSevenZip(["a", "-ttar", tempTarPath, `@${listPath}`, "-scsUTF-8", "-y", "-bsp1"], {
      signal,
      onOutput: createSevenZipProgressReporter(onProgress, {
        startPercent: 12,
        endPercent: 58,
        current: 1,
        total: 2,
        label: "正在生成 TAR 数据包",
        detail: "TAR.GZ 会先生成 TAR，再压缩为 GZ。"
      })
    });
    throwIfCancelled(signal);
    emitProgress(onProgress, {
      status: "running",
      percent: 72,
      label: "正在压缩为 TAR.GZ",
      detail: path.basename(outputPath)
    });
    await runSevenZip(["a", "-tgzip", outputPath, tempTarPath, "-y", "-bsp1"], {
      signal,
      onOutput: createSevenZipProgressReporter(onProgress, {
        startPercent: 58,
        endPercent: 96,
        current: 2,
        total: 2,
        label: "正在压缩为 TAR.GZ",
        detail: path.basename(outputPath)
      })
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function createArchive(
  files: FileEntry[],
  exportDirectory: string,
  format: ArchiveFormat,
  password: string | undefined,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<string> {
  throwIfCancelled(signal);

  if (!COMPRESSIBLE_FORMATS.has(format)) {
    throw new Error("暂不支持创建该格式的压缩包。");
  }

  await mkdir(exportDirectory, { recursive: true });

  const outputPath = path.join(exportDirectory, createArchiveName(files, format));
  const passwordArgs = createPasswordArgs(format, password);

  emitProgress(onProgress, {
    status: "running",
    percent: 8,
    current: 0,
    total: 1,
    label: "正在准备压缩",
    detail: `${files.length} 个文件`
  });

  if (format === "tar.gz") {
    await createTarGzArchive(files, outputPath, onProgress, signal);
    return outputPath;
  }

  const { listPath, tempDir } = await createPathListFile(files);
  const type = format === "7z" ? "7z" : format;

  try {
    emitProgress(onProgress, {
      status: "running",
      percent: 35,
      current: 0,
      total: 1,
      label: "正在压缩文件",
      detail: path.basename(outputPath)
    });
    await runSevenZip(["a", `-t${type}`, outputPath, `@${listPath}`, "-scsUTF-8", ...passwordArgs, "-y", "-bsp1"], {
      signal,
      onOutput: createSevenZipProgressReporter(onProgress, {
        startPercent: 10,
        endPercent: 96,
        current: 1,
        total: 1,
        label: "正在压缩文件",
        detail: path.basename(outputPath)
      })
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  return outputPath;
}

function createSafeArchivePath(filename: string): string {
  const normalized = path
    .normalize(filename)
    .replace(/^([a-zA-Z]:)?[\\/]+/, "")
    .split(/[\\/]+/)
    .filter((part) => part && part !== "." && part !== "..")
    .join(path.sep);

  return normalized || `extracted_${randomUUID()}`;
}

async function getUnrarWasmBinary(): Promise<ArrayBuffer> {
  const wasmPath = require.resolve("node-unrar-js/dist/js/unrar.wasm").replace("app.asar", "app.asar.unpacked");
  const wasmBuffer = await readFile(wasmPath);

  return wasmBuffer.buffer.slice(wasmBuffer.byteOffset, wasmBuffer.byteOffset + wasmBuffer.byteLength);
}

async function extractRarArchive(
  archive: FileEntry,
  outputDirectory: string,
  password?: string,
  onProgress?: TaskProgressHandler,
  scope?: ArchiveProgressScope,
  signal?: AbortSignal
): Promise<void> {
  throwIfCancelled(signal);
  await mkdir(outputDirectory, { recursive: true });

  const trimmedPassword = password?.trim();
  emitProgress(onProgress, {
    status: "running",
    percent: scope ? clampPercent(scope.startPercent + (scope.endPercent - scope.startPercent) * 0.2) : 32,
    current: scope?.current,
    total: scope?.total,
    label: scope?.label ?? `正在解压 ${archive.name}`,
    detail: scope?.detail ?? archive.name
  });
  const extractor = await createExtractorFromFile({
    filepath: archive.path,
    targetPath: outputDirectory,
    wasmBinary: await getUnrarWasmBinary(),
    password: trimmedPassword || undefined,
    filenameTransform: createSafeArchivePath
  });
  throwIfCancelled(signal);
  const extracted = extractor.extract();

  // node-unrar-js 使用惰性迭代器，必须遍历到底才会真正写入文件并释放资源。
  [...extracted.files];
  throwIfCancelled(signal);
}

async function extractTarGzArchive(
  archive: FileEntry,
  outputDirectory: string,
  password?: string,
  onProgress?: TaskProgressHandler,
  scope?: ArchiveProgressScope,
  signal?: AbortSignal
): Promise<void> {
  throwIfCancelled(signal);
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "magicbox-targz-"));
  const passwordArgs = createExtractPasswordArgs(password);
  const startPercent = scope?.startPercent ?? 8;
  const midPercent = startPercent + ((scope?.endPercent ?? 92) - startPercent) * 0.45;
  const endPercent = scope?.endPercent ?? 92;

  try {
    await runSevenZip(["x", archive.path, `-o${tempDir}`, ...passwordArgs, "-y", "-bsp1"], {
      signal,
      onOutput: createSevenZipProgressReporter(onProgress, {
        startPercent,
        endPercent: midPercent,
        current: scope?.current,
        total: scope?.total,
        label: `正在展开 ${archive.name}`,
        detail: "正在从 GZ 中取出 TAR"
      })
    });
    throwIfCancelled(signal);
    const tempFiles = await readdir(tempDir);
    const tarFileName = tempFiles.find((fileName) => fileName.toLowerCase().endsWith(".tar"));

    if (!tarFileName) {
      throw new Error("TAR.GZ 解压后未找到 TAR 文件。");
    }

    const tarPath = path.join(tempDir, tarFileName);

    await mkdir(outputDirectory, { recursive: true });
    await runSevenZip(["x", tarPath, `-o${outputDirectory}`, "-y", "-bsp1"], {
      signal,
      onOutput: createSevenZipProgressReporter(onProgress, {
        startPercent: midPercent,
        endPercent,
        current: scope?.current,
        total: scope?.total,
        label: scope?.label ?? `正在解压 ${archive.name}`,
        detail: scope?.detail ?? archive.name
      })
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function extractSingleArchive(
  file: FileEntry,
  outputDirectory: string,
  password?: string,
  onProgress?: TaskProgressHandler,
  scope?: ArchiveProgressScope,
  signal?: AbortSignal
): Promise<void> {
  throwIfCancelled(signal);
  const archiveExtension = getArchiveExtension(file);
  const passwordArgs = createExtractPasswordArgs(password);

  if (archiveExtension === "rar") {
    await extractRarArchive(file, outputDirectory, password, onProgress, scope, signal);
    return;
  }

  if (archiveExtension === "tar.gz" || archiveExtension === "tgz") {
    await extractTarGzArchive(file, outputDirectory, password, onProgress, scope, signal);
    return;
  }

  await mkdir(outputDirectory, { recursive: true });
  await runSevenZip(["x", file.path, `-o${outputDirectory}`, ...passwordArgs, "-y", "-bsp1"], {
    signal,
    onOutput: createSevenZipProgressReporter(onProgress, {
      startPercent: scope?.startPercent ?? 8,
      endPercent: scope?.endPercent ?? 96,
      current: scope?.current,
      total: scope?.total,
      label: scope?.label ?? `正在解压 ${file.name}`,
      detail: scope?.detail ?? file.name
    })
  });
}

async function extractArchive(
  files: FileEntry[],
  exportDirectory: string,
  settings: ArchiveSettings | undefined,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ExtractArchiveResult> {
  throwIfCancelled(signal);
  await mkdir(exportDirectory, { recursive: true });

  const outputDirectories: string[] = [];
  const passwordRequiredFiles: ArchivePasswordRequiredFile[] = [];

  for (const [index, file] of files.entries()) {
    throwIfCancelled(signal);
    const current = index + 1;
    const total = files.length;
    const startPercent = Math.max(4, Math.round((index / Math.max(1, total)) * 88) + 4);
    const endPercent = Math.min(96, Math.round((current / Math.max(1, total)) * 90) + 6);
    const archiveExtension = getArchiveExtension(file);

    if (!ARCHIVE_EXTENSIONS.has(archiveExtension)) {
      continue;
    }

    const outputDirectory = path.join(exportDirectory, createSafeFolderName(file.name));
    const password = getArchivePassword(file, settings);
    const progressScope: ArchiveProgressScope = {
      startPercent,
      endPercent,
      current,
      total,
      label: `正在解压 ${file.name}`,
      detail: `第 ${current} / ${total} 个压缩包`
    };

    emitProgress(onProgress, {
      status: "running",
      percent: startPercent,
      current,
      total,
      label: `正在检查 ${file.name}`,
      detail: "检测压缩包是否需要密码"
    });

    if (!password.trim() && (await archiveRequiresPassword(file))) {
      passwordRequiredFiles.push(createPasswordRequiredFile(file));
      emitProgress(onProgress, {
        status: "waiting",
        percent: startPercent,
        current,
        total,
        label: "等待输入解压密码",
        detail: file.name
      });
      continue;
    }

    try {
      emitProgress(onProgress, {
        status: "running",
        percent: startPercent,
        current,
        total,
        label: `正在解压 ${file.name}`,
        detail: `第 ${current} / ${total} 个压缩包`
      });
      await extractSingleArchive(file, outputDirectory, password, onProgress, progressScope, signal);
      throwIfCancelled(signal);
      outputDirectories.push(outputDirectory);
      emitProgress(onProgress, {
        status: "running",
        percent: endPercent,
        current,
        total,
        label: `已完成 ${current} / ${total}`,
        detail: file.name
      });
    } catch (error) {
      await rm(outputDirectory, { recursive: true, force: true });

      if (isArchivePasswordIssue(error)) {
        passwordRequiredFiles.push(createPasswordRequiredFile(file));
        emitProgress(onProgress, {
          status: "waiting",
          percent: startPercent,
          current,
          total,
          label: "等待输入解压密码",
          detail: file.name
        });
        continue;
      }

      throw error;
    }
  }

  return { outputDirectories, passwordRequiredFiles };
}

export async function validateArchivePasswords(
  files: ArchivePasswordRequiredFile[],
  passwords: Record<string, string>
): Promise<ArchivePasswordValidationResult> {
  const invalidFiles: ArchivePasswordRequiredFile[] = [];

  for (const file of files) {
    const password = (passwords[file.id] ?? passwords[file.path] ?? "").trim();

    if (!password) {
      invalidFiles.push(file);
      continue;
    }

    try {
      // 先用 7-Zip 测试密码，避免密码弹窗停留到正式解压完成才关闭。
      await runSevenZipWithOutput(
        ["t", file.path, ...createExtractPasswordArgs(password), "-y"],
        SEVEN_ZIP_INSPECT_TIMEOUT_MS
      );
    } catch (error) {
      if (isArchivePasswordIssue(error)) {
        invalidFiles.push(file);
        continue;
      }

      throw error;
    }
  }

  return {
    ok: invalidFiles.length === 0,
    invalidFiles,
    message: invalidFiles.length > 0 ? "仍有压缩包密码不正确，请重新输入。" : "验证成功"
  };
}

export async function runArchiveOperation(
  files: FileEntry[],
  exportDirectory: string,
  settings?: ArchiveSettings,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ActionResult> {
  const mode = settings?.mode ?? "extract";
  const format = settings?.format ?? "zip";
  const password = settings?.password;

  if (files.length === 0) {
    return {
      status: "warning",
      title: "文件解压缩",
      message: "尚未导入文件。",
      nextStep: "请先导入需要打包或解压的文件。",
      affectedFiles: 0
    };
  }

  try {
    throwIfCancelled(signal);

    if (mode === "compress") {
      const outputPath = await createArchive(files, exportDirectory, format, password, onProgress, signal);

      emitProgress(onProgress, {
        status: "completed",
        percent: 100,
        current: 1,
        total: 1,
        label: "压缩完成",
        detail: path.basename(outputPath)
      });

      return {
        status: "ready",
        title: "文件压缩",
        message: `已将 ${files.length} 个项目压缩为 ${path.basename(outputPath)}。`,
        nextStep: `输出位置：${outputPath}`,
        affectedFiles: files.length
      };
    }

    const archiveFiles = files.filter((file) => ARCHIVE_EXTENSIONS.has(getArchiveExtension(file)));

    if (archiveFiles.length === 0) {
      return {
        status: "warning",
        title: "文件解压",
        message: "未识别到支持的压缩包。",
        nextStep: "请导入 ZIP、RAR、7Z、TAR 或 TAR.GZ 压缩包。",
        affectedFiles: 0
      };
    }

    const { outputDirectories, passwordRequiredFiles } = await extractArchive(
      archiveFiles,
      exportDirectory,
      settings,
      onProgress,
      signal
    );

    if (passwordRequiredFiles.length > 0) {
      emitProgress(onProgress, {
        status: "waiting",
        percent: Math.max(8, Math.round((outputDirectories.length / archiveFiles.length) * 100)),
        current: outputDirectories.length,
        total: archiveFiles.length,
        label: "等待输入解压密码",
        detail: `${passwordRequiredFiles.length} 个压缩包需要密码`
      });

      return {
        status: "error",
        title: "文件解压",
        message: `检测到 ${passwordRequiredFiles.length} 个加密压缩包，需要输入密码后继续解压。`,
        nextStep: "请为列表中的压缩包输入对应密码。",
        affectedFiles: outputDirectories.length,
        code: ARCHIVE_PASSWORD_REQUIRED_CODE,
        passwordRequiredFiles
      };
    }

    emitProgress(onProgress, {
      status: "completed",
      percent: 100,
      current: outputDirectories.length,
      total: archiveFiles.length,
      label: "解压完成",
      detail: exportDirectory
    });

    return {
      status: outputDirectories.length > 0 ? "ready" : "warning",
      title: "文件解压",
      message:
        outputDirectories.length > 0
          ? `已解压 ${outputDirectories.length} 个压缩包。`
          : "未识别到支持的压缩包。",
      nextStep:
        outputDirectories.length > 0
          ? `输出到：${exportDirectory}`
          : "请导入 ZIP、RAR、7Z、TAR 或 TAR.GZ 压缩包。",
      affectedFiles: outputDirectories.length
    };
  } catch (error) {
    if (isCancellationError(error)) {
      emitProgress(onProgress, {
        status: "cancelled",
        percent: 100,
        label: "已取消解压",
        detail: "用户取消了当前解压任务。"
      });

      return {
        status: "warning",
        title: "文件解压",
        message: "已取消当前解压任务。",
        nextStep: "可以重新点击开始处理。",
        affectedFiles: 0,
        code: TASK_CANCELLED_CODE
      };
    }

    const passwordIssue = isArchivePasswordIssue(error);
    const message = normalizeArchiveError(error);

    emitProgress(onProgress, {
      status: "error",
      percent: 100,
      label: "处理失败",
      detail: message
    });

    return {
      status: "error",
      title: "文件解压缩",
      message,
      nextStep: "请检查文件是否被占用、路径是否可写，或压缩包是否损坏/加密。",
      affectedFiles: 0,
      code: passwordIssue ? ARCHIVE_PASSWORD_REQUIRED_CODE : undefined
    };
  }
}
