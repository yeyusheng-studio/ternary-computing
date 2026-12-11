/**
 * verify159 —— 三态握手输入端口：INSTAT 三态化 + 双端口扫描
 *
 * verify156（PIO 一级寄存器）的语义升级——verify158 踩过的"注入超前消费静默丢字"
 * 在协议层根治：
 *
 *   INSTAT 三态握手（二进制端口做不到——一个寄存器同时表达数据有效性与丢失告警）：
 *     0 = 空闲（生产者可写）
 *     1 = 数据就绪（消费者可读）
 *     T = 溢出标记 = 有待读数据 + 期间发生过覆盖拒绝（keep-old-reject-new：
 *         生产者见 STAT≠0 只置 T 不碰 DATA，旧值保留、新值被拒）
 *
 *   双端口：PORT0（键盘）/ PORT1（第二设备），READER 机器码每轮扫描两端口，
 *   各自独立终止符（DATA=T → 该端口 D# 旗标），双旗标齐 → 终态退出。
 *
 * 场景：P0 打 [1,2,3]（三进制）、P1 打 [4,5,6]（计算机）——逐字等消费；
 * 然后 P1 演示溢出：发 X=2 不等消费，再发 Y → 生产者置 STAT=T（Y 被拒）→
 * 消费者读走 X 并 LOST++；最后 P0/P1 各发终止符 → 双终态 → 内核 HALT。
 *
 * 布局（两遍法预算）：内核 @0 → TCB_BOOT → READER @cgStart（纯端口层，无 FS）；
 * IN-LOG 缓冲 @200（16 格）；TCB_RDR @617；端口格 @630..637。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { assemble, M } from "./dist/core/tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}
const rd = (i) => { const v = pool.raw.read(pool.raw.indexToAddr(i)); return v ? fromBalancedTernary(v) : 0; };
const raw = (i) => pool.raw.read(pool.raw.indexToAddr(i));

// ---------- 布局 ----------
const L = {
  kres: 600, curprog: 601,
  rcb: 617,
  p0data: 630, p0stat: 631, p1data: 632, p1stat: 633,
  j: 634, lost: 635, d0: 636, d1: 637,
};
const LOG_AT = 200, LOG_CAP = 16;

// ---------- 内核：单 worker 自调度（verify157 模式） ----------
const K_TPL = () => ([
  "MOV R0, RSTART", `STORE [${L.curprog}], R0`,
  "MOV R0, KRESOFF", `STORE [${L.kres}], R0`,
  "MOV R3, RSTART", "JMPR R3",
  "KRES:",
  `LOAD R0, [${L.rcb}]`, "CMP R0, T", "JZ R3, ALLDONE", "JMP SW1",
  "SW1:",
  "MOV R0, RSTART", `STORE [${L.curprog}], R0`,
  `LOAD R0, [${L.rcb + 1}]`, `LOAD R1, [${L.rcb + 2}]`, `LOAD R2, [${L.rcb + 3}]`,
  `LOAD R3, [${L.rcb + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
]);

// ---------- READER：双端口扫描 + 三态握手消费 ----------
// 端口块（同构两份）：STAT=0 跳过；DATA=T → 端口终止旗标；否则追加写 LOG[j]，
// 追加后复查 STAT=T → LOST++（溢出事件）；消费后 STAT 清 0。
const PORT_BLK = (pd, ps, dcell, tlab, llab, next) => ([
  `LOAD R1, [${ps}]`, "CMP R1, 0", `JZ R3, ${next}`,
  `LOAD R0, [${pd}]`, "CMP R0, T", `JZ R3, ${tlab}`,
  `LOAD R1, [${L.j}]`, `MOV R2, ${LOG_AT}`, "ADD R2, R1", "STORE [R2], R0",
  "ADD R1, 1", `STORE [${L.j}], R1`,
  `LOAD R1, [${ps}]`, "CMP R1, T", `JZ R3, ${llab}`,
  "MOV R1, 0", `STORE [${ps}], R1`, `JMP ${next}`,
  `${llab}:`, `LOAD R1, [${L.lost}]`, "ADD R1, 1", `STORE [${L.lost}], R1`,
  "MOV R1, 0", `STORE [${ps}], R1`, `JMP ${next}`,
  `${tlab}:`, "MOV R1, 1", `STORE [${dcell}], R1`, "MOV R1, 0", `STORE [${ps}], R1`,
]);
const RD_TPL = () => ([
  "LOOP:",
  ...PORT_BLK(L.p0data, L.p0stat, L.d0, "T0", "L0", "TRY1"),
  "TRY1:",
  ...PORT_BLK(L.p1data, L.p1stat, L.d1, "T1", "L1", "TRY2"),
  "TRY2:",
  `LOAD R1, [${L.d0}]`, "CMP R1, 1", "JZ R3, CK1",
  ...M.yieldBack(L.curprog, L.kres, L.rcb, 0),       // D0 未就绪 → yield
  "CK1:", `LOAD R1, [${L.d1}]`, "CMP R1, 1", "JZ R3, FIN",
  ...M.yieldBack(L.curprog, L.kres, L.rcb, 0),       // D1 未就绪 → yield
  "FIN:", ...M.workerExit(L.rcb, L.kres),
]);

// ---------- 两遍法 ----------
const K1 = assemble(K_TPL(), { RSTART: 0, KRESOFF: 0 });
const kernelLen = K1.words.length;
const cgStart = kernelLen + 1 + 8 + 1;
const KERNEL = assemble(K_TPL(), { RSTART: cgStart, KRESOFF: K1.labels.KRES * 2 });
const READER = assemble(RD_TPL());

// ---------- 建池 ----------
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", KERNEL.words);
pool.createContainer("TCB_RDR", 8, 0, L.rcb);
pool.createContainer("PORTS", 8, 0, L.p0data);
for (let i = 0; i < READER.words.length; i++) {
  pool.raw.writeRaw(pool.raw.indexToAddr(cgStart + i), READER.words[i]);
}
// worker TCB（内核自建任务）
pool.writeSlot("TCB_RDR", 0, "1");
for (let s = 1; s <= 4; s++) pool.writeSlot("TCB_RDR", s, "0");
pool.writeSlot("TCB_RDR", 5, toBalancedTernary(cgStart));
pool.writeSlot("TCB_RDR", 6, toBalancedTernary(728));
pool.writeSlot("TCB_RDR", 7, "0");
// 端口复位：协议格显式归 0（宿主协议要求可读初始态；机器侧 null≡0 但协议格必须可判）
for (const c of [L.p0stat, L.p1stat, L.j, L.lost, L.d0, L.d1]) {
  pool.raw.writeRaw(pool.raw.indexToAddr(c), "0");
}

// ---------- 生产者（宿主模拟两台设备）：三态握手协议 ----------
const readJ = () => rd(L.j);   // 本实验 j 在独立格 634（非 TCB 槽 7——verify158 惯例不适用）
function send(port, v) {
  // 前置：端口必须空闲（0）；溢出场景走 sendReject
  if (raw(port.stat) !== "0") throw new Error(`端口非空闲: ${raw(port.stat)}`);
  pool.raw.writeRaw(pool.raw.indexToAddr(port.data), v === "T" ? "T" : toBalancedTernary(v));
  pool.raw.writeRaw(pool.raw.indexToAddr(port.stat), "1");
}
function sendReject(port) {
  // keep-old-reject-new：DATA 不动（旧值保留），只置溢出标记 T
  if (raw(port.stat) !== "1") throw new Error(`拒绝语义要求待读态(1)，得到 ${raw(port.stat)}`);
  pool.raw.writeRaw(pool.raw.indexToAddr(port.stat), "T");
}
function waitConsume(prevJ) {
  let guard = 0;
  while (readJ() === prevJ && guard++ < 50) sched.runRound(400);
  if (guard >= 50) throw new Error("等待消费超时");
}
function waitFlag(cell) {
  let guard = 0;
  while (rd(cell) !== 1 && guard++ < 50) sched.runRound(400);
  if (guard >= 50) throw new Error("等待终止旗标超时");
}

// ========== 测试 ==========
console.log("=== verify159 · 三态握手输入端口（INSTAT 三态化 + 双端口扫描） ===\n");

ok(boot.progStart === 0, "布局预算一致", `内核 ${kernelLen} 词，READER@${cgStart}（${READER.words.length} 词）`);

// --- P0: [1,2,3]，P1: [4,5,6]（逐字等消费——顺序即发送序） ---
for (const [port, seq] of [[{ data: L.p0data, stat: L.p0stat }, [1, 2, 3]],
                           [{ data: L.p1data, stat: L.p1stat }, [4, 5, 6]]]) {
  for (const v of seq) {
    const j0 = readJ();
    send(port, v);
    waitConsume(j0);
  }
}
ok(rd(L.j) === 6 && rd(L.lost) === 0, "双端口逐字消费", `j=${rd(L.j)} lost=${rd(L.lost)}`);

// --- P1 溢出演示：发 X=2 不等消费，再发 Y → 生产者置 T（Y 被拒）→ 消费者读走 X 并 LOST++ ---
const p1 = { data: L.p1data, stat: L.p1stat };
const j0 = readJ();
send(p1, 2);          // 待读态（不消费）
sendReject(p1);       // 模拟下一字到达：keep-old-reject-new，置溢出标记
waitConsume(j0);
ok(rd(L.j) === j0 + 1 && rd(L.lost) === 1, "溢出：旧值保留送达 + 丢失计数", `j=${rd(L.j)} lost=${rd(L.lost)}`);

// --- 双端口各自终止 ---
send({ data: L.p0data, stat: L.p0stat }, "T"); waitFlag(L.d0);
send({ data: L.p1data, stat: L.p1stat }, "T"); waitFlag(L.d1);
sched.runUntilDone(400);

// --- 断言 ---
ok(sched.taskState("BOOT") === "T", "全链：双端口扫描消费 → 双终止旗标 → READER 终态 → 内核 HALT",
   `slices=${sched.taskSlices("BOOT")}`);
ok(sched.taskSlices("BOOT") > 1, "跨多时间片");
ok(pool.readSlot("TCB_RDR", 0) === "T", "READER 自写终态=T");

const expect = [1, 2, 3, 4, 5, 6, 2];
let logBad = 0;
for (let k = 0; k < expect.length; k++) {
  if (rd(LOG_AT + k) !== expect[k]) logBad++;
}
ok(logBad === 0 && rd(L.j) === 7, "IN-LOG == 双端口按序交付序列", `bad=${logBad} j=${rd(L.j)}`);
ok(rd(L.lost) === 1, "溢出丢失计数=1", `lost=${rd(L.lost)}`);
ok(rd(L.d0) === 1 && rd(L.d1) === 1, "双端口终止旗标");
ok(raw(L.p0stat) === "0" && raw(L.p1stat) === "0", "双端口握手归零");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  三态握手端口：0=空闲 / 1=就绪 / T=溢出标记——一个寄存器同时表达数据有效性与丢失告警`);
if (fail > 0) process.exit(1);
