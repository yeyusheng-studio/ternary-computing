/**
 * verify153 —— 机器码上下文切换：内核自建任务并调度（双 TCB 并发的地基）
 *
 * 架构跃迁：宿主调度器只管 BOOT（内核）——**TC-2 内核自己在机器码里做 TCB 级
 * 上下文切换**。内核自建两个 worker 任务（allocRaw 程序 + createContainer TCB，
 * 宿主调度器不可见），轮流切入切出：
 *
 *   切入（SW1/SW2）：发布 CURPROG=worker 起始 → 载 worker R0-R2（TCB 槽 1-3）→
 *     R3←TCB 槽 5（PC）→ JMPR R3。ABI：R3 是旗标寄存器，不跨切换保存。
 *   切出（yield）：worker 存 R0-R2 到自己 TCB、TCB 槽 5 ← CURPROG+续跑偏移
 *     （CURPROG 由内核每次切入前发布）、LOAD R3,[KRES] → JMPR（内核 KRES 路径
 *     从 [KC] 重载游标——内核无状态，无需保存内核寄存器）。
 *
 * worker 每写一个输出就 yield——迭代级强制交错。kernel 无状态循环 + worker
 * 上下文全在各自 TCB = 双 TCB 并发的地基。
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

const N = 10;
// 细胞地址（布局预算，spawn 后断言一致；W1T/W2T 由预算回填）
const KC = 300, KRES = 302, CURPROG = 304, W1OUT = 200, W2OUT = 220;
let W1T = 0, W2T = 0;
let W1START = 0, W2START = 0;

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

// ---------- worker 模板：OUT[i]=i，每轮 yield（两遍法：contOff = LOOP 行×2） ----------
const WRK_TPL = (outBase, vBase, tcb, contOff) => ([
  "LOOP:",
  `LOAD R0, [${tcb + 7}]`,            // i（跨 yield 存在 TCB 槽 7）
  `MOV R1, ${outBase}`, "ADD R1, R0",
  `LOAD R2, [${tcb + 7}]`, `ADD R2, ${vBase}`, "STORE [R1], R2",   // OUT[i] = vBase + i
  // ---- yield：存 R0-R2 → TCB，续跑 PC → TCB 槽 5，回内核 ----
  `STORE [${tcb + 1}], R0`, `STORE [${tcb + 2}], R1`, `STORE [${tcb + 3}], R2`,
  `LOAD R2, [${CURPROG}]`, `ADD R2, ${contOff}`, `STORE [${tcb + 5}], R2`,
  `LOAD R1, [${tcb + 7}]`, "ADD R1, 1", `STORE [${tcb + 7}], R1`,
  `LOAD R1, [${tcb + 7}]`, "CMP R1, 10", "JN R3, KBACK",
  "MOV R1, T", `STORE [${tcb}], R1`,   // i=10 → 终态 T
  "KBACK:",
  `LOAD R3, [${KRES}]`, "JMPR R3",
]);

// ---------- 内核模板：无状态轮转循环（两遍法：KRES 偏移） ----------
const K_TPL = (w1Start, w2Start, kresOff) => ([
  "MOV R0, 1", `STORE [${KC}], R0`,
  "MOV R0, 0", `ADD R0, ${kresOff}`, `STORE [${KRES}], R0`,   // 内核起始=0（BOOT@0）
  "KRES:",
  `LOAD R0, [${KC}]`, "CMP R0, 1", "JZ R3, CHK1", "JMP CHK2",
  "CHK1:", `LOAD R0, [${W1T}]`, "CMP R0, T", "JZ R3, TO2", "JMP SW1",
  "TO2:", "MOV R0, 2", `STORE [${KC}], R0`, "JMP CHK2",
  "CHK2:", `LOAD R0, [${W2T}]`, "CMP R0, T", "JZ R3, ALLDONE", "JMP SW2",
  "SW1:",
  "MOV R0, 2", `STORE [${KC}], R0`,
  `MOV R0, ${w1Start}`, `STORE [${CURPROG}], R0`,
  `LOAD R0, [${W1T + 1}]`, `LOAD R1, [${W1T + 2}]`, `LOAD R2, [${W1T + 3}]`,
  `LOAD R3, [${W1T + 5}]`, "JMPR R3",
  "SW2:",
  "MOV R0, 1", `STORE [${KC}], R0`,
  `MOV R0, ${w2Start}`, `STORE [${CURPROG}], R0`,
  `LOAD R0, [${W2T + 1}]`, `LOAD R1, [${W2T + 2}]`, `LOAD R2, [${W2T + 3}]`,
  `LOAD R3, [${W2T + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
]);

// ========== 测试 ==========
console.log("=== verify153 · 机器码上下文切换（内核自调度） ===\n");

// --- 1. 两遍法：先预算布局，再回填 ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);

const WRK1p = asm(WRK_TPL(W1OUT, 0, W1T, 0));
const WRK2p = asm(WRK_TPL(W2OUT, 100, W2T, 0));
// 布局预算：PROG_BOOT → TCB_BOOT(9) → PROG_WORA → TCB_WORA(9) → PROG_WORB → TCB_WORB(9)
const bootLen = asm(K_TPL(0, 0, 0)).words.length;
const w1Start0 = bootLen + 1 + 8 + 1;   // PROG_BOOT + gap + TCB_BOOT(8格) + gap
const w1Tcb0 = w1Start0 + WRK1p.words.length + 1;
const w2Start0 = w1Tcb0 + 8 + 1;
const w2Tcb0 = w2Start0 + WRK2p.words.length + 1;
W1START = w1Start0; W2START = w2Start0;
W1T = w1Tcb0; W2T = w2Tcb0;   // 真实 TCB 地址回填（此前内核/worker 均汇编在占位符上）
const WRK1 = asm(WRK_TPL(W1OUT, 0, W1T, WRK1p.labels.LOOP * 2));
const WRK2 = asm(WRK_TPL(W2OUT, 100, W2T, WRK2p.labels.LOOP * 2));
const K0 = asm(K_TPL(0, 0, 0));
const KERNEL = asm(K_TPL(W1START, W2START, K0.labels.KRES * 2));

// --- 2. 建池：BOOT spawn + 内核自建 worker（allocRaw + 手工 TCB，宿主不可见） ---
const boot = sched.spawn("BOOT", KERNEL.words);
const w1Info = pool.allocRaw("PROG_WORA", WRK1.words);
pool.createContainer("TCB_WORA", 8);
const w2Info = pool.allocRaw("PROG_WORB", WRK2.words);
pool.createContainer("TCB_WORB", 8);
pool.createContainer("W1OUT", N, 1, W1OUT);
pool.createContainer("W2OUT", N, 1, W2OUT);
pool.createContainer("KC", 1, 1, KC);
pool.createContainer("KRES", 1, 1, KRES);
pool.createContainer("CURPROG", 1, 1, CURPROG);
// 内核自建 worker 任务（mini-spawn：宿主调度器不可见）
for (const [tcbName, info] of [["TCB_WORA", w1Info], ["TCB_WORB", w2Info]]) {
  const base = pool.raw.addrToIndex(pool.describe(tcbName).start);
  pool.writeSlot(tcbName, 0, "1");                                                  // READY
  for (let s = 1; s <= 4; s++) pool.writeSlot(tcbName, s, "0");
  pool.writeSlot(tcbName, 5, toBalancedTernary(pool.raw.addrToIndex(info.start)));  // PC=入口
  pool.writeSlot(tcbName, 6, toBalancedTernary(728));                               // SP
  pool.writeSlot(tcbName, 7, "0");                                                  // i=0
}
const W1Treal = pool.raw.addrToIndex(pool.describe("TCB_WORA").start);
const W2Treal = pool.raw.addrToIndex(pool.describe("TCB_WORB").start);
ok(boot.progStart === 0 && W1Treal === W1T && W2Treal === W2T,
   "布局预算一致：内核@0，worker TCB 烘焙地址正确", `W1T=${W1T} W2T=${W2T}`);

// --- 3. 加电：内核机器码轮流切换两 worker ---
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "内核跑完：两 worker 终态后 ALLDONE HALT",
   `slices=${sched.taskSlices("BOOT")}`);
ok(pool.readSlot("TCB_WORA", 0) === "T" && pool.readSlot("TCB_WORB", 0) === "T",
   "两 worker 终态=T（内核机器码写的）");

// --- 4. 迭代级交错下输出序列完好 ---
const w1out = Array.from({ length: N }, (_, i) => sched.readNum(W1OUT + i));
const w2out = Array.from({ length: N }, (_, i) => sched.readNum(W2OUT + i));
ok(w1out.join(",") === Array.from({ length: N }, (_, i) => i).join(","),
   "WORA 输出 0..9 顺序完好", w1out.join(","));
ok(w2out.join(",") === Array.from({ length: N }, (_, i) => 100 + i).join(","),
   "WORB 输出 100..109 顺序完好", w2out.join(","));

// --- 5. 交错证据：轨迹中内核与两 worker 多次往返 ---
const stage = (pc) => (pc < bootLen ? "K" : pc < W1START + WRK1.words.length ? "1" : pc < W2START + WRK2.words.length ? "2" : "?");
const seq = sched.log.map((e) => stage(e.pc)).join("");
let flips = 0;
for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) flips++;
ok(flips >= 20, "轨迹内核↔worker 往返 ≥20 次（机器码切换真实发生）",
   `前 80: ${seq.slice(0, 80)} flips=${flips}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  内核自调度：自建任务 + TCB 切换（R3=旗标不保存 ABI，内核无状态循环）`);
if (fail > 0) process.exit(1);
