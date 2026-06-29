import type { ToolKind } from "./types";

export interface ToolDefinition {
  kind: ToolKind;
  label: string;
  description: string;
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    kind: "archive",
    label: "文件解压缩",
    description: "处理解压、压缩和归档任务"
  },
  {
    kind: "imageCompress",
    label: "图片压缩",
    description: "处理图片体积压缩任务"
  },
  {
    kind: "convert",
    label: "格式转换",
    description: "处理图片、音频、文档格式转换任务"
  },
  {
    kind: "uninstall",
    label: "深度卸载",
    description: "处理程序卸载与残留清理任务"
  }
];
