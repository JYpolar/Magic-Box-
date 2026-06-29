import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type {
  ActionResult,
  FileEntry,
  ImageCompressionSettings,
  ImageOutputFormat,
  TaskProgressHandler
} from "../../shared/types";

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"]);
const WORKER_TIMEOUT_MS = 5 * 60 * 1000;
let imageCompressionQueue: Promise<void> = Promise.resolve();

interface CompressionResult {
  outputPath: string;
  outputSize: number;
  reachedTarget: boolean;
}

interface WorkerMessage {
  ok: boolean;
  result?: CompressionResult;
  error?: string;
}

function emitProgress(
  onProgress: TaskProgressHandler | undefined,
  progress: Omit<Parameters<TaskProgressHandler>[0], "tool">
): void {
  onProgress?.({
    tool: "imageCompress",
    ...progress
  });
}

function getOutputExtension(format: ImageOutputFormat): string {
  return format === "jpg" ? "jpg" : format;
}

function createSafeBaseName(fileName: string): string {
  return path.parse(fileName).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "image";
}

async function createUniqueOutputPath(
  exportDirectory: string,
  fileName: string,
  format: ImageOutputFormat
): Promise<string> {
  const extension = getOutputExtension(format);
  const baseName = `${createSafeBaseName(fileName)}_压缩`;

  for (let index = 0; index < 10000; index += 1) {
    const suffix = index === 0 ? "" : `_${index}`;
    const outputPath = path.join(exportDirectory, `${baseName}${suffix}.${extension}`);

    try {
      await access(outputPath);
    } catch {
      return outputPath;
    }
  }

  throw new Error(`无法为 ${fileName} 创建不重复的输出文件名。`);
}

function getWorkerPath(): string {
  // 打包后工作线程必须从 app.asar.unpacked 运行，原生图像库才能正常加载。
  return path.join(__dirname, "imageCompressionWorker.js").replace("app.asar", "app.asar.unpacked");
}

function runCompressionWorker(
  file: FileEntry,
  outputPath: string,
  settings: ImageCompressionSettings
): Promise<CompressionResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(getWorkerPath(), {
      workerData: { file, outputPath, settings },
      resourceLimits: {
        maxOldGenerationSizeMb: 512,
        maxYoungGenerationSizeMb: 64
      }
    });
    let settled = false;

    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }

      settled = true;
      void worker.terminate();
      reject(new Error(`${file.name} 处理超时，已停止任务以保护系统资源。`));
    }, WORKER_TIMEOUT_MS);

    const finish = () => {
      clearTimeout(timeout);
      worker.removeAllListeners();
    };

    worker.once("message", (message: WorkerMessage) => {
      if (settled) {
        return;
      }

      settled = true;
      finish();

      if (message.ok && message.result) {
        resolve(message.result);
        return;
      }

      reject(new Error(message.error || `${file.name} 压缩失败。`));
    });

    worker.once("error", (error) => {
      if (settled) {
        return;
      }

      settled = true;
      finish();
      reject(error);
    });

    worker.once("exit", (code) => {
      if (settled) {
        return;
      }

      settled = true;
      finish();
      reject(new Error(`${file.name} 压缩线程异常退出，代码：${code}。`));
    });
  });
}

async function compressImage(
  file: FileEntry,
  exportDirectory: string,
  settings: ImageCompressionSettings
): Promise<CompressionResult> {
  const outputPath = await createUniqueOutputPath(exportDirectory, file.name, settings.outputFormat);
  return runCompressionWorker(file, outputPath, settings);
}

