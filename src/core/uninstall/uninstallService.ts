import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, chmod, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  FileEntry,
  UninstallCleanupProgressHandler,
  InstalledSoftwareEntry,
  UninstallCleanupResult,
  UninstallPrepareOptions,
  UninstallResidualItem,
  UninstallSession
} from "../../shared/types";

interface RegistryProgram {
  keyPath: string;
  displayName?: string;
  publisher?: string;
  installLocation?: string;
  displayIcon?: string;
  uninstallString?: string;
  quietUninstallString?: string;
}

interface LocalUninstaller {
  executablePath: string;
  source: string;
}

interface InspectedProgram {
  executablePath: string;
  fileName: string;
  productName?: string;
  fileDescription?: string;
  companyName?: string;
  registryPrograms: RegistryProgram[];
}

interface InternalSession {
  publicSession: UninstallSession;
  inspected: InspectedProgram;
  registryProgram?: RegistryProgram;
  localUninstaller?: LocalUninstaller;
}

interface ElevatedPreparationResult {
  stopped: number;
  uninstallAttempted: boolean;
  uninstallSucceeded: boolean;
  uninstallExitCode?: number | null;
  uninstallError?: string;
}

interface ParsedUninstallCommand {
  filePath: string;
  args: string[];
}

const sessions = new Map<string, InternalSession>();
const PROTECTED_REGISTRY_KEYS = new Set([
  "HKCU\\Software",
  "HKLM\\Software",
  "HKLM\\Software\\WOW6432Node"
]);
let installedSoftwareCache: InstalledSoftwareEntry[] | null = null;

function stripCliXml(text: string): string {
  if (!text) {
    return "";
  }

  const trimmed = text.trim();

  if (!trimmed.includes("#< CLIXML")) {
    return trimmed;
  }

  const beforeXml = trimmed.split("#< CLIXML")[0].trim();

  return beforeXml;
}

function getReadableErrorMessage(error: unknown, fallback: string): string {
  const rawMessage = error instanceof Error ? error.message : String(error || "");
  const cleaned = stripCliXml(rawMessage)
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();

  if (!cleaned || cleaned === "PowerShell 执行失败。" || cleaned.startsWith("Command failed:")) {
    return fallback;
  }

  return cleaned;
}

function runPowerShell(script: string): Promise<string> {
  const wrappedScript = `
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
${script}
`;
  const encodedCommand = Buffer.from(wrappedScript, "utf16le").toString("base64");

  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
        encodedCommand
      ],
      { windowsHide: true, maxBuffer: 1024 * 1024 * 10 },
      (error, stdout, stderr) => {
        if (error) {
          const message =
            stripCliXml(stderr) ||
            stripCliXml(stdout) ||
            getReadableErrorMessage(error, "PowerShell 执行失败。");
          reject(new Error(message));
          return;
        }

        resolve(stripCliXml(stdout));
      }
    );
  });
}

