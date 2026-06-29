import { runArchiveOperation } from "../archive/archiveService";
import { runConversionOperation } from "../conversion/conversionService";
import { runImageCompressionOperation } from "../image-compression/imageCompressionService";
import type { ActionResult, QuickActionPayload, TaskProgressHandler } from "../../shared/types";

// 任务路由只负责把界面选择的功能分发到对应模块，避免核心功能互相耦合。
export async function runQuickAction(
  payload: QuickActionPayload,
  onProgress?: TaskProgressHandler,
  signal?: AbortSignal
): Promise<ActionResult> {
  switch (payload.tool) {
    case "archive":
      return runArchiveOperation(payload.files, payload.exportDirectory, payload.settings?.archive, onProgress, signal);
    case "imageCompress":
      return runImageCompressionOperation(
        payload.files,
        payload.exportDirectory,
        payload.settings?.imageCompress,
        onProgress,
        signal
      );
    case "convert":
      return runConversionOperation(
        payload.files,
        payload.exportDirectory,
        payload.settings?.conversion,
        onProgress,
        signal
      );
    case "uninstall":
      return {
        status: "warning",
        title: "深度卸载",
        message: "深度卸载功能请通过模块入口触发。",
        nextStep: "请先导入一个 EXE / .lnk 文件，再点击深度卸载。",
        affectedFiles: 0
      };
    default:
      return {
        status: "error",
        title: "无效任务",
        message: "当前操作系统暂不支持该任务。",
        nextStep: "请重新选择一个有效功能。",
        affectedFiles: 0
      };
  }
}