async function executeImageCompressionOperation(
  files: FileEntry[],
  exportDirectory: string,
  settings?: ImageCompressionSettings,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ActionResult> {
  if (files.length === 0) {
    return {
      status: "warning",
      title: "图片压缩",
      message: "尚未导入图片文件。",
      nextStep: "请先导入需要压缩的图片。",
      affectedFiles: 0
    };
  }

  if (!settings) {
    return {
      status: "warning",
      title: "图片压缩",
      message: "尚未设置压缩参数。",
      nextStep: "请设置目标大小和输出格式。",
      affectedFiles: 0
    };
  }

  const imageFiles = files.filter((file) => file.type === "file" && IMAGE_EXTENSIONS.has(file.extension));

  if (imageFiles.length === 0) {
    return {
      status: "warning",
      title: "图片压缩",
      message: "未识别到支持的图片格式。",
      nextStep: "支持导入 JPG、PNG、WEBP、HEIC 和 GIF。",
      affectedFiles: 0
    };
  }

  emitProgress(onProgress, {
    status: "running",
    percent: 2,
    label: "检查图片文件",
    detail: "正在筛选支持压缩的图片"
  });

  if (signal?.aborted) {
    return {
      status: "warning",
      title: "图片压缩",
      message: "任务已取消。",
      nextStep: "可以重新点击开始处理。",
      affectedFiles: 0,
      code: "TASK_CANCELLED"
    };
  }

  await mkdir(exportDirectory, { recursive: true });

  emitProgress(onProgress, {
    status: "running",
    percent: 6,
    label: "准备压缩图片",
    detail: `共 ${imageFiles.length} 张图片，正在建立输出位置`
  });

  const completed: CompressionResult[] = [];
  const failedFiles: Array<{ name: string; reason: string }> = [];

  // 严格串行处理图片，避免多张高分辨率 HEIC 同时展开造成系统内存峰值。
  for (const file of imageFiles) {
    if (signal?.aborted) {
      break;
    }

    const currentIndex = completed.length + failedFiles.length;
    const startPercent = 8 + Math.round((currentIndex / imageFiles.length) * 84);

    emitProgress(onProgress, {
      status: "running",
      percent: Math.min(96, startPercent),
      label: `正在压缩 ${file.name}`,
      detail: `第 ${currentIndex + 1} / ${imageFiles.length} 张图片`
    });

    try {
      completed.push(await compressImage(file, exportDirectory, settings));
    } catch (error) {
      failedFiles.push({
        name: file.name,
        reason: error instanceof Error ? error.message : "未知错误"
      });
    }

    const finishedCount = completed.length + failedFiles.length;
    emitProgress(onProgress, {
      status: "running",
      percent: Math.min(98, 8 + Math.round((finishedCount / imageFiles.length) * 88)),
      label: `已处理 ${finishedCount} / ${imageFiles.length} 张图片`,
      detail: `成功 ${completed.length} 张，失败 ${failedFiles.length} 张`
    });
  }

  const reachedTargetCount = completed.filter((result) => result.reachedTarget).length;
  const outputFormat = settings.outputFormat.toUpperCase();

  if (completed.length === 0) {
    const firstFailure = failedFiles[0];

    return {
      status: "error",
      title: "图片压缩",
      message: `共 ${imageFiles.length} 张图片处理失败。`,
      nextStep: firstFailure
        ? `${firstFailure.name}：${firstFailure.reason}`
        : "请检查图片是否损坏，或 HEIC 文件是否使用了受支持的编码。",
      affectedFiles: 0
    };
  }

  return {
    status: failedFiles.length > 0 ? "warning" : "ready",
    title: "图片压缩",
    message: `已输出 ${completed.length} 张 ${outputFormat} 图片，${reachedTargetCount} 张达到目标大小。`,
    nextStep:
      failedFiles.length > 0
        ? `失败 ${failedFiles.length} 张；成功文件已输出到：${exportDirectory}`
        : `输出位置：${exportDirectory}`,
    affectedFiles: completed.length
  };
}

export function runImageCompressionOperation(
  files: FileEntry[],
  exportDirectory: string,
  settings?: ImageCompressionSettings,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ActionResult> {
  // 所有入口共享同一队列，避免重复点击或多个 IPC 请求同时展开高分辨率图片。
  const operation = imageCompressionQueue.then(
    () => executeImageCompressionOperation(files, exportDirectory, settings, onProgress, signal),
    () => executeImageCompressionOperation(files, exportDirectory, settings, onProgress, signal)
  );

  imageCompressionQueue = operation.then(
    () => undefined,
    () => undefined
  );

  return operation;
}
