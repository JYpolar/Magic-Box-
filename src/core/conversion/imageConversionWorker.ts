import { parentPort, workerData } from "node:worker_threads";
import { readFile } from "node:fs/promises";
import decodeHeic from "heic-decode";
import sharp, { type Sharp } from "sharp";
import type { FileEntry, ImageConversionFormat } from "../../shared/types";

interface WorkerInput {
  file: FileEntry;
  outputPath: string;
  format: ImageConversionFormat;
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

async function prepareInput(file: FileEntry, format: ImageConversionFormat): Promise<PreparedInput> {
  if (file.extension === "heic" || file.extension === "heif") {
    const inputBuffer = await readFile(file.path);
    const decoded = await decodeHeic({ buffer: inputBuffer });

    // HEIC 在独立线程内解码，避免高分辨率图片阻塞 Electron 主进程。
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

async function convertImage(input: WorkerInput): Promise<void> {
  const preparedInput = await prepareInput(input.file, input.format);
  let pipeline = createPipeline(preparedInput);

  if (input.format === "jpg") {
    pipeline = pipeline
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality: 92, progressive: true, mozjpeg: true });
  } else if (input.format === "png") {
    pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true });
  } else {
    pipeline = pipeline.gif({ effort: 10, keepDuplicateFrames: true });
  }

  await pipeline.toFile(input.outputPath);
}

void convertImage(workerData as WorkerInput)
  .then(() => {
    parentPort?.postMessage({ ok: true });
  })
  .catch((error) => {
    parentPort?.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : "图片格式转换失败。"
    });
  });
