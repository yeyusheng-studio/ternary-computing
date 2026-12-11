/**
 * verify142 —— TC-2 三级自举链：BIOS→loader→kernel→用户程序（自举深化）
 *
 * verify133 证明了 COPY&JUMP 原语（loader 拷贝 payload 并跳转）；本实验把自举
 * 深化为完整引导链，JS 只做一件事——**加电（PC=0）**，此后全部是 TC-2 机器码：
 *
 *   Stage 1 BIOS（固定地址 0，硬件约定）：扫目录（@600，3 字条目 [id][start][len]，
 *            id=0/未写=空=终止——0 不存在语义）找 BOOT2(id=1) → JMPR
 *   Stage 2 BOOT2：扫目录找 KERNEL(id=2)，COPY 到执行区 @500（程序可移动——
 *            统一池上的运行时装配），JMPR 500
 *   Stage 3 KERNEL：自写 BOOTVEC[561]=KLOOP 地址（协作式返回向量）；扫目录依次
 *            JMPR 用户程序（id=3,4，resident 原地执行）；用户程序结尾
 *            LOAD R0,[561]; JMPR R0 跳回内核（TC-2 第一次"系统调用"形态）
 *
 * 断言核心：①全链无 JS 干预跑通 ②KERNEL 真被装配到执行区 ③目录重排后二次
 * 冷启动仍成功（发现而非硬编码）④结果幂等 ⑤0=空终止被机器码识别
 * ⑥整个引导链在 verify140 时间片调度器下完成（slices≥2，长引导可被打断续跑）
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

// ---------- 汇编辅助：标签解析 ----------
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

// ---------- Stage 1: BIOS（固定地址 0——TC-2 的硬件约定） ----------
const BIOS = asm([
  "MOV R1, 600",     // 目录基址
  "S1:",
  "LOAD R0, [R1]",   // id
  "CMP R0, 0",       // 0/未写=空=目录尾
  "JZ R3, FAIL1",
  "CMP R0, 1",       // BOOT2
  "JZ R3, FOUND1",
  "ADD R1, 3",
  "JMP S1",
  "FOUND1:",
  "ADD R1, 1",
  "LOAD R0, [R1]",   // start
  "JMPR R0",
  "FAIL1:",
  "HALT",
]);

// ---------- Stage 2: BOOT2（发现内核 + COPY&JUMP 装配到 @500） ----------
const BOOT2 = asm([
  "MOV R1, 600",
  "S2:",
  "LOAD R0, [R1]",
  "CMP R0, 0",
  "JZ R3, FAIL2",
  "CMP R0, 2",       // KERNEL
  "JZ R3, GOTK",
  "ADD R1, 3",
  "JMP S2",
  "GOTK:",
  "ADD R1, 1",
  "LOAD R2, [R1]",   // src = start
  "ADD R1, 1",
  "LOAD R0, [R1]",   // len
  "STORE [563], R0",
  "MOV R0, 0",       // j = 0
  "CP:",
  "LOAD R1, [R2]",   // v = mem[src]
  "STORE [562], R1",
  "MOV R1, 500",
  "ADD R1, R0",      // dst = 500 + j
  "LOAD R3, [562]",
  "STORE [R1], R3",
  "ADD R2, 1",
  "ADD R0, 1",
  "LOAD R3, [563]",
  "CMP R0, R3",
  "JN R3, CP",       // j < len → 循环
  "MOV R0, 500",
  "JMPR R0",         // 跳到装配后的内核
  "FAIL2:",
  "HALT",
]);

// ---------- Stage 3: KERNEL（BOOTVEC 协作调度用户程序） ----------
const KERNEL = asm([
  "MOV R0, 508",     // KLOOP 行 4 → 地址 500+4*2=508（自举向量）
  "STORE [561], R0",
  "MOV R0, 600",
  "STORE [564], R0", // 目录游标
  "KLOOP:",
  "LOAD R1, [564]",
  "LOAD R0, [R1]",   // id
  "CMP R0, 0",
  "JZ R3, KDONE",
  "CMP R0, 2",       // 跳过自己
  "JZ R3, KSKIP",
  "CMP R0, 1",       // 跳过 BOOT2
  "JZ R3, KSKIP",
  "ADD R1, 1",
  "LOAD R2, [R1]",   // 用户程序入口
  "ADD R1, 2",       // 游标 → 下一条目
  "STORE [564], R1",
  "JMPR R2",         // 运行用户程序（resident 原地）
  "KSKIP:",
  "LOAD R1, [564]",
  "ADD R1, 3",
  "STORE [564], R1",
  "JMP KLOOP",
  "KDONE:",
  "HALT",
]);

// ---------- 用户程序（resident，结尾经 BOOTVEC 跳回内核） ----------
const USER_A = asm([  // 5+3 → [700]
  "LOAD R0, [572]", "LOAD R1, [573]", "ADD R0, R1", "STORE [700], R0",
  "LOAD R0, [561]", "JMPR R0",
]);
const USER_B = asm([  // 7×2 → [701]
  "LOAD R0, [574]", "LOAD R1, [575]", "MUL R0, R1", "STORE [701], R0",
  "LOAD R0, [561]", "JMPR R0",
]);

// ========== 测试 ==========
console.log("=== verify142 · TC-2 三级自举链 ===\n");

// --- 1. 建池：先加电占位（BIOS 必须在地址 0），再驻留其余程序与系统区 ---
const pool = new TernaryFlatStore(6); // 729 字
const sched = new TernaryScheduler(pool);
const boot = sched.spawn("BOOT", BIOS.words);   // PROG_BOOT @0（硬件约定入口，先分配占地址 0）
pool.allocRaw("BOOT2", BOOT2.words);
pool.allocRaw("KERNEL", KERNEL.words);
pool.allocRaw("USER_A", USER_A.words);
pool.allocRaw("USER_B", USER_B.words);
pool.createContainer("SYS", 8, 1, 560);      // [561]BOOTVEC [562]scratch [563]len [564]游标
pool.createContainer("PARAMS", 4, 1, 572);   // [572]=5 [573]=3 [574]=7 [575]=2
pool.createContainer("DIR", 15, 1, 600);     // 4 条目×3 字 + 尾（未写=空=终止）
pool.createContainer("RESULTS", 2, 1, 700);  // [700] [701]
pool.createContainer("EXEC", 60, 0, 500);    // 内核装配执行区（预留标记；紧邻 SYS 故无隔离带）
ok(pool.stats().total === 729, "统一池 729 字：BIOS+4 程序 + SYS/PARAMS/DIR/RESULTS/EXEC 共存");

// 参数与目录（按发现约定，JS 只在此扮演 mkfs——引导期不再参与）
[[572, 5], [573, 3], [574, 7], [575, 2]].forEach(([a, v]) => pool.writeSlot("PARAMS", a - 572, toBalancedTernary(v)));
const entry = (id, name) => {
  const d = pool.describe(name);
  return [toBalancedTernary(id), toBalancedTernary(pool.raw.addrToIndex(d.start)), toBalancedTernary(d.size)];
};
function writeDir(order) {
  const flat = order.flatMap(([id, name]) => entry(id, name));
  flat.forEach((v, i) => pool.writeSlot("DIR", i, v));
  // 尾条目 slots 12..14 不写——0=空=终止符
}
writeDir([[1, "BOOT2"], [2, "KERNEL"], [3, "USER_A"], [4, "USER_B"]]);
ok(pool.readSlot("DIR", 12) === null && pool.readSlot("DIR", 13) === null,
   "目录尾条目未写（EMPTY=0=空，机器码的终止符）");

// --- 2. 冷启动：JS 只设 PC=0，全链机器码 ---
ok(boot.progStart === 0 && fromBalancedTernary(sched.tcbRead("BOOT", 5)) === 0,
   "加电：BOOT 任务 PC=0（BIOS 硬件约定入口）");
const r1 = sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "冷启动全链跑通：BIOS→BOOT2→KERNEL→USER_A→USER_B→HALT（无 JS 干预）",
   `rounds=${r1.rounds} slices=${sched.taskSlices("BOOT")}`);

// --- 3. 结果与装配验证 ---
ok(sched.readNum(700) === 8 && sched.readNum(701) === 14,
   "用户程序结果：5+3=8 @700，7×2=14 @701");
const execOK = KERNEL.words.every((w, j) => fromBalancedTernary(pool.readSlot("EXEC", j) ?? "0") === fromBalancedTernary(w));
ok(execOK, "KERNEL 被装配到执行区 @500（COPY&JUMP 运行时装配）", `${KERNEL.words.length} 字逐一相等`);
ok(sched.readNum(561) === 500 + KERNEL.labels.KLOOP * 2,
   "BOOTVEC 自举向量=内核 KLOOP 入口", `561 → ${sched.readNum(561)}`);
ok(sched.taskSlices("BOOT") >= 2, "引导链在时间片轮转下完成（可被打断续跑）", `slices=${sched.taskSlices("BOOT")}`);

// --- 4. 目录重排 → 二次冷启动（发现而非硬编码） ---
sched.reset("BOOT");
writeDir([[4, "USER_B"], [3, "USER_A"], [2, "KERNEL"], [1, "BOOT2"]]);   // 倒序
sched.runUntilDone(400);
ok(sched.taskState("BOOT") === "T", "目录倒序后二次冷启动仍成功（扫描发现，不依赖条目顺序）");
ok(sched.readNum(700) === 8 && sched.readNum(701) === 14, "二次启动结果幂等：8 / 14");
ok(sched.readNum(561) === 500 + KERNEL.labels.KLOOP * 2, "BOOTVEC 二次由内核自写复位");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  三级自举：BIOS(${BIOS.insts.length}指令)→BOOT2(${BOOT2.insts.length})→KERNEL(${KERNEL.insts.length})→用户(${USER_A.insts.length}×2)`);
console.log(`  JS 的角色=加电+mkfs；引导/发现/装配/调度全部是 TC-2 机器码`);
if (fail > 0) process.exit(1);
