import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { FileEntry, ImageConversionFormat, TaskProgressHandler } from "../../shared/types";

const IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"]);
const WORKER_TIMEOUT_MS = 5 * 60 * 1000;

export interface ConversionBatchResult {
  completed: number;
  failed: Array<{ name: string; reason: string }>;
}

function emitProgress(
  onProgress: TaskProgressHandler | undefined,
  progress: Omit<Parameters<TaskProgressHandler>[0], "tool">
): void {
  onProgress?.({
    tool: "convert",
    ...progress
  });
}

function createSafeBaseName(fileName: string): string {
  return path.parse(fileName).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "image";
}

async function createUniqueOutputPath(
  exportDirectory: string,
  fileName: string,
  format: ImageConversionFormat
): Promise<string> {
  const baseName = `${createSafeBaseName(fileName)}_转换`;

  for (let index = 0; index < 10000; index += 1) {
    const suffix = index === 0 ? "" : `_${index}`;
    const outputPath = path.join(exportDirectory, `${baseName}${suffix}.${format}`);

    try {
      await access(outputPath);
    } catch {
      return outputPath;
    }
  }

  throw new Error(`无法为 ${fileName} 创建不重复的输出文件名。`);
}

function getWorkerPath(): string {
  return path.join(__dirname, "imageConversionWorker.js").replace("app.asar", "app.asar.unpacked");
}

function runWorker(
  file: FileEntry,
  outputPath: string,
  format: ImageConversionFormat,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("任务已取消。"));
      return;
    }

    const worker = new Worker(getWorkerPath(), {
      workerData: { file, outputPath, format },
      resourceLimits: {
        maxOldGenerationSizeMb: 512,
        maxYoungGenerationSizeMb: 64
      }
    });
    let settled = false;

    function abortWorker() {
      if (settled) {
        return;
      }

      settled = true;
      finish();
      void worker.terminate();
      reject(new Error("任务已取消。"));
    }

    const timeout = setTimeout(() => {
      if (settled) {
        return;
      }

      settled = true;
      void worker.terminate();
      reject(new Error(`${file.name} 处理超时，已停止任务。`));
    }, WORKER_TIMEOUT_MS);

    function finish() {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abortWorker);
      worker.removeAllListeners();
    }

    signal?.addEventListener("abort", abortWorker, { once: true });

    worker.once("message", (message: { ok: boolean; error?: string }) => {
      if (settled) {
        return;
      }

      settled = true;
      finish();
      message.ok ? resolve() : reject(new Error(message.error || `${file.name} 转换失败。`));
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
      reject(new Error(`${file.name} 转换线程异常退出，代码：${code}。`));
    });
  });
}

export async function convertImages(
  files: FileEntry[],
  exportDirectory: string,
  format: ImageConversionFormat,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ConversionBatchResult> {
  await mkdir(exportDirectory, { recursive: true });

  const imageFiles = files.filter((file) => file.type === "file" && IMAGE_EXTENSIONS.has(file.extension));
  const failed: Array<{ name: string; reason: string }> = [];
  let completed = 0;

  // 图片转换保持串行执行，避免多张 HEIC / GIF 同时解码造成卡顿。
  for (const file of imageFiles) {
    if (signal?.aborted) {
      break;
    }

    const current = completed + failed.length;
    emitProgress(onProgress, {
      status: "running",
      percent: Math.min(96, 8 + Math.round((current / imageFiles.length) * 84)),
      current: current + 1,
      total: imageFiles.length,
      label: `正在转换 ${file.name}`,
      detail: `第 ${current + 1} / ${imageFiles.length} 张图片`
    });

    try {
      const outputPath = await createUniqueOutputPath(exportDirectory, file.name, format);
      await runWorker(file, outputPath, format, signal);
      completed += 1;
    } catch (error) {
      failed.push({
        name: file.name,
        reason: error instanceof Error ? error.message : "未知错误"
      });
    }

    const finished = completed + failed.length;
    emitProgress(onProgress, {
      status: "running",
      percent: Math.min(98, 10 + Math.round((finished / imageFiles.length) * 88)),
      current: finished,
      total: imageFiles.length,
      label: `已转换 ${finished} / ${imageFiles.length} 张图片`,
      detail: `成功 ${completed} 张，失败 ${failed.length} 张`
    });
  }

  return { completed, failed };
}

export function isConvertibleImage(file: FileEntry): boolean {
  return file.type === "file" && IMAGE_EXTENSIONS.has(file.extension);
}
