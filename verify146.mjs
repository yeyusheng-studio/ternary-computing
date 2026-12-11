/**
 * verify146 —— 矢量字形光栅化 → TC-2 中文上屏
 *
 * verify131 的屏上文字用手工点阵（H/E/L/O 5 个字母）；verify141 建了字符发生器
 * （字形库驻池 + 45 指令机器码自渲染）。本实验把字形来源升级为**真矢量字体**：
 *
 *   simhei.ttf（28562 字）→ opentype.js 取轮廓 → 贝塞尔展平 → 扫描线填充
 *   → 3×3 超采样（细横笔画不丢墨）→ 9×9 三态字模
 *
 * 9×9 恰好 = TC-2 的字架构：一行像素 = 一个 9-trit 字，一字模 = 9 字——
 * 字符发生器机器码零改动，换 ROM 即从 ASCII 升级到中文。
 *
 * 断言核心：字模有墨且两两不同、字↔串 round-trip、ROM 驻池一致、
 * 显存与参考逐格全等、显存反向解码出原文、ASCII 屏快照人读验证。
 */
import fs from "fs";
import opentype from "opentype.js";
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 矢量光栅化（装机工具：字体 → 9×9 三态字模） ----------
const buf = fs.readFileSync("C:/Windows/Fonts/simhei.ttf");
const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));

function flatten(glyph, size = 100) {
  const segs = [];
  let cur = null;
  const push = (x, y) => { if (cur) segs.push([cur, [x, y]]); cur = [x, y]; };
  for (const cmd of glyph.getPath(0, 0, size).commands) {
    if (cmd.type === "M") { cur = [cmd.x, cmd.y]; }
    else if (cmd.type === "L") { push(cmd.x, cmd.y); }
    else if (cmd.type === "C" || cmd.type === "Q") {
      const x0 = cur[0], y0 = cur[1];
      const cx1 = cmd.type === "C" ? cmd.x1 : (x0 + 2 * cmd.x1) / 3;
      const cy1 = cmd.type === "C" ? cmd.y1 : (y0 + 2 * cmd.y1) / 3;
      const cx2 = cmd.type === "C" ? cmd.x2 : (cmd.x + 2 * cmd.x1) / 3;
      const cy2 = cmd.type === "C" ? cmd.y2 : (cmd.y + 2 * cmd.y1) / 3;
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, u = 1 - t;
        push(
          u * u * u * x0 + 3 * u * u * t * cx1 + 3 * u * t * t * cx2 + t * t * t * cmd.x,
          u * u * u * y0 + 3 * u * u * t * cy1 + 3 * u * t * t * cy2 + t * t * t * cmd.y,
        );
      }
    }
    else if (cmd.type === "Z") { cur = null; }
  }
  return segs;
}

/** 矢量字形 → N×N 点阵（扫描线 + 3×3 超采样，覆盖率 ≥0.4 落墨） */
function rasterize(ch, N = 9, threshold = 0.4) {
  const glyph = font.charToGlyph(ch);
  const segs = flatten(glyph);
  const bb = glyph.getPath(0, 0, 100).getBoundingBox();
  const w = bb.x2 - bb.x1, h = bb.y2 - bb.y1;
  const grid = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      let cnt = 0;
      for (let sy = 0; sy < 3; sy++) {
        const y = bb.y2 - (r + (sy + 0.5) / 3) * (h / N);
        const xs = [];
        for (const [[x1, y1], [x2, y2]] of segs) {
          if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) {
            xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
          }
        }
        xs.sort((a, b) => a - b);
        for (let sx = 0; sx < 3; sx++) {
          const x = bb.x1 + (c + (sx + 0.5) / 3) * (w / N);
          for (let i = 0; i + 1 < xs.length; i += 2) {
            if (x >= xs[i] && x < xs[i + 1]) { cnt++; break; }
          }
        }
      }
      grid[r][c] = cnt / 9 >= threshold ? 1 : 0;
    }
  }
  return grid;
}