function encodePowerShellValue(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

export async function scanInstalledSoftware(forceRefresh = false): Promise<InstalledSoftwareEntry[]> {
  if (process.platform !== "win32") {
    return [];
  }

  if (installedSoftwareCache && !forceRefresh) {
    return installedSoftwareCache;
  }

  const script = `
$roots = @(
  'Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'Registry::HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
)
$items = @()
foreach ($root in $roots) {
  if (-not (Test-Path $root)) { continue }
  foreach ($key in Get-ChildItem $root -ErrorAction SilentlyContinue) {
    $value = Get-ItemProperty $key.PSPath -ErrorAction SilentlyContinue
    if (-not $value -or [string]::IsNullOrWhiteSpace($value.DisplayName)) { continue }
    if ($value.SystemComponent -eq 1) { continue }
    if ($value.ParentKeyName) { continue }
    if (($value.ReleaseType -as [string]) -match '(?i)update|hotfix|security') { continue }

    $items += [PSCustomObject]@{
      id = $key.Name -replace '^HKEY_LOCAL_MACHINE', 'HKLM' -replace '^HKEY_CURRENT_USER', 'HKCU'
      name = [string]$value.DisplayName
      publisher = [string]$value.Publisher
      version = [string]$value.DisplayVersion
      installLocation = [string]$value.InstallLocation
      displayIcon = [string]$value.DisplayIcon
      uninstallString = [string]$value.UninstallString
      quietUninstallString = [string]$value.QuietUninstallString
      source = 'registry'
    }
  }
}

if ($items.Count -eq 0) {
  '[]'
} else {
  $items | Sort-Object name, publisher, installLocation | ConvertTo-Json -Depth 4 -Compress
}
`;
  const output = await runPowerShell(script);
  const parsed = output ? (JSON.parse(output) as InstalledSoftwareEntry | InstalledSoftwareEntry[]) : [];
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const uniqueEntries = new Map<string, InstalledSoftwareEntry>();

  list
    .filter((entry) => entry?.name)
    .forEach((entry) => {
      const uniqueKey = [
        entry.name.toLowerCase(),
        (entry.publisher || "").toLowerCase(),
        (entry.installLocation || entry.displayIcon || "").toLowerCase()
      ].join("|");

      if (!uniqueEntries.has(uniqueKey)) {
        uniqueEntries.set(uniqueKey, {
          ...entry,
          source: "registry"
        });
      }
    });

  installedSoftwareCache = [...uniqueEntries.values()].sort((left, right) =>
    left.name.localeCompare(right.name, "zh-Hans-CN")
  );

  return installedSoftwareCache;
}

async function inspectExecutable(inputPath: string): Promise<InspectedProgram> {
  const encodedPath = encodePowerShellValue(inputPath);
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$sourcePath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}'))
$targetPath = $sourcePath
$shortcutName = [IO.Path]::GetFileNameWithoutExtension($sourcePath)
if ([IO.Path]::GetExtension($sourcePath).ToLowerInvariant() -eq '.lnk') {
  $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($sourcePath)
  $targetPath = $shortcut.TargetPath
  if ([string]::IsNullOrWhiteSpace($shortcutName)) {
    $shortcutName = [IO.Path]::GetFileNameWithoutExtension($targetPath)
  }
}
$targetExists = -not [string]::IsNullOrWhiteSpace($targetPath) -and (Test-Path -LiteralPath $targetPath -PathType Leaf)
$item = $null
$version = $null
if ($targetExists) {
  $item = Get-Item -LiteralPath $targetPath
  $version = $item.VersionInfo
}
$roots = @(
  'Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'Registry::HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
)
$programs = @()
foreach ($root in $roots) {
  if (-not (Test-Path $root)) { continue }
  foreach ($key in Get-ChildItem $root -ErrorAction SilentlyContinue) {
    $value = Get-ItemProperty $key.PSPath -ErrorAction SilentlyContinue
    if (-not $value) { continue }
    $programs += [PSCustomObject]@{
      keyPath = $key.Name -replace '^HKEY_LOCAL_MACHINE', 'HKLM' -replace '^HKEY_CURRENT_USER', 'HKCU'
      displayName = $value.DisplayName
      publisher = $value.Publisher
      installLocation = $value.InstallLocation
      displayIcon = $value.DisplayIcon
      uninstallString = $value.UninstallString
      quietUninstallString = $value.QuietUninstallString
    }
  }
}
[PSCustomObject]@{
  executablePath = if ($item) { $item.FullName } elseif ($targetPath) { $targetPath } else { $sourcePath }
  fileName = if ($item) { $item.Name } elseif ($targetPath) { [IO.Path]::GetFileName($targetPath) } else { [IO.Path]::GetFileName($sourcePath) }
  productName = if ($version -and $version.ProductName) { $version.ProductName } else { $shortcutName }
  fileDescription = if ($version -and $version.FileDescription) { $version.FileDescription } else { $shortcutName }
  companyName = if ($version) { $version.CompanyName } else { '' }
  registryPrograms = $programs
} | ConvertTo-Json -Depth 5 -Compress
`;
  const output = await runPowerShell(script);

  if (!output) {
    throw new Error("无法读取软件信息。");
  }

  const inspected = JSON.parse(output) as InspectedProgram;
  inspected.registryPrograms = Array.isArray(inspected.registryPrograms)
    ? inspected.registryPrograms
    : inspected.registryPrograms
      ? [inspected.registryPrograms]
      : [];

  return inspected;
}

function normalizeComparable(value?: string): string {
  return (value || "")
    .toLowerCase()
    .replace(/^"+|"+$/g, "")
    .replace(/,\d+$/, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function getDisplayIconPath(displayIcon?: string): string {
  if (!displayIcon) {
    return "";
  }

  return displayIcon.trim().replace(/^"([^"]+)".*$/, "$1").replace(/,\d+$/, "");
}

function scoreRegistryProgram(program: RegistryProgram, inspected: InspectedProgram): number {
  const executablePath = path.resolve(inspected.executablePath).toLowerCase();
  const installDirectory = path.dirname(executablePath);
  const installLocation = program.installLocation ? path.resolve(program.installLocation).toLowerCase() : "";
  const displayIcon = getDisplayIconPath(program.displayIcon);
  const displayIconPath = displayIcon ? path.resolve(displayIcon).toLowerCase() : "";
  const executableName = normalizeComparable(path.parse(inspected.fileName).name);
  const productName = normalizeComparable(inspected.productName || inspected.fileDescription);
  const displayName = normalizeComparable(program.displayName);
  let score = 0;

  if (installLocation && (executablePath.startsWith(`${installLocation}${path.sep}`) || installDirectory === installLocation)) {
    score += 120;
  }

  if (displayIconPath && displayIconPath === executablePath) {
    score += 100;
  } else if (displayIconPath && path.dirname(displayIconPath) === installDirectory) {
    score += 60;
  }

  if (displayName && productName && (displayName.includes(productName) || productName.includes(displayName))) {
    score += 50;
  }

  if (displayName && executableName.length >= 4 && displayName.includes(executableName)) {
    score += 25;
  }

  if (program.uninstallString || program.quietUninstallString) {
    score += 5;
  }

  return score;
}

function findRegistryProgram(inspected: InspectedProgram): RegistryProgram | undefined {
  return inspected.registryPrograms
    .map((program) => ({ program, score: scoreRegistryProgram(program, inspected) }))
    .filter((candidate) => candidate.score >= 30)
    .sort((left, right) => right.score - left.score)[0]?.program;
}

function quoteCommandPath(filePath: string): string {
  return `"${filePath.replace(/"/g, "")}"`;
}

function createLocalUninstallerCommand(filePath: string, silentMode: boolean): string {
  const baseCommand = quoteCommandPath(filePath);
  const fileName = path.basename(filePath).toLowerCase();

  if (silentMode && /^unins\d*\.exe$/i.test(fileName)) {
    return `${baseCommand} /VERYSILENT /SUPPRESSMSGBOXES /NORESTART`;
  }

  return baseCommand;
}

function scoreLocalUninstaller(fileName: string): number {
  const lowerName = fileName.toLowerCase();

  if (/^unins\d*\.exe$/i.test(lowerName)) {
    return 120;
  }

  if (lowerName === "uninstall.exe") {
    return 115;
  }

  if (lowerName === "uninstaller.exe") {
    return 110;
  }

  if (lowerName === "uninst.exe") {
    return 105;
  }

  if (lowerName === "unwise.exe") {
    return 95;
  }

  if (lowerName === "maintenancetool.exe") {
    return 90;
  }

  if (lowerName.includes("uninstall")) {
    return 75;
  }

  if (lowerName.includes("uninst")) {
    return 70;
  }

  return 0;
}

async function findLocalUninstaller(
  inspected: InspectedProgram,
  installDirectory: string
): Promise<LocalUninstaller | undefined> {
  const resolvedInstallDirectory = path.resolve(installDirectory || path.dirname(inspected.executablePath));
  const searchDirectories = [
    resolvedInstallDirectory,
    path.dirname(resolvedInstallDirectory),
    path.dirname(path.dirname(resolvedInstallDirectory))
  ].filter((directory, index, directories) => {
    const resolved = path.resolve(directory);

    return (
      resolved !== path.parse(resolved).root &&
      directories.findIndex((candidate) => path.resolve(candidate).toLowerCase() === resolved.toLowerCase()) === index
    );
  });
  const targetName = inspected.fileName.toLowerCase();
  const candidates: Array<{ directory: string; name: string; score: number }> = [];

  for (const directory of searchDirectories) {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);

    candidates.push(
      ...entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".exe"))
        .filter((entry) => entry.name.toLowerCase() !== targetName)
        .map((entry) => ({
          directory,
          name: entry.name,
          score: scoreLocalUninstaller(entry.name)
        }))
        .filter((candidate) => candidate.score > 0)
    );
  }

  candidates.sort((left, right) => right.score - left.score || left.name.localeCompare(right.name));
  const bestCandidate = candidates[0];

  if (!bestCandidate) {
    return undefined;
  }

  const executablePath = path.join(bestCandidate.directory, bestCandidate.name);

  return {
    executablePath,
    source: `同目录卸载程序：${bestCandidate.name}`
  };
}

function getRegistryUninstallCommand(program?: RegistryProgram, silentMode = false): string {
  if (!program) {
    return "";
  }

  return silentMode
    ? program.quietUninstallString || program.uninstallString || ""
    : program.uninstallString || program.quietUninstallString || "";
}

