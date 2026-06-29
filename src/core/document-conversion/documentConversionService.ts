import { execFile } from "node:child_process";
import { access, copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type {
  ActionResult,
  DocumentConversionFormat,
  DocumentConversionSettings,
  FileEntry
} from "../../shared/types";

const DOCUMENT_EXTENSIONS = new Set([
  "doc",
  "docx",
  "pdf",
  "ppt",
  "pptx",
  "html",
  "htm",
  "xls",
  "xlsx"
]);

let documentConversionQueue: Promise<void> = Promise.resolve();

interface DocumentBatchResult {
  completed: number;
  failed: Array<{ name: string; reason: string }>;
}

function createSafeBaseName(fileName: string): string {
  return path.parse(fileName).name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "document";
}

async function createUniqueOutputPath(
  exportDirectory: string,
  fileName: string,
  format: DocumentConversionFormat
): Promise<string> {
  const extension = format === "word" ? "docx" : "pdf";
  const baseName = `${createSafeBaseName(fileName)}_转换`;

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

function encodePowerShellValue(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

function runOfficeConversion(
  inputPath: string,
  outputPath: string,
  inputExtension: string,
  outputFormat: DocumentConversionFormat
): Promise<void> {
  const encodedInput = encodePowerShellValue(inputPath);
  const encodedOutput = encodePowerShellValue(outputPath);
  const encodedExtension = encodePowerShellValue(inputExtension);
  const encodedFormat = encodePowerShellValue(outputFormat);
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$inputPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedInput}'))
$outputPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedOutput}'))
$inputExtension = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedExtension}'))
$outputFormat = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedFormat}'))
$temporaryPdf = $null

function Release-ComObject([object]$value) {
  if ($null -ne $value) {
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($value)
  }
}

