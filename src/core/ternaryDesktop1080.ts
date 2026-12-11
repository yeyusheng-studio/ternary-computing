/**
 * ternaryDesktop1080 —— 三进制桌面系统 1080P 版（RGB27 色深 + 壁纸 + 窗口）
 *
 * 池 3¹⁵ = 14,348,907 字（紧凑 Uint16，每格 1 个 9-trit 字）
 *
 * 布局：
 *   0          : 内核 / 系统保留（事件端口、窗口表、光标状态）
 *   20,000     : 壁纸显存 704×1024 = 720,896 格（RGB27，每格 1 像素 9-trit）
 *   740,896    : 窗口 A 显存 352×256 = 90,112 格（应用窗口）
 *   831,008    : 窗口 B 显存 352×256 = 90,112 格
 *   921,120    : 帧缓冲 704×1024 = 720,896 格（合成输出，RGB27）
 *   1,642,016  : 事件端口 + 光标 + 状态
 *
 * 桌面 704×1024（与视频播放器同尺寸，非 1920×1080——池友好 + 复用 RGB27 编码管线）。
 * 壁纸可以来自任意图片（gen-real-demo 管线量化到 RGB27）。
 *
 * 渲染：
 *   桌面合成 = 壁纸打底 → 各可见窗口贴入 → 鼠标光标 3×3 叠加
 *   全部 RGB27（每像素 9 trit，tritsToPixel 直接渲染）
 */

import { PackedTernaryMem } from "./packedTernaryMem.js";
import { toBalancedTernary } from "./ternary.js";

/* ---------- 布局 ---------- */

export const DW = 704, DH = 1024;             // 桌面尺寸
export const WW = 352, WH = 256;              // 窗口尺寸
export const MAX_WIN = 5;

export const DESK1080 = {
  total: 3 ** 15,                              // 14,348,907
  wallpaper: 20_000,                           // 壁纸基址 704×1024 = 720,896 格
  winA: 740_896,                               // 窗口 A 基址 352×256 = 90,112 格
  winB: 831_008,                               // 窗口 B 基址 352×256 = 90,112 格
  fb: 921_120,                                 // 帧缓冲基址 704×1024 = 720,896 格
  events: 1_642_016,                           // 事件端口
  evMouseX: 1_642_016,
  evMouseY: 1_642_017,
  evClick: 1_642_018,
  evKey: 1_642_019,
  evCount: 1_642_020,
  evFocus: 1_642_042,                          // 聚焦窗口（0=A 1=B 2=C）——合成时置顶
  winATable: 1_642_024,                        // 窗口属性（visible/x/y/…）
  winBTable: 1_642_032,
  winCTable: 1_642_048,                        // 窗口 C 属性
  winDTable: 1_642_056,                        // 窗口 D 属性
  winETable: 1_642_072,                        // 窗口 E 属性
  cursorX: 1_642_040,
  cursorY: 1_642_041,
  winC: 1_650_000,                             // 窗口 C 基址 352×256 = 90,112 格
  winD: 1_750_000,                             // 窗口 D 基址 352×256 = 90,112 格
  winE: 1_850_000,                             // 窗口 E 基址 352×256 = 90,112 格
} as const;

export type WinId = "A" | "B" | "C" | "D" | "E";

export interface Win1080 {
  id: WinId;
  base: number;
  w: number; h: number;
  x: number; y: number;
  visible: boolean;
  focused: boolean;
  title: string;
  borderColor: [number, number, number];
}

