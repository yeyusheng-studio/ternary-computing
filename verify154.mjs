/**
 * verify154 —— 调度 × FS 合成：worker 在内核自调度下经系统调用写文件
 *
 * verify153（内核机器码调度）× verify152（自旋锁 FS syscall）的合成——
 * TC-2 的"进程通过操作系统共享资源"闭环：
 *
 *   宿主只切 BOOT（内核）→ 内核先派发 FSSVC.TBC 初始化（发布 FSVEC）→
 *   内核机器码轮流切入 WRA/WRB 两个 worker（TCB 切换，R3=旗标 ABI）→
 *   worker 每轮：算值 → 自旋锁 → op2 写一字（offset=j）到自己的输出文件 →
 *   还锁 → yield 回内核 → 10 轮后自写终态 T → 两 worker 终态后内核 HALT。
 *
 * 输出文件 A-OUT.DAT=1..10、B-OUT.DAT=100..109 由机器码经 FS 服务写入——
 * 内核调度、文件系统、系统调用三层第一次在同一池上协同。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TcFs } from "./dist/core/tcfs.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}
const fixedW6 = (n) => toBalancedTernary(n).padStart(9, "0");

// ---------- 布局：系统格集中在 SYSC 容器 ----------
const L = {
  op: 600, inodeA: 601, buf: 602, count: 603, offset: 604, status: 605,
  stashV: 606, stashS: 607, stashL: 608, busy: 609,
  fsvec: 610, retcell: 611, fsinit: 612, curprog: 613, kc: 614, kres: 615,
  w1t: 617, w2t: 626,   // 内核自建 worker TCB（cap 8 各）
  vcell: 635,           // worker 私有值格
  dirAt: 644, superAt: 640,
};
const N = 10;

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

// ---------- FSSVC（op1/2/3 + 自发布 init；init 后经 [KRES] 回内核） ----------
const SVC_TPL = (entryOff) => ([
  `LOAD R0, [${L.fsinit}]`, "CMP R0, 1", "JZ R3, SVC",
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${entryOff}`, `STORE [${L.fsvec}], R0`,
  "MOV R0, 1", `STORE [${L.fsinit}], R0`,
  `LOAD R1, [${L.kres}]`, "JMPR R1",
  "SVC:",
  `LOAD R0, [${L.op}]`, "CMP R0, 3", "JZ R3, ENUMOP",
  `LOAD R1, [${L.inodeA}]`, `MOV R2, ${L.dirAt}`,
  "SSCAN:", "LOAD R0, [R2]", "CMP R0, 0", "JZ R3, NOTF", "CMP R0, R1", "JZ R3, FOUND",
  "ADD R2, 5", "JMP SSCAN",
  "FOUND:", "ADD R2, 3", `LOAD R3, [R2]`, `STORE [${L.stashS}], R3`,
  "ADD R2, 1", `LOAD R3, [R2]`, `STORE [${L.stashL}], R3`,
  `LOAD R0, [${L.op}]`, "CMP R0, 1", "JZ R3, READOP", "CMP R0, 2", "JZ R3, WRITEOP", "JMP NOTF",
  "READOP:", "MOV R0, 0",
  "RLOOP:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, RBODY", "JMP DONE",
  "RBODY:", `LOAD R2, [${L.stashS}]`, "ADD R2, R0", "LOAD R2, [R2]", `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.buf}]`, "ADD R2, R0", `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP RLOOP",
  "WRITEOP:", "MOV R0, 0",
  "WLOOP:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, WBODY", "JMP DONE",
  "WBODY:", `LOAD R2, [${L.buf}]`, "ADD R2, R0", "LOAD R2, [R2]", `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.stashS}]`, `LOAD R3, [${L.offset}]`, "ADD R2, R3", "ADD R2, R0",
  `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP WLOOP",
  "ENUMOP:", "MOV R0, 0",
  "EL3:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, EB3", "JMP EDONE",
  "EB3:", `MOV R2, ${L.dirAt}`, "ADD R2, R0", "LOAD R2, [R2]", `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.buf}]`, "ADD R2, R0", `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP EL3",
  "EDONE:", `LOAD R0, [${L.count}]`, `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "DONE:", "MOV R0, 1", `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "NOTF:", "MOV R0, 0", `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
]);
const S1 = asm(SVC_TPL(0));
const FSSVC = asm(SVC_TPL(S1.labels.SVC * 2));

// ---------- worker 模板：10 轮（算值→锁→syscall→还锁→j++→yield/终态），每轮必 yield ----------
const WR_TPL = (vBase, inode, tcb, contOff, loopOff) => ([
  "LOOP:",
  `LOAD R0, [${tcb + 7}]`,                          // j
  `MOV R1, ${vBase}`, "ADD R1, R0", `STORE [${L.vcell}], R1`,
  "SPIN:", `LOAD R1, [${L.busy}]`, "CMP R1, 1", "JZ R3, SPIN",
  "MOV R1, 1", `STORE [${L.busy}], R1`,
  "MOV R1, 2", `STORE [${L.op}], R1`,               // op=2 写
  `MOV R1, ${inode}`, `STORE [${L.inodeA}], R1`,
  `MOV R1, ${L.vcell}`, `STORE [${L.buf}], R1`,
  "MOV R1, 1", `STORE [${L.count}], R1`,
  `LOAD R1, [${tcb + 7}]`, `STORE [${L.offset}], R1`,
  `LOAD R1, [${L.curprog}]`, `ADD R1, ${contOff}`, `STORE [${L.retcell}], R1`,
  `LOAD R1, [${L.fsvec}]`, "JMPR R1",
  "CONT:",
  "MOV R1, 0", `STORE [${L.busy}], R1`,             // 还锁
  `LOAD R1, [${tcb + 7}]`, "ADD R1, 1", `STORE [${tcb + 7}], R1`,   // j++
  `LOAD R1, [${tcb + 7}]`, "CMP R1, 10", "JN R3, YLD",
  "MOV R1, T", `STORE [${tcb}], R1`,                // 终态
  "YLD:",
  `LOAD R1, [${L.curprog}]`, `ADD R1, ${loopOff}`, `STORE [${tcb + 5}], R1`,   // 续跑=LOOP
  `LOAD R1, [${L.kres}]`, "JMPR R1",                // yield 回内核
]);

// ---------- 内核模板：预置 KRES → FSSVC init → 无状态轮转切 WRA/WRB → ALLDONE ----------
const K_TPL = (fssvcStart, w1Start, w2Start, kresOff) => ([
  "MOV R0, 1", `STORE [${L.kc}], R0`,
  `MOV R0, ${kresOff}`, `STORE [${L.kres}], R0`,    // 先预置 KRES（FSSVC init 要经它返回）
  `MOV R0, ${fssvcStart}`, `STORE [${L.curprog}], R0`,
  `MOV R3, ${fssvcStart}`, "JMPR R3",               // FSSVC init（发布 FSVEC 后经 [KRES] 回）
  "KRES:",
  `LOAD R0, [${L.kc}]`, "CMP R0, 1", "JZ R3, CHK1", "JMP CHK2",
  "CHK1:", `LOAD R0, [${L.w1t}]`, "CMP R0, T", "JZ R3, TO2", "JMP SW1",
  "TO2:", "MOV R0, 2", `STORE [${L.kc}], R0`, "JMP CHK2",
  "CHK2:", `LOAD R0, [${L.w2t}]`, "CMP R0, T", "JZ R3, ALLDONE", "JMP SW2",
  "SW1:",
  "MOV R0, 2", `STORE [${L.kc}], R0`,
  `MOV R0, ${w1Start}`, `STORE [${L.curprog}], R0`,
  `LOAD R0, [${L.w1t + 1}]`, `LOAD R1, [${L.w1t + 2}]`, `LOAD R2, [${L.w1t + 3}]`,
  `LOAD R3, [${L.w1t + 5}]`, "JMPR R3",
  "SW2:",
  "MOV R0, 1", `STORE [${L.kc}], R0`,
  `MOV R0, ${w2Start}`, `STORE [${L.curprog}], R0`,
  `LOAD R0, [${L.w2t + 1}]`, `LOAD R1, [${L.w2t + 2}]`, `LOAD R2, [${L.w2t + 3}]`,
  `LOAD R3, [${L.w2t + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
]);

// ========== 测试 ==========
console.log("=== verify154 · 调度 × FS 合成（worker 经系统调用写文件） ===\n");

// --- 1. 两遍法：worker/内核以真实地址重汇编 ---
const WR1p = asm(WR_TPL(1, 6, L.w1t, 0, 0));
const WR2p = asm(WR_TPL(100, 7, L.w2t, 0, 0));
const K0 = asm(K_TPL(0, 0, 0, 0));
const kernelLen = K0.words.length;
const fssvcStart = kernelLen + 1 + 8 + 1;            // PROG_BOOT + gap + TCB_BOOT(8) + gap
const wraStart = fssvcStart + FSSVC.words.length + 1;
const wrbStart = wraStart + WR1p.words.length + 1;
const KERNEL = asm(K_TPL(fssvcStart, wraStart, wrbStart, K0.labels.KRES * 2));
const WR1 = asm(WR_TPL(1, 6, L.w1t, WR1p.labels.CONT * 2, WR1p.labels.LOOP * 2));
const WR2 = asm(WR_TPL(100, 7, L.w2t, WR2p.labels.CONT * 2, WR2p.labels.LOOP * 2));

// --- 2. 建池 ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", KERNEL.words);
const tcfs = new TcFs(pool, { superAt: L.superAt, dirAt: L.dirAt, maxFiles: 7 });
tcfs.format();
tcfs.write("FSSVC.TBC", FSSVC.words.join(""), { inode: 3 });
tcfs.write("WRA.TBC", WR1.words.join(""), { inode: 4 });
tcfs.write("WRB.TBC", WR2.words.join(""), { inode: 5 });
tcfs.write("A-OUT.DAT", Array.from({ length: N }, () => "000000000").join(""), { inode: 6 });
tcfs.write("B-OUT.DAT", Array.from({ length: N }, () => "000000000").join(""), { inode: 7 });
pool.createContainer("SYSC", 16, 0, 600);
pool.createContainer("TCB_WORA", 8, 0, L.w1t);
pool.createContainer("TCB_WORB", 8, 0, L.w2t);
pool.createContainer("VCELL", 1, 1, L.vcell);
// 内核自建 worker 任务
for (const [tcbName, start] of [["TCB_WORA", wraStart], ["TCB_WORB", wrbStart]]) {
  pool.writeSlot(tcbName, 0, "1");                                                    // READY
  for (let s = 1; s <= 4; s++) pool.writeSlot(tcbName, s, "0");
  pool.writeSlot(tcbName, 5, toBalancedTernary(start));                               // PC=入口
  pool.writeSlot(tcbName, 6, toBalancedTernary(728));                                 // SP
  pool.writeSlot(tcbName, 7, "0");                                                    // j=0
}
const fssvcReal = pool.raw.addrToIndex(pool.describe("FILE_FSSVC.TBC").start);
ok(boot.progStart === 0 && fssvcReal === fssvcStart, "布局预算一致", `FSSVC@${fssvcReal}`);

// --- 3. 加电 ---
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "全链：内核派发 FSSVC 初始化 → 交替切 WRA/WRB → 各 10 次 FS 写 → 终态 → HALT",
   `slices=${sched.taskSlices("BOOT")}`);

// --- 4. 输出文件 = 机器码经 FS 写入的序列 ---
const aStart = pool.raw.addrToIndex(pool.describe("FILE_A-OUT.DAT").start);
const bStart = pool.raw.addrToIndex(pool.describe("FILE_B-OUT.DAT").start);
const aOut = Array.from({ length: N }, (_, i) => sched.readNum(aStart + i));
const bOut = Array.from({ length: N }, (_, i) => sched.readNum(bStart + i));
ok(aOut.join(",") === Array.from({ length: N }, (_, i) => 1 + i).join(","),
   "WRA 经 FS 写：A-OUT = 1..10", aOut.join(","));
ok(bOut.join(",") === Array.from({ length: N }, (_, i) => 100 + i).join(","),
   "WRB 经 FS 写：B-OUT = 100..109", bOut.join(","));

// --- 5. 状态与机制 ---
ok(pool.readSlot("TCB_WORA", 0) === "T" && pool.readSlot("TCB_WORB", 0) === "T",
   "两 worker 终态=T（自己写的）");
ok(sched.readNum(L.busy) === 0 && sched.readNum(L.status) === 1 && sched.readNum(L.fsinit) === 1,
   "锁归零 / 末次调用成功 / FS 服务已初始化");
ok(sched.readNum(L.fsvec) === fssvcReal + S1.labels.SVC * 2, "FSVEC 自发布一致");

// --- 6. 交错轨迹 ---
const stage = (pc) => {
  if (pc < kernelLen) return "K";
  if (pc >= fssvcReal && pc < fssvcReal + FSSVC.words.length) return "F";
  if (pc >= wraStart && pc < wraStart + WR1.words.length) return "A";
  if (pc >= wrbStart && pc < wrbStart + WR2.words.length) return "B";
  return "?";
};
const seq = sched.log.map((e) => stage(e.pc)).join("");
let flips = 0;
for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) flips++;
ok(flips >= 20, "轨迹 K/A/B/F 多方交替 ≥20 次", `前 80: ${seq.slice(0, 80)} flips=${flips}`);
// 阶段游程（RLE）：看真实调度纹理
const rle = [];
let cur = seq[0], n = 1;
for (let i = 1; i < seq.length; i++) {
  if (seq[i] === cur) n++;
  else { rle.push(cur + n); cur = seq[i]; n = 1; }
}
rle.push(cur + n);
console.log("  阶段游程:", rle.join(" "));

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  调度×FS 合成：内核自调度 + 自旋锁 syscall + op2 追加——三子系统同一池协同`);
if (fail > 0) process.exit(1);
