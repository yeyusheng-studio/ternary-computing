/**
 * verify156 —— 输入端口与程序化 I/O：TC-2 第一次"听"
 *
 * 机器此前只能自产自销（verify154 内部写文件）；本实验加**输入端口**：
 *   [INPORT] 数据格 + [INSTAT] 状态格（1=有新数据，消费后清 0）。
 * 外部（宿主模拟键盘）在运行中注入值——READER worker 轮询 INSTAT，
 * 收到数据经 FS 系统调用写入 IN-LOG.DAT（offset=已收数），收到终止符 T
 * 后自写终态退出。
 *
 * 宿主在时间片边界注入（runRound 分片 + 片间写池）——机器码侧只见
 * "端口里出现了数据"，与真实外设的 PIO（程序化 I/O）同构。
 *
 * 断言：注入序列 [5,3,8,T] 全部被消费；IN-LOG 按值一致；INSTAT 终值 0；
 * READER 终态 T（收到终止符自主退出）；锁归零。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TcFs } from "./dist/core/tcfs.js";
import { assemble, M } from "./dist/core/tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 布局 ----------
const cells = {
  op: 600, inodeA: 601, buf: 602, count: 603, offset: 604, status: 605,
  stashV: 606, stashS: 607, stashL: 608, busy: 609,
  fsvec: 610, retcell: 611, fsinit: 612, curprog: 613, kres: 615,
};
const DIRAT = 644, INPORT = 630, INSTAT = 632, VCELL = 635,
  W1T = 617, LOG = 336, LOGINODE = 5;
const DIRAT_SYM = "DIRAT";
const defsSys = {
  OP: cells.op, INODE: cells.inodeA, BUF: cells.buf, COUNT: cells.count,
  OFFSET: cells.offset, STATUS: cells.status, STASHV: cells.stashV,
  STASHS: cells.stashS, STASHL: cells.stashL, BUSY: cells.busy,
  FSVEC: cells.fsvec, RETCELL: cells.retcell, FSINIT: cells.fsinit,
  CURPROG: cells.curprog, KRES: cells.kres, DIRAT: DIRAT,
  INPORT, INSTAT,
};

// ---------- FSSVC（tc2asm 符号书写，同 verify155） ----------
const svcLines = [
  "LOAD R0, [FSINIT]", "CMP R0, 1", "JZ R3, SVC",
  "LOAD R0, [CURPROG]", "ADD R0, SVC_OFF", "STORE [FSVEC], R0",
  "MOV R0, 1", "STORE [FSINIT], R0",
  "LOAD R1, [KRES]", "JMPR R1",
  "SVC:",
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
  "DONE:", "MOV R0, 1", "STORE [STATUS], R0",
  ...M.release(cells.busy), "LOAD R0, [RETCELL]", "JMPR R0",
  "NOTF:", "MOV R0, 0", "STORE [STATUS], R0",
  ...M.release(cells.busy), "LOAD R0, [RETCELL]", "JMPR R0",
];
const svcOff = assemble(svcLines, { ...defsSys, SVC_OFF: 0 }).labels.SVC * 2;
const fssvc = assemble(svcLines, { ...defsSys, SVC_OFF: svcOff });

// ---------- 内核：预置 KRES → FSSVC init → 轮转切 READER（单 worker 自旋） ----------
const kernelLines = [
  "MOV R0, KRES_OFF", "STORE [KRES_CELL], R0",
  "MOV R0, FSSVC", "STORE [CURPROG], R0",
  "MOV R3, FSSVC", "JMPR R3",
  "KRES:",
  "LOAD R0, [W1T]", "CMP R0, T", "JZ R3, ALLDONE", "JMP SW1",
  "SW1:", "MOV R0, W1S", "STORE [CURPROG], R0",
  ...M.loadR0R2(W1T), `LOAD R3, [${W1T + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
];
const W1S = 275;   // READER.TBC 起始（两遍法预算后校验）
const k1 = assemble(kernelLines, { FSSVC: 0, W1S: 0, W1T, KRES_OFF: 0, ...defsSys, KC: 614, KRES_CELL: 615 });
const kernelLen = k1.words.length;
const fssvcStart = kernelLen + 1 + 8 + 1;
const readerStart = fssvcStart + fssvc.words.length + 1;
const kernel = assemble(kernelLines, {
  FSSVC: fssvcStart, W1S: readerStart, W1T,
  KRES_OFF: k1.labels.KRES * 2, ...defsSys, KC: 614, KRES_CELL: 615,
});

// ---------- READER：轮询 INSTAT → 读 INPORT → FS 写 → 消费 → T 终止 ----------
const readerLines = (tcb) => [
  "LOOP:",
  "LOAD R1, [INSTAT]", "CMP R1, 1", "JZ R3, HAVE",
  ...M.yieldBack(cells.curprog, cells.kres, tcb, "LOOP_OFF"),   // 无输入：yield 后回 LOOP
  "HAVE:",
  "LOAD R1, [INPORT]", `STORE [${VCELL}], R1`,   // 取数据
  ...M.acquire(cells.busy),
  `LOAD R1, [${tcb + 7}]`, `STORE [${cells.offset}], R1`,
  ...M.fsCall(cells, { op: 2, inode: LOGINODE, buf: VCELL, count: 1, contOff: "CONT_OFF" }),
  "CONT:",
  ...M.release(cells.busy),
  "MOV R0, 0", "STORE [INSTAT], R0",             // 消费完成
  `LOAD R1, [${tcb + 7}]`, "ADD R1, 1", `STORE [${tcb + 7}], R1`,
  "LOAD R1, [VCELL]", "CMP R1, T", "JZ R3, EXIT",  // 终止符 T → 退出
  ...M.yieldBack(cells.curprog, cells.kres, tcb, "LOOP_OFF"),
  "EXIT:",
  ...M.workerExit(tcb, cells.kres),
];
const rd1 = assemble(readerLines(W1T), { CONT_OFF: 0, LOOP_OFF: 0, ...defsSys, VCELL });
const reader = assemble(readerLines(W1T), {
  CONT_OFF: rd1.labels.CONT * 2, LOOP_OFF: rd1.labels.LOOP * 2,
  ...defsSys, VCELL,
});

// ========== 测试 ==========
console.log("=== verify156 · 输入端口与程序化 I/O ===\n");

// --- 1. 建池 ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", kernel.words);
const tcfs = new TcFs(pool, { superAt: 640, dirAt: DIRAT, maxFiles: 5 });
tcfs.format();
tcfs.write("FSSVC.TBC", fssvc.words.join(""), { inode: 3 });
tcfs.write("READER.TBC", reader.words.join(""), { inode: 4 });
tcfs.write("IN-LOG.DAT", Array.from({ length: 8 }, () => "000000000").join(""), { inode: LOGINODE });
pool.createContainer("SYSC", 16, 0, 600);
pool.createContainer("TCB_WORA", 8, 0, W1T);
pool.createContainer("INPORTC", 1, 1, INPORT);
pool.createContainer("INSTATC", 1, 1, INSTAT);
pool.createContainer("VCELLC", 1, 1, VCELL);
// 内核自建 READER 任务
pool.writeSlot("TCB_WORA", 0, "1");
for (let s = 1; s <= 4; s++) pool.writeSlot("TCB_WORA", s, "0");
pool.writeSlot("TCB_WORA", 5, toBalancedTernary(readerStart));
pool.writeSlot("TCB_WORA", 6, toBalancedTernary(728));
pool.writeSlot("TCB_WORA", 7, "0");
const readerReal = pool.raw.addrToIndex(pool.describe("FILE_READER.TBC").start);
ok(boot.progStart === 0 && readerReal === readerStart, "布局预算一致",
   `FSSVC@${fssvcStart} READER@${readerReal}`);

// --- 2. 运行：宿主在片间注入（模拟键盘） ---
const inputs = [5, 3, 8, -1];   // -1 平衡三进制 = T = 终止符
let injected = 0;
let injectRounds = [], consumeRounds = [];
let prevStat = 0;
for (let i = 0; i < 300; i++) {
  sched.runRound(100);
  const stat = sched.readNum(INSTAT);
  if (prevStat === 1 && stat === 0) consumeRounds.push(i);
  if (injected < inputs.length && stat === 0) {
    pool.writeSlot("INPORTC", 0, toBalancedTernary(inputs[injected]));
    pool.writeSlot("INSTATC", 0, "1");
    injectRounds.push(i);
    injected++;
  }
  prevStat = stat;
  if (sched.taskState("BOOT") === "T") break;
}
ok(injected === inputs.length, "宿主注入 4 次（5/3/8/T）", `轮次=${injectRounds.join(",")}`);
ok(sched.taskState("BOOT") === "T", "READER 收到终止符后自主退出",
   `slices=${sched.taskSlices("BOOT")} 注入轮=${injectRounds.join(",")} 消费轮=${consumeRounds.join(",")}`);

// --- 3. 输入序列经 FS 落盘 ---
const logStart = pool.raw.addrToIndex(pool.describe("FILE_IN-LOG.DAT").start);
const logVals = Array.from({ length: 4 }, (_, i) => sched.readNum(logStart + i));
ok(logVals.map((v) => (v === -1 ? "T" : v)).join(",") === "5,3,8,T",
   "输入序列全部经 FS 系统调用落盘", logVals.map((v) => (v === -1 ? "T" : v)).join(","));
ok(sched.readNum(INSTAT) === 0, "INSTAT 终值=0（最后一条已消费）");
ok(sched.readNum(cells.busy) === 0, "锁归零");
ok(pool.readSlot("TCB_WORA", 0) === "T", "READER TCB 终态=T（自己写的）");

// --- 4. 冷盘读回（FS 写经 VM STORE 归一化 → 变宽字；按值逐格比较） ---
const cold = new TcFs(pool, { superAt: 640, dirAt: DIRAT, maxFiles: 5 });
cold.attach();
const logCell = cold.list().find((e) => e.nameText === "IN-LOG.DAT").start;
const backVals = Array.from({ length: 4 }, (_, i) => {
  const v = pool.raw.read(pool.raw.indexToAddr(logCell + i));
  return v ? fromBalancedTernary(v) : 0;
});
ok(backVals.map((v) => (v === -1 ? "T" : v)).join(",") === "5,3,8,T",
   "冷盘重建后按值读回一致（目录指向 + normalize 安全）", backVals.join(","));

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  输入端口 PIO：INPORT/INSTAT + 轮询消费 + FS 落盘——TC-2 第一次接收外部输入`);
if (fail > 0) process.exit(1);
