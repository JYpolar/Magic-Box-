import { parentPort, workerData } from "node:worker_threads";
import { readFile, writeFile } from "node:fs/promises";
import decodeHeic from "heic-decode";
import sharp, { type Sharp } from "sharp";
import type { FileEntry, ImageCompressionSettings, ImageOutputFormat } from "../../shared/types";

const MIN_QUALITY = 8;
const MAX_QUALITY = 95;
const QUALITY_ATTEMPTS = 7;

interface WorkerInput {
  file: FileEntry;
  outputPath: string;
  settings: ImageCompressionSettings;
}

interface PreparedInput {
  data: string | Buffer;
  options: {
    animated?: boolean;
    failOn?: "error";
    limitInputPixels?: number;
    raw?: {
      width: number;
      height: number;
      channels: 4;
    };
  };
  autoOrient: boolean;
}

interface WorkerResult {
  outputPath: string;
  outputSize: number;
  reachedTarget: boolean;
}

function getTargetBytes(settings: ImageCompressionSettings): number {
  const multiplier = settings.targetUnit === "MB" ? 1024 * 1024 : 1024;
  return Math.max(1, Math.round(settings.targetSize * multiplier));
}

async function prepareInput(file: FileEntry, format: ImageOutputFormat): Promise<PreparedInput> {
  if (file.extension === "heic" || file.extension === "heif") {
    const inputBuffer = await readFile(file.path);
    const decoded = await decodeHeic({ buffer: inputBuffer });

    // HEIC 只解码一次并复用像素缓冲区，避免质量搜索期间反复占用大量内存。
    return {
      data: Buffer.from(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
      options: {
        raw: {
          width: decoded.width,
          height: decoded.height,
          channels: 4
        }
      },
      autoOrient: false
    };
  }

  const preserveAnimation = format === "gif" && (file.extension === "gif" || file.extension === "webp");

  return {
    data: file.path,
    options: {
      animated: preserveAnimation,
      failOn: "error",
      limitInputPixels: 268402689
    },
    autoOrient: true
  };
}

function createPipeline(input: PreparedInput): Sharp {
  const pipeline = sharp(input.data, input.options);
  return input.autoOrient ? pipeline.autoOrient() : pipeline;
}

function applyOutputOptions(pipeline: Sharp, format: ImageOutputFormat, quality: number): Sharp {
  if (format === "jpg") {
    return pipeline
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality, progressive: true, mozjpeg: true });
  }

  const colours = Math.max(2, Math.min(256, Math.round(2 + (quality / 100) * 254)));

  return pipeline.gif({
    colours,
    effort: 10,
    dither: quality >= 50 ? 1 : 0.6,
    interFrameMaxError: Math.round(((100 - quality) / 100) * 24),
    keepDuplicateFrames: true
  });
}

async function findTargetBuffer(
  input: PreparedInput,
  format: ImageOutputFormat,
  targetBytes: number
): Promise<{ buffer: Buffer; reachedTarget: boolean }> {
  let low = MIN_QUALITY;
  let high = MAX_QUALITY;
  let bestUnderTarget: Buffer | null = null;
  let smallestBuffer: Buffer | null = null;

  for (let attempt = 0; attempt < QUALITY_ATTEMPTS && low <= high; attempt += 1) {
    const quality = Math.floor((low + high) / 2);
    const buffer = await applyOutputOptions(createPipeline(input), format, quality).toBuffer();

    if (!smallestBuffer || buffer.length < smallestBuffer.length) {
      smallestBuffer = buffer;
    }

    if (buffer.length <= targetBytes) {
      bestUnderTarget = buffer;
      low = quality + 1;
    } else {
      high = quality - 1;
    }
  }

  if (bestUnderTarget) {
    return { buffer: bestUnderTarget, reachedTarget: true };
  }

  if (!smallestBuffer) {
    smallestBuffer = await applyOutputOptions(createPipeline(input), format, MIN_QUALITY).toBuffer();
  }

  return { buffer: smallestBuffer, reachedTarget: smallestBuffer.length <= targetBytes };
}

async function runWorker(input: WorkerInput): Promise<WorkerResult> {
  const preparedInput = await prepareInput(input.file, input.settings.outputFormat);
  const targetBytes = getTargetBytes(input.settings);
  const { buffer, reachedTarget } = await findTargetBuffer(
    preparedInput,
    input.settings.outputFormat,
    targetBytes
  );

  await writeFile(input.outputPath, buffer);

  return {
    outputPath: input.outputPath,
    outputSize: buffer.length,
    reachedTarget
  };
}

void runWorker(workerData as WorkerInput)
  .then((result) => {
    parentPort?.postMessage({ ok: true, result });
  })
  .catch((error) => {
    parentPort?.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : "图片压缩工作线程执行失败。"
    });
  });