/** 点阵行 → 9-trit 定宽字（行像素左→右 = trit 串） */
const rowToWord = (row) => row.map((v) => (v ? "1" : "0")).join("");
const wordToRow = (word) => [...word].map((c) => (c === "1" ? 1 : 0));

// ---------- 汇编辅助：标签解析 ----------
function asm(lines) {
  const insts = [], labels = {};
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    const m = l.match(/^([A-Z][A-Z0-9]*):(.*)$/);
    if (m) { labels[m[1]] = insts.length; if (!m[2].trim()) continue; }
    insts.push((m ? m[2] : l).trim());
  }
  const resolved = insts.map((l, i) =>
    l.split(/[\s,]+/).filter(Boolean).map((t) => (t in labels ? String(labels[t] - i) : t)).join(" "));
  return { insts: resolved, words: programToWords(resolved) };
}

// ---------- 字符发生器（与 verify141 同款机器码，仅换字形 ROM） ----------
const CHARGEN_SRC = [
  "MOV R0, 0", "AK:", "MOV R1, 0", "AR:",
  "MOV R2, 120", "ADD R2, R0", "LOAD R2, [R2]", "MUL R2, 9", "ADD R2, 450", "ADD R2, R1",
  "LOAD R2, [R2]", "STORE [140], R2", "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", "ADD R2, 150",
  "LOAD R3, [140]", "STORE [R2], R3", "ADD R1, 1", "CMP R1, 9", "JN R3, AR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, AK",
  "MOV R0, 0", "BK:", "MOV R1, 0", "BR:",
  "MOV R2, 130", "ADD R2, R0", "LOAD R2, [R2]", "MUL R2, 9", "ADD R2, 450", "ADD R2, R1",
  "LOAD R2, [R2]", "STORE [140], R2", "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", "ADD R2, 231",
  "LOAD R3, [140]", "STORE [R2], R3", "ADD R1, 1", "CMP R1, 9", "JN R3, BR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, BK",
  "HALT",
];

// ========== 测试 ==========
console.log("=== verify146 · 矢量字形光栅化 → TC-2 中文上屏 ===\n");

// --- 1. 字体加载 ---
ok(font.numGlyphs > 1000, "simhei.ttf 加载：真矢量字体", `glyphs=${font.numGlyphs}`);

// --- 2. 光栅化：三进制计算机 → 9×9 三态字模 ---
const CHARS = ["三", "进", "制", "计", "算", "机"];
const grids = CHARS.map((ch) => rasterize(ch));
const inks = grids.map((g) => g.flat().reduce((s, v) => s + v, 0));
ok(inks.every((n) => n >= 8), "6 字模全部有墨（9×9 可辨点阵）", CHARS.map((c, i) => `${c}=${inks[i]}`).join(" "));
const sigs = grids.map((g) => g.map((r) => r.join("")).join("/"));
ok(new Set(sigs).size === 6, "字模两两不同", sigs.map((s) => s.length).join(","));

// 字模速览（装机质检）
CHARS.forEach((ch, i) => {
  console.log(`  ${ch}:`);
  grids[i].forEach((row) => console.log("    " + row.map((v) => (v ? "█" : "·")).join("")));
});

// --- 3. 字↔串 round-trip ---
const glyphWords = grids.map((g) => g.map(rowToWord));
const rtOK = glyphWords.every((ws, i) => ws.every((w, r) =>
  JSON.stringify(wordToRow(w)) === JSON.stringify(grids[i][r])));
ok(rtOK, "字模行 → 9-trit 字 → 回读栅格 round-trip 一致");