export interface TernaryDesktop1080 {
  pool: PackedTernaryMem;
  mouse(x: number, y: number, click: number): void;
  key(keycode: number): void;
  /** 写壁纸像素（RGB27 值） */
  writeWallpaper(pixels: Int16Array): void;
  /** 从 PNG 图片生成壁纸（RGB27 量化） */
  setWallpaperFromPixels(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): void;
  /** 写窗口显存（RGB27 值） */
  writeWin(id: WinId, pixels: Int16Array): void;
  /** 窗口显存单像素写 */
  winPixel(id: WinId, x: number, y: number, color: number): void;
  /** 窗口内 3×5 位图字体文字（scale 像素倍数） */
  drawText(id: WinId, x: number, y: number, text: string, color: number, scale?: number): void;
  /** 合成：壁纸 + 窗口 → 帧缓冲；返回帧缓冲副本 */
  composite(): Int16Array;
  /** 窗口属性 */
  windows(): Win1080[];
  setWinVisible(id: WinId, visible: boolean): void;
  setWinPos(id: WinId, x: number, y: number): void;
  /** 聚焦窗口（合成时置顶；键盘输入路由目标） */
  setFocused(id: WinId): void;
  getFocused(): WinId;
  /** 读鼠标位置 */
  getMouse(): [number, number];
  /** 帧缓冲 → RGBA（渲染到 canvas） */
  fbToRgba(): Uint8ClampedArray;
  /** 壁纸 → RGBA */
  wallpaperToRgba(): Uint8ClampedArray;
}

/** RGB27 值 → RGBA 字节（tritsToPixel 逻辑） */
function rgb27ToRgba(v: number, o: number, rgba: Uint8ClampedArray): void {
  // v ∈ [-9841, 9841]，三通道各 3 trit，每通道 -13..13 映射 0..255
  const trits: number[] = [];
  let x = v + 9841;                             // 0..19682
  for (let i = 0; i < 9; i++) { trits.unshift(x % 3); x = Math.floor(x / 3); }
  // trits → 平衡三进制 {-1,0,1}
  const bal = trits.map(d => d === 0 ? -1 : d === 1 ? 0 : 1);
  // 3 通道，每通道 3 trit
  for (let c = 0; c < 3; c++) {
    const lv = bal[c * 3] * 9 + bal[c * 3 + 1] * 3 + bal[c * 3 + 2];   // -13..13
    rgba[o + c] = Math.max(0, Math.min(255, Math.round((lv + 13) * 255 / 26)));
  }
  rgba[o + 3] = 255;
}

/** RGBA 像素 → RGB27 值 */
export function rgbaToRgb27(r: number, g: number, b: number): number {
  const lr = Math.round(r / 255 * 26) - 13;
  const lg = Math.round(g / 255 * 26) - 13;
  const lb = Math.round(b / 255 * 26) - 13;
  const toT = (v: number) => v === -1 ? 0 : v === 0 ? 1 : 2;
  return (toT(lr) * 729 + toT(lg) * 27 + toT(lb)) - 9841;
}

/* ---------- 3×5 位图字体（桌面文字应用） ---------- */

/** 每字符 15 位：5 行×3 列，行自上而下为高位；行内 bit2=左列 bit1=中 bit0=右 */
const FONT_SRC: Record<string, string> = {
  "0": "111101101101111", "1": "010110010010111", "2": "111001111100111",
  "3": "111001111001111", "4": "101101111001001", "5": "111100111001111",
  "6": "111100111101111", "7": "111001010010010", "8": "111101111101111",
  "9": "111101111001111",
  A: "010101111101101", B: "110101110101110", C: "011100100100011",
  D: "110101101101110", E: "111100110100111", F: "111100110100100",
  G: "011100101101011", H: "101101111101101", I: "111010010010111",
  J: "001001001101010", K: "101101110101101", L: "100100100100111",
  M: "101111111101101", N: "110101101101101", O: "010101101101010",
  P: "110101110100100", Q: "010101101110011", R: "110101110101101",
  S: "011100010001110", T: "111010010010010", U: "101101101101111",
  V: "101101101101010", W: "101101111111101", X: "101101010101101",
  Y: "101101010010010", Z: "111001010100111",
  ".": "000000000000010", ":": "000010000010000", "-": "000000111000000",
  "+": "000010111010000", "/": "001001010100100", "%": "101001010100101",
  "(": "010100100100010", ")": "010001001001010", "#": "101111101111101",
  "*": "000101010101000", "=": "000111000111000", ">": "100010001010100",
  "<": "001010100010001", ",": "000000000010100", "!": "010010010000010",
  "'": "010010000000000", "^": "000010101000000", "_": "000000000000111",
  /* 第 118 场补齐：缺字形会被当作宽字符走光栅路径（14px 高），压住下一行。
     小写由 drawText 的 toUpperCase 覆盖，此处只需可打印 ASCII。 */
  " ": "000000000000000", "\"": "101101000000000", "$": "010111010010000",
  "&": "010101111101010", ";": "000010000100010", "?": "111001010000010",
  "@": "111101111100011", "[": "110100100100110", "\\": "100010000010001",
  "]": "011001001001011", "`": "100000000000000", "{": "011001010001011",
  "|": "010010010010010", "}": "110010001010110", "~": "000011000110000",
};
const FONT = new Map<string, number>();
for (const [ch, bits] of Object.entries(FONT_SRC)) FONT.set(ch, parseInt(bits, 2));

