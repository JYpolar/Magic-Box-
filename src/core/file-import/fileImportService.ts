import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import type { FileEntry, FileEntryType } from "../../shared/types";

function getEntryType(isFile: boolean, isDirectory: boolean): FileEntryType {
  if (isFile) {
    return "file";
  }

  if (isDirectory) {
    return "directory";
  }

  return "unknown";
}

export async function createFileEntriesFromPaths(paths: string[]): Promise<FileEntry[]> {
  const uniquePaths = [...new Set(paths.filter(Boolean))];

  return Promise.all(
    uniquePaths.map(async (filePath) => {
      try {
        const fileStat = await stat(filePath);

        // 统一在导入层生成文件元数据，后续功能模块只消费 FileEntry，避免直接依赖界面事件。
        return {
          id: randomUUID(),
          name: path.basename(filePath),
          path: filePath,
          extension: path.extname(filePath).replace(".", "").toLowerCase(),
          size: fileStat.size,
          type: getEntryType(fileStat.isFile(), fileStat.isDirectory()),
          importedAt: new Date().toISOString()
        };
      } catch {
        // 单个路径读取失败时保留占位信息，避免批量导入被某个异常文件整体中断。
        return {
          id: randomUUID(),
          name: path.basename(filePath),
          path: filePath,
          extension: path.extname(filePath).replace(".", "").toLowerCase(),
          size: 0,
          type: "unknown",
          importedAt: new Date().toISOString()
        };
      }
    })
  );
}

export function mergeFileEntries(current: FileEntry[], incoming: FileEntry[]): FileEntry[] {
  const entryMap = new Map<string, FileEntry>();

  // 以真实路径作为去重键，保证重复拖拽或重复选择不会污染任务输入。
  [...current, ...incoming].forEach((entry) => {
    const key = entry.path || entry.name;
    entryMap.set(key, entry);
  });

  return [...entryMap.values()];
}