function describeRegistryProgram(program?: RegistryProgram): string {
  if (!program) {
    return "注册表卸载项：未匹配到可信项";
  }

  const name = program.displayName || program.keyPath;
  const hasCommand = Boolean(getRegistryUninstallCommand(program));

  return hasCommand
    ? `注册表卸载项：${name}`
    : `注册表卸载项：${name}（未提供卸载命令）`;
}

function createMatchTokens(inspected: InspectedProgram, program?: RegistryProgram): string[] {
  const values = [
    program?.displayName,
    program?.publisher,
    inspected.productName,
    inspected.companyName,
    inspected.fileDescription,
    path.parse(inspected.fileName).name
  ];
  const ignored = new Set([
    "app",
    "application",
    "setup",
    "launcher",
    "client",
    "update",
    "uninstall",
    "starter",
    "start",
    "main"
  ]);

  return [
    ...new Set(
      values
        .flatMap((value) => (value || "").split(/[\s._-]+/))
        .map(normalizeComparable)
        .filter((token) => token.length >= 4 && !ignored.has(token))
    )
  ].slice(0, 8);
}

function isNameMatch(name: string, tokens: string[]): boolean {
  const normalizedName = normalizeComparable(name);
  return tokens.some((token) => normalizedName === token || normalizedName.includes(token));
}

function isPathInsideDirectory(targetPath: string, parentDirectory: string): boolean {
  const resolvedTarget = path.resolve(targetPath).toLowerCase();
  const resolvedParent = path.resolve(parentDirectory).toLowerCase();

  return (
    resolvedTarget === resolvedParent ||
    resolvedTarget.startsWith(`${resolvedParent}${path.sep}`)
  );
}

function getProtectedPaths(): string[] {
  const candidates = [
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.ProgramData,
    process.env.USERPROFILE,
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
    path.parse(process.execPath).root,
    path.dirname(process.execPath),
    process.cwd()
  ];

  return candidates.filter((value): value is string => Boolean(value)).map((value) => path.resolve(value));
}

function isSafeDeletePath(targetPath: string): boolean {
  const resolvedTarget = path.resolve(targetPath);
  const parsed = path.parse(resolvedTarget);

  if (resolvedTarget === parsed.root) {
    return false;
  }

  return !getProtectedPaths().some(
    (protectedPath) => resolvedTarget.toLowerCase() === protectedPath.toLowerCase()
  );
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function getAncestorDirectories(startDirectory: string): string[] {
  const ancestors: string[] = [];
  let current = path.resolve(startDirectory);
  const root = path.parse(current).root;

  while (current && current !== root) {
    ancestors.push(current);
    current = path.dirname(current);
  }

  return ancestors;
}

async function findNamedInstallRoot(
  installDirectory: string,
  tokens: string[]
): Promise<string> {
  const ancestors = getAncestorDirectories(installDirectory);

  for (const ancestor of ancestors) {
    const directoryName = path.basename(ancestor);

    if (
      isSafeDeletePath(ancestor) &&
      isNameMatch(directoryName, tokens) &&
      (await pathExists(ancestor))
    ) {
      return ancestor;
    }
  }

  return path.resolve(installDirectory);
}

async function scanMatchingDirectories(tokens: string[]): Promise<UninstallResidualItem[]> {
  const roots = [
    process.env.LOCALAPPDATA,
    process.env.APPDATA,
    process.env.ProgramData,
    process.env.USERPROFILE ? path.join(process.env.USERPROFILE, "AppData", "LocalLow") : undefined
  ].filter((value): value is string => Boolean(value));
  const residuals: UninstallResidualItem[] = [];

  for (const root of roots) {
    if (!(await pathExists(root))) {
      continue;
    }

    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);

    for (const entry of entries) {
      if (!entry.isDirectory() || !isNameMatch(entry.name, tokens)) {
        continue;
      }

      const location = path.join(root, entry.name);

      if (isSafeDeletePath(location)) {
        residuals.push({
          id: randomUUID(),
          kind: "directory",
          location,
          reason: "名称与软件或发行商匹配"
        });
      }
    }
  }

  return residuals;
}

async function scanMatchingRegistryKeys(tokens: string[]): Promise<UninstallResidualItem[]> {
  if (tokens.length === 0) {
    return [];
  }

  const encodedTokens = encodePowerShellValue(JSON.stringify(tokens));
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$tokens = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedTokens}')) | ConvertFrom-Json
$scanRoots = @(
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software'; depth = 1 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software'; depth = 1 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\WOW6432Node'; depth = 1 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; depth = 2 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; depth = 2 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; depth = 2 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths'; depth = 1 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths'; depth = 1 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths'; depth = 1 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; depth = 0 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; depth = 0 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'; depth = 0 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce'; depth = 0 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FeatureUsage'; depth = 2 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved'; depth = 2 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache'; depth = 1 },
  @{ path = 'Registry::HKEY_CURRENT_USER\\Software\\Classes\\Applications'; depth = 2 },
  @{ path = 'Registry::HKEY_LOCAL_MACHINE\\Software\\Classes\\Applications'; depth = 2 }
)

function Normalize-TokenText {
  param([string]$Text)
  if ([string]::IsNullOrWhiteSpace($Text)) { return '' }
  return ($Text.ToLowerInvariant() -replace '[^a-z0-9\\u4e00-\\u9fff]', '')
}

function Convert-RegistryName {
  param([string]$Name)
  return $Name -replace '^HKEY_LOCAL_MACHINE', 'HKLM' -replace '^HKEY_CURRENT_USER', 'HKCU'
}

function Test-TokenMatch {
  param([string]$Text)
  $normalized = Normalize-TokenText -Text $Text
  if (-not $normalized) { return $false }
  foreach ($token in $tokens) {
    if ($normalized -eq $token -or $normalized.Contains($token)) {
      return $true
    }
  }
  return $false
}

function Get-RegistryChildren {
  param(
    [string]$Root,
    [int]$Depth
  )

  $result = New-Object System.Collections.Generic.List[object]
  if ($Depth -lt 0 -or -not (Test-Path $Root)) { return $result }

  try {
    $children = Get-ChildItem -LiteralPath $Root -ErrorAction SilentlyContinue
  } catch {
    return $result
  }

  foreach ($child in $children) {
    [void]$result.Add($child)
    if ($Depth -gt 0) {
      foreach ($descendant in (Get-RegistryChildren -Root $child.PSPath -Depth ($Depth - 1))) {
        [void]$result.Add($descendant)
      }
    }
  }

  return $result
}