/** 窗口显存基址 */
export function winBase(id: WinId): number {
  return id === "A" ? DESK1080.winA : id === "B" ? DESK1080.winB : id === "C" ? DESK1080.winC : id === "D" ? DESK1080.winD : DESK1080.winE;
}
function winTable(id: WinId): number {
  return id === "A" ? DESK1080.winATable : id === "B" ? DESK1080.winBTable : id === "C" ? DESK1080.winCTable : id === "D" ? DESK1080.winDTable : DESK1080.winETable;
}

/* ---------- CJK 字形光栅化钩子（浏览器注册 canvas 光栅器，核心保持环境无关） ---------- */

export interface GlyphBitmap {
  w: number;
  h: number;
  /** RGB27 值；0 = 透明（不写显存，保留底色） */
  pixels: Int16Array;
}

let glyphRasterizer: ((ch: string) => GlyphBitmap | null) | null = null;
/** 注册字形光栅器——位图字体（FONT）之外的字符（中文等）由它渲染成 9-trit 像素 */
export function registerGlyphRasterizer(fn: (ch: string) => GlyphBitmap | null): void {
  glyphRasterizer = fn;
}

/** 焦点编号 ↔ 窗口 id（池内 evFocus 格存 0/1/2） */
const ID_NUM: WinId[] = ["A", "B", "C", "D", "E"];
function idToNum(id: WinId): number { return ID_NUM.indexOf(id); }
function numToId(v: number): WinId { return ID_NUM[v] ?? "A"; }

