/**
 * verify145 —— TC-2 文件化自举：BIOS 按 inode 从 TC-FS 开机加载
 *
 * verify142 的自举吃裸目录条目（[id][start][len]）；本实验把自举链接到 verify144
 * 的 TC-FS 上——程序就是**文件**，BIOS 机器码扫文件系统目录（按 inode 匹配）：
 *
 *   BIOS（@0）：扫 TC-FS 目录块（@604，5 字条目 [inode][name][contentLen][start][len]）
 *              找 inode=1（BOOT2.TBC）→ 读 start → **JMPR 文件数据块就地执行**
 *              （统一池：文件=代码=池区块，无装载搬运）
 *   BOOT2.TBC：扫目录找 inode=2（KERNEL.TBC）→ COPY 到 EXEC@500（装配语义保留）→ JMPR
 *   KERNEL.TBC：自写 BOOTVEC[566]=KLOOP；扫目录只认 inode 3,4（用户程序文件）→
 *              JMPR 就地执行；用户程序经 BOOTVEC 跳回（README inode=5 非程序，不派发）
 *
 * 断言核心：全链在文件系统上跑通、代码=文件内容（执行轨迹命中文件块起始）、
 * 非程序文件不被误执行、目录条目重排后二次冷启动仍成功（inode 匹配而非位置匹配）。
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

// ---------- BIOS：按 inode 扫 TC-FS 目录 ----------
const BIOS = asm([
  "MOV R1, 604",       // TC-FS 目录块起始（超级块约定）
  "S1:",
  "LOAD R0, [R1]",     // inode 字
  "CMP R0, 0",
  "JZ R3, FAIL1",      // 0=空=目录尾
  "CMP R0, 1",         // inode 1 = BOOT2.TBC
  "JZ R3, F1",
  "ADD R1, 5",         // 条目 = 5 字
  "JMP S1",
  "F1:",
  "ADD R1, 3",
  "LOAD R0, [R1]",     // start = 文件数据块起始
  "JMPR R0",           // ★ 文件就地执行（文件=代码=池区块）
  "FAIL1:",
  "HALT",
]);

// ---------- BOOT2：找 KERNEL 文件 → COPY 到 EXEC@500 → JMPR ----------
const BOOT2 = asm([
  "MOV R1, 604",
  "S2:",
  "LOAD R0, [R1]",
  "CMP R0, 0",
  "JZ R3, FAIL2",
  "CMP R0, 2",         // inode 2 = KERNEL.TBC
  "JZ R3, G2",
  "ADD R1, 5",
  "JMP S2",
  "G2:",
  "ADD R1, 3",
  "LOAD R2, [R1]",     // src = 文件块起始
  "ADD R1, 1",
  "LOAD R0, [R1]",     // len（字数）
  "STORE [563], R0",
  "MOV R0, 0",
  "CP:",
  "LOAD R1, [R2]",
  "STORE [562], R1",
  "MOV R1, 500",
  "ADD R1, R0",
  "LOAD R3, [562]",
  "STORE [R1], R3",
  "ADD R2, 1",
  "ADD R0, 1",
  "LOAD R3, [563]",
  "CMP R0, R3",
  "JN R3, CP",
  "MOV R0, 500",
  "JMPR R0",
  "FAIL2:",
  "HALT",
]);

// ---------- KERNEL：BOOTVEC 派发（只认 inode 3,4） ----------
const K_TPL = (klAddr) => ([
  `MOV R0, ${klAddr}`,  // 自举向量 = KLOOP 入口（EXEC@500 固定，mkfs 时可预计算）
  "STORE [566], R0",
  "MOV R0, 604",
  "STORE [567], R0",    // 目录游标
  "KLOOP:",
  "LOAD R1, [567]",
  "LOAD R0, [R1]",      // inode
  "CMP R0, 0",
  "JZ R3, KDONE",
  "CMP R0, 3",          // inode 3 = USER_A.TBC
  "JZ R3, RUNP",
  "CMP R0, 4",          // inode 4 = USER_B.TBC
  "JZ R3, RUNP",
  "JMP KSKIP",          // 其它 inode（含 README=5）不派发
  "RUNP:",
  "ADD R1, 3",
  "LOAD R2, [R1]",      // 用户文件块起始
  "ADD R1, 2",          // 游标 → 下一条目
  "STORE [567], R1",
  "JMPR R2",            // ★ 文件就地执行
  "KSKIP:",
  "LOAD R1, [567]",
  "ADD R1, 5",
  "STORE [567], R1",
  "JMP KLOOP",
  "KDONE:",
  "HALT",
]);
const K1 = asm(K_TPL(0));
const KLADDR = 500 + K1.labels.KLOOP * 2;
const KERNEL = asm(K_TPL(KLADDR));

// ---------- 用户程序（resident 文件，经 BOOTVEC 返回） ----------
const USER_A = asm(["LOAD R0, [572]", "LOAD R1, [573]", "ADD R0, R1", "STORE [700], R0", "LOAD R0, [566]", "JMPR R0"]);
const USER_B = asm(["LOAD R0, [574]", "LOAD R1, [575]", "MUL R0, R1", "STORE [701], R0", "LOAD R0, [566]", "JMPR R0"]);

// ========== 测试 ==========
console.log("=== verify145 · TC-2 文件化自举（BIOS × TC-FS） ===\n");

// --- 1. 建池：BIOS 占地址 0，程序作为文件写入 TC-FS ---
const pool = new TernaryFlatStore(6);
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", BIOS.words);          // PROG_BOOT @0（硬件约定入口）
const tcfs = new TcFs(pool);
tcfs.format();
const mk = { BOOT2, KERNEL, USER_A, USER_B };
const fileInode = {};
fileInode["BOOT2.TBC"] = tcfs.write("BOOT2.TBC", mk.BOOT2.words.join(""), { inode: 1 });
fileInode["KERNEL.TBC"] = tcfs.write("KERNEL.TBC", mk.KERNEL.words.join(""), { inode: 2 });
fileInode["USER_A.TBC"] = tcfs.write("USER_A.TBC", mk.USER_A.words.join(""), { inode: 3 });
fileInode["USER_B.TBC"] = tcfs.write("USER_B.TBC", mk.USER_B.words.join(""), { inode: 4 });
fileInode["README"] = tcfs.write("README", toBalancedTernary(42), { inode: 5 }); // 非程序文件
pool.createContainer("SYS", 8, 1, 560);      // [561].. [562]scratch [563]len [566]BOOTVEC [567]游标
pool.createContainer("PARAMS", 4, 1, 572);
pool.createContainer("EXEC", 60, 0, 500);    // 内核装配区（紧邻 SYS 故无隔离带）
pool.createContainer("RESULTS", 2, 1, 700);
[[572, 5], [573, 3], [574, 7], [575, 2]].forEach(([a, v]) => pool.writeSlot("PARAMS", a - 572, toBalancedTernary(v)));
ok(boot.progStart === 0 && tcfs.fileCount === 5,
   "BIOS@0 + TC-FS 5 文件（4 程序文件 + 1 非程序文件）", `inode=${Object.values(fileInode).join(",")}`);

// --- 2. 冷盘重建（FS 侧） ---
const cold = new TcFs(pool);
cold.attach();
ok(cold.list().length === 5, "冷盘重建：目录 5 条目（JS 零先验）");

// --- 3. 加电自举：全链吃文件系统 ---
const starts = {};
for (const n of ["BOOT2.TBC", "KERNEL.TBC", "USER_A.TBC", "USER_B.TBC", "README"]) {
  starts[n] = cold.list().find((e) => e.nameText === n).start;
}
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "全链跑通：BIOS 按 inode 找 BOOT2.TBC → 装配 KERNEL → 按 inode 派发用户文件");
ok(sched.readNum(700) === 8 && sched.readNum(701) === 14, "用户文件程序执行结果：5+3=8，7×2=14");

// --- 4. 代码=文件内容：执行轨迹命中文件块起始 ---
const visited = new Set(sched.log.map((e) => e.pc));
const fileStarts = [starts["BOOT2.TBC"], starts["USER_A.TBC"], starts["USER_B.TBC"]];
ok(fileStarts.every((s) => visited.has(s)), "就地执行：BIOS/用户程序的 PC 落在文件数据块起始",
   `文件块 ${fileStarts.join(",")}`);
ok(!visited.has(starts["README"]), "非程序文件不被误执行（README 的块首从未成为 PC）");
const execOK = mk.KERNEL.words.every((w, j) => sched.readNum(500 + j) === fromBalancedTernary(w));
ok(execOK, "KERNEL.TBC 被装配到 EXEC@500（COPY 语义保留）", `${mk.KERNEL.words.length} 字`);
ok(sched.readNum(566) === KLADDR, "BOOTVEC=内核 KLOOP 入口（mkfs 时预计算）", `566 → ${sched.readNum(566)}`);

// --- 5. 目录条目重排 → 二次冷启动（inode 匹配而非位置匹配） ---
const dirAt = 604;
for (let c = 0; c < 5; c++) {   // swap 条目 0 与 1（BOOT2.TBC ↔ KERNEL.TBC）
  const a = dirAt + c, b = dirAt + 5 + c;
  const va = pool.raw.read(pool.raw.indexToAddr(a)), vb = pool.raw.read(pool.raw.indexToAddr(b));
  pool.raw.writeRaw(pool.raw.indexToAddr(a), vb ?? "0");
  pool.raw.writeRaw(pool.raw.indexToAddr(b), va ?? "0");
}
const cold2 = new TcFs(pool);
cold2.attach();
ok(sched.readNum(dirAt) === 2 && sched.readNum(dirAt + 5) === 1 && cold2.fileCount === 5,
   "目录条目已重排（slot0=inode2、slot1=inode1，冷重建仍 5 条目）");
sched.reset("BOOT");
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T" && sched.readNum(700) === 8 && sched.readNum(701) === 14,
   "目录重排后二次冷启动仍成功（按 inode 发现，不依赖条目位置）");
ok(sched.taskSlices("BOOT") >= 2, "文件化自举在时间片轮转下完成（可打断续跑）", `slices=${sched.taskSlices("BOOT")}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  自举链彻底文件化：BIOS×TC-FS——inode=机器的名字，文件=代码=池区块，无装载搬运`);
if (fail > 0) process.exit(1);
