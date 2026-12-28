const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawn, execFile, execFileSync } = require("child_process");

const PORT = Number(process.env.CLASSICSTRAP_PORT) || 38475;
const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, "classicstrap-data");
const MODS_DIR = path.join(DATA_DIR, "ClassicStrapMods");
const BACKUP_DIR = path.join(DATA_DIR, "backups");
const CUSTOM_DIR = path.join(DATA_DIR, "custom-uploads");
const CONFIG_PATH = path.join(DATA_DIR, "config.json");
const LIBRARY_PATH = path.join(DATA_DIR, "library.json");
const CACHE_PATH = path.join(DATA_DIR, "game-cache.json");
const LOCAL_DIR = path.join(process.env.LOCALAPPDATA || "", "ClassicStrap");
const PLAYER_DIR = path.join(LOCAL_DIR, "Versions");
const PLAYER_META_PATH = path.join(DATA_DIR, "player-mirror.json");
const HANDLER_BACKUP_PATH = path.join(DATA_DIR, "handler-backup.json");
const REGISTRY_SCRIPT = path.join(ROOT_DIR, "classicstrap-registry.ps1");
const SHELL_EXE = path.join(ROOT_DIR, "ClassicStrap.exe");

for (const dir of [DATA_DIR, MODS_DIR, BACKUP_DIR, CUSTOM_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

const DEFAULT_CONFIG = {
  sky: "default",
  applyIndoorSky: true,
  cursor: "default",
  shiftlock: "default",
  autoApplyOnLaunch: true,
  syncExternalStraps: true,
  fastFlags: {
    fpsLimit: "default",
    lightingTech: "default",
    disableShadows: false,
    disablePostFx: false,
    removeGrass: false,
    lowTextures: false,
    msaa: "default"
  },
  customFastFlags: {}
};

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return structuredClone(fallback);
    return Object.assign(structuredClone(fallback), JSON.parse(fs.readFileSync(filePath, "utf8")));
  } catch {
    return structuredClone(fallback);
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
}

let config = readJson(CONFIG_PATH, DEFAULT_CONFIG);
config.fastFlags = Object.assign(structuredClone(DEFAULT_CONFIG.fastFlags), config.fastFlags || {});

let libraryState = readJson(LIBRARY_PATH, {
  games: {},
  hiddenPlaceIds: []
});

let gameCache = readJson(CACHE_PATH, {});

// ============================================================================
// 1. ROBLOX INSTALLATION & EXTERNAL BOOTSTRAPPER DETECTION
// ============================================================================
function detectRobloxInstallations() {
  const localAppData = process.env.LOCALAPPDATA || "";
  const progFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
  const candidateRoots = [
    { type: "ClassicStrap", dir: path.join(localAppData, "ClassicStrap", "Versions") },
    { type: "Roblox", dir: path.join(localAppData, "Roblox", "Versions") },
    { type: "Voidstrap", dir: path.join(localAppData, "Voidstrap", "RblxVersions") },
    { type: "Bloxstrap", dir: path.join(localAppData, "Bloxstrap", "Versions") },
    { type: "Fishstrap", dir: path.join(localAppData, "Fishstrap", "Versions") },
    { type: "RobloxSystem", dir: path.join(progFilesX86, "Roblox", "Versions") }
  ];

  const versions = [];
  for (const root of candidateRoots) {
    if (!fs.existsSync(root.dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const full = path.join(root.dir, ent.name);
      const exe = path.join(full, "RobloxPlayerBeta.exe");
      if (fs.existsSync(exe)) {
        const stat = fs.statSync(exe);
        versions.push({
          source: root.type,
          versionName: ent.name,
          dir: full,
          exe,
          mtimeMs: stat.mtimeMs
        });
      }
    }
  }
  // ClassicStrap's own copy always wins, then official Roblox, then other bootstrappers.
  // Within the same priority the freshest build wins.
  const sourcePriority = { ClassicStrap: 0, Roblox: 1, RobloxSystem: 1, Bloxstrap: 2, Fishstrap: 2, Voidstrap: 3 };
  versions.sort((a, b) => {
    const pa = sourcePriority[a.source] ?? 9;
    const pb = sourcePriority[b.source] ?? 9;
    return pa !== pb ? pa - pb : b.mtimeMs - a.mtimeMs;
  });

  const externalModDirs = [];
  const strapMods = [
    { name: "Voidstrap", dir: path.join(localAppData, "Voidstrap", "VoidstrapMods") },
    { name: "Bloxstrap", dir: path.join(localAppData, "Bloxstrap", "Modifications") },
    { name: "Fishstrap", dir: path.join(localAppData, "Fishstrap", "Modifications") }
  ];
  for (const sm of strapMods) {
    if (fs.existsSync(path.dirname(sm.dir))) {
      externalModDirs.push(sm);
    }
  }

  return {
    active: versions[0] || null,
    allVersions: versions,
    externalModDirs
  };
}

// ============================================================================
// 2. PURE-JS RGBA PNG ENCODER & PROCEDURAL CURSOR GENERATOR
// ============================================================================
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

function pointInPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distToPolygonEdge(px, py, poly) {
  let minD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const d = distToSegment(px, py, x1, y1, x2, y2);
    if (d < minD) minD = d;
  }
  return minD;
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const srcA = Math.min(1, Math.max(0, a));
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function generateCursorPNG(preset, variant = "arrow", forUiPreview = false) {
  const size = 64;
  const buf = Buffer.alloc(size * size * 4, 0);

  if (variant === "ibeam") {
    const col = preset === "purple_neon" ? [185, 148, 255] :
      preset === "cyan_cyber" ? [86, 236, 255] :
      preset === "crimson_pro" ? [255, 92, 116] : [255, 255, 255];
    for (let y = 16; y <= 48; y++) {
      for (let x = 25; x <= 39; x++) {
        const isTopBot = (y >= 16 && y <= 19) || (y >= 45 && y <= 48);
        const isStem = x >= 30 && x <= 34;
        if (isTopBot || isStem) {
          const idx = (y * size + x) * 4;
          const border = x === 25 || x === 39 || y === 16 || y === 48 || (isStem && !isTopBot && (x === 30 || x === 34));
          buf[idx] = border ? 15 : col[0];
          buf[idx + 1] = border ? 15 : col[1];
          buf[idx + 2] = border ? 20 : col[2];
          buf[idx + 3] = 245;
        }
      }
    }
    return encodePNG(size, size, buf);
  }

  // Roblox 64x64 ArrowCursor hotspot is at (32, 32)
  const tipX = forUiPreview ? 23 : CURSOR_HOTSPOT.x;
  const tipY = forUiPreview ? 16 : CURSOR_HOTSPOT.y;

  const palettes = {
    classic2013: {
      fill1: [255, 255, 255],
      fill2: [228, 232, 240],
      border: [20, 22, 28],
      glow: null,
      scale: 1.0
    },
    classic2006: {
      fill1: [255, 255, 255],
      fill2: [215, 215, 215],
      border: [0, 0, 0],
      glow: null,
      scale: 1.08
    },
    purple_neon: {
      fill1: [206, 180, 255],
      fill2: [130, 87, 246],
      border: [245, 240, 255],
      glow: [155, 108, 255],
      scale: 0.95
    },
    cyan_cyber: {
      fill1: [165, 248, 255],
      fill2: [18, 188, 232],
      border: [14, 24, 34],
      glow: [40, 225, 255],
      scale: 0.95
    },
    crimson_pro: {
      fill1: [255, 150, 164],
      fill2: [220, 38, 73],
      border: [22, 10, 14],
      glow: [255, 64, 96],
      scale: 0.95
    },
    white_minimal: {
      fill1: [255, 255, 255],
      fill2: [242, 244, 248],
      border: [24, 26, 32],
      glow: null,
      scale: 0.82
    }
  };

  const pal = palettes[preset] || palettes.purple_neon;
  const s = pal.scale;

  // Classic crisp pointer polygon originating at (tipX, tipY)
  const rawPoly = preset === "white_minimal"
    ? [
        [0, 0],
        [0, 21],
        [5.8, 16.2],
        [13.5, 20.5],
        [0, 0]
      ].slice(0, 4)
    : [
        [0, 0],
        [0, 23],
        [5.5, 18],
        [9.5, 26.5],
        [13.2, 24.8],
        [9.2, 16.4],
        [16.2, 16.4]
      ];

  const poly = rawPoly.map(([x, y]) => [tipX + x * s, tipY + y * s]);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const inside = pointInPolygon(px, py, poly);
      const edgeDist = distToPolygonEdge(px, py, poly);
      const signedDist = inside ? -edgeDist : edgeDist;
      const idx = (y * size + x) * 4;

      if (pal.glow && signedDist < 5.0 && signedDist > -1.0) {
        const ga = Math.max(0, (5.0 - Math.max(0, signedDist)) / 5.0) * 0.42;
        blendPixel(buf, idx, pal.glow[0], pal.glow[1], pal.glow[2], ga);
      }

      // Outer border (1.5px)
      if (signedDist < 1.65) {
        const ba = Math.min(1, Math.max(0, 1.65 - signedDist));
        blendPixel(buf, idx, pal.border[0], pal.border[1], pal.border[2], ba);
      }

      // Inner gradient fill
      if (signedDist < -0.35) {
        const fa = Math.min(1, Math.max(0, -0.35 - signedDist));
        const t = Math.min(1, Math.max(0, ((px - tipX) + (py - tipY)) / (28 * s)));
        const r = Math.round(pal.fill1[0] * (1 - t) + pal.fill2[0] * t);
        const g = Math.round(pal.fill1[1] * (1 - t) + pal.fill2[1] * t);
        const b = Math.round(pal.fill1[2] * (1 - t) + pal.fill2[2] * t);
        blendPixel(buf, idx, r, g, b, variant === "far" ? fa * 0.88 : fa);
      }
    }
  }

  return encodePNG(size, size, buf);
}

