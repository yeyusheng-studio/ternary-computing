/**
 * verify158 —— 打字机全链：PIO 注入 × FS 落盘 × CHARGEN 渲染（同池串调）
 *
 * verify156（PIO 输入）× verify149/152（FS syscall）× verify157（CHARGEN 渲染）
 * 的三线合龙——TC-2 第一次"打进什么、屏上出什么"：
 *
 *   宿主（模拟键盘）在时间片边界逐字注入 INPORT/INSTAT →
 *   内核严格交替派发 READER / CHARGEN →
 *   READER：轮询 INSTAT → 读 INPORT → 自旋锁 → op2 追加写 IN-LOG.DAT（offset=j）
 *           → 收到终止符 T 自写终态 →
 *   内核见 READER 终态 → 置 [DFLAG]（打完旗标）→
 *   CHARGEN：每整屏刷 FB[r*9+k] ← GLYPH[文件块[k]*9+r]（零拷贝直读文件块）
 *           → DFLAG=1 后跑完最后一整屏 → 自写终态 → 内核 ALLDONE → HALT。
 *
 * 布局（两遍法预算，同 verify154）：
 *   PROG_BOOT @0 → gap → TCB_BOOT(8) → gap →
 *   FSSVC.TBC（op2-only 裁剪版）→ READER.TBC → CHARGEN.TBC → IN-LOG.DAT（tcfs 顺序落位）
 *   GLYPH @390（63 词）  FB @460（81 词）  SYS @600（79 格：系统格+TCB+super+dir 全遮罩）
 *
 * 注：FSSVC 从 verify154 的三件套（op1/2/3，184 词）裁剪为 op2-only（106 词）——
 * 729 字池装不下全量+双 worker+字形+显存，打字机只需要 op2 追加写。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TcFs } from "./dist/core/tcfs.js";
import { assemble, M } from "./dist/core/tc2asm.js";
import { TC2_ROM_WORDS } from "./dist/core/tc2GlyphRom.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}
const rd = (i) => { const v = pool.raw.read(pool.raw.indexToAddr(i)); return v ? fromBalancedTernary(v) : 0; };

// ---------- 布局：系统格（沿用 verify154 表 + 打字机新增格） ----------
const L = {
  op: 600, inodeA: 601, buf: 602, count: 603, offset: 604, status: 605,
  stashV: 606, stashS: 607, stashL: 608, busy: 609,
  fsvec: 610, retcell: 611, fsinit: 612, curprog: 613, kc: 614, kres: 615,
  rcb: 617, ccb: 626,               // READER / CHARGEN TCB（内核自建，8 格各）
  vcell: 635, dflag: 636, dlog: 637, inport: 638, instat: 639,
  superAt: 640, dirAt: 644,
};
const GLYPH_AT = 390, FB_AT = 460;
const INODE_LOG = 6;
const SEQ = [1, 2, 3, 0, 4, 5, 6, 0, 0];   // "三进制" + 空白 + "计算机" + 2 空白
const C = {                                  // M.fsCall 参数格包
  op: L.op, inodeA: L.inodeA, buf: L.buf, count: L.count, offset: L.offset,
  status: L.status, stashV: L.stashV, stashS: L.stashS, stashL: L.stashL, busy: L.busy,
  fsvec: L.fsvec, retcell: L.retcell, fsinit: L.fsinit, curprog: L.curprog, kres: L.kres,
};

// ---------- FSSVC：op2-only 裁剪版（自发布 init + inode 扫描 + 追加写） ----------
const SVC_TPL = (entryOff) => ([
  `LOAD R0, [${L.fsinit}]`, "CMP R0, 1", "JZ R3, SVC",
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${entryOff}`, `STORE [${L.fsvec}], R0`,
  "MOV R0, 1", `STORE [${L.fsinit}], R0`,
  `LOAD R1, [${L.kres}]`, "JMPR R1",
  "SVC:",
  // 先扫描后写：stashS 必须经 FOUND 装载——若先分派 WRITEOP，stashS=0 会把数据写进内核代码区
  `LOAD R1, [${L.inodeA}]`, `MOV R2, ${L.dirAt}`,
  "SSCAN:", "LOAD R0, [R2]", "CMP R0, 0", "JZ R3, NOTF", "CMP R0, R1", "JZ R3, FOUND",
  "ADD R2, 5", "JMP SSCAN",
  "FOUND:", "ADD R2, 3", `LOAD R3, [R2]`, `STORE [${L.stashS}], R3`,
  "ADD R2, 1", `LOAD R3, [R2]`, `STORE [${L.stashL}], R3`,
  "WRITEOP:", "MOV R0, 0",
  "WLOOP:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, WBODY", "JMP DONE",
  "WBODY:", `LOAD R2, [${L.buf}]`, "ADD R2, R0", `LOAD R2, [R2]`, `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.stashS}]`, `LOAD R3, [${L.offset}]`, "ADD R2, R3", "ADD R2, R0",
  `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP WLOOP",
  "DONE:", "MOV R0, 1", `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "NOTF:", "MOV R0, 0", `STORE [${L.status}], R0`,
  "MOV R0, 0", `STORE [${L.busy}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
]);

// ---------- READER：PIO 轮询 → op2 追加写 → 终止符自退 ----------
const RD_TPL = (contOff, loopOff) => ([
  "RLOOP:",
  `LOAD R1, [${L.instat}]`, "CMP R1, 1", "JZ R3, HAVE",
  ...M.yieldBack(L.curprog, L.kres, L.rcb, loopOff),        // 无新数据 → yield（续跑=RLOOP）
  "HAVE:",
  "MOV R1, 0", `STORE [${L.instat}], R1`,                    // 消费握手
  `LOAD R0, [${L.inport}]`, `STORE [${L.vcell}], R0`,        // 值暂存参数格
  ...M.acquire(L.busy),
  `LOAD R1, [${L.rcb + 7}]`, `STORE [${L.offset}], R1`,      // offset = j
  ...M.fsCall(C, { op: 2, inode: INODE_LOG, buf: L.vcell, count: 1, contOff }),
  "CONT:",
  ...M.release(L.busy),
  `LOAD R1, [${L.rcb + 7}]`, "ADD R1, 1", `STORE [${L.rcb + 7}], R1`,   // j++
  `LOAD R1, [${L.vcell}]`, "CMP R1, T", "JZ R3, FIN",        // 终止符 → 退出
  ...M.yieldBack(L.curprog, L.kres, L.rcb, loopOff),
  "FIN:", ...M.workerExit(L.rcb, L.kres),
]);

// ---------- CHARGEN：零拷贝直读文件块刷屏，DFLAG 后末屏自退 ----------
const CG_TPL = () => ([
  "CHLOOP:",
  "MOV R0, 0",                                   // k = 列
  "AK:", "MOV R1, 0",                            // r = 行
  "AR:",
  `LOAD R2, [${L.dlog}]`, "ADD R2, R0", "LOAD R2, [R2]",     // R2 = 文件块[k]（直读，零拷贝）
  "MOV R3, 9", "MUL R3, R2", "ADD R3, R1", `ADD R3, ${GLYPH_AT}`,
  "LOAD R3, [R3]",
  "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", `ADD R2, ${FB_AT}`,
  "STORE [R2], R3",
  "ADD R1, 1", "CMP R1, 9", "JN R3, AR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, AK",
  `LOAD R1, [${L.ccb + 7}]`, "ADD R1, 1", `STORE [${L.ccb + 7}], R1`,   // pass++
  `LOAD R1, [${L.dflag}]`, "CMP R1, 0", "JP R3, EXIT",       // 打完旗标 → 末屏后退出
  ...M.yieldBack(L.curprog, L.kres, L.ccb, 0),
  "EXIT:", ...M.workerExit(L.ccb, L.kres),
]);

// ---------- 内核：FSSVC init → 严格交替 READER/CHARGEN → 双终态 ALLDONE ----------
const K_TPL = () => ([
  "MOV R0, 1", `STORE [${L.kc}], R0`,
  "MOV R0, KRESOFF", `STORE [${L.kres}], R0`,
  "MOV R0, FSSVC", `STORE [${L.curprog}], R0`,
  "MOV R3, FSSVC", "JMPR R3",                    // FSSVC init（发布 FSVEC 后经 [KRES] 回）
  "KRES:",
  `LOAD R0, [${L.kc}]`, "CMP R0, 1", "JZ R3, K1", "JMP K2",
  "K1:", `LOAD R0, [${L.rcb}]`, "CMP R0, T", "JZ R3, RKILL", "JMP SWR",
  "RKILL:", "MOV R1, 1", `STORE [${L.dflag}], R1`,           // READER 完成 → 打完旗标
  "K2:", `LOAD R0, [${L.ccb}]`, "CMP R0, T", "JZ R3, ALLDONE", "JMP SWC",
  "SWR:", "MOV R0, 2", `STORE [${L.kc}], R0`,
  "MOV R0, RSTART", `STORE [${L.curprog}], R0`,
  `LOAD R0, [${L.rcb + 1}]`, `LOAD R1, [${L.rcb + 2}]`, `LOAD R2, [${L.rcb + 3}]`,
  `LOAD R3, [${L.rcb + 5}]`, "JMPR R3",
  "SWC:", "MOV R0, 1", `STORE [${L.kc}], R0`,
  "MOV R0, CSTART", `STORE [${L.curprog}], R0`,
  `LOAD R0, [${L.ccb + 1}]`, `LOAD R1, [${L.ccb + 2}]`, `LOAD R2, [${L.ccb + 3}]`,
  `LOAD R3, [${L.ccb + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
]);

// ---------- 两遍法：pass1 占位拿布局，pass2 真实地址 ----------
const K1 = assemble(K_TPL(), { KRESOFF: 0, FSSVC: 0, RSTART: 0, CSTART: 0 });
const kernelLen = K1.words.length;
const fssvcStart = kernelLen + 1 + 8 + 1;
const S1 = assemble(SVC_TPL(0));
const FSSVC = assemble(SVC_TPL(S1.labels.SVC * 2));   // pass2：SVC 入口偏移回填（自发布语义）
const RD1 = assemble(RD_TPL(0, 0));
const CG1 = assemble(CG_TPL());
const readerStart = fssvcStart + S1.words.length + 1;
const chargenStart = readerStart + RD1.words.length + 1;
const KERNEL = assemble(K_TPL(), { KRESOFF: K1.labels.KRES * 2, FSSVC: fssvcStart, RSTART: readerStart, CSTART: chargenStart });
const READER = assemble(RD_TPL(RD1.labels.CONT * 2, RD1.labels.RLOOP * 2));
const CHARGEN = assemble(CG_TPL());

// ---------- 建池 ----------
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", KERNEL.words);
// 固定容器先建（占位遮罩——tcfs 文件块 first-fit 会避开）
pool.createContainer("GLYPH", 63, 0, GLYPH_AT);
pool.createContainer("FB", 81, 0, FB_AT);
pool.createContainer("SYS", 17, 0, 600);        // 系统调用参数格 600..616
pool.createContainer("TCB_RDR", 8, 0, L.rcb);
pool.createContainer("TCB_CHG", 8, 0, L.ccb);
pool.createContainer("PIO", 5, 0, L.vcell);     // vcell/dflag/dlog/inport/instat 635..639
// 字形 ROM 驻池
for (let i = 0; i < TC2_ROM_WORDS.length; i++) {
  pool.raw.writeRaw(pool.raw.indexToAddr(GLYPH_AT + i), TC2_ROM_WORDS[i]);
}
// TC-FS：程序与日志都是文件
const tcfs = new TcFs(pool, { superAt: L.superAt, dirAt: L.dirAt, maxFiles: 7 });
tcfs.format();
tcfs.write("FSSVC.TBC", FSSVC.words.join(""), { inode: 3 });
tcfs.write("READER.TBC", READER.words.join(""), { inode: 4 });
tcfs.write("CHARGEN.TBC", CHARGEN.words.join(""), { inode: 5 });
tcfs.write("IN-LOG.DAT", Array.from({ length: SEQ.length + 1 }, () => "000000000").join(""), { inode: INODE_LOG });
// 文件块真实落位 → 断言与预算一致
const fssvcReal = pool.raw.addrToIndex(pool.describe("FILE_FSSVC.TBC").start);
const rdrReal = pool.raw.addrToIndex(pool.describe("FILE_READER.TBC").start);
const chgReal = pool.raw.addrToIndex(pool.describe("FILE_CHARGEN.TBC").start);
const dlogStart = pool.raw.addrToIndex(pool.describe("FILE_IN-LOG.DAT").start);
// worker TCB（内核自建任务）
for (const [name, start] of [["TCB_RDR", readerStart], ["TCB_CHG", chargenStart]]) {
  pool.writeSlot(name, 0, "1");
  for (let s = 1; s <= 4; s++) pool.writeSlot(name, s, "0");
  pool.writeSlot(name, 5, toBalancedTernary(start));
  pool.writeSlot(name, 6, toBalancedTernary(728));
  pool.writeSlot(name, 7, "0");
}
// CHARGEN 的文件块基址寄存器（显示驱动配置格）
pool.raw.writeRaw(pool.raw.indexToAddr(L.dlog), toBalancedTernary(dlogStart));

// ========== 测试 ==========
console.log("=== verify158 · 打字机全链（PIO → FS 落盘 → CHARGEN 渲染） ===\n");

ok(boot.progStart === 0 && fssvcReal === fssvcStart && rdrReal === readerStart && chgReal === chargenStart,
   "布局预算一致",
   `内核 ${kernelLen} 词 FSSVC@${fssvcReal}(${S1.words.length}) READER@${rdrReal}(${RD1.words.length}) CHARGEN@${chgReal}(${CG1.words.length}) IN-LOG@${dlogStart}`);

// --- 加电 + 逐字注入（宿主模拟键盘：写 INPORT/INSTAT，等 READER 消费完再打下一个字） ---
// INPORT/INSTAT 是一级寄存器：不等待会覆盖未消费的字（INSTAT 恒 1，旧字丢失）
for (const v of [...SEQ, "T"]) {
  const j0 = fromBalancedTernary(pool.readSlot("TCB_RDR", 7));
  pool.raw.writeRaw(pool.raw.indexToAddr(L.inport), v === "T" ? "T" : toBalancedTernary(v));
  pool.raw.writeRaw(pool.raw.indexToAddr(L.instat), "1");
  let guard = 0;
  while (fromBalancedTernary(pool.readSlot("TCB_RDR", 7)) === j0 && guard++ < 50) sched.runRound(400);
}
sched.runUntilDone(400);

// --- 状态与机制 ---
ok(sched.taskState("BOOT") === "T", "全链：键入 10 字 → READER 落盘 → CHARGEN 渲染 → 双终态 → 内核 HALT",
   `slices=${sched.taskSlices("BOOT")}`);
ok(sched.taskSlices("BOOT") > 1, "跨多时间片");
ok(pool.readSlot("TCB_RDR", 0) === "T" && pool.readSlot("TCB_CHG", 0) === "T",
   "两 worker 自写终态=T");
ok(rd(L.instat) === 0 && rd(L.busy) === 0 && rd(L.dflag) === 1,
   "握手清零 / 锁归零 / 打完旗标置位");
ok(rd(L.fsvec) === fssvcReal + S1.labels.SVC * 2, "FSVEC 自发布一致");

// --- IN-LOG.DAT 按值读回 == 注入序列（含终止符） ---
const expectLog = [...SEQ, -1];
let logBad = 0;
for (let k = 0; k < expectLog.length; k++) {
  if (rd(dlogStart + k) !== expectLog[k]) logBad++;
}
ok(logBad === 0, "IN-LOG.DAT 按值 == 注入序列+终止符", `bad=${logBad} j=${fromBalancedTernary(pool.readSlot("TCB_RDR", 7))}`);
ok(fromBalancedTernary(pool.readSlot("TCB_RDR", 7)) === SEQ.length + 1, "READER 消费计数 j=10");

// --- FB 81 格 == tc2GlyphRom 渲染期望 ---
function refCell(k, r) {
  return fromBalancedTernary(TC2_ROM_WORDS[SEQ[k] * 9 + r]);
}
let fbBad = 0;
for (let k = 0; k < 9; k++) for (let r = 0; r < 9; r++) {
  if (rd(FB_AT + r * 9 + k) !== refCell(k, r)) fbBad++;
}
ok(fbBad === 0, "显存 81 格 == 打入文本的渲染期望", `bad=${fbBad}`);

// --- ASCII 快照 ---
console.log("  屏幕快照（打进去的「三进制计算机」）：");
for (let r = 0; r < 9; r++) {
  let s = "    ";
  for (let w = 0; w < 9; w++) {
    const n = rd(FB_AT + r * 9 + w);
    s += [...toBalancedTernary(n).padStart(9, "0")].map((c) => (c === "1" ? "█" : "·")).join("");
  }
  console.log(s);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  打字机全链：PIO 注入 → READER syscall 落盘 → CHARGEN 零拷贝直读渲染——输入/存储/显示三线同池合龙`);
if (fail > 0) process.exit(1);