$matches = @()
foreach ($root in $scanRoots) {
  if (-not (Test-Path $root.path)) { continue }
  $keys = @(Get-Item -LiteralPath $root.path -ErrorAction SilentlyContinue)
  $keys += Get-RegistryChildren -Root $root.path -Depth $root.depth

  foreach ($key in $keys) {
    if (-not $key) { continue }

    if (Test-TokenMatch -Text $key.PSChildName) {
      $matches += [PSCustomObject]@{
        kind = 'registry'
        location = Convert-RegistryName -Name $key.Name
        reason = '注册表键名称与软件匹配'
      }
      continue
    }

    $value = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
    if (-not $value) { continue }

    foreach ($property in $value.PSObject.Properties) {
      if ($property.Name -like 'PS*') { continue }
      $propertyText = [string]$property.Name
      $dataText = [string]$property.Value

      if ((Test-TokenMatch -Text $propertyText) -or (Test-TokenMatch -Text $dataText)) {
        $matches += [PSCustomObject]@{
          kind = 'registryValue'
          location = (Convert-RegistryName -Name $key.Name) + '|' + $property.Name
          reason = '注册表值与软件名称或路径匹配'
        }
      }
    }
  }
}
$matches | Sort-Object kind, location -Unique | ConvertTo-Json -Compress
`;
  const output = await runPowerShell(script);
  const matches = output
    ? (JSON.parse(output) as
        | { kind: "registry" | "registryValue"; location: string; reason?: string }
        | Array<{ kind: "registry" | "registryValue"; location: string; reason?: string }>)
    : [];
  const list = Array.isArray(matches) ? matches : [matches];

  return list
    .filter((match) => match?.location && !PROTECTED_REGISTRY_KEYS.has(match.location))
    .map((match) => ({
      id: randomUUID(),
      kind: match.kind,
      location: match.location,
      reason: match.reason || "注册表残留与软件匹配"
    }));
}

async function scanResiduals(
  inspected: InspectedProgram,
  program?: RegistryProgram
): Promise<UninstallResidualItem[]> {
  const originalInstallDirectory = program?.installLocation || path.dirname(inspected.executablePath);
  const tokens = createMatchTokens(inspected, program);
  const installDirectory = await findNamedInstallRoot(originalInstallDirectory, tokens);
  const residuals: UninstallResidualItem[] = [];

  if (
    installDirectory &&
    isSafeDeletePath(installDirectory) &&
    (await pathExists(installDirectory))
  ) {
    residuals.push({
      id: randomUUID(),
      kind: "directory",
      location: path.resolve(installDirectory),
      reason:
        path.resolve(installDirectory).toLowerCase() === path.resolve(originalInstallDirectory).toLowerCase()
          ? "软件安装目录"
          : "软件安装根目录"
    });
  }

  residuals.push(...(await scanMatchingDirectories(tokens)));
  residuals.push(...(await scanMatchingRegistryKeys(tokens)));

  if (program?.keyPath) {
    residuals.push({
      id: randomUUID(),
      kind: "registry",
      location: program.keyPath,
      reason: "软件卸载注册表项"
    });
  }

  const unique = new Map<string, UninstallResidualItem>();
  residuals.forEach((item) => unique.set(`${item.kind}:${item.location.toLowerCase()}`, item));

  const items = [...unique.values()];
  const coveringDirectories = items
    .filter((item) => item.kind === "directory")
    .sort((left, right) => left.location.length - right.location.length);
  const compactedItems: UninstallResidualItem[] = [];

  for (const item of items) {
    if (item.kind !== "directory" && item.kind !== "file") {
      compactedItems.push(item);
      continue;
    }

    const coveredByEarlierDirectory = coveringDirectories.some(
      (directory) =>
        directory.id !== item.id &&
        directory.location.length < item.location.length &&
        isPathInsideDirectory(item.location, directory.location)
    );

    if (!coveredByEarlierDirectory) {
      compactedItems.push(item);
    }
  }

  return compactedItems;
}

function removeSilentArguments(command: string): string {
  return command
    .replace(/\s+(\/VERYSILENT|\/SILENT|\/SUPPRESSMSGBOXES|\/quiet|\/qn|\/passive|--silent)\b/gi, "")
    .replace(/\s+\/s(?=\s|$)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function normalizeUninstallCommand(command: string, silentMode: boolean): string {
  const expanded = command.replace(/%([^%]+)%/g, (_match, name: string) => process.env[name] || `%${name}%`);

  if (/msiexec(\.exe)?/i.test(expanded)) {
    const nextCommand = expanded.replace(/(\s|^)(\/i)(?=\s*[{"])/i, "$1/X");

    return silentMode ? nextCommand : removeSilentArguments(nextCommand);
  }

  if (/unins\d*\.exe/i.test(expanded)) {
    let nextCommand = expanded;

    if (!silentMode) {
      return removeSilentArguments(nextCommand);
    }

    if (/\s\/silent\b/i.test(nextCommand) && !/\s\/verysilent\b/i.test(nextCommand)) {
      nextCommand = nextCommand.replace(/\s\/silent\b/i, " /VERYSILENT");
    }

    if (!/\s\/(very)?silent\b/i.test(nextCommand)) {
      nextCommand += " /VERYSILENT";
    }

    if (!/\s\/suppressmsgboxes\b/i.test(nextCommand)) {
      nextCommand += " /SUPPRESSMSGBOXES";
    }

    if (!/\s\/norestart\b/i.test(nextCommand)) {
      nextCommand += " /NORESTART";
    }

    return nextCommand;
  }

  return silentMode ? expanded : removeSilentArguments(expanded);
}

function splitWindowsCommandLine(command: string): string[] {
  const args: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];

    if (char === '"') {
      inQuotes = !inQuotes;
      continue;
    }

    if (/\s/.test(char) && !inQuotes) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (current) {
    args.push(current);
  }

  return args;
}

async function parseUninstallCommand(command: string): Promise<ParsedUninstallCommand> {
  const parts = splitWindowsCommandLine(command);

  if (parts.length === 0) {
    throw new Error("官方卸载命令为空。");
  }

  if (/^msiexec(\.exe)?$/i.test(parts[0])) {
    return {
      filePath: "msiexec.exe",
      args: parts.slice(1)
    };
  }

  for (let length = 1; length <= parts.length; length += 1) {
    const candidate = parts.slice(0, length).join(" ");

    if (await pathExists(candidate)) {
      return {
        filePath: candidate,
        args: parts.slice(length)
      };
    }
  }

  return {
    filePath: parts[0],
    args: parts.slice(1)
  };
}

function isProcessLaunchFailure(error: NodeJS.ErrnoException): boolean {
  return typeof error.code === "string";
}

function runVisibleProcess(
  filePath: string,
  args: string[],
  workingDirectory: string
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    execFile(
      filePath,
      args,
      {
        cwd: workingDirectory,
        windowsHide: false,
        maxBuffer: 1024 * 1024 * 10
      },
      (error) => {
        if (!error) {
          resolve(0);
          return;
        }

        const processError = error as NodeJS.ErrnoException & { code?: string | number };

        if (typeof processError.code === "number") {
          resolve(processError.code);
          return;
        }

        reject(processError);
      }
    );
  });
}

async function runElevatedVisibleProcess(
  filePath: string,
  args: string[],
  workingDirectory: string
): Promise<number | null> {
  const encodedFilePath = encodePowerShellValue(filePath);
  const encodedArguments = encodePowerShellValue(JSON.stringify(args));
  const encodedWorkingDirectory = encodePowerShellValue(workingDirectory);
  const script = `
