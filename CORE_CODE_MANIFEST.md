# Magic-Box Core

This folder contains the selected core source code for the Magic Box desktop application.

Included:
- src/: Electron main process, preload, React renderer, shared types, and core feature services.
- resources/: app icons and installer UI resources required by packaging.
- scripts/: local-safe build/test helper scripts only.
- Root project metadata/config: package files, TypeScript/Vite configs, README, LICENSE, project status, and AGENTS instructions.

Explicitly excluded for privacy and size:
- node_modules/, dist/, dist-electron/, release/, logs, temp folders, .git, .codex, .agents.
- .env files, *.pem, *.key, certificates, private keys, public license key files, old license-server material.
- Local Electron userData, preview folders, generated installers, upload/deployment scripts, and runtime user data.

Review note:
- The password-related strings in src/ are feature code for encrypted archive handling, not stored user passwords.