// --- 4. 字形 ROM 驻池（0=空白字模 + 6 汉字，各 9 字） ---
const blank = Array.from({ length: 9 }, () => "000000000");
const ROM = [blank, ...glyphWords].flat();   // 7 字形 × 9 行 = 63 字
const pool = new TernaryFlatStore(6);
pool.createContainer("TEXT1", 9, 1, 120);
pool.createContainer("TEXT2", 9, 1, 130);
pool.createContainer("SCR", 1, 1, 140);
pool.createContainer("FB", 270, 1, 150);
const rg = pool.allocRaw("GLYPH", ROM, 1, 450);
ok(rg.size === 63 && JSON.stringify(pool.readRegion("GLYPH")) === JSON.stringify(ROM),
   "字形 ROM 驻池 63 字（空白+6 汉字）逐字 round-trip");

// --- 5. 文本缓冲 + 字符发生器渲染（时间片轮转） ---
const TEXT1 = [1, 2, 3, 0, 0, 0, 0, 0, 0];   // 三进制 + 空白
const TEXT2 = [4, 5, 6, 0, 0, 0, 0, 0, 0];   // 计算机 + 空白
[...TEXT1, ...TEXT2].forEach((v, i) =>
  pool.writeSlot(i < 9 ? "TEXT1" : "TEXT2", i % 9, toBalancedTernary(v)));
const sched = new TernaryScheduler(pool);
sched.spawn("CHARGEN", asm(CHARGEN_SRC).words);
sched.runUntilDone(400);
ok(sched.taskState("CHARGEN") === "T" && sched.taskSlices("CHARGEN") >= 5,
   "字符发生器（45 指令机器码）时间片轮转渲染完成", `slices=${sched.taskSlices("CHARGEN")}`);

// --- 6. 显存与参考逐格全等 + 反向解码 ---
function refLine(idx) {
  const out = new Array(81).fill(0);
  for (let k = 0; k < 9; k++) {
    for (let r = 0; r < 9; r++) out[r * 9 + k] = fromBalancedTernary(ROM[idx[k] * 9 + r]);
  }
  return out;
}
const fb1 = Array.from({ length: 81 }, (_, i) => sched.readNum(150 + i));
const fb2 = Array.from({ length: 81 }, (_, i) => sched.readNum(231 + i));
ok(JSON.stringify(fb1) === JSON.stringify(refLine(TEXT1)) && JSON.stringify(fb2) === JSON.stringify(refLine(TEXT2)),
   "显存 162 格 == 参考渲染逐格全等（TC-2 自己渲染中文）");

function matchChar(rows) {
  for (let i = 0; i < ROM.length / 9; i++) {
    const g = ROM.slice(i * 9, i * 9 + 9).map(fromBalancedTernary);
    if (g.every((v, r) => v === rows[r])) return i === 0 ? " " : CHARS[i - 1];
  }
  return "?";
}
function decodeFB(base) {
  let s = "";
  for (let k = 0; k < 9; k++) {
    s += matchChar(Array.from({ length: 9 }, (_, r) => sched.readNum(base + r * 9 + k)));
  }
  return s;
}
const dec1 = decodeFB(150), dec2 = decodeFB(231);
ok(dec1.trim() === "三进制" && dec2.trim() === "计算机",
   "显存反向解码出中文", `"${dec1}" / "${dec2}"`);

let allEmpty = true;
for (let i = 162; i < 270; i++) if (pool.readSlot("FB", i) !== null) { allEmpty = false; break; }
ok(allEmpty, "屏行 18..29 仍 EMPTY（0=不存在语义）");

// --- 7. ASCII 屏快照（人读验证） ---
console.log("  TC-2 屏幕快照（FB 行 0..17）：");
for (let r = 0; r < 18; r++) {
  let s = "    ";
  for (let w = 0; w < 9; w++) {
    const v = sched.readNum(150 + r * 9 + w);
    s += [...toBalancedTernary(v).padStart(9, "0")].map((c) => (c === "1" ? "█" : "·")).join("");
  }
  console.log(s);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  管线：simhei.ttf 矢量轮廓 → 扫描线+超采样 → 9×9 三态字模 → 字形 ROM → 45 指令机器码自渲染`);
if (fail > 0) process.exit(1);