$filePath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedFilePath}'))
$arguments = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedArguments}')) | ConvertFrom-Json
$workingDirectory = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedWorkingDirectory}'))

function Join-ProcessArguments {
  param([string[]]$Items)

  return (($Items | ForEach-Object {
    if ($_ -match '[\s"]') {
      '"' + ($_ -replace '"', '\"') + '"'
    } else {
      $_
    }
  }) -join ' ')
}

$startOptions = @{
  FilePath = $filePath
  WorkingDirectory = $workingDirectory
  Wait = $true
  PassThru = $true
  Verb = 'RunAs'
}

if ($arguments -and $arguments.Count -gt 0) {
  $startOptions.ArgumentList = Join-ProcessArguments -Items @($arguments)
}

$process = Start-Process @startOptions
@{ exitCode = $process.ExitCode } | ConvertTo-Json -Compress
`;
  const output = await runPowerShell(script);
  const result = output ? (JSON.parse(output) as { exitCode?: number | null }) : {};

  return result.exitCode ?? null;
}

async function stopRelatedProcesses(executablePath: string, installDirectory: string): Promise<number> {
  const encodedExecutable = encodePowerShellValue(path.resolve(executablePath));
  const encodedInstallDirectory = encodePowerShellValue(path.resolve(installDirectory));
  const script = `
