/**
 * verify141 —— TC-2 字符发生器：字形库驻池 + 机器码自渲染文字（屏上文字扩展）
 *
 * verify131 的屏上文字是"JS 侧点阵字形→TFS→显存"，字形与渲染都在 TC-2 之外。
 * 本实验把文字渲染搬进 TC-2 本体：
 *   1. 字形库（5×7 点阵，15 字母+空格）作为三态字 ROM 驻留统一池（每字符 9 字）
 *   2. 字符发生器本身是 TC-2 机器码进程：双重循环（字符 k × 行 r），
 *      查字形 ROM → 写显存 FB（81×30 横屏，每行 9 字 = 9 三态像素格）
 *   3. 渲染跑在 verify140 时间片调度器上——约 2800 步 > VM 单段 500 步上限，
 *      **靠上下文切换分片续渲**（渲染中断后从断点继续，最终完整）
 *   4. 显存内容与 JS 参考渲染逐格全等 + 反向解码出原文 + 进程重启换文字
 *
 * 统一池布局（内部索引）：
 *   [0..87]    PROG_CHARGEN 机器码（44 指令 × 2 字）
 *   [120..128] TEXT1 字形索引（9 字符）
 *   [130..138] TEXT2 字形索引（9 字符）
 *   [140]      SCR 暂存字
 *   [150..419] FB 显存（30 行 × 9 字格，行 0..8=第 1 行文字，行 9..17=第 2 行）
 *   [450..692] GLYPH ROM（27 字形 × 9 行字）
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 5×7 点阵字形（行 = 5 bit，高位在左） ----------
const FONT = {
  " ": [0, 0, 0, 0, 0, 0, 0],
  A: [14, 17, 17, 31, 17, 17, 17],
  C: [14, 17, 16, 16, 16, 17, 14],
  E: [31, 16, 16, 30, 16, 16, 31],
  I: [14, 4, 4, 4, 4, 4, 14],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  Y: [17, 17, 10, 4, 4, 4, 4],
};
/** 字形第 r 行（0..8，后 2 行补空）→ 9-trit 定宽字（左起 bit → 最高权 3^8） */
function glyphWord(ch, r) {
  const bits = r < 7 ? FONT[ch][r] : 0;
  let v = 0;
  for (let j = 0; j < 5; j++) if ((bits >> (4 - j)) & 1) v += 3 ** (8 - j);
  return toBalancedTernary(v).padStart(9, "0");
}
function glyphWords(ch) {
  return Array.from({ length: 9 }, (_, r) => glyphWord(ch, r));
}
/** 文本 → 字形索引（space=0，A=1..Z=26） */
const toIdx = (ch) => (ch === " " ? 0 : ch.charCodeAt(0) - 64);

// ---------- 汇编辅助：标签解析（label: 行 + J* R3, LABEL → 行偏移） ----------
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

// ---------- 字符发生器：TC-2 机器码（两块结构相同：TEXT→FB 行块） ----------
const CHARGEN_SRC = [
  "MOV R0, 0",          // k = 0
  "AK:",
  "MOV R1, 0",          // r = 0
  "AR:",
  "MOV R2, 120",        // TEXT1 基址
  "ADD R2, R0",
  "LOAD R2, [R2]",      // idx = TEXT1[k]
  "MUL R2, 9",
  "ADD R2, 450",        // GLYPH ROM 基址
  "ADD R2, R1",         // + 行
  "LOAD R2, [R2]",      // 字形行字
  "STORE [140], R2",    // 暂存
  "MOV R2, 9",
  "MUL R2, R1",         // r*9
  "ADD R2, R0",         // + k
  "ADD R2, 150",        // FB 第 1 行块基址
  "LOAD R3, [140]",
  "STORE [R2], R3",     // FB[r,k] = 字形行
  "ADD R1, 1",
  "CMP R1, 9",
  "JN R3, AR",
  "ADD R0, 1",
  "CMP R0, 9",
  "JN R3, AK",
  "MOV R0, 0",
  "BK:",
  "MOV R1, 0",
  "BR:",
  "MOV R2, 130",        // TEXT2 基址
  "ADD R2, R0",
  "LOAD R2, [R2]",
  "MUL R2, 9",
  "ADD R2, 450",
  "ADD R2, R1",
  "LOAD R2, [R2]",
  "STORE [140], R2",
  "MOV R2, 9",
  "MUL R2, R1",
  "ADD R2, R0",
  "ADD R2, 231",        // FB 第 2 行块基址（150 + 9 行 × 9 字 = 231）
  "LOAD R3, [140]",
  "STORE [R2], R3",
  "ADD R1, 1",
  "CMP R1, 9",
  "JN R3, BR",
  "ADD R0, 1",
  "CMP R0, 9",
  "JN R3, BK",
  "HALT",
];

// ========== 测试 ==========
console.log("=== verify141 · TC-2 字符发生器（字形库驻池 + 机器码自渲染） ===\n");

// --- 1. 统一池布局 ---
const pool = new TernaryFlatStore(6); // 729 字
pool.createContainer("TEXT1", 9, 1, 120);
pool.createContainer("TEXT2", 9, 1, 130);
pool.createContainer("SCR", 1, 1, 140);
pool.createContainer("FB", 270, 1, 150);   // 显存 30 行 × 9 字
const glyphWordsAll = Array.from({ length: 27 }, (_, i) => {
  const ch = i === 0 ? " " : String.fromCharCode(64 + i);
  return FONT[ch] ? glyphWords(ch) : glyphWords(" ");
}).flat();
const rg = pool.allocRaw("GLYPH", glyphWordsAll, 1, 450);
ok(pool.raw.memWords === 729 && rg.size === 243, "池 729 字，字形库 27 字形×9 行=243 字驻池");