function generateShiftlockPNG(preset) {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4, 0);
  const cx = 16;
  const cy = 16;

  const colors = {
    dot_white: [255, 255, 255],
    dot_green: [74, 255, 154],
    cross_cyan: [64, 236, 255],
    cross_purple: [182, 138, 255],
    circle_pro: [255, 88, 116]
  };
  const col = colors[preset] || [255, 255, 255];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      const idx = (y * size + x) * 4;

      if (preset === "dot_white" || preset === "dot_green") {
        if (dist < 4.2) {
          const oa = Math.min(1, 4.2 - dist);
          blendPixel(buf, idx, 12, 14, 18, oa * 0.92);
        }
        if (dist < 2.7) {
          const ia = Math.min(1, 2.7 - dist);
          blendPixel(buf, idx, col[0], col[1], col[2], ia);
        }
      } else if (preset === "circle_pro") {
        const ringDist = Math.abs(dist - 6.5);
        if (ringDist < 1.9) {
          blendPixel(buf, idx, 12, 12, 16, Math.min(1, 1.9 - ringDist) * 0.9);
        }
        if (ringDist < 1.05) {
          blendPixel(buf, idx, col[0], col[1], col[2], Math.min(1, 1.05 - ringDist));
        }
        if (dist < 2.1) {
          blendPixel(buf, idx, 12, 12, 16, Math.min(1, 2.1 - dist));
        }
        if (dist < 1.35) {
          blendPixel(buf, idx, 255, 255, 255, Math.min(1, 1.35 - dist));
        }
      } else {
        // Crisp esports crosshair with gap
        const ax = Math.abs(dx);
        const ay = Math.abs(dy);
        const inArmOutline = (ax < 2.1 && ay >= 2.3 && ay <= 9.6) || (ay < 2.1 && ax >= 2.3 && ax <= 9.6);
        const inArmFill = (ax < 1.1 && ay >= 3.1 && ay <= 8.8) || (ay < 1.1 && ax >= 3.1 && ax <= 8.8);
        if (inArmOutline) blendPixel(buf, idx, 12, 14, 20, 0.9);
        if (inArmFill) blendPixel(buf, idx, col[0], col[1], col[2], 1.0);
        if (dist < 1.5) blendPixel(buf, idx, col[0], col[1], col[2], Math.min(1, 1.5 - dist));
      }
    }
  }
  return encodePNG(size, size, buf);
}

const CURSOR_HOTSPOT = { x: 32, y: 32 };

// ============================================================================
// 3. PURE-JS DXT1 (BC1) DDS CUBEMAP SKYBOX GENERATOR WITH FULL MIPMAPS
// ============================================================================
function rgbTo565(r, g, b) {
  return ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);
}

function compressDXT1Level(rgba, width, height, outBuf, outOffset) {
  const blocksX = Math.max(1, width >> 2);
  const blocksY = Math.max(1, height >> 2);
  let ptr = outOffset;

  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      let minR = 255, minG = 255, minB = 255;
      let maxR = 0, maxG = 0, maxB = 0;

      const pr = new Uint8Array(16);
      const pg = new Uint8Array(16);
      const pb = new Uint8Array(16);

      for (let py = 0; py < 4; py++) {
        const y = Math.min(height - 1, by * 4 + py);
        for (let px = 0; px < 4; px++) {
          const x = Math.min(width - 1, bx * 4 + px);
          const idx = (y * width + x) * 4;
          const r = rgba[idx];
          const g = rgba[idx + 1];
          const b = rgba[idx + 2];
          const i = py * 4 + px;
          pr[i] = r; pg[i] = g; pb[i] = b;
          if (r < minR) minR = r;
          if (g < minG) minG = g;
          if (b < minB) minB = b;
          if (r > maxR) maxR = r;
          if (g > maxG) maxG = g;
          if (b > maxB) maxB = b;
        }
      }

      // Inset bounding box slightly for cleaner gradients
      const ir = (maxR - minR) >> 4;
      const ig = (maxG - minG) >> 4;
      const ib = (maxB - minB) >> 4;
      minR = Math.min(255, minR + ir); maxR = Math.max(0, maxR - ir);
      minG = Math.min(255, minG + ig); maxG = Math.max(0, maxG - ig);
      minB = Math.min(255, minB + ib); maxB = Math.max(0, maxB - ib);

      let c0 = rgbTo565(maxR, maxG, maxB);
      let c1 = rgbTo565(minR, minG, minB);
      let r0 = maxR, g0 = maxG, b0 = maxB;
      let r1 = minR, g1 = minG, b1 = minB;

      if (c0 < c1) {
        const tmp = c0; c0 = c1; c1 = tmp;
        r0 = minR; g0 = minG; b0 = minB;
        r1 = maxR; g1 = maxG; b1 = maxB;
      }

      outBuf.writeUInt16LE(c0, ptr);
      outBuf.writeUInt16LE(c1, ptr + 2);

      let indices = 0;
      if (c0 === c1) {
        indices = 0;
      } else {
        const r2 = (2 * r0 + r1) / 3, g2 = (2 * g0 + g1) / 3, b2 = (2 * b0 + b1) / 3;
        const r3 = (r0 + 2 * r1) / 3, g3 = (g0 + 2 * g1) / 3, b3 = (b0 + 2 * b1) / 3;

        for (let i = 15; i >= 0; i--) {
          const r = pr[i], g = pg[i], b = pb[i];
          const d0 = (r - r0) * (r - r0) + (g - g0) * (g - g0) + (b - b0) * (b - b0);
          const d1 = (r - r1) * (r - r1) + (g - g1) * (g - g1) + (b - b1) * (b - b1);
          const d2 = (r - r2) * (r - r2) + (g - g2) * (g - g2) + (b - b2) * (b - b2);
          const d3 = (r - r3) * (r - r3) + (g - g3) * (g - g3) + (b - b3) * (b - b3);

          let best = 0;
          let bestD = d0;
          if (d1 < bestD) { bestD = d1; best = 1; }
          if (d2 < bestD) { bestD = d2; best = 2; }
          if (d3 < bestD) { best = 3; }
          indices = ((indices << 2) | best) >>> 0;
        }
      }

      outBuf.writeUInt32LE(indices >>> 0, ptr + 4);
      ptr += 8;
    }
  }
  return ptr;
}

function downsample2x(rgba, width, height) {
  const nw = Math.max(1, width >> 1);
  const nh = Math.max(1, height >> 1);
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const y0 = Math.min(height - 1, y * 2);
    const y1 = Math.min(height - 1, y * 2 + 1);
    for (let x = 0; x < nw; x++) {
      const x0 = Math.min(width - 1, x * 2);
      const x1 = Math.min(width - 1, x * 2 + 1);
      const i00 = (y0 * width + x0) * 4;
      const i10 = (y0 * width + x1) * 4;
      const i01 = (y1 * width + x0) * 4;
      const i11 = (y1 * width + x1) * 4;
      const o = (y * nw + x) * 4;
      out[o] = (rgba[i00] + rgba[i10] + rgba[i01] + rgba[i11] + 2) >> 2;
      out[o + 1] = (rgba[i00 + 1] + rgba[i10 + 1] + rgba[i01 + 1] + rgba[i11 + 1] + 2) >> 2;
      out[o + 2] = (rgba[i00 + 2] + rgba[i10 + 2] + rgba[i01 + 2] + rgba[i11 + 2] + 2) >> 2;
      out[o + 3] = 255;
    }
  }
  return out;
}

function encodeDXT1WithMips(size, baseRgba) {
  const mipCount = Math.floor(Math.log2(size)) + 1;
  let totalBytes = 128;
  for (let level = 0; level < mipCount; level++) {
    const s = Math.max(1, size >> level);
    const blocks = Math.max(1, s >> 2);
    totalBytes += blocks * blocks * 8;
  }

  const out = Buffer.alloc(totalBytes, 0);
  // Exact 128-byte DDS header matching Roblox PlatformContent\pc\textures\sky\*.tex
  out.write("DDS ", 0, 4, "ascii");
  out.writeUInt32LE(124, 4);        // dwSize
  out.writeUInt32LE(0x000A1007, 8); // dwFlags
  out.writeUInt32LE(size, 12);      // dwHeight
  out.writeUInt32LE(size, 16);      // dwWidth
  out.writeUInt32LE(Math.max(1, size >> 2) * Math.max(1, size >> 2) * 8, 20); // dwPitchOrLinearSize
  out.writeUInt32LE(mipCount, 28);  // dwMipMapCount
  out.writeUInt32LE(32, 76);        // ddspf.dwSize
  out.writeUInt32LE(0x00000004, 80);// ddspf.dwFlags = DDPF_FOURCC
  out.write("DXT1", 84, 4, "ascii");// ddspf.dwFourCC
  out.writeUInt32LE(0x00401008, 108);// dwCaps = DDSCAPS_COMPLEX | DDSCAPS_TEXTURE | DDSCAPS_MIPMAP

  let offset = 128;
  let cur = baseRgba;
  let curSize = size;
  for (let level = 0; level < mipCount; level++) {
    offset = compressDXT1Level(cur, curSize, curSize, out, offset);
    if (level + 1 < mipCount) {
      cur = downsample2x(cur, curSize, curSize);
      curSize = Math.max(1, curSize >> 1);
    }
  }
  return out;
}

// Fast 3D value noise for seamless 360° clouds/nebulae
function hash3(ix, iy, iz) {
  let n = (ix * 374761393 + iy * 668265263 + iz * 2147483647) | 0;
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function noise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz), n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz), n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1), n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1), n111 = hash3(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

function fbm3(x, y, z) {
  return 0.55 * noise3(x, y, z) +
         0.30 * noise3(x * 2.03, y * 2.03, z * 2.03) +
         0.15 * noise3(x * 4.07, y * 4.07, z * 4.07);
}

function starBrightness(dx, dy, dz, density = 95) {
  if (dy < -0.12) return 0;
  const gx = dx * density, gy = dy * density, gz = dz * density;
  const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz);
  const rnd = hash3(ix, iy, iz);
  if (rnd < 0.968) return 0;
  const cx = ix + 0.25 + 0.5 * hash3(ix + 11, iy, iz);
  const cy = iy + 0.25 + 0.5 * hash3(ix, iy + 17, iz);
  const cz = iz + 0.25 + 0.5 * hash3(ix, iy, iz + 23);
  const dist = Math.hypot(gx - cx, gy - cy, gz - cz);
  const radius = rnd > 0.994 ? 0.36 : 0.24;
  if (dist > radius) return 0;
  const fade = Math.min(1, (dy + 0.12) * 3.0);
  return Math.pow(1 - dist / radius, 1.7) * fade * (rnd > 0.994 ? 1.0 : 0.72);
}