export function buildDesktop1080(): TernaryDesktop1080 {
  const pool = new PackedTernaryMem(DESK1080.total);

  // 初始化窗口属性
  const setWinProp = (base: number, visible: boolean, x: number, y: number) => {
    pool.writeValueAt(base, visible ? 1 : 0);
    pool.writeValueAt(base + 1, x);
    pool.writeValueAt(base + 2, y);
  };
  setWinProp(DESK1080.winATable, true, 176, 128);
  setWinProp(DESK1080.winBTable, true, 352, 384);
  setWinProp(DESK1080.winCTable, true, 16, 640);
  setWinProp(DESK1080.winDTable, true, 368, 640);
  setWinProp(DESK1080.winETable, true, 16, 128);
  pool.writeValueAt(DESK1080.evFocus, 0);   // 默认聚焦 A

  // 初始化壁纸为灰色底（RGB27 中间值 0）
  for (let i = 0; i < DW * DH; i++) {
    pool.writeValueAt(DESK1080.wallpaper + i, 0);
  }
  // 初始化帧缓冲
  for (let i = 0; i < DW * DH; i++) {
    pool.writeValueAt(DESK1080.fb + i, 0);
  }

  const desktop: TernaryDesktop1080 = {
    pool,

    mouse(x, y, click) {
      pool.writeValueAt(DESK1080.evMouseX, x);
      pool.writeValueAt(DESK1080.evMouseY, y);
      pool.writeValueAt(DESK1080.evClick, click);
      const cnt = pool.readValueAt(DESK1080.evCount) ?? 0;
      pool.writeValueAt(DESK1080.evCount, cnt + 1);
    },

    key(keycode) {
      pool.writeValueAt(DESK1080.evKey, keycode);
      const cnt = pool.readValueAt(DESK1080.evCount) ?? 0;
      pool.writeValueAt(DESK1080.evCount, cnt + 1);
    },

    writeWallpaper(pixels) {
      for (let i = 0; i < Math.min(pixels.length, DW * DH); i++)
        pool.writeValueAt(DESK1080.wallpaper + i, pixels[i]);
    },

    setWallpaperFromPixels(rgba, w, h) {
      for (let y = 0; y < Math.min(h, DH); y++)
        for (let x = 0; x < Math.min(w, DW); x++) {
          const o = (y * w + x) * 4;
          const v = rgbaToRgb27(rgba[o], rgba[o + 1], rgba[o + 2]);
          pool.writeValueAt(DESK1080.wallpaper + y * DW + x, v);
        }
    },

    writeWin(id, pixels) {
      const base = winBase(id);
      for (let i = 0; i < Math.min(pixels.length, WW * WH); i++)
        pool.writeValueAt(base + i, pixels[i]);
    },

    winPixel(id, x, y, color) {
      if (x < 0 || x >= WW || y < 0 || y >= WH) return;
      pool.writeValueAt(winBase(id) + y * WW + x, color);
    },

    drawText(id, x, y, text, color, scale = 1) {
      let cx = x;
      for (const raw of text) {
        const up = raw.toUpperCase();
        const g = up.length === 1 ? FONT.get(up) : undefined;
        if (g !== undefined) {
          for (let r = 0; r < 5; r++) {
            const rowBits = (g >> ((4 - r) * 3)) & 7;
            for (let c = 0; c < 3; c++) {
              if ((rowBits >> (2 - c)) & 1) {
                for (let sy = 0; sy < scale; sy++)
                  for (let sx = 0; sx < scale; sx++)
                    this.winPixel(id, cx + c * scale + sx, y + r * scale + sy, color);
              }
            }
          }
          cx += 4 * scale;
        } else if (glyphRasterizer) {
          // 位图字体外的字符（中文等）→ 光栅器渲染成 9-trit 像素贴入显存
          const gb = glyphRasterizer(raw);
          if (gb) {
            for (let gy = 0; gy < gb.h; gy++)
              for (let gx = 0; gx < gb.w; gx++) {
                const v = gb.pixels[gy * gb.w + gx];
                if (v !== 0) this.winPixel(id, cx + gx, y + gy, v);
              }
            cx += gb.w + 1;
          } else {
            cx += 4 * scale;
          }
        } else {
          cx += 4 * scale;
        }
      }
    },

    composite(): Int16Array {
      const fb = new Int16Array(DW * DH);
      // 1. 壁纸打底
      for (let i = 0; i < DW * DH; i++)
        fb[i] = pool.readValueAt(DESK1080.wallpaper + i) ?? 0;
      // 2. 窗口贴入——非聚焦先贴，聚焦窗口最后置顶
      const blit = (w: Win1080) => {
        for (let y = 0; y < w.h; y++)
          for (let x = 0; x < w.w; x++) {
            const dx = w.x + x, dy = w.y + y;
            if (dx < 0 || dx >= DW || dy < 0 || dy >= DH) continue;
            const v = pool.readValueAt(w.base + y * w.w + x);
            if (v !== null) fb[dy * DW + dx] = v;
          }
      };
      const focusId = numToId(pool.readValueAt(DESK1080.evFocus) ?? 0);
      for (const w of desktop.windows()) {
        if (!w.visible || w.id === focusId) continue;
        blit(w);
      }
      const fw = desktop.windows().find(v => v.id === focusId);
      if (fw && fw.visible) blit(fw);
      // 3. 鼠标光标 5×5（白十字）—— 从 evMouseX/Y 读
      const cx = pool.readValueAt(DESK1080.evMouseX) ?? -1;
      const cy = pool.readValueAt(DESK1080.evMouseY) ?? -1;
      if (cx >= 0 && cy >= 0) {
        const white = rgbaToRgb27(255, 255, 255);
        for (let d = -2; d <= 2; d++) {
          const px = cx + d, py = cy;
          if (px >= 0 && px < DW && py >= 0 && py < DH) fb[py * DW + px] = white;
          const px2 = cx, py2 = cy + d;
          if (px2 >= 0 && px2 < DW && py2 >= 0 && py2 < DH) fb[py2 * DW + px2] = white;
        }
      }
      // 写入帧缓冲
      for (let i = 0; i < DW * DH; i++)
        pool.writeValueAt(DESK1080.fb + i, fb[i]);
      return fb;
    },

    windows(): Win1080[] {
      const readProp = (base: number, off: number) => pool.readValueAt(base + off) ?? 0;
      const focusId = numToId(pool.readValueAt(DESK1080.evFocus) ?? 0);
      return [
        { id: "A", base: DESK1080.winA, w: WW, h: WH,
          x: readProp(DESK1080.winATable, 1), y: readProp(DESK1080.winATable, 2),
          visible: readProp(DESK1080.winATable, 0) === 1, focused: focusId === "A",
          title: "SYS", borderColor: [63, 185, 80] },
        { id: "B", base: DESK1080.winB, w: WW, h: WH,
          x: readProp(DESK1080.winBTable, 1), y: readProp(DESK1080.winBTable, 2),
          visible: readProp(DESK1080.winBTable, 0) === 1, focused: focusId === "B",
          title: "PAD", borderColor: [79, 140, 255] },
        { id: "C", base: DESK1080.winC, w: WW, h: WH,
          x: readProp(DESK1080.winCTable, 1), y: readProp(DESK1080.winCTable, 2),
          visible: readProp(DESK1080.winCTable, 0) === 1, focused: focusId === "C",
          title: "TERM", borderColor: [210, 150, 60] },
        { id: "D", base: DESK1080.winD, w: WW, h: WH,
          x: readProp(DESK1080.winDTable, 1), y: readProp(DESK1080.winDTable, 2),
          visible: readProp(DESK1080.winDTable, 0) === 1, focused: focusId === "D",
          title: "FILES", borderColor: [130, 90, 220] },
        { id: "E", base: DESK1080.winE, w: WW, h: WH,
          x: readProp(DESK1080.winETable, 1), y: readProp(DESK1080.winETable, 2),
          visible: readProp(DESK1080.winETable, 0) === 1, focused: focusId === "E",
          title: "NOTE", borderColor: [80, 200, 120] },
      ];
    },

    setFocused(id) {
      pool.writeValueAt(DESK1080.evFocus, idToNum(id));
    },

    getFocused(): WinId {
      return numToId(pool.readValueAt(DESK1080.evFocus) ?? 0);
    },

    setWinVisible(id, visible) {
      pool.writeValueAt(winTable(id), visible ? 1 : 0);
    },

    setWinPos(id, x, y) {
      const base = winTable(id);
      pool.writeValueAt(base + 1, x);
      pool.writeValueAt(base + 2, y);
    },

    getMouse(): [number, number] {
      return [
        pool.readValueAt(DESK1080.evMouseX) ?? 0,
        pool.readValueAt(DESK1080.evMouseY) ?? 0,
      ];
    },

    fbToRgba(): Uint8ClampedArray {
      const rgba = new Uint8ClampedArray(DW * DH * 4);
      for (let i = 0; i < DW * DH; i++) {
        const v = pool.readValueAt(DESK1080.fb + i) ?? 0;
        rgb27ToRgba(v, i * 4, rgba);
      }
      return rgba;
    },

    wallpaperToRgba(): Uint8ClampedArray {
      const rgba = new Uint8ClampedArray(DW * DH * 4);
      for (let i = 0; i < DW * DH; i++) {
        const v = pool.readValueAt(DESK1080.wallpaper + i) ?? 0;
        rgb27ToRgba(v, i * 4, rgba);
      }
      return rgba;
    },
  };

  return desktop;
}