const sched = new TernaryScheduler(pool);
const prog = asm(CHARGEN_SRC);
const t = sched.spawn("CHARGEN", prog.words);
ok(prog.insts.length === 45 && t.progWords === 90, "字符发生器=45 条 TC-2 机器码指令（90 字）", `prog@${t.progStart}`);
ok(pool.gapBetween("PROG_CHARGEN", "TEXT1") >= 1 && pool.gapBetween("TEXT1", "TEXT2") === 1
   && pool.gapBetween("TEXT2", "SCR") === 1 && pool.gapBetween("SCR", "FB") >= 1
   && pool.gapBetween("FB", "GLYPH") >= 1,
   "池布局：程序/TEXT/暂存/显存/字形库 六区块共存，0 隔离带划界");

// --- 2. 字形库逐字校验 ---
const romBack = pool.readRegion("GLYPH");
ok(JSON.stringify(romBack) === JSON.stringify(glyphWordsAll), "字形库 round-trip：243 字逐字与源定宽字一致");

// --- 3. 装入文本并启动渲染（时间片轮转，slice=400 < VM 单段 500 步上限） ---
const LINE1 = "TERNARY C", LINE2 = "OMPUTER  ";
[...LINE1].forEach((ch, k) => pool.writeSlot("TEXT1", k, toBalancedTernary(toIdx(ch))));
[...LINE2].forEach((ch, k) => pool.writeSlot("TEXT2", k, toBalancedTernary(toIdx(ch))));

sched.runRound(400);
ok(sched.taskSlices("CHARGEN") === 1, "第 1 片后任务仍在跑（渲染 >单片，被时间片打断）", `slices=${sched.taskSlices("CHARGEN")}`);
const fbEarly1 = pool.readSlot("FB", 10), fbEarly2 = pool.readSlot("FB", 250);
ok(fbEarly1 !== null && fbEarly2 === null, "渲染中断点：前段已写、后段显存仍空（0=空）",
   `FB[10]=${fbEarly1 ? "已写" : "空"} FB[250]=${fbEarly2 ? "已写" : "空"}`);

const r1 = sched.runUntilDone(400);
ok(sched.taskState("CHARGEN") === "T" && sched.taskSlices("CHARGEN") >= 5,
   "轮转续渲至完成（HALT 终态）", `slices=${sched.taskSlices("CHARGEN")} rounds=${r1.rounds}`);

// --- 4. 显存与 JS 参考渲染逐格全等 ---
function refLine(text) {
  const out = new Array(81).fill(0);
  for (let k = 0; k < 9; k++) {
    const g = glyphWords(text[k]).map(fromBalancedTernary);
    for (let r = 0; r < 9; r++) out[r * 9 + k] = g[r];
  }
  return out;
}
const ref1 = refLine(LINE1), ref2 = refLine(LINE2);
const fb1 = Array.from({ length: 81 }, (_, i) => sched.readNum(150 + i));
const fb2 = Array.from({ length: 81 }, (_, i) => sched.readNum(231 + i));
ok(JSON.stringify(fb1) === JSON.stringify(ref1) && JSON.stringify(fb2) === JSON.stringify(ref2),
   "显存 162 格 == JS 参考渲染（TC-2 自己渲染的文字，逐格全等）");

// --- 5. 显存反向解码 → 原文 ---
function matchChar(rows) {
  for (const ch of Object.keys(FONT)) {
    const g = glyphWords(ch).map(fromBalancedTernary);
    if (g.every((v, i) => v === rows[i])) return ch;
  }
  return "?";
}
function decodeFB(base) {
  let s = "";
  for (let k = 0; k < 9; k++) {
    const rows = Array.from({ length: 9 }, (_, r) => sched.readNum(base + r * 9 + k));
    s += matchChar(rows);
  }
  return s;
}
const dec1 = decodeFB(150), dec2 = decodeFB(231);
ok(dec1 === LINE1 && dec2 === LINE2, "显存反向解码出原文", `"${dec1}" / "${dec2}"`);

// --- 6. 空屏区仍空（0 不存在） ---
let allEmpty = true;
for (let i = 162; i < 270; i++) if (pool.readSlot("FB", i) !== null) { allEmpty = false; break; }
ok(allEmpty, "屏行 18..29 从未被写：显存空区仍 EMPTY（0=不存在语义）");

// --- 7. 进程重启：换文字重渲染 ---
const old00 = sched.readNum(150); // 第 1 字符 T 的行 0
[..."MULTITASK"].forEach((ch, k) => pool.writeSlot("TEXT1", k, toBalancedTernary(toIdx(ch))));
sched.reset("CHARGEN");
sched.runUntilDone(400);
const dec1b = decodeFB(150), dec2b = decodeFB(231);
ok(dec1b === "MULTITASK" && dec2b === LINE2, "进程重启+新文本 → 屏幕更新", `"${dec1b}" / "${dec2b}"`);
ok(sched.readNum(150) !== old00, "旧字形被覆盖（显存是活的）", `${old00} → ${sched.readNum(150)}`);

// --- 8. ASCII 屏快照（人读验证） ---
console.log("  屏幕快照（FB 行 0..17，█=1 ·=0）：");
for (let r = 0; r < 18; r++) {
  let s = "    ";
  for (let w = 0; w < 9; w++) {
    const v = sched.readNum(150 + r * 9 + w);
    const trits = toBalancedTernary(v).padStart(9, "0");
    s += [...trits].map((c) => (c === "1" ? "█" : "·")).join("");
  }
  console.log(s);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TC-2 字符发生器：字形库 243 字驻池 + 45 指令机器码渲染 + 时间片断点续渲 + 屏幕可重绘`);
if (fail > 0) process.exit(1);
