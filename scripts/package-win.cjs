const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const packageJson = require(path.join(projectRoot, "package.json"));
const appVersion = packageJson.version;
const productName = packageJson.build?.productName || "魔盒聚口";
const tempOutputDir = path.join(os.tmpdir(), "magicbox-release");
const finalOutputDir = path.join(projectRoot, "release", `${productName}-${appVersion}`);
const releaseNoteSource = path.join(projectRoot, "release-notes", `${appVersion}.md`);
const releaseNoteTarget = path.join(finalOutputDir, "更新日志.md");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const npxCommand = process.platform === "win32" ? "npx.cmd" : "npx";
const deployScriptTarget = path.join(finalOutputDir, "deploy-from-upload.sh");

function validateUpdateBaseUrl() {
  const rawUrl = process.env.MAGIC_BOX_UPDATE_BASE_URL?.trim();

  if (!rawUrl) {
    throw new Error("MAGIC_BOX_UPDATE_BASE_URL is required for Windows release packaging.");
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error("MAGIC_BOX_UPDATE_BASE_URL must be a valid URL.");
  }

  const hostName = parsedUrl.hostname.toLowerCase();
  const isLocalHttp =
    parsedUrl.protocol === "http:" && (hostName === "localhost" || hostName === "127.0.0.1");

  if (parsedUrl.protocol !== "https:" && !isLocalHttp) {
    throw new Error(
      "MAGIC_BOX_UPDATE_BASE_URL must use HTTPS. Only http://localhost or http://127.0.0.1 is allowed for local update tests."
    );
  }
}

function runCommand(command, args) {
  console.log(`> ${command} ${args.join(" ")}`);

  const executable = process.platform === "win32" ? "cmd.exe" : command;
  const executableArgs = process.platform === "win32" ? ["/d", "/s", "/c", command, ...args] : args;

  const result = spawnSync(executable, executableArgs, {
    cwd: projectRoot,
    stdio: "inherit"
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`${command} exited with code ${result.status ?? 1}`);
  }
}

function prepareOutputDirectory() {
  // 打包前要求先写版本日志，避免安装包和变更说明脱节。
  if (!fs.existsSync(releaseNoteSource)) {
    throw new Error(`Missing release note: ${releaseNoteSource}`);
  }

  fs.rmSync(tempOutputDir, { recursive: true, force: true });
  fs.mkdirSync(tempOutputDir, { recursive: true });
  fs.mkdirSync(finalOutputDir, { recursive: true });
  fs.readdirSync(finalOutputDir)
    .filter(
      (fileName) =>
        fileName.endsWith(".exe") ||
        fileName.endsWith(".blockmap") ||
        fileName === "latest.yml" ||
        fileName === "deploy-from-upload.sh" ||
        fileName === "更新日志.md"
    )
    .forEach((fileName) => fs.rmSync(path.join(finalOutputDir, fileName), { force: true }));
}

function writeDeployScript(installerName) {
  const updateBaseUrl = process.env.MAGIC_BOX_UPDATE_BASE_URL.trim().replace(/\/+$/, "");
  const blockmapName = `${installerName}.blockmap`;

  fs.writeFileSync(
    deployScriptTarget,
    `#!/usr/bin/env bash
set -euo pipefail

VERSION="${appVersion}"
UPLOAD_DIR="\${UPLOAD_DIR:-/home/ubuntu/upload}"
WEB_DIR="\${WEB_DIR:-/var/www/magic-box-updates/updates/magic-box/windows/x64}"
UPDATE_BASE_URL="${updateBaseUrl}"
INSTALLER="${installerName}"
BLOCKMAP="${blockmapName}"

echo "Checking uploaded files in \${UPLOAD_DIR}..."
test -f "\${UPLOAD_DIR}/\${INSTALLER}"
test -f "\${UPLOAD_DIR}/\${BLOCKMAP}"
test -f "\${UPLOAD_DIR}/latest.yml"

sudo mkdir -p "\${WEB_DIR}"
sudo cp "\${UPLOAD_DIR}/\${INSTALLER}" "\${WEB_DIR}/"
sudo cp "\${UPLOAD_DIR}/\${BLOCKMAP}" "\${WEB_DIR}/"
sudo cp "\${UPLOAD_DIR}/latest.yml" "\${WEB_DIR}/"
sudo chown -R www-data:www-data /var/www/magic-box-updates

echo "Verifying public update files..."
curl -I "\${UPDATE_BASE_URL}/latest.yml"
curl -I "\${UPDATE_BASE_URL}/\${INSTALLER}"
curl -I "\${UPDATE_BASE_URL}/\${BLOCKMAP}"

echo "Done. Version \${VERSION} is published."
`,
    "utf8"
  );
}

function copyInstallerArtifacts() {
  const artifacts = fs.readdirSync(tempOutputDir);
  const installerName = artifacts.find((fileName) => fileName.endsWith(".exe"));

  if (!installerName) {
    throw new Error("No Windows installer artifacts were found.");
  }

  const blockmapName = `${installerName}.blockmap`;
  const requiredArtifacts = [installerName, blockmapName, "latest.yml"];
  const missingArtifacts = requiredArtifacts.filter((fileName) => !fs.existsSync(path.join(tempOutputDir, fileName)));

  if (missingArtifacts.length > 0) {
    throw new Error(`Missing required auto-update artifact(s): ${missingArtifacts.join(", ")}`);
  }

  // 只复制安装包交付物，避免把临时构建产物带回项目目录。
  requiredArtifacts.forEach((fileName) => {
    fs.copyFileSync(path.join(tempOutputDir, fileName), path.join(finalOutputDir, fileName));
  });
  fs.copyFileSync(releaseNoteSource, releaseNoteTarget);
  writeDeployScript(installerName);

  const finalRequiredArtifacts = [...requiredArtifacts, "更新日志.md"];
  finalRequiredArtifacts.push("deploy-from-upload.sh");
  const missingFinalArtifacts = finalRequiredArtifacts.filter(
    (fileName) => !fs.existsSync(path.join(finalOutputDir, fileName))
  );

  if (missingFinalArtifacts.length > 0) {
    throw new Error(`Release directory is missing artifact(s): ${missingFinalArtifacts.join(", ")}`);
  }

  console.log(`Windows installer output: ${finalOutputDir}`);
}

try {
  validateUpdateBaseUrl();
  prepareOutputDirectory();
  runCommand(npmCommand, ["run", "build"]);
  runCommand(npxCommand, [
    "electron-builder",
    "--win",
    "nsis",
    "--x64",
    `--config.directories.output=${tempOutputDir}`
  ]);
  copyInstallerArtifacts();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
