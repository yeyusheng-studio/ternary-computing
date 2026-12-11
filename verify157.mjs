/**
 * verify157 —— CHARGEN 渲染：tc2asm 符号拼装 + 内核自调度 + 字形 ROM 刷屏
 *
 * verify155（tc2asm）× verify153（内核机器码调度）× verify146（矢量字形 ROM）的合成——
 * TC-2 的"显示驱动"闭环：显示 = 一个内核派发的常驻渲染任务。
 *
 *   宿主预填 IN-LOG（9 格字形索引）→ 内核派发 CHARGEN worker →
 *   worker 双重循环：FB[r*9+k] ← GLYPH[INLOG[k]*9+r]（整屏 81 格）→
 *   每整屏 pass 计数 +1（TCB 槽 7）→ 3 pass 后自写终态 T →
 *   内核 KRES 见 T → ALLDONE → HALT（BOOT 终态）。
 *
 * 布局（两遍法预算，同 verify154）：
 *   PROG_BOOT @0（内核 18 inst=36 词）→ gap → TCB_BOOT(8) → gap →
 *   PROG_CHARGEN @cgStart（34 inst=68 词）
 *   GLYPH @130（63 词=7 字形×9 行）  IN-LOG @200（9 词）  FB @220（81 词）
 *   SYSC @600（KRES/CURPROG）        TCB_CHG @620（8 槽）
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { assemble, M } from "./dist/core/tc2asm.js";
import { TC2_ROM_WORDS } from "./dist/core/tc2GlyphRom.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 布局：固定系统格 ----------
const L = {
  kres: 600, curprog: 601,          // SYSC：内核续跑点 / 当前任务入口
  tcbc: 620,                        // CHARGEN TCB（8 槽：0=状态 1-3=R0-R2 5=PC 6=SP 7=pass 计数）
  glyph: 130, inlog: 200, fb: 220,
};
const PASSES = 3;

// ---------- 内核模板：预置 KRES/CURPROG → 进 CHARGEN → KRES 查终态 → 重派发 → HALT ----------
const K_TPL = () => [
  "MOV R0, CGSTART", `STORE [${L.curprog}], R0`,
  "MOV R0, KRESOFF", `STORE [${L.kres}], R0`,    // KRESOFF=KRES 行偏移×2（两遍法传入）
  "MOV R3, CGSTART", "JMPR R3",                  // 首次派发：直接进 CHARGEN
  "KRES:",
  `LOAD R0, [${L.tcbc}]`, "CMP R0, T", "JZ R3, ALLDONE", "JMP SW1",
  "SW1:",
  "MOV R0, CGSTART", `STORE [${L.curprog}], R0`,
  `LOAD R0, [${L.tcbc + 1}]`, `LOAD R1, [${L.tcbc + 2}]`, `LOAD R2, [${L.tcbc + 3}]`,
  `LOAD R3, [${L.tcbc + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
];

// ---------- CHARGEN 模板：双重循环刷屏 → pass 计数 → 3 pass 终态 ----------
const CG_TPL = () => [
  "CHLOOP:",
  "MOV R0, 0",                                   // k = 列（0..8）
  "AK:", "MOV R1, 0",                            // r = 行（0..8）
  "AR:",
  `MOV R2, ${L.inlog}`, "ADD R2, R0", "LOAD R2, [R2]",        // R2 = INLOG[k]（基址+k 再解引用）
  "MOV R3, 9", "MUL R3, R2", "ADD R3, R1", `ADD R3, ${L.glyph}`,
  "LOAD R3, [R3]",                                            // R3 = GLYPH[idx*9+r]
  "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", `ADD R2, ${L.fb}`,
  "STORE [R2], R3",                                           // FB[r*9+k] ← 行字
  "ADD R1, 1", "CMP R1, 9", "JN R3, AR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, AK",
  // 整屏 pass 完成：槽 7 计数，==PASSES → 终态退出；否则 yield 整屏重刷
  `LOAD R1, [${L.tcbc + 7}]`, "ADD R1, 1", `STORE [${L.tcbc + 7}], R1`,
  `CMP R1, ${PASSES}`, "JZ R3, EXIT",
  ...M.yieldBack(L.curprog, L.kres, L.tcbc, 0),  // 续跑=CURPROG+0=CHARGEN 入口
  "EXIT:", ...M.workerExit(L.tcbc, L.kres),
];

// ---------- 两遍法：pass1 拿布局，pass2 真实地址 ----------
const K1 = assemble(K_TPL(), { CGSTART: 0, KRESOFF: 0 });   // pass1：占位编过，只拿 labels/length
const kernelLen = K1.words.length;
const cgStart = kernelLen + 1 + 8 + 1;           // PROG_BOOT + gap + TCB_BOOT(8) + gap
const KERNEL = assemble(K_TPL(), { CGSTART: cgStart, KRESOFF: K1.labels.KRES * 2 });
const CHARGEN = assemble(CG_TPL(), { CGSTART: cgStart, KRESOFF: K1.labels.KRES * 2 });

// ---------- 建池 ----------
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", KERNEL.words);

// CHARGEN 程序字入池（内核自建任务，同 verify154 的 WRA/WRB）
for (let i = 0; i < CHARGEN.words.length; i++) {
  pool.raw.writeRaw(pool.raw.indexToAddr(cgStart + i), CHARGEN.words[i]);
}
// 字形 ROM（7 字形 × 9 行 = 63 词）
for (let i = 0; i < TC2_ROM_WORDS.length; i++) {
  pool.raw.writeRaw(pool.raw.indexToAddr(L.glyph + i), TC2_ROM_WORDS[i]);
}
// IN-LOG：字形索引（"三进制计算机" + 3 空白）
const indices = [1, 2, 3, 0, 4, 5, 6, 0, 0];
for (let i = 0; i < 9; i++) {
  pool.raw.writeRaw(pool.raw.indexToAddr(L.inlog + i), toBalancedTernary(indices[i]));
}
// 内核自建 CHARGEN TCB（就绪、寄存器清零、PC=入口、SP=池顶）
pool.createContainer("SYSC", 8, 0, L.kres);
pool.createContainer("TCB_CHG", 8, 0, L.tcbc);
pool.writeSlot("TCB_CHG", 0, "1");
for (let s = 1; s <= 4; s++) pool.writeSlot("TCB_CHG", s, "0");
pool.writeSlot("TCB_CHG", 5, toBalancedTernary(cgStart));
pool.writeSlot("TCB_CHG", 6, toBalancedTernary(728));
pool.writeSlot("TCB_CHG", 7, "0");

// ========== 测试 ==========
console.log("=== verify157 · CHARGEN 渲染（tc2asm + 内核自调度 + 字形 ROM） ===\n");

ok(boot.progStart === 0, "布局预算一致", `内核 ${kernelLen} 词，CHARGEN@${cgStart}（${CHARGEN.words.length} 词）`);

// --- 加电：时间片轮转直到 BOOT 终态 ---
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "全链：内核派发 CHARGEN → 3 整屏渲染 → 终态 → 内核 HALT",
   `slices=${sched.taskSlices("BOOT")}`);
ok(sched.taskSlices("BOOT") > 1, "跨多时间片（切片边界上下文保存/恢复正确）");
ok(pool.readSlot("TCB_CHG", 0) === "T" && fromBalancedTernary(pool.readSlot("TCB_CHG", 7)) === PASSES,
   "worker 自写终态 + pass 计数", `state=${pool.readSlot("TCB_CHG", 0)} passes=${fromBalancedTernary(pool.readSlot("TCB_CHG", 7))}`);

// --- 断言：FB 81 格 == tc2GlyphRom 渲染期望 ---
function refCell(k, r) {
  return fromBalancedTernary(TC2_ROM_WORDS[indices[k] * 9 + r]);
}
let fbBad = 0;
for (let k = 0; k < 9; k++) for (let r = 0; r < 9; r++) {
  const v = pool.raw.read(pool.raw.indexToAddr(L.fb + r * 9 + k));
  const got = v ? fromBalancedTernary(v) : 0;
  if (got !== refCell(k, r)) fbBad++;
}
ok(fbBad === 0, "显存 81 格 == tc2GlyphRom 渲染期望", `bad=${fbBad}`);

// --- ASCII 快照（每格字 9 trit：1=█，其余 ·） ---
console.log("  屏幕快照：");
for (let r = 0; r < 9; r++) {
  let s = "    ";
  for (let w = 0; w < 9; w++) {
    const v = pool.raw.read(pool.raw.indexToAddr(L.fb + r * 9 + w));
    const n = v ? fromBalancedTernary(v) : 0;
    s += [...toBalancedTernary(n).padStart(9, "0")].map((c) => (c === "1" ? "█" : "·")).join("");
  }
  console.log(s);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  CHARGEN 渲染：tc2asm 符号拼装 + 内核机器码调度 + 字形 ROM——显示驱动闭环`);
if (fail > 0) process.exit(1);
