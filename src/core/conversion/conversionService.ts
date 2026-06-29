import type { ActionResult, ConversionSettings, FileEntry, TaskProgressHandler } from "../../shared/types";
import { convertAudioFiles, isConvertibleAudio } from "./audioConversionService";
import { convertImages, isConvertibleImage } from "./imageConversionService";
import { isConvertibleDocument, runDocumentConversionOperation } from "../document-conversion/documentConversionService";

let conversionQueue: Promise<void> = Promise.resolve();

function emitProgress(
  onProgress: TaskProgressHandler | undefined,
  progress: Omit<Parameters<TaskProgressHandler>[0], "tool">
): void {
  onProgress?.({
    tool: "convert",
    ...progress
  });
}

async function executeConversion(
  files: FileEntry[],
  exportDirectory: string,
  settings?: ConversionSettings,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ActionResult> {
  emitProgress(onProgress, {
    status: "running",
    percent: 2,
    label: "检查转换文件",
    detail: "正在筛选支持转换的文件"
  });

  if (files.length === 0) {
    return {
      status: "warning",
      title: "格式转换",
      message: "未导入文件。",
      nextStep: "请先导入图片、音频或文档。",
      affectedFiles: 0
    };
  }

  if (!settings) {
    return {
      status: "warning",
      title: "格式转换",
      message: "未配置转换参数。",
      nextStep: "请选择转换类型和输出格式。",
      affectedFiles: 0
    };
  }

  const isImageConversion = settings.kind === "image";
  const isAudioConversion = settings.kind === "audio";

  const supportedFiles = files.filter((file) =>
    isImageConversion
      ? isConvertibleImage(file)
      : isAudioConversion
        ? isConvertibleAudio(file)
        : isConvertibleDocument(file)
  );

  if (supportedFiles.length === 0) {
    const typeLabel = isImageConversion
      ? "图片格式转换"
      : isAudioConversion
        ? "音频格式转换"
        : "文档转换";
    const nextStep =
      isImageConversion
        ? "图片输入支持 JPG/PNG/WEBP/HEIC/GIF。"
        : isAudioConversion
          ? "音频输入支持 WAV/FLAC/AIFF/MP3/M4A/AAC/OPUS。"
          : "文档输入支持 DOC/DOCX/PDF/PPT/HTML/XLS。";

    return {
      status: "warning",
      title: typeLabel,
      message: "未发现该转换类型可处理的文件。",
      nextStep,
      affectedFiles: 0
    };
  }

  if (signal?.aborted) {
    return {
      status: "warning",
      title: "格式转换",
      message: "任务已取消。",
      nextStep: "可以重新点击开始处理。",
      affectedFiles: 0,
      code: "TASK_CANCELLED"
    };
  }

  emitProgress(onProgress, {
    status: "running",
    percent: 6,
    label: "准备转换",
    detail: `共 ${supportedFiles.length} 个文件，正在建立输出任务`
  });

  if (settings.kind === "document") {
    return await runDocumentConversionOperation(supportedFiles, exportDirectory, {
      outputFormat: settings.documentFormat
    });
  }

  const result = isImageConversion
    ? await convertImages(supportedFiles, exportDirectory, settings.imageFormat, onProgress, signal)
    : await convertAudioFiles(supportedFiles, exportDirectory, settings.audioFormat, onProgress, signal);
  const outputFormat = isImageConversion ? settings.imageFormat.toUpperCase() : settings.audioFormat.toUpperCase();
  const title = isImageConversion ? "图片格式转换" : "音频格式转换";

  if (result.completed === 0) {
    const firstFailure = result.failed[0];

    return {
      status: "error",
      title,
      message: `处理 ${supportedFiles.length} 个文件失败。`,
      nextStep: firstFailure ? `${firstFailure.name}：${firstFailure.reason}` : "请检查文件格式是否受支持或重试。",
      affectedFiles: 0
    };
  }

  return {
    status: result.failed.length > 0 ? "warning" : "ready",
    title,
    message: `已生成 ${result.completed} 个 ${outputFormat} 文件，失败 ${result.failed.length} 个。`,
    nextStep: `导出路径：${exportDirectory}`,
    affectedFiles: result.completed
  };
}

export function runConversionOperation(
  files: FileEntry[],
  exportDirectory: string,
  settings?: ConversionSettings,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ActionResult> {
  const operation = conversionQueue.then(
    () => executeConversion(files, exportDirectory, settings, onProgress, signal),
    () => executeConversion(files, exportDirectory, settings, onProgress, signal)
  );

  conversionQueue = operation.then(
    () => undefined,
    () => undefined
  );

  return operation;
}
