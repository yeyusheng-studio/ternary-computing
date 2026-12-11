/**
 * verify149 —— FS 系统调用：机器码文件读/写接口
 *
 * 此前只有 BIOS/内核硬编码扫目录（verify145/147）；本实验给出**通用的 FS 服务调用**，
 * 任何用户程序都能经内核服务读/写文件：
 *
 *   FSSVC.TBC（inode 3）首次被内核派发时，用 CURPROG 向量发布自己的服务入口到
 *   [FSVEC]（位置无关：服务入口 = 自己的起始地址 + 固定行偏移），此后常驻待命。
 *   用户程序调用约定：
 *     参数块 [610]op(1=读,2=写) [611]inode [612]缓冲地址 [613]字数
 *     返回地址：LOAD R0,[CURPROG] + 自身续跑行偏移 → [RETCELL]
 *     JMPR [FSVEC] → 服务扫描 TC-FS 目录（按 inode）→ 按 op 拷贝 → JMPR [RETCELL]
 *     状态写 [606]（1=ok，0=未找到）
 *   内核派发前把当前程序起始发布到 [CURPROG]——CALL/RET 语义用向量对实现（位置无关）。
 *
 * 断言：RD.TBC 经系统调用把 KERNEL.TBC 前 9 字读进缓冲；
 * WR.TBC 经系统调用改写 README（inode 不变，冷盘读回新内容）。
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

// ---------- 布局 ----------
const L = {
  dirAt: 629, bootvec: 614, cursor: 615, curprog: 616, fsvec: 617, retcell: 618, fsinit: 619,
  exec: 524, op: 610, inodeA: 611, buf: 612, count: 613, status: 606, stashV: 607, stashS: 608, stashL: 609,
  readBuf: 710, writeBuf: 720, results: 700,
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

// ---------- BIOS / BOOT2（同 verify147） ----------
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

// ---------- 内核：派发 inode 3/4/5，发布 CURPROG ----------
const K_TPL = (kl) => ([
  `MOV R0, ${kl}`, `STORE [${L.bootvec}], R0`,
  `MOV R0, ${L.dirAt}`, `STORE [${L.cursor}], R0`,
  "KLOOP:", `LOAD R1, [${L.cursor}]`, "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, KDONE",
  "CMP R0, 3", "JZ R3, RUNP", "CMP R0, 4", "JZ R3, RUNP", "CMP R0, 5", "JZ R3, RUNP",
  "JMP KSKIP",
  "RUNP:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 2",
  `STORE [${L.curprog}], R2`,     // ★ 发布当前程序起始（CALL/RET 向量对的基准）
  `STORE [${L.cursor}], R1`, "JMPR R2",
  "KSKIP:", `LOAD R1, [${L.cursor}]`, "ADD R1, 5", `STORE [${L.cursor}], R1`, "JMP KLOOP",
  "KDONE:", "HALT",
]);
const K1 = asm(K_TPL(0));
const KLADDR = L.exec + K1.labels.KLOOP * 2;
const KERNEL = asm(K_TPL(KLADDR));

// ---------- FSSVC：FS 服务（首次派发发布 FSVEC，之后按参数块服务） ----------
const SVC_TPL = (entryOff) => ([
  `LOAD R0, [${L.fsinit}]`, "CMP R0, 1", "JZ R3, SVC",
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${entryOff}`, `STORE [${L.fsvec}], R0`,
  "MOV R0, 1", `STORE [${L.fsinit}], R0`,
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
  "SVC:",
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
  "DONE:", "MOV R0, 1", `STORE [${L.status}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
  "NOTF:", "MOV R0, 0", `STORE [${L.status}], R0`, `LOAD R0, [${L.retcell}]`, "JMPR R0",
]);
const S1 = asm(SVC_TPL(0));
const SVC_ENTRY_OFF = S1.labels.SVC * 2;
const FSSVC = asm(SVC_TPL(SVC_ENTRY_OFF));

// ---------- 用户程序：参数块 → 发表返回地址 → 调用 FS → 续跑 ----------
const RD_TPL = (contOff) => ([
  "MOV R0, 1", `STORE [${L.op}], R0`,        // op=READ
  "MOV R0, 2", `STORE [${L.inodeA}], R0`,    // inode 2 = KERNEL.TBC
  `MOV R0, ${L.readBuf}`, `STORE [${L.buf}], R0`,
  "MOV R0, 9", `STORE [${L.count}], R0`,     // 读 9 字
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${contOff}`, `STORE [${L.retcell}], R0`,
  `LOAD R0, [${L.fsvec}]`, "JMPR R0",
  "CONT:", `LOAD R0, [${L.readBuf}]`, `STORE [${L.results}], R0`,   // buf[0] → 结果区
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
]);
const R1 = asm(RD_TPL(0));
const RD_CONT_OFF = R1.labels.CONT * 2;
const RD = asm(RD_TPL(RD_CONT_OFF));

const WR_TPL = (contOff) => ([
  "MOV R0, 2", `STORE [${L.op}], R0`,        // op=WRITE
  "MOV R0, 6", `STORE [${L.inodeA}], R0`,    // inode 6 = README
  `MOV R0, ${L.writeBuf}`, `STORE [${L.buf}], R0`,
  "MOV R0, 1", `STORE [${L.count}], R0`,     // 写 1 字
  `LOAD R0, [${L.curprog}]`, `ADD R0, ${contOff}`, `STORE [${L.retcell}], R0`,
  `LOAD R0, [${L.fsvec}]`, "JMPR R0",
  "CONT:", `LOAD R0, [${L.bootvec}]`, "JMPR R0",
]);
const W1 = asm(WR_TPL(0));
const WR_CONT_OFF = W1.labels.CONT * 2;
const WR = asm(WR_TPL(WR_CONT_OFF));

// ========== 测试 ==========
console.log("=== verify149 · FS 系统调用（机器码文件读/写接口） ===\n");

// --- 1. 建盘 ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", BIOS.words);
const tcfs = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
tcfs.format();
tcfs.write("BOOT2.TBC", BOOT2.words.join(""), { inode: 1 });
tcfs.write("KERNEL.TBC", KERNEL.words.join(""), { inode: 2 });
tcfs.write("FSSVC.TBC", FSSVC.words.join(""), { inode: 3 });
tcfs.write("RD.TBC", RD.words.join(""), { inode: 4 });
tcfs.write("WR.TBC", WR.words.join(""), { inode: 5 });
tcfs.write("README", fixedW6(42), { inode: 6 });
pool.createContainer("EXEC", 100, 0, L.exec);
pool.createContainer("BUF", 9, 1, L.readBuf);
pool.createContainer("WBUF", 1, 1, L.writeBuf);
pool.createContainer("RESULTS", 2, 1, L.results);
pool.raw.writeRaw(pool.raw.indexToAddr(L.writeBuf), fixedW6(77));  // WR 的写源缓冲
const cold = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
cold.attach();
ok(boot.progStart === 0 && cold.fileCount === 6, "BIOS@0 + TC-FS 6 文件（5 程序 + README）",
   cold.list().map((e) => `${e.nameText}@${e.start}`).join(" "));

// --- 2. 加电：自举 + FS 服务初始化 + 读/写调用 ---
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "全链跑通：BIOS→BOOT2→KERNEL→FSSVC(发布)→RD(读调用)→WR(写调用)→HALT",
   `slices=${sched.taskSlices("BOOT")}`);

// --- 3. FSVEC 发布与调用机制 ---
const fssvcStart = cold.list().find((e) => e.nameText === "FSSVC.TBC").start;
ok(sched.readNum(L.fsvec) === fssvcStart + SVC_ENTRY_OFF,
   "FSVEC=服务入口（FSSVC 用 CURPROG 向量位置无关自发布）", `617 → ${sched.readNum(L.fsvec)}`);
ok(sched.readNum(L.fsinit) === 1 && sched.readNum(L.status) === 1,
   "FS 服务已初始化且最近一次调用状态=1（成功）");

// --- 4. 读调用：KERNEL.TBC 前 9 字进缓冲 ---
const kernWords = KERNEL.words;
const bufOK = Array.from({ length: 9 }, (_, i) => sched.readNum(L.readBuf + i))
  .every((v, i) => v === fromBalancedTernary(kernWords[i]));
ok(bufOK, "读调用：RD.TBC 经 FS 服务把 KERNEL.TBC 前 9 字读进缓冲 @710");
ok(sched.readNum(L.results) === fromBalancedTernary(kernWords[0]),
   "读调用的结果可见：buf[0] 落 RESULTS");

// --- 5. 写调用：README 被机器码改写，inode 不变 ---
const readmeEntry = cold.list().find((e) => e.nameText === "README");
ok(sched.readNum(L.writeBuf) === 77, "WR 的写源缓冲（JS 预置 77）");
const cold2 = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
cold2.attach();
// 注意：FS 写路径经 VM STORE 会 normalize（"0000100TT"→"100TT"），按值比较
ok(fromBalancedTernary(cold2.read("README")) === 77,
   "写调用：WR.TBC 经 FS 服务把 77 写进 README（冷盘按值读回一致）",
   `mem=${cold2.read("README")}`);
ok(cold2.list().find((e) => e.nameText === "README").inode === 6,
   "README inode=6 不变（内容更新，机器身份保持）");

// --- 6. 执行轨迹：三个文件都就地执行 ---
const visited = new Set(sched.log.map((e) => e.pc));
const starts = Object.fromEntries(["FSSVC.TBC", "RD.TBC", "WR.TBC"].map((n) =>
  [n, cold.list().find((e) => e.nameText === n).start]));
ok(Object.values(starts).every((s) => visited.has(s)), "FSSVC/RD/WR 均文件就地执行",
   Object.values(starts).join(","));

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  FS 系统调用：CURPROG/FSVEC/RETCELL 向量对 = 位置无关的 CALL/RET；用户程序经参数块读写文件`);
if (fail > 0) process.exit(1);

function fixedW6(n) { return toBalancedTernary(n).padStart(9, "0"); }
