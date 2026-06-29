import { app } from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AppSettings } from "../../shared/types";

const SETTINGS_FILE_NAME = "settings.json";

function createDefaultSettings(): AppSettings {
  return {
    exportDirectory: app.getPath("desktop"),
    confirmClearImport: true,
    keepWorkspaceAfterClear: true,
    minimalMode: false,
    theme: "dark",
    minimalWindowPosition: undefined,
    updateReminder: undefined
  };
}

function getSettingsFilePath(): string {
  return path.join(app.getPath("userData"), SETTINGS_FILE_NAME);
}

function normalizeSettings(settings?: Partial<AppSettings> | null): AppSettings {
  const defaults = createDefaultSettings();
  const exportDirectory = settings?.exportDirectory?.trim() || defaults.exportDirectory;
  const savedMinimalWindowPosition = settings?.minimalWindowPosition;
  const savedUpdateReminder = settings?.updateReminder;
  const minimalWindowPosition =
    savedMinimalWindowPosition &&
    Number.isFinite(savedMinimalWindowPosition.x) &&
    Number.isFinite(savedMinimalWindowPosition?.y)
      ? {
          x: Math.round(savedMinimalWindowPosition.x),
          y: Math.round(savedMinimalWindowPosition.y)
        }
      : undefined;
  const updateReminder =
    savedUpdateReminder &&
    typeof savedUpdateReminder.version === "string" &&
    savedUpdateReminder.version.trim() &&
    typeof savedUpdateReminder.remindAfter === "string" &&
    Number.isFinite(Date.parse(savedUpdateReminder.remindAfter))
      ? {
          version: savedUpdateReminder.version.trim(),
          remindAfter: new Date(savedUpdateReminder.remindAfter).toISOString()
        }
      : undefined;

  return {
    exportDirectory,
    confirmClearImport: true,
    keepWorkspaceAfterClear: true,
    minimalMode:
      typeof settings?.minimalMode === "boolean" ? settings.minimalMode : defaults.minimalMode,
    theme: settings?.theme === "light" ? "light" : defaults.theme,
    minimalWindowPosition,
    updateReminder
  };
}

// Core settings are owned by the main process so every feature reads one source of truth.
export async function loadAppSettings(): Promise<AppSettings> {
  try {
    const rawSettings = await readFile(getSettingsFilePath(), "utf8");
    return normalizeSettings(JSON.parse(rawSettings) as Partial<AppSettings>);
  } catch {
    return createDefaultSettings();
  }
}

// Only whitelisted fields are normalized before writing the local settings file.
export async function saveAppSettings(nextSettings: Partial<AppSettings>): Promise<AppSettings> {
  const currentSettings = await loadAppSettings();
  const mergedSettings = normalizeSettings({
    ...currentSettings,
    ...nextSettings
  });
  const settingsFilePath = getSettingsFilePath();

  await mkdir(path.dirname(settingsFilePath), { recursive: true });
  await writeFile(
    settingsFilePath,
    JSON.stringify(
      {
        ...mergedSettings,
        updatedAt: new Date().toISOString()
      },
      null,
      2
    ),
    "utf8"
  );

  return mergedSettings;
}