function faceRayDirection(face, u, v) {
  // u in [-1, 1] (left to right), v in [-1, 1] (+1 top to -1 bottom)
  let x = 0, y = 0, z = 0;
  switch (face) {
    case "ft": x = u;  y = v;  z = 1;  break;
    case "bk": x = -u; y = v;  z = -1; break;
    case "rt": x = 1;  y = v;  z = -u; break;
    case "lf": x = -1; y = v;  z = u;  break;
    case "up": x = u;  y = 1;  z = -v; break;
    case "dn": x = u;  y = -1; z = v;  break;
  }
  const inv = 1 / Math.hypot(x, y, z);
  return [x * inv, y * inv, z * inv];
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function sampleProceduralSky(preset, dx, dy, dz) {
  // Note: To ensure 100% zero-seam rotation invariance on UP/DN faces regardless of Roblox's UP face yaw,
  // we use radially symmetric / elevation-driven lighting + radial noise blending near |dy|->1!
  const radialFade = Math.max(0, 1 - Math.pow(Math.abs(dy), 4));
  const nx = dx * radialFade;
  const nz = dz * radialFade;

  if (preset === "classic_roblox") {
    // Classic Roblox day sky: clear azure zenith fading into a pale horizon with
    // soft, chunky cumulus clouds that fade out seamlessly at the zenith.
    const up = Math.max(0, dy);
    const horizon = Math.pow(1 - up, 1.55);
    let r = 72 + 146 * horizon;
    let g = 148 + 88 * horizon;
    let b = 236 + 18 * horizon;
    if (dy < 0) {
      const gt = Math.min(1, -dy * 2.8);
      r = r * (1 - gt) + 92 * gt;
      g = g * (1 - gt) + 142 * gt;
      b = b * (1 - gt) + 200 * gt;
    }
    const band = Math.pow(Math.max(0, Math.sin(Math.min(1, up * 1.05) * Math.PI)), 0.55) *
      Math.max(0, 1 - Math.pow(up, 8)) * radialFade;
    const n1 = fbm3(nx * 2.35 + 1.7, dy * 3.8 + 2.3, nz * 2.35 - 0.9);
    const n2 = fbm3(nx * 5.4 - 2.1, dy * 6.4 + 0.4, nz * 5.4 + 3.7);
    const shape = n1 * 0.72 + n2 * 0.28 + 0.12 * band;
    const cloud = Math.max(0, Math.min(1, (shape - 0.56) / 0.11)) * band;
    const shade = Math.max(0, Math.min(1, (n2 - 0.30) * 2.2));
    const cr = 232 + 23 * shade;
    const cg = 239 + 16 * shade;
    const cb = 248 + 7 * shade;
    r = r * (1 - cloud) + cr * cloud;
    g = g * (1 - cloud) + cg * cloud;
    b = b * (1 - cloud) + cb * cloud;
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  if (preset === "purple_nebula") {
    const t = Math.max(0, dy);
    let r = 18 + 38 * Math.pow(1 - t, 2.2);
    let g = 10 + 18 * Math.pow(1 - t, 2.0);
    let b = 36 + 68 * Math.pow(1 - t, 1.6);
    if (dy < 0) {
      const gt = Math.min(1, -dy * 2.5);
      r = r * (1 - gt) + 12 * gt;
      g = g * (1 - gt) + 8 * gt;
      b = b * (1 - gt) + 22 * gt;
    }
    const neb = fbm3(nx * 2.6 + 4.1, dy * 2.6 + 1.7, nz * 2.6 - 2.3);
    const neb2 = fbm3(nx * 4.2 - 1.2, dy * 3.5 + 5.1, nz * 4.2 + 3.4);
    const cloud = Math.max(0, neb - 0.36) * 2.1 * Math.max(0, dy + 0.2);
    r += cloud * 135 + Math.max(0, neb2 - 0.45) * 90 * radialFade;
    g += cloud * 48 + Math.max(0, neb2 - 0.48) * 35 * radialFade;
    b += cloud * 195 + Math.max(0, neb2 - 0.42) * 120 * radialFade;
    const star = starBrightness(nx, dy, nz, 88);
    r += star * 245; g += star * 235; b += star * 255;
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  if (preset === "night_stars") {
    const t = Math.max(0, dy);
    let r = 6 + 14 * Math.pow(1 - t, 3.0);
    let g = 9 + 20 * Math.pow(1 - t, 2.8);
    let b = 18 + 38 * Math.pow(1 - t, 2.4);
    if (dy < 0) {
      const gt = Math.min(1, -dy * 3);
      r = r * (1 - gt) + 5 * gt;
      g = g * (1 - gt) + 7 * gt;
      b = b * (1 - gt) + 12 * gt;
    }
    const mw = Math.max(0, fbm3(nx * 2.2 + 1.1, dy * 3.0, nz * 2.2 + 2.2) - 0.44) * 1.4 * Math.max(0, dy);
    r += mw * 32; g += mw * 44; b += mw * 78;
    const star = starBrightness(nx, dy, nz, 96);
    r += star * 255; g += star * 250; b += star * 255;
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  if (preset === "sunset_vapor") {
    let r, g, b;
    if (dy >= 0) {
      const h = Math.pow(1 - dy, 2.4);
      const mid = Math.pow(1 - Math.abs(dy - 0.24) * 2.2, 2);
      r = 34 + 220 * h + Math.max(0, mid) * 35;
      g = 22 + 108 * Math.pow(1 - dy, 3.4) + Math.max(0, mid) * 16;
      b = 76 + 110 * (1 - dy) - 35 * Math.pow(1 - dy, 5);
      const wisp = fbm3(nx * 3.2, dy * 6.5, nz * 3.2);
      const band = Math.max(0, wisp - 0.45) * Math.pow(1 - dy, 1.5) * 130 * radialFade;
      r += band * 1.1; g += band * 0.55; b += band * 0.4;
    } else {
      const gt = Math.min(1, -dy * 2.4);
      r = 210 * (1 - gt) + 28 * gt;
      g = 96 * (1 - gt) + 18 * gt;
      b = 112 * (1 - gt) + 42 * gt;
    }
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  if (preset === "anime_blue") {
    let r, g, b;
    if (dy >= 0) {
      const t = Math.pow(dy, 0.65);
      r = 195 * (1 - t) + 36 * t;
      g = 232 * (1 - t) + 132 * t;
      b = 255 * (1 - t) + 242 * t;
      const puff = fbm3(nx * 3.4 + 2.0, dy * 4.5 + 1.0, nz * 3.4 - 1.5);
      const c = Math.max(0, puff - 0.50) * 2.6 * Math.max(0, 1 - dy * 1.35) * radialFade;
      r += c * 140; g += c * 115; b += c * 95;
    } else {
      const gt = Math.min(1, -dy * 2.5);
      r = 195 * (1 - gt) + 105 * gt;
      g = 232 * (1 - gt) + 168 * gt;
      b = 255 * (1 - gt) + 215 * gt;
    }
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  if (preset === "aurora_borealis") {
    const t = Math.max(0, dy);
    let r = 8 + 14 * Math.pow(1 - t, 2.5);
    let g = 15 + 32 * Math.pow(1 - t, 2.2);
    let b = 26 + 48 * Math.pow(1 - t, 2.0);
    if (dy > -0.05) {
      const wave = fbm3(nx * 3.8 + 7.1, dy * 1.8, nz * 3.8 - 3.3);
      const ribbon = Math.exp(-Math.pow((wave - 0.52) * 9.5, 2)) * Math.max(0, Math.sin(Math.max(0, dy) * Math.PI)) * radialFade;
      r += ribbon * 35;
      g += ribbon * 215;
      b += ribbon * 165;
    }
    const star = starBrightness(nx, dy, nz, 90);
    r += star * 240; g += star * 255; b += star * 250;
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  if (preset === "crimson_eclipse") {
    const t = Math.max(0, dy);
    let r = 22 + 128 * Math.pow(1 - t, 2.6);
    let g = 6 + 22 * Math.pow(1 - t, 3.2);
    let b = 12 + 34 * Math.pow(1 - t, 2.8);
    const smoke = fbm3(nx * 2.8, dy * 3.2, nz * 2.8);
    const glow = Math.max(0, smoke - 0.43) * 1.9 * Math.max(0, 1 - Math.abs(dy) * 1.1) * radialFade;
    r += glow * 150; g += glow * 26; b += glow * 38;
    const star = starBrightness(nx, dy, nz, 82) * 0.7;
    r += star * 255; g += star * 195; b += star * 200;
    return [clampByte(r), clampByte(g), clampByte(b)];
  }

  // Fallback sky
  return [110, 170, 225];
}

function generateSkyboxBuffers(preset, customEquirect = null) {
  const size = 512; // 512x512 with 10 DXT1 mipmaps = 174,904 bytes per face (matches Roblox indoor512/sky512 engine spec)
  const faces = ["bk", "dn", "ft", "lf", "rt", "up"];
  const result = {};

  for (const face of faces) {
    const rgba = new Uint8Array(size * size * 4);
    for (let y = 0; y < size; y++) {
      const v = 1 - ((y + 0.5) / size) * 2;
      for (let x = 0; x < size; x++) {
        const u = ((x + 0.5) / size) * 2 - 1;
        const [dx, dy, dz] = faceRayDirection(face, u, v);
        let r, g, b;

        if (customEquirect) {
          // Seamless 360 equirectangular projection from user's uploaded image!
          const lon = Math.atan2(dx, dz); // [-PI, PI]
          const lat = Math.asin(Math.max(-1, Math.min(1, dy))); // [-PI/2, PI/2]
          const iu = ((lon / (2 * Math.PI)) + 0.5) * (customEquirect.width - 1);
          const iv = (0.5 - (lat / Math.PI)) * (customEquirect.height - 1);
          const sx = Math.max(0, Math.min(customEquirect.width - 1, Math.round(iu)));
          const sy = Math.max(0, Math.min(customEquirect.height - 1, Math.round(iv)));
          const sIdx = (sy * customEquirect.width + sx) * 4;
          r = customEquirect.data[sIdx];
          g = customEquirect.data[sIdx + 1];
          b = customEquirect.data[sIdx + 2];
        } else {
          [r, g, b] = sampleProceduralSky(preset, dx, dy, dz);
        }

        const idx = (y * size + x) * 4;
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }
    result[face] = encodeDXT1WithMips(size, rgba);
  }
  return result;
}

// Convert uploaded base64 image (PNG/JPG/BMP) via Windows PowerShell System.Drawing
function decodeAndResizeImageWithPS(inputFile, width, height, rawRgbaOutFile, keepPngOutFile = null, autoRobloxCursorHotspot = false) {
  return new Promise((resolve, reject) => {
    const psScript = `
      Add-Type -AssemblyName System.Drawing
      $src = [System.Drawing.Bitmap]::FromFile('${inputFile.replace(/'/g, "''")}')
      $bmp = New-Object System.Drawing.Bitmap(${width}, ${height}, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
      $g.Clear([System.Drawing.Color]::Transparent)
      $isAlreadyRoblox64 = $false
      if (${autoRobloxCursorHotspot ? "$true" : "$false"} -and $src.Width -eq 64 -and $src.Height -eq 64) {
        $topLeftInk = 0
        for ($yy = 0; $yy -lt 26; $yy++) {
          for ($xx = 0; $xx -lt 26; $xx++) {
            if ($src.GetPixel($xx, $yy).A -gt 20) { $topLeftInk++ }
          }
        }
        if ($topLeftInk -eq 0) { $isAlreadyRoblox64 = $true }
      }
      if (${autoRobloxCursorHotspot ? "$true" : "$false"} -and (-not $isAlreadyRoblox64)) {
        $g.DrawImage($src, 32, 32, 26, 26)
      } else {
        $g.DrawImage($src, 0, 0, ${width}, ${height})
      }
      $g.Dispose()
      $src.Dispose()
      ${keepPngOutFile ? `$bmp.Save('${keepPngOutFile.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)` : ""}
      ${rawRgbaOutFile ? `
      $rect = New-Object System.Drawing.Rectangle(0, 0, ${width}, ${height})
      $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $bytes = New-Object byte[](${width * height * 4})
      [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
      $bmp.UnlockBits($data)
      for ($i = 0; $i -lt $bytes.Length; $i += 4) {
        $b = $bytes[$i]; $bytes[$i] = $bytes[$i + 2]; $bytes[$i + 2] = $b
      }
      [System.IO.File]::WriteAllBytes('${rawRgbaOutFile.replace(/'/g, "''")}', $bytes)
      ` : ""}
      $bmp.Dispose()
    `;
    execFile("powershell.exe", ["-NoProfile", "-Command", psScript], { timeout: 25000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve();
    });
  });
}

// ============================================================================
// 4. BACKUP, APPLY & RESTORE MODS TO ROBLOX & EXTERNAL BOOTSTRAPPERS
// ============================================================================
const CURSOR_REL_PATHS = [
  "content/textures/Cursors/KeyboardMouse/ArrowCursor.png",
  "content/textures/Cursors/KeyboardMouse/ArrowFarCursor.png",
  "content/textures/Cursors/KeyboardMouse/ArrowCursorDecalDrag.png",
  "content/textures/Cursors/KeyboardMouse/IBeamCursor.png",
  "content/textures/ArrowCursor.png",
  "content/textures/ArrowFarCursor.png",
  "content/textures/ArrowCursorDecalDrag.png"
];

const SHIFTLOCK_REL_PATHS = [
  "content/textures/MouseLockedCursor.png"
];

const SKY_FACES = ["bk", "dn", "ft", "lf", "rt", "up"];
const SKY_REL_PATHS = SKY_FACES.map(f => `PlatformContent/pc/textures/sky/sky512_${f}.tex`);
const INDOOR_SKY_REL_PATHS = SKY_FACES.map(f => `PlatformContent/pc/textures/sky/indoor512_${f}.tex`);
const FFLAG_REL_PATH = "ClientSettings/ClientAppSettings.json";

function ensureOriginalBackup(baseDir, backupNamespace, relPaths) {
  const nsDir = path.join(BACKUP_DIR, backupNamespace);
  for (const rel of relPaths) {
    const src = path.join(baseDir, rel);
    const dst = path.join(nsDir, rel);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

function writeTargetFile(baseDir, relPath, buf) {
  const target = path.join(baseDir, relPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buf);
}

function restoreOrRemoveTarget(baseDir, backupNamespace, relPaths, removeIfNoBackup = false) {
  const nsDir = path.join(BACKUP_DIR, backupNamespace);
  for (const rel of relPaths) {
    const bak = path.join(nsDir, rel);
    const target = path.join(baseDir, rel);
    if (fs.existsSync(bak)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(bak, target);
    } else if (removeIfNoBackup && fs.existsSync(target)) {
      try { fs.unlinkSync(target); } catch {}
    }
  }
}

function buildFastFlagsObject(ff, customFF) {
  const out = {};
  if (ff.fpsLimit && ff.fpsLimit !== "default") {
    const fps = Number(ff.fpsLimit);
    if (Number.isFinite(fps) && fps > 0) {
      out.DFIntTaskSchedulerTargetFps = fps;
    }
  }
  if (ff.lightingTech === "voxel") {
    out.DFFlagDebugRenderForceTechnologyVoxel = true;
  } else if (ff.lightingTech === "shadowmap") {
    out.FFlagDebugForceFutureIsBrightPhase2 = true;
  } else if (ff.lightingTech === "future") {
    out.FFlagDebugForceFutureIsBrightPhase3 = true;
  }
  if (ff.disableShadows) {
    out.FIntRenderShadowIntensity = 0;
  }
  if (ff.disablePostFx) {
    out.FFlagDisablePostFx = true;
  }
  if (ff.removeGrass) {
    out.FIntFRMMinGrassDistance = 0;
    out.FIntFRMMaxGrassDistance = 0;
    out.FIntRenderGrassDetailStrands = 0;
  }
  if (ff.lowTextures) {
    out.DFFlagTextureQualityOverrideEnabled = true;
    out.DFIntTextureQualityOverride = 1;
  }
  if (ff.msaa && ff.msaa !== "default") {
    out.FIntDebugForceMSAASamples = Number(ff.msaa);
  }
  if (customFF && typeof customFF === "object") {
    for (const [k, v] of Object.entries(customFF)) {
      if (k.trim()) out[k.trim()] = v;
    }
  }
  return out;
}

async function applyAllMods() {
  const install = detectRobloxInstallations();
  const appliedTargets = [];

  // Prepare Cursor buffers if non-default
  let cursorArrowBuf = null, cursorFarBuf = null, cursorIBeamBuf = null;
  if (config.cursor && config.cursor !== "default") {
    const customCursorPng = path.join(CUSTOM_DIR, "cursor-64.png");
    if (config.cursor === "custom" && fs.existsSync(customCursorPng)) {
      cursorArrowBuf = fs.readFileSync(customCursorPng);
      cursorFarBuf = cursorArrowBuf;
      cursorIBeamBuf = generateCursorPNG("white_minimal", "ibeam");
    } else {
      cursorArrowBuf = generateCursorPNG(config.cursor, "arrow");
      cursorFarBuf = generateCursorPNG(config.cursor, "far");
      cursorIBeamBuf = generateCursorPNG(config.cursor, "ibeam");
    }
  }

  // Prepare ShiftLock buffer if non-default
  let shiftlockBuf = null;
  if (config.shiftlock && config.shiftlock !== "default") {
    const customShiftPng = path.join(CUSTOM_DIR, "shiftlock-32.png");
    if (config.shiftlock === "custom" && fs.existsSync(customShiftPng)) {
      shiftlockBuf = fs.readFileSync(customShiftPng);
    } else {
      shiftlockBuf = generateShiftlockPNG(config.shiftlock);
    }
  }

  // Prepare Skybox DXT1 .tex buffers if non-default
  let skyBuffers = null;
  if (config.sky && config.sky !== "default") {
    const customSkyRaw = path.join(CUSTOM_DIR, "sky-equirect.rgba");
    if (config.sky === "custom" && fs.existsSync(customSkyRaw)) {
      const raw = fs.readFileSync(customSkyRaw);
      skyBuffers = generateSkyboxBuffers("custom", { width: 1024, height: 512, data: raw });
    } else {
      skyBuffers = generateSkyboxBuffers(config.sky);
    }
  }

  // Prepare FastFlags JSON
  const fflagsObj = buildFastFlagsObject(config.fastFlags || {}, config.customFastFlags || {});
  const hasFastFlags = Object.keys(fflagsObj).length > 0;
  const fflagsBuf = Buffer.from(JSON.stringify(fflagsObj, null, 2), "utf8");

  // 1) Always write to ClassicStrap's own ClassicStrapMods directory
  if (cursorArrowBuf) {
    for (const rel of CURSOR_REL_PATHS) {
      const buf = rel.endsWith("IBeamCursor.png") ? cursorIBeamBuf :
        rel.endsWith("ArrowFarCursor.png") ? cursorFarBuf : cursorArrowBuf;
      writeTargetFile(MODS_DIR, rel, buf);
    }
  } else {
    restoreOrRemoveTarget(MODS_DIR, "classicstrap-empty", CURSOR_REL_PATHS, true);
  }

  if (shiftlockBuf) {
    for (const rel of SHIFTLOCK_REL_PATHS) writeTargetFile(MODS_DIR, rel, shiftlockBuf);
  } else {
    restoreOrRemoveTarget(MODS_DIR, "classicstrap-empty", SHIFTLOCK_REL_PATHS, true);
  }

  if (skyBuffers) {
    for (const f of SKY_FACES) {
      writeTargetFile(MODS_DIR, `PlatformContent/pc/textures/sky/sky512_${f}.tex`, skyBuffers[f]);
      if (config.applyIndoorSky) {
        writeTargetFile(MODS_DIR, `PlatformContent/pc/textures/sky/indoor512_${f}.tex`, skyBuffers[f]);
      }
    }
  } else {
    restoreOrRemoveTarget(MODS_DIR, "classicstrap-empty", [...SKY_REL_PATHS, ...INDOOR_SKY_REL_PATHS], true);
  }

  if (hasFastFlags) {
    writeTargetFile(MODS_DIR, FFLAG_REL_PATH, fflagsBuf);
  } else {
    restoreOrRemoveTarget(MODS_DIR, "classicstrap-empty", [FFLAG_REL_PATH], true);
  }
  appliedTargets.push("ClassicStrapMods");

  // 2) Apply to ALL detected Roblox Version folders (with automatic pristine backup!)
  for (const ver of install.allVersions) {
    const ns = `rblx-${ver.source}-${ver.versionName}`;
    ensureOriginalBackup(ver.dir, ns, [
      ...CURSOR_REL_PATHS,
      ...SHIFTLOCK_REL_PATHS,
      ...SKY_REL_PATHS,
      ...INDOOR_SKY_REL_PATHS,
      FFLAG_REL_PATH
    ]);

    if (cursorArrowBuf) {
      for (const rel of CURSOR_REL_PATHS) {
        const buf = rel.endsWith("IBeamCursor.png") ? cursorIBeamBuf :
          rel.endsWith("ArrowFarCursor.png") ? cursorFarBuf : cursorArrowBuf;
        writeTargetFile(ver.dir, rel, buf);
      }
    } else {
      restoreOrRemoveTarget(ver.dir, ns, CURSOR_REL_PATHS, false);
    }

    if (shiftlockBuf) {
      for (const rel of SHIFTLOCK_REL_PATHS) writeTargetFile(ver.dir, rel, shiftlockBuf);
    } else {
      restoreOrRemoveTarget(ver.dir, ns, SHIFTLOCK_REL_PATHS, false);
    }

    if (skyBuffers) {
      for (const f of SKY_FACES) {
        writeTargetFile(ver.dir, `PlatformContent/pc/textures/sky/sky512_${f}.tex`, skyBuffers[f]);
        if (config.applyIndoorSky) {
          writeTargetFile(ver.dir, `PlatformContent/pc/textures/sky/indoor512_${f}.tex`, skyBuffers[f]);
        } else {
          restoreOrRemoveTarget(ver.dir, ns, [`PlatformContent/pc/textures/sky/indoor512_${f}.tex`], false);
        }
      }
    } else {
      restoreOrRemoveTarget(ver.dir, ns, [...SKY_REL_PATHS, ...INDOOR_SKY_REL_PATHS], false);
    }

    if (hasFastFlags) {
      writeTargetFile(ver.dir, FFLAG_REL_PATH, fflagsBuf);
    } else {
      restoreOrRemoveTarget(ver.dir, ns, [FFLAG_REL_PATH], true);
    }

    appliedTargets.push(`${ver.source}/${ver.versionName}`);
  }

  // 3) Sync into external strap mod folders (e.g. VoidstrapMods) if enabled, so launching via roblox-player: keeps our mods!
  if (config.syncExternalStraps) {
    for (const ext of install.externalModDirs) {
      const ns = `ext-${ext.name}`;
      ensureOriginalBackup(ext.dir, ns, [
        ...CURSOR_REL_PATHS,
        ...SHIFTLOCK_REL_PATHS,
        ...SKY_REL_PATHS,
        ...INDOOR_SKY_REL_PATHS,
        FFLAG_REL_PATH
      ]);

      if (cursorArrowBuf) {
        for (const rel of CURSOR_REL_PATHS) {
          const buf = rel.endsWith("IBeamCursor.png") ? cursorIBeamBuf :
            rel.endsWith("ArrowFarCursor.png") ? cursorFarBuf : cursorArrowBuf;
          writeTargetFile(ext.dir, rel, buf);
        }
      } else {
        // Remove modded cursor from VoidstrapMods so Roblox uses its restored original cursor!
        for (const rel of CURSOR_REL_PATHS) {
          const p = path.join(ext.dir, rel);
          if (fs.existsSync(p)) try { fs.unlinkSync(p); } catch {}
        }
      }

      if (shiftlockBuf) {
        for (const rel of SHIFTLOCK_REL_PATHS) writeTargetFile(ext.dir, rel, shiftlockBuf);
      } else {
        for (const rel of SHIFTLOCK_REL_PATHS) {
          const p = path.join(ext.dir, rel);
          if (fs.existsSync(p)) try { fs.unlinkSync(p); } catch {}
        }
      }

      if (skyBuffers) {
        for (const f of SKY_FACES) {
          writeTargetFile(ext.dir, `PlatformContent/pc/textures/sky/sky512_${f}.tex`, skyBuffers[f]);
          if (config.applyIndoorSky) {
            writeTargetFile(ext.dir, `PlatformContent/pc/textures/sky/indoor512_${f}.tex`, skyBuffers[f]);
          }
        }
      } else {
        for (const rel of [...SKY_REL_PATHS, ...INDOOR_SKY_REL_PATHS]) {
          const p = path.join(ext.dir, rel);
          if (fs.existsSync(p)) try { fs.unlinkSync(p); } catch {}
        }
      }

      writeTargetFile(ext.dir, FFLAG_REL_PATH, Buffer.from(JSON.stringify(fflagsObj, null, 2), "utf8"));
      appliedTargets.push(`${ext.name}Mods`);
    }
  }

  return {
    ok: true,
    appliedTargets,
    activeFastFlagsCount: Object.keys(fflagsObj).length,
    fastFlagsPreview: fflagsObj
  };
}

// ============================================================================
// 5. AUTOMATIC ROBLOX LOG SCANNER + PUBLIC ROBLOX METADATA FETCHER
// ============================================================================
function httpsGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        "Accept": "application/json",
        "User-Agent": "ClassicStrapLauncher/1.0"
      },
      timeout: 8000
    }, (res) => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("Timeout")); });
  });
}

function scanPlayedGamesFromLogs() {
  const logsDir = path.join(process.env.LOCALAPPDATA || "", "Roblox", "logs");
  const found = new Map(); // placeId -> { placeId, lastPlayedMs, sessions, totalSeconds }
  if (!fs.existsSync(logsDir)) return found;

  let files = [];
  try {
    files = fs.readdirSync(logsDir)
      .filter(f => f.endsWith(".log") && f.includes("Player") && !f.includes("CrashHandler"))
      .map(f => {
        const full = path.join(logsDir, f);
        const st = fs.statSync(full);
        return { name: f, full, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.ctimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 60);
  } catch {
    return found;
  }

  const joinRegex = /Joining game '[0-9a-f-]+' place (\d+)/gi;
  const loadRegex = /placeid:(\d+)/gi;

  for (const file of files) {
    let content = "";
    try {
      content = fs.readFileSync(file.full, "utf8");
    } catch {
      continue;
    }

    const sessionDurationSec = Math.max(30, Math.min(3600 * 6, Math.round((file.mtimeMs - file.birthtimeMs) / 1000)));
    const placesInThisLog = new Set();
    let m;
    while ((m = joinRegex.exec(content)) !== null) {
      placesInThisLog.add(m[1]);
    }
    if (placesInThisLog.size === 0) {
      while ((m = loadRegex.exec(content)) !== null) {
        placesInThisLog.add(m[1]);
      }
    }

    const perPlaceSec = placesInThisLog.size > 0 ? Math.round(sessionDurationSec / placesInThisLog.size) : 0;
    for (const pid of placesInThisLog) {
      if (!/^\d{4,}$/.test(pid)) continue;
      const prev = found.get(pid) || { placeId: pid, lastPlayedMs: 0, sessions: 0, totalSeconds: 0 };
      prev.lastPlayedMs = Math.max(prev.lastPlayedMs, file.mtimeMs);
      prev.sessions += 1;
      prev.totalSeconds += perPlaceSec;
      found.set(pid, prev);
    }
  }
  return found;
}

async function enrichGamesMetadata(placeIds) {
  const missing = placeIds.filter(pid => {
    const c = gameCache[pid];
    return !c || !c.universeId || (Date.now() - (c.fetchedAt || 0) > 1000 * 60 * 30);
  });

  if (missing.length === 0) return;

  // Step 1: Resolve universeId for each placeId
  const universeToPlace = new Map();
  await Promise.all(missing.map(async (pid) => {
    try {
      let uid = gameCache[pid]?.universeId;
      if (!uid) {
        const uData = await httpsGetJson(`https://apis.roblox.com/universes/v1/places/${pid}/universe`);
        uid = uData?.universeId;
      }
      if (uid) {
        universeToPlace.set(String(uid), pid);
        gameCache[pid] = Object.assign(gameCache[pid] || {}, { placeId: pid, universeId: uid });
      }
    } catch {}
  }));

  const universeIds = Array.from(universeToPlace.keys());
  if (universeIds.length === 0) return;

  // Step 2: Batch fetch game details, votes, icons, and 16:9 thumbnails
  const uCsv = universeIds.slice(0, 50).join(",");
  try {
    const [gamesRes, votesRes, iconsRes, thumbsRes] = await Promise.all([
      httpsGetJson(`https://games.roblox.com/v1/games?universeIds=${uCsv}`).catch(() => null),
      httpsGetJson(`https://games.roblox.com/v1/games/votes?universeIds=${uCsv}`).catch(() => null),
      httpsGetJson(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${uCsv}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`).catch(() => null),
      httpsGetJson(`https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${uCsv}&countPerUniverse=1&defaults=true&size=768x432&format=Png&isCircular=false`).catch(() => null)
    ]);

    for (const g of gamesRes?.data || []) {
      const pid = universeToPlace.get(String(g.id));
      if (!pid) continue;
      gameCache[pid] = Object.assign(gameCache[pid] || {}, {
        name: g.name,
        description: g.description || "",
        creatorName: g.creator?.name || "Roblox Creator",
        playing: g.playing || 0,
        visits: g.visits || 0,
        maxPlayers: g.maxPlayers || 0,
        updated: g.updated || "",
        fetchedAt: Date.now()
      });
    }

    for (const v of votesRes?.data || []) {
      const pid = universeToPlace.get(String(v.id));
      if (!pid) continue;
      const total = (v.upVotes || 0) + (v.downVotes || 0);
      const rating = total > 0 ? Math.round((v.upVotes / total) * 100) : null;
      gameCache[pid] = Object.assign(gameCache[pid] || {}, {
        upVotes: v.upVotes || 0,
        downVotes: v.downVotes || 0,
        rating
      });
    }

    for (const ic of iconsRes?.data || []) {
      const pid = universeToPlace.get(String(ic.targetId));
      if (pid && ic.imageUrl) {
        gameCache[pid] = Object.assign(gameCache[pid] || {}, { iconUrl: ic.imageUrl });
      }
    }

    for (const th of thumbsRes?.data || []) {
      const pid = universeToPlace.get(String(th.universeId));
      const img = th.thumbnails?.[0]?.imageUrl;
      if (pid && img) {
        gameCache[pid] = Object.assign(gameCache[pid] || {}, { bannerUrl: img });
      }
    }

    writeJson(CACHE_PATH, gameCache);
  } catch {}
}

// Different placeIds can belong to the same Roblox experience (one universeId) —
// e.g. teleport/update places show up in Roblox logs as separate ids. Collapse
// such entries into a single library game and merge their play stats.
function dedupeLibraryItems(items) {
  const groups = new Map();
  for (const item of items) {
    const key = item.universeId ? `u:${item.universeId}` : `p:${item.placeId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  const merged = [];
  const droppedPlaceIds = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      merged.push(group[0]);
      continue;
    }
    // Representative: pinned first, then the most played, then the most recent.
    group.sort((a, b) =>
      (Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))) ||
      ((b.sessions || 0) - (a.sessions || 0)) ||
      ((b.lastPlayedMs || 0) - (a.lastPlayedMs || 0)) ||
      String(a.placeId).localeCompare(String(b.placeId))
    );
    const rep = Object.assign({}, group[0]);
    let sessions = 0;
    let totalSeconds = 0;
    let lastPlayedMs = 0;
    let pinned = false;
    for (const g of group) {
      sessions += Number(g.sessions) || 0;
      totalSeconds += Number(g.totalSeconds) || 0;
      lastPlayedMs = Math.max(lastPlayedMs, Number(g.lastPlayedMs) || 0);
      pinned = pinned || Boolean(g.pinned);
      if (g.placeId !== rep.placeId) droppedPlaceIds.push(g.placeId);
    }
    rep.sessions = sessions;
    rep.totalSeconds = totalSeconds;
    rep.lastPlayedMs = lastPlayedMs;
    rep.pinned = pinned;
    merged.push(rep);
  }

  return { items: merged, droppedPlaceIds };
}

async function getFullLibrary() {
  const hidden = new Set(libraryState.hiddenPlaceIds || []);
  const logGames = scanPlayedGamesFromLogs();
  let changed = false;

  for (const [pid, info] of logGames.entries()) {
    if (hidden.has(pid)) continue;
    const existing = libraryState.games[pid];
    if (!existing) {
      libraryState.games[pid] = {
        placeId: pid,
        addedFrom: "logs",
        pinned: false,
        lastPlayedMs: info.lastPlayedMs,
        sessions: info.sessions,
        totalSeconds: info.totalSeconds
      };
      changed = true;
    } else {
      existing.lastPlayedMs = Math.max(existing.lastPlayedMs || 0, info.lastPlayedMs);
      existing.sessions = Math.max(existing.sessions || 1, info.sessions);
      existing.totalSeconds = Math.max(existing.totalSeconds || 0, info.totalSeconds);
    }
  }

  if (changed) writeJson(LIBRARY_PATH, libraryState);

  const allPlaceIds = Object.keys(libraryState.games).filter(pid => !hidden.has(pid));
  await enrichGamesMetadata(allPlaceIds);

  const items = allPlaceIds.map(pid => {
    const item = libraryState.games[pid];
    const meta = gameCache[pid] || {};
    return {
      placeId: pid,
      universeId: meta.universeId || null,
      name: meta.name || item.fallbackTitle || `Place ${pid}`,
      creatorName: meta.creatorName || "Roblox",
      description: meta.description || "Игра из твоей истории подключений Roblox. Нажми «Играть», чтобы подключиться напрямую через клиент Roblox.",
      playing: meta.playing ?? null,
      visits: meta.visits ?? null,
      rating: meta.rating ?? null,
      iconUrl: meta.iconUrl || null,
      bannerUrl: meta.bannerUrl || null,
      pinned: Boolean(item.pinned),
      addedFrom: item.addedFrom || "logs",
      lastPlayedMs: item.lastPlayedMs || item.addedAtMs || 0,
      sessions: item.sessions || 0,
      totalSeconds: item.totalSeconds || 0
    };
  });

  // Collapse duplicates of the same Roblox experience (same universeId) into one card,
  // remember dropped placeIds so the log scanner does not bring them back next time.
  const deduped = dedupeLibraryItems(items);
  if (deduped.droppedPlaceIds.length > 0) {
    if (!Array.isArray(libraryState.hiddenPlaceIds)) libraryState.hiddenPlaceIds = [];
    for (const item of deduped.items) {
      const rec = libraryState.games[item.placeId];
      if (!rec) continue;
      rec.sessions = Math.max(rec.sessions || 0, item.sessions || 0);
      rec.totalSeconds = Math.max(rec.totalSeconds || 0, item.totalSeconds || 0);
      rec.lastPlayedMs = Math.max(rec.lastPlayedMs || 0, item.lastPlayedMs || 0);
      rec.pinned = Boolean(item.pinned);
    }
    for (const pid of deduped.droppedPlaceIds) {
      delete libraryState.games[pid];
      if (!libraryState.hiddenPlaceIds.includes(pid)) libraryState.hiddenPlaceIds.push(pid);
    }
    writeJson(LIBRARY_PATH, libraryState);
  }

  const finalItems = deduped.items;
  finalItems.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return (b.lastPlayedMs || 0) - (a.lastPlayedMs || 0);
  });

  return finalItems;
}

// ============================================================================
// 6. CLASSICSTRAP-OWNED ROBLOX PLAYER, SHELL HANDLER & DIRECT LAUNCH HELPERS
// ============================================================================
// ClassicStrap keeps its own copy of the Roblox Player build in
// %LOCALAPPDATA%\ClassicStrap\Versions\<version> so launching never depends on
// Voidstrap.exe (or any other bootstrapper). The copy is seeded from the newest
// installed Roblox build (official Roblox first if present, otherwise any
// installed bootstrapper build) and refreshed when Roblox ships an update.
function detectClassicStrapMirrorSource(install) {
  const ext = install.allVersions.filter(v => v.source !== "ClassicStrap");
  ext.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return ext[0] || null;
}

function seedClassicStrapPlayerFromSource(src, targetDir) {
  const tmpDir = `${targetDir}.copying-${process.pid}`;
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });

  try {
    fs.cpSync(src.dir, tmpDir, {
      recursive: true,
      preserveTimestamps: true,
      filter: (source) => {
        const rel = path.relative(src.dir, source);
        if (rel && !rel.includes(path.sep) && /^\.(voidstrap|bloxstrap|fishstrap)/i.test(path.basename(source))) {
          return false;
        }
        return true;
      }
    });

    // The source folder may already contain mods applied by ClassicStrap (or by another
    // bootstrapper earlier). Overlay the pristine originals we saved in backups so
    // the new ClassicStrap player folder is born clean, then mods are applied on top.
    const backupNs = path.join(BACKUP_DIR, `rblx-${src.source}-${src.versionName}`);
    if (fs.existsSync(backupNs)) {
      fs.cpSync(backupNs, tmpDir, { recursive: true, force: true });
    }

    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.renameSync(tmpDir, targetDir);
    // Drop legacy Voidstrap/Bloxstrap metadata if the source was a third-party build.
    for (const stale of [".voidstrap-files", ".voidstrap-managed", ".bloxstrap-files", ".bloxstrap-managed"]) {
      try { fs.rmSync(path.join(targetDir, stale), { force: true }); } catch {}
    }
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

function ensureClassicStrapPlayer() {
  const install = detectRobloxInstallations();
  const classicstrapVersions = install.allVersions
    .filter(v => v.source === "ClassicStrap")
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  const classicstrap = classicstrapVersions[0] || null;
  const src = detectClassicStrapMirrorSource(install);

  let meta = null;
  try { meta = JSON.parse(fs.readFileSync(PLAYER_META_PATH, "utf8")); } catch {}

  if (!classicstrap) {
    if (!src) {
      return { ok: false, installed: false, reason: "Клиент Roblox Player не найден ни в одной установке" };
    }
    const targetDir = path.join(PLAYER_DIR, src.versionName);
    seedClassicStrapPlayerFromSource(src, targetDir);
    meta = {
      versionName: src.versionName,
      source: src.source,
      sourceDir: src.dir,
      sourceMtimeMs: src.mtimeMs,
      copiedAt: Date.now()
    };
    writeJson(PLAYER_META_PATH, meta);
    return {
      ok: true, installed: true, freshlyCopied: true,
      dir: targetDir, versionName: src.versionName, copiedFrom: src.source
    };
  }

  const lastMirroredMtime = meta && meta.versionName === classicstrap.versionName
    ? Number(meta.sourceMtimeMs) || 0
    : 0;

  // A newer Roblox build appeared on disk (official install or another bootstrapper update)
  if (src && src.mtimeMs > lastMirroredMtime + 60 * 1000) {
    const targetDir = path.join(PLAYER_DIR, src.versionName);
    seedClassicStrapPlayerFromSource(src, targetDir);
    for (const ov of classicstrapVersions) {
      if (ov.dir !== targetDir) {
        try { fs.rmSync(ov.dir, { recursive: true, force: true }); } catch {}
      }
    }
    meta = {
      versionName: src.versionName,
      source: src.source,
      sourceDir: src.dir,
      sourceMtimeMs: src.mtimeMs,
      copiedAt: Date.now()
    };
    writeJson(PLAYER_META_PATH, meta);
    return {
      ok: true, installed: true, freshlyCopied: true,
      dir: targetDir, versionName: src.versionName, copiedFrom: src.source
    };
  }

  if (!meta || meta.versionName !== classicstrap.versionName) {
    writeJson(PLAYER_META_PATH, {
      versionName: classicstrap.versionName,
      source: "ClassicStrap",
      sourceDir: classicstrap.dir,
      sourceMtimeMs: classicstrap.mtimeMs,
      copiedAt: Date.now()
    });
  }
  return { ok: true, installed: true, freshlyCopied: false, dir: classicstrap.dir, versionName: classicstrap.versionName };
}

function prepareClassicStrapPlayerSafe() {
  try {
    const ensured = ensureClassicStrapPlayer();
    if (!ensured.installed) console.warn("[ClassicStrap] player not prepared:", ensured.reason);
    return ensured;
  } catch (err) {
    console.error("[ClassicStrap] player prepare failed:", err.message);
    return null;
  }
}

function runRegistryAction(action) {
  const args = [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", REGISTRY_SCRIPT,
    "-Action", action,
    "-BackupPath", HANDLER_BACKUP_PATH
  ];
  if (action === "register") args.push("-ExePath", SHELL_EXE);
  const out = execFileSync("powershell.exe", args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000
  });
  const text = String(out || "").trim();
  const start = text.indexOf("{");
  if (start < 0) throw new Error("Нет ответа от реестра Windows");
  return JSON.parse(text.slice(start));
}

function getShellStatus() {
  let reg = { ok: false, protocols: {}, backupAvailable: false };
  let registryError = null;
  try {
    reg = runRegistryAction("status");
  } catch (err) {
    registryError = err.message || String(err);
  }
  const protocols = reg.protocols || {};
  let backup = null;
  try {
    if (fs.existsSync(HANDLER_BACKUP_PATH)) {
      backup = JSON.parse(fs.readFileSync(HANDLER_BACKUP_PATH, "utf8"));
    }
  } catch {}
  const kinds = Object.values(protocols).map(p => p && p.kind);
  return {
    exePath: SHELL_EXE,
    exeExists: fs.existsSync(SHELL_EXE),
    handlerActive: kinds.length > 0 && kinds.every(k => k === "classicstrap"),
    handlerRegistered: kinds.some(k => k === "classicstrap"),
    protocols,
    backupAvailable: Boolean(backup),
    backup,
    registryError
  };
}

function buildLaunchUri(placeId = null) {
  return placeId && /^\d+$/.test(String(placeId))
    ? `roblox://experiences/start?placeId=${placeId}`
    : `roblox-player:1+launchmode:app`;
}

function launchRobloxDirect(uri) {
  let install = detectRobloxInstallations();
  let player = install.active;

  // Make sure ClassicStrap's own player copy exists before falling back to anything else.
  if (!player || player.source !== "ClassicStrap") {
    prepareClassicStrapPlayerSafe();
    install = detectRobloxInstallations();
    player = install.active;
  }
  if (!player) {
    throw new Error("Roblox Player (RobloxPlayerBeta.exe) не найден. Установи Roblox и попробуй снова.");
  }

  // Launch RobloxPlayerBeta.exe directly with the raw launch URI — exactly like
  // Bloxstrap/Voidstrap do internally, but without any bootstrapper in between.
  const child = spawn(player.exe, [uri], {
    cwd: player.dir,
    detached: true,
    stdio: "ignore"
  });
  child.on("error", (err) => {
    console.error("[ClassicStrap] RobloxPlayerBeta launch error:", err.message);
  });
  child.unref();

  return {
    launched: true,
    uri,
    via: "RobloxPlayerBeta.exe",
    exe: player.exe,
    dir: player.dir,
    source: player.source,
    versionName: player.versionName
  };
}

function openExplorerFolder(targetDir) {
  if (!targetDir || !fs.existsSync(targetDir)) return false;
  const child = spawn("explorer.exe", [targetDir], { detached: true, stdio: "ignore" });
  child.unref();
  return true;
}

// ============================================================================
// 7. HTTP SERVER & REST ROUTES
// ============================================================================
function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": body.length
  });
  res.end(body);
}

function readBodyJson(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        return reject(new Error("Файл слишком большой (макс. 25 МБ)"));
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error("Некорректный JSON запрос"));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

    // Serve UI
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"));
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      });
      return res.end(html);
    }

    // Serve local UI fonts (Source Sans 3, classic Roblox typography)
    const fontMatch = /^\/fonts\/(source-sans-3-(?:latin-ext|cyrillic-ext|cyrillic|latin)\.woff2)$/.exec(url.pathname);
    if (req.method === "GET" && fontMatch) {
      const fontPath = path.join(ROOT_DIR, "fonts", fontMatch[1]);
      if (fs.existsSync(fontPath)) {
        const buf = fs.readFileSync(fontPath);
        res.writeHead(200, {
          "Content-Type": "font/woff2",
          "Content-Length": buf.length,
          "Cache-Control": "public, max-age=86400"
        });
        return res.end(buf);
      }
    }

    // Serve live PNG preview for selected cursor or shiftlock!
    if (req.method === "GET" && url.pathname === "/api/preview/cursor") {
      const preset = url.searchParams.get("preset") || "purple_neon";
      if (preset === "custom" && fs.existsSync(path.join(CUSTOM_DIR, "cursor-64.png"))) {
        const b = fs.readFileSync(path.join(CUSTOM_DIR, "cursor-64.png"));
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
        return res.end(b);
      }
      const png = generateCursorPNG(preset === "default" ? "classic2013" : preset, "arrow", true);
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      return res.end(png);
    }

    if (req.method === "GET" && url.pathname === "/api/preview/shiftlock") {
      const preset = url.searchParams.get("preset") || "cross_purple";
      if (preset === "custom" && fs.existsSync(path.join(CUSTOM_DIR, "shiftlock-32.png"))) {
        const b = fs.readFileSync(path.join(CUSTOM_DIR, "shiftlock-32.png"));
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
        return res.end(b);
      }
      const png = generateShiftlockPNG(preset === "default" ? "dot_white" : preset);
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
      return res.end(png);
    }

    if (req.method === "GET" && url.pathname === "/api/preview/custom-sky") {
      const p = path.join(CUSTOM_DIR, "sky-preview.png");
      if (fs.existsSync(p)) {
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store" });
        return res.end(fs.readFileSync(p));
      }
      return sendJson(res, 404, { ok: false });
    }

    if (req.method === "GET" && url.pathname === "/api/ping") {
      return sendJson(res, 200, { ok: true, app: "ClassicStrap" });
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      const install = detectRobloxInstallations();
      const shell = getShellStatus();
      return sendJson(res, 200, {
        ok: true,
        config,
        hasCustomSky: fs.existsSync(path.join(CUSTOM_DIR, "sky-equirect.rgba")),
        hasCustomCursor: fs.existsSync(path.join(CUSTOM_DIR, "cursor-64.png")),
        hasCustomShiftlock: fs.existsSync(path.join(CUSTOM_DIR, "shiftlock-32.png")),
        roblox: {
          found: Boolean(install.active),
          activeSource: install.active?.source || null,
          activeVersion: install.active?.versionName || null,
          activeDir: install.active?.dir || null,
          playerExe: install.active?.exe || null,
          launchVia: "RobloxPlayerBeta.exe",
          classicPlayerDir: PLAYER_DIR,
          externalStraps: install.externalModDirs.map(d => d.name)
        },
        shell,
        fastFlagsPreview: buildFastFlagsObject(config.fastFlags, config.customFastFlags)
      });
    }

    if (req.method === "POST" && (url.pathname === "/api/handler/register" || url.pathname === "/api/handler/unregister")) {
      const action = url.pathname.endsWith("/register") ? "register" : "unregister";
      if (action === "register" && !fs.existsSync(SHELL_EXE)) {
        return sendJson(res, 400, { ok: false, error: "ClassicStrap.exe не найден рядом с server.js" });
      }
      let regRes;
      try {
        regRes = runRegistryAction(action);
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: `Не удалось изменить обработчик ссылок Windows: ${err.message || err}` });
      }
      const install = detectRobloxInstallations();
      return sendJson(res, 200, {
        ok: true,
        action,
        restored: regRes.restored || 0,
        shell: getShellStatus(),
        roblox: {
          found: Boolean(install.active),
          activeSource: install.active?.source || null,
          activeVersion: install.active?.versionName || null,
          activeDir: install.active?.dir || null,
          playerExe: install.active?.exe || null,
          launchVia: "RobloxPlayerBeta.exe",
          classicPlayerDir: PLAYER_DIR,
          externalStraps: install.externalModDirs.map(d => d.name)
        }
      });
    }

    if (req.method === "GET" && url.pathname === "/api/library") {
      const games = await getFullLibrary();
      return sendJson(res, 200, { ok: true, games });
    }

    if (req.method === "POST" && url.pathname === "/api/library/add") {
      const body = await readBodyJson(req);
      const raw = String(body.input || "").trim();
      const match = raw.match(/^(\d{4,})$/) || raw.match(/roblox\.com\/(?:[a-z]{2}\/)?games\/(\d{4,})/i);
      if (!match) {
        return sendJson(res, 400, { ok: false, error: "Введи корректный PlaceId или ссылку roblox.com/games/..." });
      }
      const placeId = match[1].replace(/^0+(?=\d)/, "");

      if (libraryState.games[placeId]) {
        return sendJson(res, 200, { ok: true, duplicate: true, placeId, games: await getFullLibrary() });
      }

      // A game can have several placeIds (teleports, event/update places). Resolve the
      // universeId first and return the existing card instead of adding a duplicate.
      let incomingUniverseId = gameCache[placeId]?.universeId || null;
      if (!incomingUniverseId) {
        try {
          const uData = await httpsGetJson(`https://apis.roblox.com/universes/v1/places/${placeId}/universe`);
          incomingUniverseId = uData?.universeId || null;
          if (incomingUniverseId) {
            gameCache[placeId] = Object.assign(gameCache[placeId] || {}, { placeId, universeId: incomingUniverseId });
          }
        } catch {}
      }
      if (incomingUniverseId) {
        const existingRep = (await getFullLibrary()).find(g => String(g.universeId) === String(incomingUniverseId));
        if (existingRep) {
          if (!Array.isArray(libraryState.hiddenPlaceIds)) libraryState.hiddenPlaceIds = [];
          if (!libraryState.hiddenPlaceIds.includes(placeId)) {
            libraryState.hiddenPlaceIds.push(placeId);
            writeJson(LIBRARY_PATH, libraryState);
          }
          return sendJson(res, 200, {
            ok: true,
            duplicate: true,
            placeId: existingRep.placeId,
            universeId: incomingUniverseId,
            games: await getFullLibrary()
          });
        }
      }

      // Un-hide if previously removed
      libraryState.hiddenPlaceIds = (libraryState.hiddenPlaceIds || []).filter(id => id !== placeId);

      const slugMatch = raw.match(/roblox\.com\/(?:[a-z]{2}\/)?games\/\d+\/([^/?#]+)/i);
      let fallbackTitle = `Place ${placeId}`;
      if (slugMatch) {
        try { fallbackTitle = decodeURIComponent(slugMatch[1]).replace(/[-_]+/g, " "); } catch {}
      }

      libraryState.games[placeId] = {
        placeId,
        addedFrom: "manual",
        fallbackTitle,
        pinned: false,
        addedAtMs: Date.now(),
        lastPlayedMs: Date.now(),
        sessions: 0,
        totalSeconds: 0
      };
      writeJson(LIBRARY_PATH, libraryState);
      const games = await getFullLibrary();
      return sendJson(res, 200, { ok: true, duplicate: false, placeId, games });
    }

    if (req.method === "POST" && url.pathname === "/api/library/pin") {
      const body = await readBodyJson(req);
      const pid = String(body.placeId || "");
      if (libraryState.games[pid]) {
        libraryState.games[pid].pinned = !libraryState.games[pid].pinned;
        writeJson(LIBRARY_PATH, libraryState);
      }
      return sendJson(res, 200, { ok: true, games: await getFullLibrary() });
    }

    if (req.method === "POST" && url.pathname === "/api/library/remove") {
      const body = await readBodyJson(req);
      const pid = String(body.placeId || "");
      delete libraryState.games[pid];
      if (!libraryState.hiddenPlaceIds.includes(pid)) {
        libraryState.hiddenPlaceIds.push(pid);
      }
      writeJson(LIBRARY_PATH, libraryState);
      return sendJson(res, 200, { ok: true, games: await getFullLibrary() });
    }

    if (req.method === "POST" && url.pathname === "/api/upload-custom") {
      const body = await readBodyJson(req);
      const kind = body.kind; // "sky" | "cursor" | "shiftlock"
      const dataUrl = String(body.dataUrl || "");
      const m = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!m) return sendJson(res, 400, { ok: false, error: "Нужен файл изображения PNG/JPG" });

      const ext = m[1].includes("jpeg") || m[1].includes("jpg") ? "jpg" : "png";
      const rawUpload = path.join(CUSTOM_DIR, `upload-${kind}.${ext}`);
      fs.writeFileSync(rawUpload, Buffer.from(m[2], "base64"));

      if (kind === "sky") {
        await decodeAndResizeImageWithPS(rawUpload, 1024, 512, path.join(CUSTOM_DIR, "sky-equirect.rgba"), path.join(CUSTOM_DIR, "sky-preview.png"));
        config.sky = "custom";
      } else if (kind === "cursor") {
        await decodeAndResizeImageWithPS(rawUpload, 64, 64, null, path.join(CUSTOM_DIR, "cursor-64.png"), true);
        config.cursor = "custom";
      } else if (kind === "shiftlock") {
        await decodeAndResizeImageWithPS(rawUpload, 32, 32, null, path.join(CUSTOM_DIR, "shiftlock-32.png"));
        config.shiftlock = "custom";
      } else {
        return sendJson(res, 400, { ok: false, error: "Неизвестный тип загрузки" });
      }
      writeJson(CONFIG_PATH, config);
      return sendJson(res, 200, { ok: true, kind, config });
    }

    if (req.method === "POST" && url.pathname === "/api/mods/apply") {
      const body = await readBodyJson(req);
      if (body.config && typeof body.config === "object") {
        config = Object.assign({}, DEFAULT_CONFIG, config, body.config);
        config.fastFlags = Object.assign({}, DEFAULT_CONFIG.fastFlags, body.config.fastFlags || config.fastFlags);
        if (body.config.customFastFlags && typeof body.config.customFastFlags === "object") {
          config.customFastFlags = body.config.customFastFlags;
        }
        writeJson(CONFIG_PATH, config);
      }
      const resApply = await applyAllMods();
      return sendJson(res, 200, Object.assign({ config }, resApply));
    }

    if (req.method === "POST" && url.pathname === "/api/mods/reset") {
      config = structuredClone(DEFAULT_CONFIG);
      writeJson(CONFIG_PATH, config);
      const resApply = await applyAllMods();
      return sendJson(res, 200, Object.assign({ config }, resApply));
    }

    if (req.method === "POST" && url.pathname === "/api/launch") {
      const body = await readBodyJson(req);
      if (body.config && typeof body.config === "object") {
        config = Object.assign({}, DEFAULT_CONFIG, config, body.config);
        config.fastFlags = Object.assign({}, DEFAULT_CONFIG.fastFlags, body.config.fastFlags || config.fastFlags);
        writeJson(CONFIG_PATH, config);
      }

      // Make sure ClassicStrap's own Roblox Player copy is present/up-to-date BEFORE applying mods
      const playerPrep = prepareClassicStrapPlayerSafe();

      // 1) Callback from ClassicStrap.exe shell (browser protocol handler or UI hand-off)
      if (body.uri) {
        const uri = String(body.uri);
        if (!/^(roblox-player:|roblox:)/i.test(uri)) {
          return sendJson(res, 400, { ok: false, error: "Некорректная ссылка запуска Roblox (ожидается roblox-player: или roblox://)" });
        }
        let applyResult = null;
        if (!body.skipApply && config.autoApplyOnLaunch) {
          applyResult = await applyAllMods();
        }
        const launchRes = launchRobloxDirect(uri);
        return sendJson(res, 200, { ok: true, launch: launchRes, applyResult, playerPrep });
      }

      // 2) Launch from ClassicStrap UI: apply mods, then hand off to our ClassicStrap.exe shell
      //    which shows the splash and asks the backend to start RobloxPlayerBeta.exe directly.
      const uri = buildLaunchUri(body.placeId || null);
      let applyResult = null;
      if (config.autoApplyOnLaunch || body.applyFirst) {
        applyResult = await applyAllMods();
      }

      let launchRes;
      if (fs.existsSync(SHELL_EXE)) {
        const shellChild = spawn(SHELL_EXE, ["-player", uri, "-skipapply"], {
          cwd: ROOT_DIR,
          detached: true,
          stdio: "ignore"
        });
        shellChild.on("error", (err) => console.error("[ClassicStrap] shell spawn error:", err.message));
        shellChild.unref();
        launchRes = { launched: true, uri, via: "ClassicStrap.exe" };
      } else {
        launchRes = launchRobloxDirect(uri);
      }
      return sendJson(res, 200, { ok: true, launch: launchRes, applyResult, playerPrep });
    }

    if (req.method === "POST" && url.pathname === "/api/open-folder") {
      const body = await readBodyJson(req);
      const install = detectRobloxInstallations();
      const target = body.which === "roblox" && install.active ? install.active.dir : MODS_DIR;
      const opened = openExplorerFolder(target);
      return sendJson(res, 200, { ok: opened, target });
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || "Internal error" });
  }
});

// Prepare ClassicStrap's own Roblox Player copy before accepting requests so the very
// first /api/launch never has to fall back to a third-party bootstrapper binary.
(function bootClassicStrapPlayer() {
  try {
    const ensured = ensureClassicStrapPlayer();
    if (ensured.installed) {
      console.log(`[ClassicStrap] player: ${ensured.dir}${ensured.freshlyCopied ? ` (copied from ${ensured.copiedFrom})` : ""}`);
      if (ensured.freshlyCopied) {
        applyAllMods()
          .then(r => console.log(`[ClassicStrap] mods auto-applied to new player copy: ${(r.appliedTargets || []).join(", ")}`))
          .catch(err => console.error("[ClassicStrap] auto-apply failed:", err.message));
      }
    } else {
      console.warn("[ClassicStrap] player not prepared:", ensured.reason);
    }
  } catch (err) {
    console.error("[ClassicStrap] failed to prepare ClassicStrap player:", err.message);
  }
})();

server.listen(PORT, "127.0.0.1", () => {
  console.log(`ClassicStrap Launcher backend running at http://127.0.0.1:${PORT}`);
});