$targetExecutable = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedExecutable}'))
$installDirectory = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedInstallDirectory}'))
$stopped = 0
try {
  $targetExecutable = [IO.Path]::GetFullPath($targetExecutable)
  $installDirectory = [IO.Path]::GetFullPath($installDirectory).TrimEnd('\\')
  $directoryPrefix = $installDirectory + '\\'

  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {
    $processPath = $_.ExecutablePath
    if (-not $processPath) { return }

    try {
      $fullProcessPath = [IO.Path]::GetFullPath($processPath)
      $isTarget = $fullProcessPath.Equals($targetExecutable, [StringComparison]::OrdinalIgnoreCase)
      $isInsideInstallDirectory = $fullProcessPath.StartsWith(
        $directoryPrefix,
        [StringComparison]::OrdinalIgnoreCase
      )

      if ($isTarget -or $isInsideInstallDirectory) {
        Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop
        $stopped += 1
      }
    } catch {
      # 无权限结束的进程交给官方卸载器或后续残留清理处理。
    }
  }
} catch {
}
$stopped
`;
  const output = await runPowerShell(script);

  return Number(output) || 0;
}

async function runOfficialUninstaller(
  uninstallCommand: string,
  installDirectory: string,
  options: UninstallPrepareOptions = {}
): Promise<ElevatedPreparationResult> {
  const normalizedCommand = normalizeUninstallCommand(
    uninstallCommand,
    Boolean(options.silentOfficialUninstaller)
  );
  const parsedCommand = await parseUninstallCommand(normalizedCommand);

  if (!/^msiexec(\.exe)?$/i.test(parsedCommand.filePath) && !(await pathExists(parsedCommand.filePath))) {
    return {
      stopped: 0,
      uninstallAttempted: true,
      uninstallSucceeded: false,
      uninstallError: `未找到官方卸载程序：${parsedCommand.filePath}`
    };
  }

  const workingDirectory =
    (await pathExists(installDirectory))
      ? installDirectory
      : /^msiexec(\.exe)?$/i.test(parsedCommand.filePath)
        ? process.env.TEMP || process.cwd()
        : path.dirname(parsedCommand.filePath);

  try {
    const exitCode = await runVisibleProcess(parsedCommand.filePath, parsedCommand.args, workingDirectory);

    return {
      stopped: 0,
      uninstallAttempted: true,
      uninstallSucceeded: true,
      uninstallExitCode: exitCode
    };
  } catch (error) {
    const processError = error as NodeJS.ErrnoException;
    const needsElevation =
      `${processError.message || ""}`.includes("740") ||
      `${processError.message || ""}`.toLowerCase().includes("elevation") ||
      processError.code === "EACCES";

    if (!needsElevation && isProcessLaunchFailure(processError)) {
      return {
        stopped: 0,
        uninstallAttempted: true,
        uninstallSucceeded: false,
        uninstallError: getReadableErrorMessage(processError, "官方卸载工具启动失败。")
      };
    }

    try {
      const exitCode = await runElevatedVisibleProcess(
        parsedCommand.filePath,
        parsedCommand.args,
        workingDirectory
      );

      return {
        stopped: 0,
        uninstallAttempted: true,
        uninstallSucceeded: true,
        uninstallExitCode: exitCode
      };
    } catch (elevatedError) {
      return {
        stopped: 0,
        uninstallAttempted: true,
        uninstallSucceeded: false,
        uninstallError: getReadableErrorMessage(elevatedError, "官方卸载工具启动失败。")
      };
    }
  }
}

async function executeElevatedUninstallPreparation(
  executablePath: string,
  installDirectory: string,
  uninstallCommand?: string,
  options: UninstallPrepareOptions = {}
): Promise<ElevatedPreparationResult> {
  const resolvedExecutable = path.resolve(executablePath);
  const resolvedInstallDirectory = path.resolve(installDirectory);
  const currentExecutable = path.resolve(process.execPath);

  if (
    resolvedExecutable.toLowerCase() === currentExecutable.toLowerCase() ||
    resolvedExecutable.toLowerCase().startsWith(`${path.dirname(currentExecutable).toLowerCase()}${path.sep}`)
  ) {
    throw new Error("不能在程序运行时深度卸载魔盒聚口自身。");
  }

  if (!isSafeDeletePath(resolvedInstallDirectory)) {
    throw new Error("目标程序位于受保护的系统根目录，已拒绝结束相关进程。");
  }

  const resultPath = path.join(
    process.env.TEMP || process.cwd(),
    `magic-box-uninstall-${randomUUID()}.json`
  );
  const encodedExecutable = encodePowerShellValue(resolvedExecutable);
  const encodedInstallDirectory = encodePowerShellValue(resolvedInstallDirectory);
  const encodedCommand = encodePowerShellValue(
    uninstallCommand ? normalizeUninstallCommand(uninstallCommand, Boolean(options.silentOfficialUninstaller)) : ""
  );
  const encodedResultPath = encodePowerShellValue(resultPath);
  const elevatedScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$targetExecutable = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedExecutable}'))
$installDirectory = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedInstallDirectory}'))
$uninstallCommand = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedCommand}'))
$resultPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedResultPath}'))
$stopped = 0
$uninstallAttempted = $false
$uninstallSucceeded = $false
$uninstallExitCode = $null
$uninstallError = $null

try {
  $targetExecutable = [IO.Path]::GetFullPath($targetExecutable)
  $installDirectory = [IO.Path]::GetFullPath($installDirectory).TrimEnd('\\')
  $directoryPrefix = $installDirectory + '\\'

  # 只结束目标程序或安装目录内部进程，避免误杀其他软件。
  Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ForEach-Object {
    $processPath = $_.ExecutablePath
    if ($processPath) {
      $fullProcessPath = [IO.Path]::GetFullPath($processPath)
      $isTarget = $fullProcessPath.Equals($targetExecutable, [StringComparison]::OrdinalIgnoreCase)
      $isInsideInstallDirectory = $fullProcessPath.StartsWith(
        $directoryPrefix,
        [StringComparison]::OrdinalIgnoreCase
      )

      if ($isTarget -or $isInsideInstallDirectory) {
        try {
          Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop
          $stopped += 1
        } catch {
          # 某些受系统保护的进程可能无法结束，后续清理时仍会尝试处理。
        }
      }
    }
  }

  Start-Sleep -Milliseconds 500
  if ($uninstallCommand) {
    $uninstallAttempted = $true
    try {
      Add-Type -Namespace MagicBoxCommandLine -Name Parser -MemberDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Parser {
  [DllImport("shell32.dll", SetLastError = true)]
  public static extern IntPtr CommandLineToArgvW(
    [MarshalAs(UnmanagedType.LPWStr)] string lpCmdLine,
    out int pNumArgs
  );

  [DllImport("kernel32.dll")]
  public static extern IntPtr LocalFree(IntPtr hMem);
}
'@

      function Split-UninstallCommand {
        param([string]$CommandLine)

        $count = 0
        $pointer = [MagicBoxCommandLine.Parser]::CommandLineToArgvW($CommandLine, [ref]$count)
        if ($pointer -eq [IntPtr]::Zero -or $count -eq 0) {
          throw "无法解析官方卸载命令：$CommandLine"
        }

        try {
          $items = @()
          for ($index = 0; $index -lt $count; $index += 1) {
            $itemPointer = [Runtime.InteropServices.Marshal]::ReadIntPtr(
              $pointer,
              $index * [IntPtr]::Size
            )
            $items += [Runtime.InteropServices.Marshal]::PtrToStringUni($itemPointer)
          }
          return $items
        } finally {
          [void][MagicBoxCommandLine.Parser]::LocalFree($pointer)
        }
      }

      function Join-ProcessArguments {
        param([string[]]$Arguments)

        return (($Arguments | ForEach-Object {
          if ($_ -match '[\s"]') {
            '"' + ($_ -replace '"', '\"') + '"'
          } else {
            $_
          }
        }) -join ' ')
      }

      $parsedCommand = @(Split-UninstallCommand -CommandLine $uninstallCommand)
      $uninstallFile = $parsedCommand[0]
      $uninstallArguments = @()
      if ($parsedCommand.Count -gt 1) {
        $uninstallArguments = $parsedCommand[1..($parsedCommand.Count - 1)]
      }

      if ($uninstallFile -match '(?i)^msiexec(\.exe)?$') {
        $uninstallFile = 'msiexec.exe'
      } elseif (-not (Test-Path -LiteralPath $uninstallFile -PathType Leaf)) {
        throw "未找到官方卸载程序：$uninstallFile"
      }

      $workingDirectory = $installDirectory
      if (-not (Test-Path -LiteralPath $workingDirectory -PathType Container)) {
        if (Test-Path -LiteralPath $uninstallFile -PathType Leaf) {
          $workingDirectory = Split-Path -Parent $uninstallFile
        } else {
          $workingDirectory = $env:TEMP
        }
      }

      $startOptions = @{
        FilePath = $uninstallFile
        WorkingDirectory = $workingDirectory
        Wait = $true
        PassThru = $true
      }

      if ($uninstallArguments.Count -gt 0) {
        $startOptions.ArgumentList = Join-ProcessArguments -Arguments $uninstallArguments
      }

      $silentArgumentText = ($uninstallArguments -join ' ').ToLowerInvariant()
      if ($silentArgumentText -match '(/silent|/verysilent|/quiet|/qn|--silent|/s(\s|$))') {
        $startOptions.WindowStyle = 'Hidden'
      }

      $uninstaller = Start-Process @startOptions
      $uninstallExitCode = $uninstaller.ExitCode
      $uninstallSucceeded = ($uninstaller.ExitCode -eq 0)
      if (-not $uninstallSucceeded) {
        $uninstallError = "官方卸载程序退出，代码：$($uninstaller.ExitCode)。"
      }
    } catch {
      $uninstallSucceeded = $false
      $uninstallError = $_.Exception.Message
    }
  }

  @{
    success = $true
    stopped = $stopped
    uninstallAttempted = $uninstallAttempted
    uninstallSucceeded = $uninstallSucceeded
    uninstallExitCode = $uninstallExitCode
    uninstallError = $uninstallError
  } | ConvertTo-Json -Compress | Set-Content -LiteralPath $resultPath -Encoding UTF8
} catch {
  @{
    success = $false
    stopped = $stopped
    uninstallAttempted = $uninstallAttempted
    uninstallSucceeded = $uninstallSucceeded
    uninstallExitCode = $uninstallExitCode
    uninstallError = $_.Exception.Message
  } | ConvertTo-Json -Compress | Set-Content -LiteralPath $resultPath -Encoding UTF8
  exit 1
}
`;
  const scriptPath = path.join(
    process.env.TEMP || process.cwd(),
    `magic-box-uninstall-${randomUUID()}.ps1`
  );
  await writeFile(scriptPath, elevatedScript, "utf8");
  const encodedScriptPath = encodePowerShellValue(scriptPath);
  const launcherScript = `
$ProgressPreference = 'SilentlyContinue'
$InformationPreference = 'SilentlyContinue'
$scriptPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedScriptPath}'))
$arguments = @(
  '-NoLogo',
  '-NoProfile',
  '-NonInteractive',
  '-WindowStyle',
  'Hidden',
  '-ExecutionPolicy',
  'Bypass',
  '-File',
  $scriptPath
)
try {
  $process = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList $arguments -Wait -PassThru
  exit $process.ExitCode
} catch {
  throw '用户取消了管理员权限申请，深度卸载未执行。'
}
`;

  let launcherError: unknown;

  try {
    await runPowerShell(launcherScript);
  } catch (error) {
    launcherError = error;
  }

  const resultText = await readFile(resultPath, "utf8").catch(() => "");
  await unlink(resultPath).catch(() => undefined);
  await unlink(scriptPath).catch(() => undefined);
  const result = resultText
    ? (JSON.parse(resultText.replace(/^\uFEFF/, "")) as {
        success: boolean;
        stopped: number;
        uninstallAttempted: boolean;
        uninstallSucceeded: boolean;
        uninstallExitCode?: number | null;
        uninstallError?: string;
      })
    : null;

  if (launcherError && !result) {
    throw new Error(
      getReadableErrorMessage(
        launcherError,
        "管理员卸载脚本没有返回执行结果，请重新点击深度卸载并完成权限授权。"
      )
    );
  }

  if (!result?.success) {
    throw new Error(
      getReadableErrorMessage(
        result?.uninstallError,
        "未收到管理员卸载操作结果，请重新点击深度卸载并完成权限授权。"
      )
    );
  }

  return {
    stopped: result.stopped,
    uninstallAttempted: result.uninstallAttempted,
    uninstallSucceeded: result.uninstallSucceeded,
    uninstallExitCode: result.uninstallExitCode,
    uninstallError: result.uninstallError
      ? getReadableErrorMessage(result.uninstallError, "官方卸载工具未正常完成。")
      : result.uninstallError
  };
}

