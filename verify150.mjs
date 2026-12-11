/**
 * verify150 —— FS 系统调用扩展：op3 目录枚举（机器码 "ls"）
 *
 * verify149 的 FS 服务只有 op1(读)/op2(写)；本实验加 **op3=目录枚举**：
 * 把目录块（每条目 5 字：inode/名字/contentLen/start/len）原样拷进调用者缓冲。
 * 空条目拷出即 "0"——**0=空 连枚举终止符都免费**，消费方（LS.TBC）走缓冲时
 * 以 inode=0 为目录尾，无需知道文件总数。
 *
 * LS.TBC（用户程序）遍历缓冲：stride 5 跳过名字格，累加所有文件 len → [700]，
 * 条目数 → [701]——TC-2 机器码的第一个 "ls"。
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

// ---------- 布局 ----------
const L = {
  dirAt: 629, bootvec: 614, cursor: 615, curprog: 616, fsvec: 617, retcell: 618, fsinit: 619,
  exec: 524, op: 610, inodeA: 611, buf: 612, count: 613, status: 606, stashV: 607, stashS: 608, stashL: 609,
  enumBuf: 660, results: 700, countOut: 701,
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

// ---------- BIOS / BOOT2 / 内核（同 verify149） ----------
const BIOS = asm([
  `MOV R1, ${L.dirAt}`, "S1:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F1",
  "CMP R0, 1", "JZ R3, G1", "ADD R1, 5", "JMP S1",
  "G1:", "ADD R1, 3", "LOAD R0, [R1]", "JMPR R0", "F1:", "HALT",
]);
const BOOT2 = asm([
  `MOV R1, ${L.dirAt}`, "S2:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F2",
  "CMP R0, 2", "JZ R3, G2", "ADD R1, 5", "JMP S2",
  "G2:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 1", "LOAD R0, [R1]", `STORE [${L.stashL}], R0`,
  "MOV R0, 0", "CP:", "LOAD R1, [R2]", `STORE [${L.stashS}], R1`, `MOV R1, ${L.exec}`,
  "ADD R1, R0", `LOAD R3, [${L.stashS}]`, "STORE [R1], R3", "ADD R2, 1", "ADD R0, 1",
  `LOAD R3, [${L.stashL}]`, "CMP R0, R3", "JN R3, CP", `MOV R0, ${L.exec}`, "JMPR R0", "F2:", "HALT",
]);
const K_TPL = (kl) => ([
  `MOV R0, ${kl}`, `STORE [${L.bootvec}], R0`,
  `MOV R0, ${L.dirAt}`, `STORE [${L.cursor}], R0`,
  "KLOOP:", `LOAD R1, [${L.cursor}]`, "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, KDONE",
  "CMP R0, 3", "JZ R3, RUNP", "CMP R0, 4", "JZ R3, RUNP",
  "JMP KSKIP",
  "RUNP:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 2",
  `STORE [${L.curprog}], R2`, `STORE [${L.cursor}], R1`, "JMPR R2",
  "KSKIP:", `LOAD R1, [${L.cursor}]`, "ADD R1, 5", `STORE [${L.cursor}], R1`, "JMP KLOOP",
  "KDONE:", "HALT",
]);
const K1 = asm(K_TPL(0));
const KLADDR = L.exec + K1.labels.KLOOP * 2;
const KERNEL = asm(K_TPL(KLADDR));

// ---------- FSSVC v2：op1 读 / op2 写 / op3 目录枚举 ----------
const SVC_TPL = (entryOff) => ([
  `LOAD R0, [${L.fsinit}]`, "CMP R0, 1", "JZ R3, SVC",
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${entryOff}`, `STORE [${L.fsvec}], R0`,
  "MOV R0, 1", `STORE [${L.fsinit}], R0`,
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
  "SVC:",
  `LOAD R0, [${L.op}]`, "CMP R0, 3", "JZ R3, ENUMOP",   // 枚举是全局操作：无需目录扫描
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
  `LOAD R2, [${L.stashS}]`, "ADD R2, R0", `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP WLOOP",
  "ENUMOP:", "MOV R0, 0",                       // 目录块原样拷贝（stride 5，含名字格）
  "EL3:", `LOAD R1, [${L.count}]`, "CMP R0, R1", "JN R3, EB3", "JMP EDONE",
  "EB3:", `MOV R2, ${L.dirAt}`, "ADD R2, R0", "LOAD R2, [R2]", `STORE [${L.stashV}], R2`,
  `LOAD R2, [${L.buf}]`, "ADD R2, R0", `LOAD R3, [${L.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP EL3",
  "EDONE:", `LOAD R0, [${L.count}]`, `STORE [${L.status}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "DONE:", "MOV R0, 1", `STORE [${L.status}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "NOTF:", "MOV R0, 0", `STORE [${L.status}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
]);
const S1 = asm(SVC_TPL(0));
const FSSVC = asm(SVC_TPL(S1.labels.SVC * 2));

// ---------- LS.TBC：op3 枚举 → 遍历缓冲（inode=0 终止）累加 len ----------
const LS_TPL = (contOff) => ([
  "MOV R0, 3", `STORE [${L.op}], R0`,          // op=ENUM
  `MOV R0, ${L.enumBuf}`, `STORE [${L.buf}], R0`,
  "MOV R0, 30", `STORE [${L.count}], R0`,      // 拷 30 格（6 条目容量）
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${contOff}`, `STORE [${L.retcell}], R0`,
  `LOAD R0, [${L.fsvec}]`, "JMPR R0",
  "CONT:",
  "MOV R0, 0",                                  // 条目 idx
  "MOV R2, 0",                                  // sum
  "LSL:",
  "MOV R1, 5", "MUL R1, R0", `ADD R1, ${L.enumBuf}`, "LOAD R1, [R1]",
  "CMP R1, 0", "JZ R3, LEND",                   // inode=0（空）→ 目录尾
  "MOV R1, 5", "MUL R1, R0", "ADD R1, 4", `ADD R1, ${L.enumBuf}`, "LOAD R1, [R1]",
  "ADD R2, R1",                                 // sum += len
  "ADD R0, 1", "JMP LSL",
  "LEND:", `STORE [${L.results}], R2`, `STORE [${L.countOut}], R0`,
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
]);
const L1 = asm(LS_TPL(0));
const LS = asm(LS_TPL(L1.labels.CONT * 2));

// ========== 测试 ==========
console.log("=== verify150 · FS 系统调用扩展 op3 目录枚举（机器码 ls） ===\n");

// --- 1. 建盘：5 文件（BOOT2/KERNEL/FSSVC/LS/README） ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", BIOS.words);
const tcfs = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
tcfs.format();
tcfs.write("BOOT2.TBC", BOOT2.words.join(""), { inode: 1 });
tcfs.write("KERNEL.TBC", KERNEL.words.join(""), { inode: 2 });
tcfs.write("FSSVC.TBC", FSSVC.words.join(""), { inode: 3 });
tcfs.write("LS.TBC", LS.words.join(""), { inode: 4 });
tcfs.write("README", fixedW6(42), { inode: 5 });
pool.createContainer("EXEC", 100, 0, L.exec);
pool.createContainer("ENUMBUF", 30, 1, L.enumBuf);
pool.createContainer("RESULTS", 2, 1, L.results);
const cold = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
cold.attach();
ok(boot.progStart === 0 && cold.fileCount === 5, "BIOS@0 + TC-FS 5 文件",
   cold.list().map((e) => `${e.nameText}@${e.start}(${e.len})`).join(" "));

// --- 2. 加电：自举 → FSSVC 发布 → LS 枚举 ---
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "全链跑通：BIOS→BOOT2→KERNEL→FSSVC(发布)→LS(枚举调用)→HALT",
   `slices=${sched.taskSlices("BOOT")}`);
ok(sched.readNum(L.fsvec) === cold.list().find((e) => e.nameText === "FSSVC.TBC").start + S1.labels.SVC * 2,
   "FSVEC 自发布一致");

// --- 3. 枚举结果：条目数与 len 总和 ---
const expectedLens = cold.list().map((e) => e.len);
const expectedSum = expectedLens.reduce((s, v) => s + v, 0);
ok(sched.readNum(L.countOut) === 5, "LS 枚举到 5 个条目（inode=0 空终止生效）",
   `count=${sched.readNum(L.countOut)}`);
ok(sched.readNum(L.results) === expectedSum,
   "len 总和 == 文件表实际值（stride 5 跳名字格正确）",
   `${expectedLens.join("+")}=${expectedSum}`);

// --- 4. 缓冲 stride 抽查：entry0/1 的 inode 与 len 格 ---
const e0 = cold.list().find((e) => e.inode === 1), e1 = cold.list().find((e) => e.inode === 2);
ok(sched.readNum(L.enumBuf) === 1 && sched.readNum(L.enumBuf + 3) === e0.start && sched.readNum(L.enumBuf + 4) === e0.len
   && sched.readNum(L.enumBuf + 5) === 2 && sched.readNum(L.enumBuf + 8) === e1.start && sched.readNum(L.enumBuf + 9) === e1.len,
   "缓冲 stride 抽查：entry0/1 的 inode/start/len 位置正确",
   `e0=[1,${e0.start},${e0.len}] e1=[2,${e1.start},${e1.len}]`);
ok(sched.readNum(L.status) === 30, "服务状态=拷贝的目录格数（30）");
ok(sched.readNum(L.enumBuf + 25) === 0, "条目尾之后的空条目拷出即 0（枚举终止符）");

// --- 5. 轨迹 ---
const visited = new Set(sched.log.map((e) => e.pc));
const lsStart = cold.list().find((e) => e.nameText === "LS.TBC").start;
ok(visited.has(lsStart), "LS.TBC 文件就地执行", `@${lsStart}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  FS 系统调用三件套齐：op1 读 / op2 写 / op3 目录枚举——机器码第一次能"看见"文件系统里有什么`);
if (fail > 0) process.exit(1);
