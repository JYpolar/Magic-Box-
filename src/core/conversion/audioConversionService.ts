import { execFile } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import ffmpegPath from "ffmpeg-static";
import type { AudioConversionFormat, FileEntry, TaskProgressHandler } from "../../shared/types";
import type { ConversionBatchResult } from "./imageConversionService";

const AUDIO_EXTENSIONS = new Set(["wav", "flac", "aiff", "aif", "mp3", "m4a", "aac", "opus"]);

function emitProgress(
  onProgress: TaskProgressHandler | undefined,
  progress: Omit<Parameters<TaskProgressHandler>[0], "tool">
): void {
  onProgress?.({
    tool: "convert",
    ...progress
  });
}

function getFfmpegExecutable(): string {
  if (!ffmpegPath) {
    throw new Error("未找到 FFmpeg 音频转换引擎。");
  }

  return ffmpegPath.replace("app.asar", "app.asar.unpacked");
}

function createSafeBaseName(fileName: string): string {
  return path.parse(fileName).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "audio";
}

async function createUniqueOutputPath(
  exportDirectory: string,
  fileName: string,
  format: AudioConversionFormat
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

function createOutputArgs(format: AudioConversionFormat): string[] {
  switch (format) {
    case "mp3":
      return ["-codec:a", "libmp3lame", "-q:a", "2"];
    case "wav":
      return ["-codec:a", "pcm_s16le"];
    case "flac":
      return ["-codec:a", "flac", "-compression_level", "8"];
    case "aiff":
      return ["-codec:a", "pcm_s16be", "-f", "aiff"];
  }
}

function runFfmpeg(
  inputPath: string,
  outputPath: string,
  format: AudioConversionFormat,
  signal?: AbortSignal
): Promise<void> {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-i",
    inputPath,
    "-map_metadata",
    "0",
    "-vn",
    ...createOutputArgs(format),
    outputPath
  ];

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("任务已取消。"));
      return;
    }

    let settled = false;
    const child = execFile(
      getFfmpegExecutable(),
      args,
      { windowsHide: true, maxBuffer: 1024 * 1024 * 10 },
      (error, stdout, stderr) => {
        if (settled) {
          return;
        }

        settled = true;
        finish();

        if (error) {
          reject(new Error(stderr.trim() || stdout.trim() || error.message));
          return;
        }

        resolve();
      }
    );

    function abortFfmpeg() {
      if (settled) {
        return;
      }

      settled = true;
      finish();
      child.kill();
      reject(new Error("任务已取消。"));
    }

    function finish() {
      signal?.removeEventListener("abort", abortFfmpeg);
    }

    signal?.addEventListener("abort", abortFfmpeg, { once: true });
  });
}

export async function convertAudioFiles(
  files: FileEntry[],
  exportDirectory: string,
  format: AudioConversionFormat,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ConversionBatchResult> {
  await mkdir(exportDirectory, { recursive: true });

  const audioFiles = files.filter((file) => file.type === "file" && AUDIO_EXTENSIONS.has(file.extension));
  const ncmFiles = files.filter((file) => file.type === "file" && file.extension === "ncm");
  const failed: Array<{ name: string; reason: string }> = ncmFiles.map((file) => ({
    name: file.name,
    reason: "NCM 是加密专有文件，请先通过合法来源取得 MP3 或 FLAC 文件。"
  }));
  let completed = 0;

  // 音频转换保持串行执行，避免多个 FFmpeg 进程同时占满 CPU。
  for (const file of audioFiles) {
    if (signal?.aborted) {
      break;
    }

    const current = completed + failed.length - ncmFiles.length;
    emitProgress(onProgress, {
      status: "running",
      percent: Math.min(96, 8 + Math.round((current / audioFiles.length) * 84)),
      current: current + 1,
      total: audioFiles.length,
      label: `正在转换 ${file.name}`,
      detail: `第 ${current + 1} / ${audioFiles.length} 个音频`
    });

    try {
      const outputPath = await createUniqueOutputPath(exportDirectory, file.name, format);
      await runFfmpeg(file.path, outputPath, format, signal);
      completed += 1;
    } catch (error) {
      failed.push({
        name: file.name,
        reason: error instanceof Error ? error.message : "未知错误"
      });
    }

    const finished = completed + failed.length - ncmFiles.length;
    emitProgress(onProgress, {
      status: "running",
      percent: Math.min(98, 10 + Math.round((finished / audioFiles.length) * 88)),
      current: finished,
      total: audioFiles.length,
      label: `已转换 ${finished} / ${audioFiles.length} 个音频`,
      detail: `成功 ${completed} 个，失败 ${failed.length - ncmFiles.length} 个`
    });
  }

  return { completed, failed };
}

export function isConvertibleAudio(file: FileEntry): boolean {
  return file.type === "file" && (AUDIO_EXTENSIONS.has(file.extension) || file.extension === "ncm");
}