export async function createUninstallSession(
  file: FileEntry,
  options: UninstallPrepareOptions = {}
): Promise<UninstallSession> {
  if (process.platform !== "win32") {
    throw new Error("深度卸载当前仅支持 Windows。");
  }

  if (file.type !== "file" || !["exe", "lnk"].includes(file.extension)) {
    throw new Error("请只导入一个软件 EXE 或 Windows 快捷方式。");
  }

  const inspected = await inspectExecutable(file.path);
  const registryProgram = findRegistryProgram(inspected);
  const originalInstallDirectory = registryProgram?.installLocation || path.dirname(inspected.executablePath);
  const tokens = createMatchTokens(inspected, registryProgram);
  const installDirectory = await findNamedInstallRoot(originalInstallDirectory, tokens);
  const localUninstaller = await findLocalUninstaller(inspected, originalInstallDirectory);
  const silentMode = Boolean(options.silentOfficialUninstaller);
  const registryCommand = getRegistryUninstallCommand(registryProgram, silentMode);
  const localUninstallerCommand = localUninstaller
    ? createLocalUninstallerCommand(localUninstaller.executablePath, silentMode)
    : "";
  const displayRegistryCommand = registryCommand
    ? normalizeUninstallCommand(registryCommand, silentMode)
    : "";
  const officialUninstallerPath = displayRegistryCommand || localUninstallerCommand;
  const officialUninstallerSource = registryCommand
    ? "注册表卸载项"
    : localUninstaller?.source;
  const appName =
    registryProgram?.displayName ||
    inspected.productName ||
    inspected.fileDescription ||
    path.parse(inspected.fileName).name;
  const sessionId = randomUUID();
  const publicSession: UninstallSession = {
    sessionId,
    appName,
    executablePath: inspected.executablePath,
    installDirectory,
    officialUninstallerFound: Boolean(officialUninstallerPath),
    officialUninstallerPath: officialUninstallerPath || undefined,
    officialUninstallerSource,
    officialUninstallerExecuted: false,
    residuals: [],
    scanDetails: [
      `主程序：${inspected.executablePath}`,
      `安装目录：${installDirectory}`,
      describeRegistryProgram(registryProgram),
      localUninstaller?.source || "同目录卸载程序：未找到",
      officialUninstallerPath
        ? silentMode
          ? "官方卸载器运行方式：静默运行"
          : "官方卸载器运行方式：显示官方卸载窗口"
        : "官方卸载工具：未找到"
    ],
    message: "已识别软件，等待用户确认。"
  };

  sessions.set(sessionId, { publicSession, inspected, registryProgram, localUninstaller });
  return publicSession;
}

export async function runUninstallSession(
  sessionId: string,
  options: UninstallPrepareOptions = {}
): Promise<UninstallSession> {
  const session = sessions.get(sessionId);

  if (!session) {
    throw new Error("卸载会话已失效，请重新选择软件。");
  }

  const inspected = session.inspected;
  const silentMode = Boolean(options.silentOfficialUninstaller);
  const registryCommand = getRegistryUninstallCommand(session.registryProgram, silentMode);
  const localCommand = session.localUninstaller
    ? createLocalUninstallerCommand(session.localUninstaller.executablePath, silentMode)
    : "";
  const command = registryCommand || localCommand;
  const stopped = await stopRelatedProcesses(
    session.publicSession.executablePath,
    session.publicSession.installDirectory
  ).catch(() => 0);
  const preparation = command
    ? await runOfficialUninstaller(command, session.publicSession.installDirectory, options)
    : {
        stopped: 0,
        uninstallAttempted: false,
        uninstallSucceeded: false,
        uninstallExitCode: null,
        uninstallError: undefined
      };
  preparation.stopped = stopped;

  session.publicSession.officialUninstallerExecuted = preparation.uninstallAttempted;
  session.publicSession.residuals = await scanResiduals(inspected, session.registryProgram);
  session.publicSession.officialUninstallerPath =
    (registryCommand ? normalizeUninstallCommand(registryCommand, silentMode) : localCommand) || undefined;
  session.publicSession.officialUninstallerSource =
    registryCommand ? "注册表卸载项" : session.localUninstaller?.source;
  session.publicSession.scanDetails = [
    ...(session.publicSession.scanDetails || []),
    command
      ? `实际卸载来源：${session.publicSession.officialUninstallerSource || "官方卸载工具"}`
      : "实际卸载来源：未找到官方卸载工具，直接扫描残留",
    silentMode ? "实际运行方式：静默运行" : "实际运行方式：显示官方卸载窗口",
    `残留扫描结果：${session.publicSession.residuals.length} 项`
  ];

  if (!command) {
    session.publicSession.message = `未找到官方卸载工具，已扫描到 ${session.publicSession.residuals.length} 项相关数据。`;
    return session.publicSession;
  }

  if (preparation.uninstallSucceeded) {
    const exitText =
      preparation.uninstallExitCode && preparation.uninstallExitCode !== 0
        ? `（退出码：${preparation.uninstallExitCode}）`
        : "";
    session.publicSession.message = `官方卸载工具已运行${exitText}，已扫描到 ${session.publicSession.residuals.length} 项残留。`;
    return session.publicSession;
  }

  const exitText =
    preparation.uninstallExitCode === null || preparation.uninstallExitCode === undefined
      ? preparation.uninstallError || "官方卸载工具未正常完成"
      : `退出代码：${preparation.uninstallExitCode}`;
  session.publicSession.message = `官方卸载工具未正常完成（${exitText}），已继续扫描到 ${session.publicSession.residuals.length} 项软件数据，可一键清理。`;

  return session.publicSession;
}

