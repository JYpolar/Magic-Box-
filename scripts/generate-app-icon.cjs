const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");

const projectRoot = path.resolve(__dirname, "..");
const iconDir = path.join(projectRoot, "resources", "icons");
const pngPath = path.join(iconDir, "magic-box.png");
const icoPath = path.join(iconDir, "magic-box.ico");
const svgPath = path.join(iconDir, "magic-box.svg");
const iconSizes = [16, 24, 32, 48, 64, 128, 256];

const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="256" height="256" viewBox="0 0 256 256" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <radialGradient id="bg" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(86 58) rotate(55) scale(222 235)">
      <stop stop-color="#31405d"/>
      <stop offset="0.42" stop-color="#211a3d"/>
      <stop offset="1" stop-color="#12141f"/>
    </radialGradient>
    <radialGradient id="aura" cx="0.5" cy="0.5" r="0.5">
      <stop stop-color="#fff9bc" stop-opacity="0.95"/>
      <stop offset="0.24" stop-color="#9bffed" stop-opacity="0.58"/>
      <stop offset="0.55" stop-color="#8a63ff" stop-opacity="0.34"/>
      <stop offset="1" stop-color="#8a63ff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="lid" x1="72" y1="82" x2="184" y2="123" gradientUnits="userSpaceOnUse">
      <stop stop-color="#fff0a5"/>
      <stop offset="0.48" stop-color="#9a5cff"/>
      <stop offset="1" stop-color="#261651"/>
    </linearGradient>
    <linearGradient id="body" x1="74" y1="136" x2="190" y2="206" gradientUnits="userSpaceOnUse">
      <stop stop-color="#ffe08b"/>
      <stop offset="0.38" stop-color="#7c51d9"/>
      <stop offset="1" stop-color="#171534"/>
    </linearGradient>
    <radialGradient id="gem" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(120 156) rotate(56) scale(36)">
      <stop stop-color="#fffbd8"/>
      <stop offset="0.4" stop-color="#8fffeb"/>
      <stop offset="1" stop-color="#895cff"/>
    </radialGradient>
    <filter id="softShadow" x="22" y="42" width="212" height="190" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="14" stdDeviation="14" flood-color="#050710" flood-opacity="0.48"/>
    </filter>
    <filter id="glow" x="36" y="38" width="184" height="135" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="9"/>
    </filter>
  </defs>
  <rect x="12" y="12" width="232" height="232" rx="54" fill="url(#bg)"/>
  <rect x="13" y="13" width="230" height="230" rx="53" stroke="#9bffed" stroke-opacity="0.22" stroke-width="2"/>
  <g filter="url(#glow)" opacity="0.88">
    <ellipse cx="128" cy="102" rx="82" ry="57" fill="url(#aura)"/>
  </g>
  <g stroke-linecap="round">
    <path d="M91 103L75 64" stroke="#fff0a5" stroke-width="5"/>
    <path d="M128 98V47" stroke="#fff0a5" stroke-width="5"/>
    <path d="M165 103L181 64" stroke="#fff0a5" stroke-width="5"/>
    <path d="M101 79L94 58" stroke="#9bffed" stroke-width="4" opacity="0.8"/>
    <path d="M155 79L162 58" stroke="#9bffed" stroke-width="4" opacity="0.8"/>
  </g>
  <g filter="url(#softShadow)">
    <ellipse cx="128" cy="131" rx="75" ry="24" fill="#fff4a6" opacity="0.18"/>
    <ellipse cx="128" cy="133" rx="69" ry="19" fill="#9bffed" opacity="0.42"/>
    <path d="M68 128C68 116.954 76.9543 108 88 108H168C179.046 108 188 116.954 188 128V139H68V128Z" fill="#130f2c" opacity="0.8"/>
    <path d="M76 77C76 67.6112 83.6112 60 93 60H163C172.389 60 180 67.6112 180 77V109C180 119.493 171.493 128 161 128H95C84.5066 128 76 119.493 76 109V77Z" fill="url(#lid)" transform="rotate(-8 128 94)"/>
    <path d="M77 77C77 68.1634 84.1634 61 93 61H163C171.837 61 179 68.1634 179 77V109C179 118.941 170.941 127 161 127H95C85.0589 127 77 118.941 77 109V77Z" stroke="#fff7d9" stroke-opacity="0.44" stroke-width="2" transform="rotate(-8 128 94)"/>
    <path d="M66 126H190V174C190 191.673 175.673 206 158 206H98C80.3269 206 66 191.673 66 174V126Z" fill="url(#body)"/>
    <path d="M67 127H189V174C189 191.121 175.121 205 158 205H98C80.8792 205 67 191.121 67 174V127Z" stroke="#fff7d9" stroke-opacity="0.28" stroke-width="2"/>
    <path d="M83 140C97 151 107 156 128 156C149 156 161 151 174 140" stroke="#fff8b8" stroke-opacity="0.32" stroke-width="5" stroke-linecap="round"/>
    <circle cx="128" cy="163" r="21" fill="url(#gem)"/>
    <circle cx="121" cy="155" r="6" fill="#ffffff" opacity="0.78"/>
  </g>
</svg>
`;

function createIco(buffers) {
  const headerSize = 6;
  const entrySize = 16;
  const directorySize = headerSize + buffers.length * entrySize;
  const header = Buffer.alloc(directorySize);
  let imageOffset = directorySize;

  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(buffers.length, 4);

  buffers.forEach(({ size, buffer }, index) => {
    const entryOffset = headerSize + index * entrySize;
    header.writeUInt8(size === 256 ? 0 : size, entryOffset);
    header.writeUInt8(size === 256 ? 0 : size, entryOffset + 1);
    header.writeUInt8(0, entryOffset + 2);
    header.writeUInt8(0, entryOffset + 3);
    header.writeUInt16LE(1, entryOffset + 4);
    header.writeUInt16LE(32, entryOffset + 6);
    header.writeUInt32LE(buffer.length, entryOffset + 8);
    header.writeUInt32LE(imageOffset, entryOffset + 12);
    imageOffset += buffer.length;
  });

  return Buffer.concat([header, ...buffers.map(({ buffer }) => buffer)]);
}

async function main() {
  fs.mkdirSync(iconDir, { recursive: true });
  fs.writeFileSync(svgPath, svg, "utf8");

  const source = Buffer.from(svg);
  const pngBuffers = await Promise.all(
    iconSizes.map(async (size) => ({
      size,
      buffer: await sharp(source).resize(size, size).png().toBuffer()
    }))
  );

  fs.writeFileSync(pngPath, pngBuffers.find(({ size }) => size === 256).buffer);
  fs.writeFileSync(icoPath, createIco(pngBuffers));

  console.log(`Wrote ${path.relative(projectRoot, pngPath)}`);
  console.log(`Wrote ${path.relative(projectRoot, icoPath)}`);
  console.log(`Wrote ${path.relative(projectRoot, svgPath)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
