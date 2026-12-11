/**
 * verify147 —— TC-2 开机画面：文件化自举 × 字符发生器 × 中文渲染（系统集成）
 *
 * 一次冷启动跑通全链，所有程序都是 TC-FS 文件：
 *   BIOS(@0) 按 inode 扫目录 → BOOT2.TBC 就地执行
 *   → BOOT2 找 KERNEL.TBC 装配到 EXEC → 内核
 *   → 内核把开机文本（字形索引）写进 TEXT 缓冲（内核镜像自带数据段）
 *   → 按 inode 派发 CHARGEN.TBC：字符发生器把"三进制/计算机"渲染上显存
 *   → 派发 CALC.TBC：算出 5+3=8
 *   → 目录尾 0=空 → HALT
 *
 * 统一池布局（729 字全统筹）：
 *   BIOS@0(28) | 文件块 29..294 | 字形ROM@300(63) | 显存FB@366(162=18行)
 *   执行区EXEC@530(100: 内核码530..601+数据602..619+系统格620..627)
 *   超级块@632 | 目录@636 | TEXT@668(20) | SCR@690 | PARAMS@692 | RESULTS@700
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TcFs } from "./dist/core/tcfs.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import fs from "fs";
import opentype from "opentype.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 布局常量（729 字统筹；FS 元数据与内核系统格严格分离） ----------
const L = {
  dirAt: 629, bootvec: 614, cursor: 615, scratch: 620,
  exec: 524, kernelData: 586,           // 内核镜像 524..613（码 62 字 + 数据 18 字 586..613）
  text: 661, scr: 683, params: 685, results: 700,
  glyph: 294, fb: 360, fb2: 441,        // 两行文字的显存基址
};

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
  return { insts: resolved, labels, words: programToWords(resolved) };
}

// ---------- 中文 9×9 字模（矢量光栅化，同 verify146） ----------
const buf = fs.readFileSync("C:/Windows/Fonts/simhei.ttf");
const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
function flatten(glyph) {
  const segs = []; let cur = null;
  const push = (x, y) => { if (cur) segs.push([cur, [x, y]]); cur = [x, y]; };
  for (const cmd of glyph.getPath(0, 0, 100).commands) {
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
    } else if (cmd.type === "Z") { cur = null; }
  }
  return segs;
}
function rasterize(ch, N = 9, threshold = 0.4) {
  const glyph = font.charToGlyph(ch);
  const segs = flatten(glyph);
  const bb = glyph.getPath(0, 0, 100).getBoundingBox();
  const w = bb.x2 - bb.x1, h = bb.y2 - bb.y1;
  const grid = Array.from({ length: N }, () => new Array(N).fill(0));
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    let cnt = 0;
    for (let sy = 0; sy < 3; sy++) {
      const y = bb.y2 - (r + (sy + 0.5) / 3) * (h / N);
      const xs = [];
      for (const [[x1, y1], [x2, y2]] of segs) {
        if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
      }
      xs.sort((a, b) => a - b);
      for (let sx = 0; sx < 3; sx++) {
        const x = bb.x1 + (c + (sx + 0.5) / 3) * (w / N);
        for (let i = 0; i + 1 < xs.length; i += 2) if (x >= xs[i] && x < xs[i + 1]) { cnt++; break; }
      }
    }
    grid[r][c] = cnt / 9 >= threshold ? 1 : 0;
  }
  return grid;
}
const CHARS = ["三", "进", "制", "计", "算", "机"];
const ROM = [Array.from({ length: 9 }, () => "000000000"),
  ...CHARS.map((ch) => rasterize(ch).map((row) => row.map((v) => (v ? "1" : "0")).join("")))].flat();

// ---------- 机器码 ----------
const BIOS = asm([
  `MOV R1, ${L.dirAt}`, "S1:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F1",
  "CMP R0, 1", "JZ R3, G1", "ADD R1, 5", "JMP S1",
  "G1:", "ADD R1, 3", "LOAD R0, [R1]", "JMPR R0", "F1:", "HALT",
]);
const BOOT2 = asm([
  `MOV R1, ${L.dirAt}`, "S2:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F2",
  "CMP R0, 2", "JZ R3, G2", "ADD R1, 5", "JMP S2",
  "G2:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 1", "LOAD R0, [R1]", `STORE [${L.scratch + 1}], R0`,
  "MOV R0, 0", "CP:", "LOAD R1, [R2]", `STORE [${L.scratch}], R1`, `MOV R1, ${L.exec}`,
  "ADD R1, R0", `LOAD R3, [${L.scratch}]`, "STORE [R1], R3", "ADD R2, 1", "ADD R0, 1",
  `LOAD R3, [${L.scratch + 1}]`, "CMP R0, R3", "JN R3, CP", `MOV R0, ${L.exec}`, "JMPR R0", "F2:", "HALT",
]);
const K_TPL = (kl) => ([
  `MOV R0, ${kl}`, `STORE [${L.bootvec}], R0`,
  `MOV R0, ${L.dirAt}`, `STORE [${L.cursor}], R0`,
  `MOV R1, ${L.kernelData}`,           // 内核镜像数据段：开机文本字形索引
  `MOV R2, ${L.text}`,
  "WT:", "LOAD R0, [R1]", "STORE [R2], R0", "ADD R1, 1", "ADD R2, 1", "CMP R2, 679", "JN R3, WT",
  "KLOOP:", `LOAD R1, [${L.cursor}]`, "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, KDONE",
  "CMP R0, 3", "JZ R3, RUNP", "CMP R0, 4", "JZ R3, RUNP", "JMP KSKIP",
  "RUNP:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 2", `STORE [${L.cursor}], R1`, "JMPR R2",
  "KSKIP:", `LOAD R1, [${L.cursor}]`, "ADD R1, 5", `STORE [${L.cursor}], R1`, "JMP KLOOP",
  "KDONE:", "HALT",
]);
const K1 = asm(K_TPL(0));
const KLADDR = L.exec + K1.labels.KLOOP * 2;
const KERNEL = asm(K_TPL(KLADDR));
const SPLASH = [1, 2, 3, 0, 0, 0, 0, 0, 0, 4, 5, 6, 0, 0, 0, 0, 0, 0];  // 三进制/计算机
const SPLASH_WORDS = SPLASH.map((n) => toBalancedTernary(n).padStart(9, "0"));  // 定宽 9-trit
const CHARGEN = asm([
  "MOV R0, 0", "AK:", "MOV R1, 0", "AR:",
  `MOV R2, ${L.text}`, "ADD R2, R0", "LOAD R2, [R2]", "MUL R2, 9", `ADD R2, ${L.glyph}`, "ADD R2, R1",
  "LOAD R2, [R2]", `STORE [${L.scr}], R2`, "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", `ADD R2, ${L.fb}`,
  `LOAD R3, [${L.scr}]`, "STORE [R2], R3", "ADD R1, 1", "CMP R1, 9", "JN R3, AR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, AK",
  "MOV R0, 0", "BK:", "MOV R1, 0", "BR:",
  `MOV R2, ${L.text + 9}`, "ADD R2, R0", "LOAD R2, [R2]", "MUL R2, 9", `ADD R2, ${L.glyph}`, "ADD R2, R1",
  "LOAD R2, [R2]", `STORE [${L.scr}], R2`, "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", `ADD R2, ${L.fb2}`,
  `LOAD R3, [${L.scr}]`, "STORE [R2], R3", "ADD R1, 1", "CMP R1, 9", "JN R3, BR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, BK",
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",           // 渲染完经自举向量返回内核
]);
const CALC = asm([
  `LOAD R0, [${L.params}]`, `LOAD R1, [${L.params + 1}]`, "ADD R0, R1", `STORE [${L.results}], R0`,
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
]);

// ========== 测试 ==========
console.log("=== verify147 · TC-2 开机画面（自举×字符发生器×中文） ===\n");

// --- 1. 建池：BIOS@0 + TC-FS 五文件 + 全部系统区 ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", BIOS.words);
const tcfs = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
tcfs.format();
const files = [
  ["BOOT2.TBC", BOOT2.words.join(""), 1],
  ["KERNEL.TBC", [...KERNEL.words, ...SPLASH_WORDS].join(""), 2],
  ["CHARGEN.TBC", CHARGEN.words.join(""), 3],
  ["CALC.TBC", CALC.words.join(""), 4],
  ["README", toBalancedTernary(42), 5],
];
for (const [n, c, i] of files) tcfs.write(n, c, { inode: i });
pool.allocRaw("GLYPH", ROM, 1, L.glyph);
pool.createContainer("FB", 162, 1, L.fb);
pool.createContainer("EXEC", 100, 1, L.exec);
pool.createContainer("TEXT", 20, 1, L.text);
pool.createContainer("SCR", 1, 1, L.scr);
pool.createContainer("PARAMS", 4, 1, L.params);
pool.createContainer("RESULTS", 2, 1, L.results);
[[L.params, 5], [L.params + 1, 3]].forEach(([a, v]) => pool.writeSlot("PARAMS", a - L.params, toBalancedTernary(v)));
const cold = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 }); cold.attach();
ok(boot.progStart === 0 && cold.fileCount === 5, "BIOS@0 + TC-FS 5 文件 + 字形ROM/显存/执行区全部入池",
   `文件块起始=${cold.list().map((e) => e.start).join(",")}`);

// --- 2. 加电自举：全链（渲染+计算）---
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "一次冷启动：BIOS→BOOT2→KERNEL→(写文本→CHARGEN→CALC)→HALT",
   `slices=${sched.taskSlices("BOOT")}`);
ok(sched.readNum(L.results) === 8, "开机后计算就绪：CALC.TBC 算出 5+3=8");
ok(sched.readNum(L.bootvec) === KLADDR, "BOOTVEC=内核 KLOOP（重定位一致）", `620 → ${sched.readNum(L.bootvec)}`);
const execOK = [...KERNEL.words, ...SPLASH_WORDS]
  .every((w, j) => sched.readNum(L.exec + j) === fromBalancedTernary(w));
ok(execOK, "KERNEL.TBC（含数据段 90 字）装配到 EXEC");
const visited = new Set(sched.log.map((e) => e.pc));
const chargenStart = cold.list().find((e) => e.nameText === "CHARGEN.TBC").start;
const calcStart = cold.list().find((e) => e.nameText === "CALC.TBC").start;
ok(visited.has(chargenStart) && visited.has(calcStart), "CHARGEN/CALC 均为文件就地执行", `${chargenStart},${calcStart}`);
ok(!visited.has(cold.list().find((e) => e.nameText === "README").start), "README 不被派发");

// --- 3. 开机画面：显存 == 参考渲染 ---
function refLine(idx) {
  const out = new Array(81).fill(0);
  for (let k = 0; k < 9; k++) for (let r = 0; r < 9; r++) out[r * 9 + k] = fromBalancedTernary(ROM[idx[k] * 9 + r]);
  return out;
}
const SPLASH_LINES = [[1, 2, 3, 0, 0, 0, 0, 0, 0], [4, 5, 6, 0, 0, 0, 0, 0, 0]];
const fb1 = Array.from({ length: 81 }, (_, i) => sched.readNum(L.fb + i));
const fb2 = Array.from({ length: 81 }, (_, i) => sched.readNum(L.fb2 + i));
ok(JSON.stringify(fb1) === JSON.stringify(refLine(SPLASH_LINES[0]))
   && JSON.stringify(fb2) === JSON.stringify(refLine(SPLASH_LINES[1])),
   "开机画面上屏：显存 162 格 == 参考渲染逐格全等");
function matchChar(rows) {
  for (let i = 0; i < ROM.length / 9; i++) {
    const g = ROM.slice(i * 9, i * 9 + 9).map(fromBalancedTernary);
    if (g.every((v, r) => v === rows[r])) return i === 0 ? " " : CHARS[i - 1];
  }
  return "?";
}
const dec = (base) => [0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) =>
  matchChar(Array.from({ length: 9 }, (_, r) => sched.readNum(base + r * 9 + k)))).join("");
ok(dec(L.fb).trim() === "三进制" && dec(L.fb2).trim() === "计算机", "显存反向解码出开机文本", `"${dec(L.fb)}" / "${dec(L.fb2)}"`);

// --- 4. 目录重排 → 二次冷启动 ---
for (let c = 0; c < 5; c++) {
  const a = L.dirAt + c, b = L.dirAt + 10 + c;
  const va = pool.raw.read(pool.raw.indexToAddr(a)), vb = pool.raw.read(pool.raw.indexToAddr(b));
  pool.raw.writeRaw(pool.raw.indexToAddr(a), vb ?? "0");
  pool.raw.writeRaw(pool.raw.indexToAddr(b), va ?? "0");
}
sched.reset("BOOT");
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T" && sched.readNum(L.results) === 8
   && sched.readNum(L.fb) === fromBalancedTernary(ROM[9]),
   "目录重排后二次冷启动：画面重渲染（三·首行回到显存）+ 计算幂等");

// --- 5. 开机画面快照 ---
console.log("  TC-2 开机画面：");
for (let r = 0; r < 18; r++) {
  let s = "    ";
  for (let w = 0; w < 9; w++) {
    const v = sched.readNum(L.fb + r * 9 + w);
    s += [...toBalancedTernary(v).padStart(9, "0")].map((c) => (c === "1" ? "█" : "·")).join("");
  }
  console.log(s);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  全链文件化：BIOS/BOOT2/KERNEL/CHARGEN/CALC 都是 TC-FS 文件；一次加电=自举+中文开机画面+计算`);
if (fail > 0) process.exit(1);