function Convert-WithWord([string]$source, [string]$destination, [string]$format) {
  $word = $null
  $document = $null
  try {
    try {
      $word = New-Object -ComObject Word.Application
    } catch {
      throw '未检测到 Microsoft Word，无法完成此文档转换。'
    }
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $document = $word.Documents.Open($source, $false, $true, $false)
    if ($format -eq 'pdf') {
      $document.ExportAsFixedFormat($destination, 17)
    } else {
      $document.SaveAs2($destination, 16)
    }
  } finally {
    if ($null -ne $document) {
      $document.Close(0)
      Release-ComObject $document
    }
    if ($null -ne $word) {
      $word.Quit()
      Release-ComObject $word
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  }
}

function Export-PowerPointPdf([string]$source, [string]$destination) {
  $powerPoint = $null
  $presentation = $null
  try {
    try {
      $powerPoint = New-Object -ComObject PowerPoint.Application
    } catch {
      throw '未检测到 Microsoft PowerPoint，无法转换 PPT 文件。'
    }
    $presentation = $powerPoint.Presentations.Open($source, $true, $true, $false)
    $presentation.SaveAs($destination, 32)
  } finally {
    if ($null -ne $presentation) {
      $presentation.Close()
      Release-ComObject $presentation
    }
    if ($null -ne $powerPoint) {
      $powerPoint.Quit()
      Release-ComObject $powerPoint
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  }
}

function Export-ExcelPdf([string]$source, [string]$destination) {
  $excel = $null
  $workbook = $null
  try {
    try {
      $excel = New-Object -ComObject Excel.Application
    } catch {
      throw '未检测到 Microsoft Excel，无法转换 Excel 文件。'
    }
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $workbook = $excel.Workbooks.Open($source, 0, $true)
    $workbook.ExportAsFixedFormat(0, $destination)
  } finally {
    if ($null -ne $workbook) {
      $workbook.Close($false)
      Release-ComObject $workbook
    }
    if ($null -ne $excel) {
      $excel.Quit()
      Release-ComObject $excel
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  }
}

try {
  if ($inputExtension -eq 'pdf' -and $outputFormat -eq 'pdf') {
    Copy-Item -LiteralPath $inputPath -Destination $outputPath -Force
    exit 0
  }

  if ($inputExtension -in @('doc', 'docx', 'html', 'htm', 'pdf')) {
    Convert-WithWord $inputPath $outputPath $outputFormat
    exit 0
  }

  if ($inputExtension -in @('ppt', 'pptx')) {
    if ($outputFormat -eq 'pdf') {
      Export-PowerPointPdf $inputPath $outputPath
    } else {
      $temporaryPdf = Join-Path $env:TEMP ('magic-box-ppt-' + [Guid]::NewGuid().ToString() + '.pdf')
      Export-PowerPointPdf $inputPath $temporaryPdf
      Convert-WithWord $temporaryPdf $outputPath 'word'
    }
    exit 0
  }

  if ($inputExtension -in @('xls', 'xlsx')) {
    if ($outputFormat -eq 'pdf') {
      Export-ExcelPdf $inputPath $outputPath
    } else {
      $temporaryPdf = Join-Path $env:TEMP ('magic-box-excel-' + [Guid]::NewGuid().ToString() + '.pdf')
      Export-ExcelPdf $inputPath $temporaryPdf
      Convert-WithWord $temporaryPdf $outputPath 'word'
    }
    exit 0
  }

  throw "不支持的文档输入格式：$inputExtension"
} finally {
  if ($temporaryPdf -and (Test-Path -LiteralPath $temporaryPdf)) {
    Remove-Item -LiteralPath $temporaryPdf -Force -ErrorAction SilentlyContinue
  }
}
`;
  const encodedCommand = Buffer.from(script, "utf16le").toString("base64");

  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCommand],
      { windowsHide: true, maxBuffer: 1024 * 1024 * 10, timeout: 10 * 60 * 1000 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error(stderr.trim() || stdout.trim() || error.message));
          return;
        }

        resolve();
      }
    );
  });
}

export function isConvertibleDocument(file: FileEntry): boolean {
  return file.type === "file" && DOCUMENT_EXTENSIONS.has(file.extension);
}

async function convertDocumentFiles(
  files: FileEntry[],
  exportDirectory: string,
  format: DocumentConversionFormat
): Promise<DocumentBatchResult> {
  await mkdir(exportDirectory, { recursive: true });
  const failed: Array<{ name: string; reason: string }> = [];
  let completed = 0;

  // Office COM 不适合并发调用；串行转换可避免弹窗、文件锁和后台进程相互干扰。
  for (const file of files) {
    try {
      const outputPath = await createUniqueOutputPath(exportDirectory, file.name, format);

      if (file.extension === "pdf" && format === "pdf") {
        await copyFile(file.path, outputPath);
      } else {
        await runOfficeConversion(file.path, outputPath, file.extension, format);
      }

      completed += 1;
    } catch (error) {
      failed.push({
        name: file.name,
        reason: error instanceof Error ? error.message : "未知错误"
      });
    }
  }

  return { completed, failed };
}

async function executeDocumentConversion(
  files: FileEntry[],
  exportDirectory: string,
  settings?: DocumentConversionSettings
): Promise<ActionResult> {
  if (files.length === 0) {
    return {
      status: "warning",
      title: "文档转换",
      message: "尚未导入文件。",
      nextStep: "请输入 Word、PDF、PPT、HTML 或 Excel 文件。",
      affectedFiles: 0
    };
  }

  if (!settings) {
    return {
      status: "warning",
      title: "文档转换",
      message: "尚未选择输出格式。",
      nextStep: "请选择输出为 PDF 或 WORD。",
      affectedFiles: 0
    };
  }

  const supportedFiles = files.filter(isConvertibleDocument);

  if (supportedFiles.length === 0) {
    return {
      status: "warning",
      title: "文档转换",
      message: "未识别到支持的文档文件。",
      nextStep: "输入支持 DOC、DOCX、PDF、PPT、PPTX、HTML、XLS、XLSX。",
      affectedFiles: 0
    };
  }

  const result = await convertDocumentFiles(supportedFiles, exportDirectory, settings.outputFormat);
  const outputLabel = settings.outputFormat === "word" ? "WORD（DOCX）" : "PDF";

  if (result.completed === 0) {
    const firstFailure = result.failed[0];

    return {
      status: "error",
      title: "文档转换",
      message: `共 ${supportedFiles.length} 个文件转换失败。`,
      nextStep: firstFailure
        ? `${firstFailure.name}：${firstFailure.reason}`
        : "请检查文件内容及 Microsoft Office 安装状态。",
      affectedFiles: 0
    };
  }

  return {
    status: result.failed.length > 0 ? "warning" : "ready",
    title: "文档转换",
    message: `已转换 ${result.completed} 个文件为 ${outputLabel}，失败 ${result.failed.length} 个。`,
    nextStep: `输出位置：${exportDirectory}`,
    affectedFiles: result.completed
  };
}

export function runDocumentConversionOperation(
  files: FileEntry[],
  exportDirectory: string,
  settings?: DocumentConversionSettings
): Promise<ActionResult> {
  const operation = documentConversionQueue.then(
    () => executeDocumentConversion(files, exportDirectory, settings),
    () => executeDocumentConversion(files, exportDirectory, settings)
  );

  documentConversionQueue = operation.then(
    () => undefined,
    () => undefined
  );

  return operation;
}
