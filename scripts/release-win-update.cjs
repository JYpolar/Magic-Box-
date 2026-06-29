const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const packageJsonPath = path.join(projectRoot, "package.json");
const packageJson = require(packageJsonPath);
const productName = packageJson.build?.productName || "魔盒聚口";
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

function runCommand(command, args, options = {}) {
  console.log(`> ${command} ${args.join(" ")}`);

  const executable = process.platform === "win32" ? "cmd.exe" : command;
  const executableArgs = process.platform === "win32" ? ["/d", "/s", "/c", command, ...args] : args;

  const result = spawnSync(executable, executableArgs, {
    cwd: projectRoot,
    stdio: "inherit",
    env: {
      ...process.env,
      ...options.env
    }
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`${command} exited with code ${result.status ?? 1}`);
  }
}

function validateVersion(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid version: ${version}. Expected something like 0.3.1.`);
  }
}

function validateUpdateBaseUrl(rawUrl) {
  if (!rawUrl) {
    throw new Error("MAGIC_BOX_UPDATE_BASE_URL is required.");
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
      "MAGIC_BOX_UPDATE_BASE_URL must use HTTPS. Only localhost/127.0.0.1 may use HTTP for local tests."
    );
  }
}

function ensureReleaseNote(version) {
  const releaseNotePath = path.join(projectRoot, "release-notes", `${version}.md`);

  if (fs.existsSync(releaseNotePath)) {
    return releaseNotePath;
  }

  fs.mkdirSync(path.dirname(releaseNotePath), { recursive: true });
  fs.writeFileSync(
    releaseNotePath,
    `# ${version}\n\n- 请在发布前补充本版本更新内容。\n`,
    "utf8"
  );

  console.log(`Created release note template: ${releaseNotePath}`);
  return releaseNotePath;
}

function readCurrentPackageVersion() {
  return JSON.parse(fs.readFileSync(packageJsonPath, "utf8")).version;
}

function verifyArtifacts(version) {
  const releaseDir = path.join(projectRoot, "release", `${productName}-${version}`);
  const installerName = `MagicBoxHub-Setup-${version}-x64.exe`;
  const requiredFiles = [
    installerName,
    `${installerName}.blockmap`,
    "latest.yml",
    "更新日志.md"
  ];
  const missingFiles = requiredFiles.filter((fileName) => !fs.existsSync(path.join(releaseDir, fileName)));

  if (missingFiles.length > 0) {
    throw new Error(`Release output is missing: ${missingFiles.join(", ")}`);
  }

  return {
    releaseDir,
    installerName,
    requiredFiles
  };
}

function writeDeploymentHelpers(version, releaseDir, installerName, updateBaseUrl) {
  const deployScriptPath = path.join(releaseDir, "deploy-from-upload.sh");
  const uploadGuidePath = path.join(releaseDir, "上传清单.md");
  const blockmapName = `${installerName}.blockmap`;

  fs.writeFileSync(
    deployScriptPath,
    `#!/usr/bin/env bash
set -euo pipefail

VERSION="${version}"
UPLOAD_DIR="\${UPLOAD_DIR:-/home/ubuntu/upload}"
WEB_DIR="\${WEB_DIR:-/var/www/magic-box-updates/updates/magic-box/windows/x64}"
INSTALLER="MagicBoxHub-Setup-\${VERSION}-x64.exe"
BLOCKMAP="\${INSTALLER}.blockmap"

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
curl -I "${updateBaseUrl}/latest.yml"
curl -I "${updateBaseUrl}/\${INSTALLER}"
curl -I "${updateBaseUrl}/\${BLOCKMAP}"

echo "Done. Version \${VERSION} is published."
`,
    "utf8"
  );

  fs.writeFileSync(
    uploadGuidePath,
    `# ${version} 上传清单

本次打包目录：

\`\`\`text
${releaseDir}
\`\`\`

需要用 OrcaTerm 的 \`rz\` 上传到服务器：

\`\`\`text
${installerName}
${blockmapName}
latest.yml
\`\`\`

服务器上传目录：

\`\`\`bash
/home/ubuntu/upload
\`\`\`

推荐服务器操作：

\`\`\`bash
mkdir -p /home/ubuntu/upload
cd /home/ubuntu/upload
rm -f *
rz
rz
rz
\`\`\`

三个文件上传完成后，执行：

\`\`\`bash
bash /home/ubuntu/upload/deploy-from-upload.sh
\`\`\`

如果没有上传脚本，也可以执行：

\`\`\`bash
sudo cp /home/ubuntu/upload/${installerName} /var/www/magic-box-updates/updates/magic-box/windows/x64/
sudo cp /home/ubuntu/upload/${blockmapName} /var/www/magic-box-updates/updates/magic-box/windows/x64/
sudo cp /home/ubuntu/upload/latest.yml /var/www/magic-box-updates/updates/magic-box/windows/x64/
sudo chown -R www-data:www-data /var/www/magic-box-updates
curl -I ${updateBaseUrl}/latest.yml
curl -I ${updateBaseUrl}/${installerName}
\`\`\`
`,
    "utf8"
  );

  console.log(`Deployment helper: ${deployScriptPath}`);
  console.log(`Upload guide: ${uploadGuidePath}`);
}

function printUsage() {
  console.log(`
Usage:
  npm.cmd run release:win:update -- <version>

Example:
  $env:MAGIC_BOX_UPDATE_BASE_URL="https://updates.mhjk.me/updates/magic-box/windows/x64"
  npm.cmd run release:win:update -- 0.3.1
`);
}

try {
  const targetVersion = process.argv[2];
  const updateBaseUrl = process.env.MAGIC_BOX_UPDATE_BASE_URL?.trim();

  if (!targetVersion) {
    printUsage();
    throw new Error("Missing version argument.");
  }

  validateVersion(targetVersion);
  validateUpdateBaseUrl(updateBaseUrl);

  const currentVersion = readCurrentPackageVersion();
  if (currentVersion !== targetVersion) {
    runCommand(npmCommand, ["version", targetVersion, "--no-git-tag-version"]);
  }

  ensureReleaseNote(targetVersion);
  runCommand(npmCommand, ["run", "dist:win"], {
    env: {
      MAGIC_BOX_UPDATE_BASE_URL: updateBaseUrl
    }
  });

  const { releaseDir, installerName } = verifyArtifacts(targetVersion);
  writeDeploymentHelpers(targetVersion, releaseDir, installerName, updateBaseUrl);

  console.log("");
  console.log(`Release ready: ${releaseDir}`);
  console.log("Upload these files with rz:");
  console.log(`- ${path.join(releaseDir, installerName)}`);
  console.log(`- ${path.join(releaseDir, `${installerName}.blockmap`)}`);
  console.log(`- ${path.join(releaseDir, "latest.yml")}`);
  console.log(`- ${path.join(releaseDir, "deploy-from-upload.sh")} (optional helper)`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