export function getUninstallSession(sessionId: string): UninstallSession | null {
  return sessions.get(sessionId)?.publicSession || null;
}

async function deleteRegistryKey(location: string): Promise<void> {
  if (
    !/^(HKCU|HKLM)\\Software\\/i.test(location) ||
    PROTECTED_REGISTRY_KEYS.has(location)
  ) {
    throw new Error(`拒绝删除受保护的注册表位置：${location}`);
  }

  await new Promise<void>((resolve, reject) => {
    execFile("reg.exe", ["delete", location, "/f"], { windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr.trim() || stdout.trim() || error.message));
        return;
      }

      resolve();
    });
  });
}

async function deleteRegistryValue(location: string): Promise<void> {
  const separatorIndex = location.lastIndexOf("|");

  if (separatorIndex <= 0 || separatorIndex === location.length - 1) {
    throw new Error(`注册表值位置格式无效：${location}`);
  }

  const keyPath = location.slice(0, separatorIndex);
  const valueName = location.slice(separatorIndex + 1);

  if (
    !/^(HKCU|HKLM)\\Software\\/i.test(keyPath) ||
    PROTECTED_REGISTRY_KEYS.has(keyPath)
  ) {
    throw new Error(`拒绝删除受保护的注册表值：${location}`);
  }

  await new Promise<void>((resolve, reject) => {
    execFile("reg.exe", ["delete", keyPath, "/v", valueName, "/f"], { windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr.trim() || stdout.trim() || error.message));
        return;
      }

      resolve();
    });
  });
}

async function removeResidualPath(location: string): Promise<void> {
  const resolvedLocation = path.resolve(location);

  // 先清除只读属性再递归删除，降低普通缓存文件因属性限制被误判为权限不足的概率。
  await chmod(resolvedLocation, 0o666).catch(() => undefined);
  await rm(resolvedLocation, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
}

async function schedulePathDeletionAfterReboot(location: string): Promise<void> {
  const encodedLocation = encodePowerShellValue(path.resolve(location));
  const script = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$targetPath = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedLocation}'))
if (-not (Test-Path -LiteralPath $targetPath)) { exit 0 }

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NativeFileRemoval {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  public static extern bool MoveFileEx(string existingFileName, string newFileName, int flags);
}
'@

$delayUntilReboot = 0x4
$items = @()
if (Test-Path -LiteralPath $targetPath -PathType Container) {
  $items += Get-ChildItem -LiteralPath $targetPath -Force -Recurse -File -ErrorAction SilentlyContinue |
    Sort-Object { $_.FullName.Length } -Descending |
    ForEach-Object { $_.FullName }
  $items += Get-ChildItem -LiteralPath $targetPath -Force -Recurse -Directory -ErrorAction SilentlyContinue |
    Sort-Object { $_.FullName.Length } -Descending |
    ForEach-Object { $_.FullName }
}
$items += $targetPath

$scheduled = 0
foreach ($item in $items) {
  if ([NativeFileRemoval]::MoveFileEx($item, $null, $delayUntilReboot)) {
    $scheduled += 1
  }
}
if ($scheduled -eq 0) {
  throw '无法登记重启后删除任务。'
}
`;

  // Windows 会在下次启动、软件进程尚未运行时处理仍被占用的残留文件。
  await runPowerShell(script);
}

export async function cleanupUninstallSession(
  sessionId: string,
  onProgress?: UninstallCleanupProgressHandler
): Promise<UninstallCleanupResult> {
  const session = sessions.get(sessionId);

  if (!session) {
    throw new Error("卸载会话已失效，请重新扫描软件。");
  }

  const total = session.publicSession.residuals.length;
  // 清理前再结束一次目标进程，避免软件后台进程重启后重新占用残留文件。
  const reportProgress = (
    current: number,
    deleted: number,
    scheduledForReboot: number,
    failed: number,
    currentItem?: UninstallResidualItem,
    message?: string,
    status: "running" | "completed" = "running"
  ) => {
    onProgress?.({
      sessionId,
      status,
      current,
      total,
      percent: total > 0 ? Math.round((current / total) * 100) : 100,
      deleted,
      scheduledForReboot,
      failed,
      currentItem,
      message
    });
  };

  reportProgress(0, 0, 0, 0, undefined, "正在准备清理环境...");

  await executeElevatedUninstallPreparation(
    session.publicSession.executablePath,
    session.publicSession.installDirectory
  ).catch(() => undefined);

  let deleted = 0;
  let scheduledForReboot = 0;
  let failed = 0;

  for (const [index, residual] of session.publicSession.residuals.entries()) {
    try {
      if (residual.kind === "registry") {
        await deleteRegistryKey(residual.location);
      } else if (residual.kind === "registryValue") {
        await deleteRegistryValue(residual.location);
      } else {
        if (!isSafeDeletePath(residual.location)) {
          throw new Error("路径受到保护。");
        }

        // 每个递归删除目标都来自当前卸载会话，并再次通过绝对路径保护检查。
        await removeResidualPath(residual.location);
      }

      deleted += 1;
    } catch {
      if (residual.kind !== "registry" && isSafeDeletePath(residual.location)) {
        try {
          await schedulePathDeletionAfterReboot(residual.location);
          scheduledForReboot += 1;
        } catch {
          // 无法加入系统删除队列时，保留为失败项并反馈给用户。
          failed += 1;
        }
      } else {
        failed += 1;
      }
    } finally {
      reportProgress(
        index + 1,
        deleted,
        scheduledForReboot,
        failed,
        residual,
        `正在清理残留 ${index + 1}/${total}`
      );
    }
  }

  session.publicSession.residuals = [];
  sessions.delete(sessionId);

  const result = {
    deleted,
    scheduledForReboot,
    failed,
    message: "清理成功。"
  };

  reportProgress(total, deleted, scheduledForReboot, failed, undefined, result.message, "completed");

  return result;
}
