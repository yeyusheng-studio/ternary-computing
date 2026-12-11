/**
 * verify155 —— Tc2Asm 汇编工具验证：符号解析 + 宏重构 verify154 全场景
 *
 * 工具投资的第一步验收：src/core/tc2asm.ts（assemble 符号解析 + M 高频宏）。
 * 两层验证：
 *   1. 单元：def 绝对替换 / label 相对跳转 / 混合 / 宏展开形态 / JZ 自环解析
 *   2. 集成（等价性证明）：用 tc2asm 重写 verify154 全场景——
 *      FSSVC 以**符号**书写（STORE [OP] 等，经 defs 解析为系统格地址）、
 *      worker 全宏拼装（M.acquire/fsCall/release/yieldBack/workerExit，
 *      偏移传符号名 CONT_OFF/LOOP_OFF 经 defs 解析）——
 *      行为必须与手写版（verify154）完全一致。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TcFs } from "./dist/core/tcfs.js";
import { assemble, M } from "./dist/core/tc2asm.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}
const N = 10, VCELL = 635, W1T = 617, W2T = 626;

// ========== 第一部分：单元 ==========
console.log("=== verify155 · Tc2Asm 汇编工具 ===\n");

ok(assemble(["MOV R1, FOO"], { FOO: 42 }).insts[0] === "MOV R1, 42", "def 符号 → 绝对数值（十进制）");
ok(assemble(["X:", "JMP X"]).insts[0] === "JMP 0", "label 自引用 → 相对偏移 0");
{
  const r = assemble(["TOP:", "LOAD R1, CELL", "ADD R1, 1", "CMP R1, 3", "JN R3, TOP"], { CELL: 600 });
  ok(r.insts[0] === "LOAD R1, 600" && r.insts[3] === "JN R3, -3",
     "label（相对跳转）与 def（绝对地址，十进制）混合解析", r.insts.join(" | "));
}
{
  const r = assemble(M.acquire(609));
  ok(r.insts[2] === "JZ R3, -2", "acquire 宏：JZ 自环经 label 解析为相对偏移 -2",
     r.insts.join(" | "));
}
{
  const cells = {
    op: 600, inodeA: 601, buf: 602, count: 603, offset: 604, status: 605,
    stashV: 606, stashS: 607, stashL: 608, busy: 609,
    fsvec: 610, retcell: 611, fsinit: 612, curprog: 613, kres: 615,
  };
  const r = assemble(M.fsCall(cells, { op: 2, inode: 7, buf: 635, count: 1, contOff: "CONT_OFF" }), { CONT_OFF: 33 });
  ok(r.insts.some((l) => l === "ADD R1, 33") && r.insts.some((l) => l === "STORE [611], R1"),
     "fsCall 宏：contOff 符号经 defs 解析（RETCELL 路径）");
}

// ========== 第二部分：集成——tc2asm 重写 verify154 全场景 ==========
console.log("  —— 集成：tc2asm 版 verify154 场景 ——");

const cells = {
  op: 600, inodeA: 601, buf: 602, count: 603, offset: 604, status: 605,
  stashV: 606, stashS: 607, stashL: 608, busy: 609,
  fsvec: 610, retcell: 611, fsinit: 612, curprog: 613, kres: 615,
};
const DIRAT = 644;

// --- FSSVC：全符号书写（OP/INODE/BUF... 经 defs → 系统格地址） ---
const svcLines = [
  "LOAD R0, [FSINIT]", "CMP R0, 1", "JZ R3, SVC",
  "LOAD R0, [CURPROG]", "ADD R0, SVC_OFF", "STORE [FSVEC], R0",
  "MOV R0, 1", "STORE [FSINIT], R0",
  "LOAD R1, [KRES_CELL]", "JMPR R1",
  "SVC:",
  "LOAD R0, [OP]", "CMP R0, 3", "JZ R3, ENUMOP",
  "LOAD R1, [INODE]", "MOV R2, DIRAT",
  "SSCAN:", "LOAD R0, [R2]", "CMP R0, 0", "JZ R3, NOTF", "CMP R0, R1", "JZ R3, FOUND",
  "ADD R2, 5", "JMP SSCAN",
  "FOUND:", "ADD R2, 3", "LOAD R3, [R2]", "STORE [STASHS], R3",
  "ADD R2, 1", "LOAD R3, [R2]", "STORE [STASHL], R3",
  "LOAD R0, [OP]", "CMP R0, 1", "JZ R3, READOP", "CMP R0, 2", "JZ R3, WRITEOP", "JMP NOTF",
  "READOP:", "MOV R0, 0",
  "RLOOP:", "LOAD R1, [COUNT]", "CMP R0, R1", "JN R3, RBODY", "JMP DONE",
  "RBODY:", "LOAD R2, [STASHS]", "ADD R2, R0", "LOAD R2, [R2]", "STORE [STASHV], R2",
  "LOAD R2, [BUF]", "ADD R2, R0", "LOAD R3, [STASHV]", "STORE [R2], R3",
  "ADD R0, 1", "JMP RLOOP",
  "WRITEOP:", "MOV R0, 0",
  "WLOOP:", "LOAD R1, [COUNT]", "CMP R0, R1", "JN R3, WBODY", "JMP DONE",
  "WBODY:", "LOAD R2, [BUF]", "ADD R2, R0", "LOAD R2, [R2]", "STORE [STASHV], R2",
  "LOAD R2, [STASHS]", "LOAD R3, [OFFSET]", "ADD R2, R3", "ADD R2, R0",
  "LOAD R3, [STASHV]", "STORE [R2], R3", "ADD R0, 1", "JMP WLOOP",
  "ENUMOP:", "MOV R0, 0",
  "EL3:", "LOAD R1, [COUNT]", "CMP R0, R1", "JN R3, EB3", "JMP EDONE",
  "EB3:", "MOV R2, DIRAT", "ADD R2, R0", "LOAD R2, [R2]", "STORE [STASHV], R2",
  "LOAD R2, [BUF]", "ADD R2, R0", "LOAD R3, [STASHV]", "STORE [R2], R3",
  "ADD R0, 1", "JMP EL3",
  "EDONE:", "LOAD R0, [COUNT]", "STORE [STATUS], R0",
  ...M.release(cells.busy), "LOAD R0, [RETCELL]", "JMPR R0",
  "DONE:", "MOV R0, 1", "STORE [STATUS], R0",
  ...M.release(cells.busy), "LOAD R0, [RETCELL]", "JMPR R0",
  "NOTF:", "MOV R0, 0", "STORE [STATUS], R0",
  ...M.release(cells.busy), "LOAD R0, [RETCELL]", "JMPR R0",
];
const svcDefs = {
  OP: cells.op, INODE: cells.inodeA, BUF: cells.buf, COUNT: cells.count,
  OFFSET: cells.offset, STATUS: cells.status, STASHV: cells.stashV,
  STASHS: cells.stashS, STASHL: cells.stashL, BUSY: cells.busy,
  FSVEC: cells.fsvec, RETCELL: cells.retcell, FSINIT: cells.fsinit,
  CURPROG: cells.curprog, KRES_CELL: cells.kres, DIRAT,
};
const svcOff = assemble(svcLines, { ...svcDefs, SVC_OFF: 0 }).labels.SVC * 2;
const fssvc = assemble(svcLines, { ...svcDefs, SVC_OFF: svcOff });

// --- worker：全宏拼装（偏移传符号名） ---
const workerLines = (vBase, inode, tcb) => [
  "LOOP:",
  `LOAD R0, [${tcb + 7}]`,
  `MOV R1, ${vBase}`, "ADD R1, R0", `STORE [${VCELL}], R1`,
  ...M.acquire(cells.busy),
  `LOAD R1, [${tcb + 7}]`, `STORE [${cells.offset}], R1`,   // offset=j（追加位置）
  ...M.fsCall(cells, { op: 2, inode, buf: VCELL, count: 1, contOff: "CONT_OFF" }),
  "CONT:",
  ...M.release(cells.busy),
  `LOAD R1, [${tcb + 7}]`, "ADD R1, 1", `STORE [${tcb + 7}], R1`,
  `LOAD R1, [${tcb + 7}]`, "CMP R1, 10", "JN R3, YLD",
  ...M.workerExit(tcb, cells.kres),
  "YLD:",
  ...M.yieldBack(cells.curprog, cells.kres, tcb, "LOOP_OFF"),
];
const w1p = assemble(workerLines(1, 6, W1T), { CONT_OFF: 0, LOOP_OFF: 0 });
const wr1 = assemble(workerLines(1, 6, W1T), { CONT_OFF: w1p.labels.CONT * 2, LOOP_OFF: w1p.labels.LOOP * 2 });
const w2p = assemble(workerLines(100, 7, W2T), { CONT_OFF: 0, LOOP_OFF: 0 });
const wr2 = assemble(workerLines(100, 7, W2T), { CONT_OFF: w2p.labels.CONT * 2, LOOP_OFF: w2p.labels.LOOP * 2 });

// --- 内核：宏载寄存器 + 符号地址（FSSVC/W1S/W2S 两遍法回填） ---
const kernelLines = [
  "MOV R0, 1", "STORE [KC], R0",
  "MOV R0, KRES_OFF", "STORE [KRES_CELL], R0",
  "MOV R0, FSSVC", "STORE [CURPROG], R0",
  "MOV R3, FSSVC", "JMPR R3",
  "KRES:",
  "LOAD R0, [KC]", "CMP R0, 1", "JZ R3, CHK1", "JMP CHK2",
  "CHK1:", "LOAD R0, [W1T]", "CMP R0, T", "JZ R3, TO2", "JMP SW1",
  "TO2:", "MOV R0, 2", "STORE [KC], R0", "JMP CHK2",
  "CHK2:", "LOAD R0, [W2T]", "CMP R0, T", "JZ R3, ALLDONE", "JMP SW2",
  "SW1:", "MOV R0, 2", "STORE [KC], R0", "MOV R0, W1S", "STORE [CURPROG], R0",
  ...M.loadR0R2(W1T), `LOAD R3, [${W1T + 5}]`, "JMPR R3",
  "SW2:", "MOV R0, 1", "STORE [KC], R0", "MOV R0, W2S", "STORE [CURPROG], R0",
  ...M.loadR0R2(W2T), `LOAD R3, [${W2T + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
];
const kSys = { KC: 614, KRES_CELL: 615, CURPROG: 613 };
const k1 = assemble(kernelLines, { FSSVC: 0, W1S: 0, W2S: 0, W1T, W2T, KRES_OFF: 0, ...kSys });
const kernelLen = k1.words.length;
const fssvcStart = kernelLen + 1 + 8 + 1;   // PROG_BOOT + gap + TCB_BOOT(8) + gap
const wraStart = fssvcStart + fssvc.words.length + 1;
const wrbStart = wraStart + wr1.words.length + 1;
const kernel = assemble(kernelLines, {
  FSSVC: fssvcStart, W1S: wraStart, W2S: wrbStart,
  W1T, W2T, KRES_OFF: k1.labels.KRES * 2, ...kSys,
});

// --- 建池与加电 ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", kernel.words);
const tcfs = new TcFs(pool, { superAt: 640, dirAt: 644, maxFiles: 7 });
tcfs.format();
tcfs.write("FSSVC.TBC", fssvc.words.join(""), { inode: 3 });
tcfs.write("WRA.TBC", wr1.words.join(""), { inode: 4 });
tcfs.write("WRB.TBC", wr2.words.join(""), { inode: 5 });
tcfs.write("A-OUT.DAT", Array.from({ length: N }, () => "000000000").join(""), { inode: 6 });
tcfs.write("B-OUT.DAT", Array.from({ length: N }, () => "000000000").join(""), { inode: 7 });
pool.createContainer("SYSC", 16, 0, 600);
pool.createContainer("TCB_WORA", 8, 0, W1T);
pool.createContainer("TCB_WORB", 8, 0, W2T);
pool.createContainer("VCELL", 1, 1, VCELL);
for (const [tcbName, start] of [["TCB_WORA", wraStart], ["TCB_WORB", wrbStart]]) {
  pool.writeSlot(tcbName, 0, "1");
  for (let s = 1; s <= 4; s++) pool.writeSlot(tcbName, s, "0");
  pool.writeSlot(tcbName, 5, toBalancedTernary(start));
  pool.writeSlot(tcbName, 6, toBalancedTernary(728));
  pool.writeSlot(tcbName, 7, "0");
}
const fssvcReal = pool.raw.addrToIndex(pool.describe("FILE_FSSVC.TBC").start);
ok(boot.progStart === 0 && fssvcReal === fssvcStart, "tc2asm 版布局预算一致", `FSSVC@${fssvcReal}`);

sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "全链：内核自调度 × FS syscall（全部经 tc2asm 生成）",
   `slices=${sched.taskSlices("BOOT")}`);
const aStart = pool.raw.addrToIndex(pool.describe("FILE_A-OUT.DAT").start);
const bStart = pool.raw.addrToIndex(pool.describe("FILE_B-OUT.DAT").start);
const aOut = Array.from({ length: N }, (_, i) => sched.readNum(aStart + i));
const bOut = Array.from({ length: N }, (_, i) => sched.readNum(bStart + i));
ok(aOut.join(",") === Array.from({ length: N }, (_, i) => 1 + i).join(","),
   "WRA 经 FS 写：A-OUT = 1..10（与手写版等价）", aOut.join(","));
ok(bOut.join(",") === Array.from({ length: N }, (_, i) => 100 + i).join(","),
   "WRB 经 FS 写：B-OUT = 100..109（与手写版等价）", bOut.join(","));
ok(pool.readSlot("TCB_WORA", 0) === "T" && pool.readSlot("TCB_WORB", 0) === "T"
   && sched.readNum(cells.busy) === 0 && sched.readNum(cells.fsinit) === 1,
   "终态/锁/初始化标志全部正确");
const stage = (pc) => {
  if (pc < kernelLen) return "K";
  if (pc >= fssvcReal && pc < fssvcReal + fssvc.words.length) return "F";
  if (pc >= wraStart && pc < wraStart + wr1.words.length) return "A";
  if (pc >= wrbStart && pc < wrbStart + wr2.words.length) return "B";
  return "?";
};
const seq = sched.log.map((e) => stage(e.pc)).join("");
let flips = 0;
for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) flips++;
ok(flips >= 20, "轨迹多方交替 ≥20 次（tc2asm 生成代码真实调度）", `flips=${flips}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  Tc2Asm：符号解析 + 宏拼装的机器码与手写版行为完全等价——后续实验的脆弱性下降`);
if (fail > 0) process.exit(1);
