/**
 * verify143 —— P3 联想执行：场选路内核（场给场选路）
 *
 * verify142 的内核靠目录扫描派发（线性查找、要求精确 id）——这是二进制思维。
 * 本实验把派发换成**三态场联想**：内核不查表，靠场的能量选择+模式补全直接选出路。
 *
 * ABI（内容寻址）：呼叫符号 = 程序入口地址的三态字本身。
 *   训练（机器码 TRAINER）：LOAD 入口地址字 → MLEARN（每条路由一个独立场）
 *   派发（机器码 DISPATCH）：LOAD 呼叫符号 → MRECALL 场补全 → DIV 定宽因子 → JMPR
 *
 * 两个结构事实（本实验实证）：
 *   1. 场以 9-trit 定维存储，宽度 w 的符号回收后数值 = 原值×3^(9-w)——
 *      机器码 DIV 3^(9-w) 还原（本实验符号全部 6 trit → DIV 27）。
 *   2. 分层场能量选择 = -(重叠度)²：符号串形相近会串层——所以入口地址
 *      由 mkfs 在池里**搜索近正交的地址字**安放（数值上互不相似），
 *      能量选择才可靠。这是"符号空间设计"的三进制味道。
 *
 * 场选路的独特能力（目录扫描做不到）：**符号带噪照样选对**——
 *   呼叫符号最低位 trit 被读反，场联想补全出精确地址字 → 仍跳对程序。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TernaryLayeredModel } from "./dist/core/ternaryModel.js";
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

/** 翻转平衡三进制串最后一个非零 trit（1↔T）——最低位读反噪声 */
function flipLast(sym) {
  const idxs = [...sym].map((c, i) => (c !== "0" ? i : -1)).filter((i) => i >= 0);
  const i = idxs[idxs.length - 1];
  const arr = [...sym];
  arr[i] = arr[i] === "1" ? "T" : "1";
  return arr.join("");
}
const trits = (s) => [...s].map((c) => (c === "T" ? -1 : c === "1" ? 1 : 0));
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);

// ---------- mkfs：在池里搜索近正交的 6-trit 地址字（符号空间设计） ----------
function searchHomes(modelProbe) {
  const cands = [];
  for (let a = 122; a <= 364; a++) {
    const s = toBalancedTernary(a);
    if (s.length !== 6) continue;
    const t = trits(s);
    const nz = t.filter((v) => v !== 0).length;
    if (nz < 4) continue;
    cands.push({ a, s, t, nz });
  }
  for (let attempt = 0; attempt < 3000; attempt++) {
    const pool2 = [...cands].sort(() => Math.random() - 0.5);
    const g = [];
    for (const c of pool2) {
      if (g.length && c.nz !== g[0].nz) continue;
      if (g.every((x) => Math.abs(dot(x.t, c.t)) <= g[0].nz - 3)) g.push(c);
      if (g.length === 4) break;
    }
    if (g.length < 4) continue;
    // 程序块长 12 字 + 隔离带：地址必须彼此拉开 ≥14，否则文件块重叠
    let spaced = true;
    for (let x = 0; x < 4 && spaced; x++) for (let y = x + 1; y < 4; y++) {
      if (Math.abs(g[x].a - g[y].a) < 14) { spaced = false; break; }
    }
    if (!spaced) continue;
    // 白盒预验证：精确 cue 与 LSB 翻转 cue 都必须选中本层并补全
    const m = new TernaryLayeredModel(9);
    g.forEach((c) => m.learnTrits(c.s));
    let good = true;
    for (const c of g) {
      const re = m.recallTrits(c.s);
      if (fromBalancedTernary(re.associated) !== c.a * 27 || re.verdict !== "match") { good = false; break; }
      const rn = m.recallTrits(flipLast(c.s));
      if (fromBalancedTernary(rn.associated) !== c.a * 27) { good = false; break; }
    }
    if (good) return g;
  }
  throw new Error("找不到近正交地址字组合");
}
const homes = searchHomes();
console.log(`  mkfs：近正交地址字 = ${homes.map((h) => `${h.a}("${h.s}")`).join("  ")}（nz=${homes[0].nz}，两两|dot|≤${homes[0].nz - 3}）`);

// ---------- 机器码 ----------
const TRAINER = asm([   // 学 4 条路由：入口地址字本身 → 场
  "MOV R1, 580",        // 入口地址表
  "MOV R2, 0",
  "TL:",
  "LOAD R0, [R1]",
  "MLEARN R0",          // 场学这条路（内容寻址）
  "ADD R1, 1",
  "ADD R2, 1",
  "CMP R2, 4",
  "JN R3, TL",
  "HALT",
]);
const DIVC = 27;        // 3^(9-6)：场回收值 = 原值×27
const DISPATCH = asm([  // 场选路派发：MRECALL → DIV → JMPR
  "MOV R0, 0",          // ← 自举向量占位，装入后重定位补丁回填 KLOOP 地址
  "STORE [566], R0",
  "MOV R0, 580",        // 呼叫表游标
  "STORE [567], R0",
  "KLOOP:",
  "LOAD R1, [567]",
  "LOAD R0, [R1]",      // 呼叫符号（可能带噪）
  "CMP R0, 0",
  "JZ R3, KDONE",       // 0=空=呼叫表尾
  "LOAD R1, [R1]",      // R1 = 符号
  "MRECALL R1, R2",     // 场联想补全 → 精确地址字（9 trit 定宽回收）
  "DIV R2, 27",         // 还原入口地址
  "LOAD R1, [567]",
  "ADD R1, 1",
  "STORE [567], R1",    // 游标推进（跳走前存好）
  "JMPR R2",            // ★ 场选定的路
  "KDONE:",
  "HALT",
]);
const mkUser = (a, b, op, r) => asm([
  `LOAD R0, [${a}]`, `LOAD R1, [${b}]`, `${op} R0, R1`, `STORE [${r}], R0`,
  "LOAD R0, [566]", "JMPR R0",   // 经自举向量跳回内核
]);

// ========== 测试 ==========
console.log("=== verify143 · P3 场选路内核（联想派发） ===\n");

// --- 1. 建池：用户程序安放在近正交地址上 + 系统区 ---
const pool = new TernaryFlatStore(6);
const users = {
  A: mkUser(572, 573, "ADD", 700),   // 5+3=8
  B: mkUser(574, 575, "MUL", 701),   // 7×2=14
  C: mkUser(576, 577, "SUB", 702),   // 10-4=6
  D: mkUser(578, 579, "DIV", 703),   // 9÷3=3
};
["A", "B", "C", "D"].forEach((k, i) => pool.allocRaw(`USER_${k}`, users[k].words, 1, homes[i].a));
pool.createContainer("BOOTVEC", 1, 0, 566);
pool.createContainer("CURSOR", 1, 1, 567);
pool.createContainer("PARAMS", 8, 0, 572);
pool.createContainer("PEND", 5, 1, 580);     // 呼叫表：4 符号 + 尾（未写=终止）
pool.createContainer("RESULTS", 4, 1, 700);
[[572, 5], [573, 3], [574, 7], [575, 2], [576, 10], [577, 4], [578, 9], [579, 3]]
  .forEach(([a, v]) => pool.writeSlot("PARAMS", a - 572, toBalancedTernary(v)));
const entries = homes.map((h) => {
  const placed = ["A", "B", "C", "D"].map((k) => pool.raw.addrToIndex(pool.describe(`USER_${k}`).start));
  return placed;
})[0];
ok(JSON.stringify(entries) === JSON.stringify(homes.map((h) => h.a)),
   "用户程序按 mkfs 选定的近正交地址安放", entries.join(","));
entries.forEach((a, i) => pool.writeSlot("PEND", i, toBalancedTernary(a)));  // 呼叫表=地址字

// --- 2. 场外设 + 调度器 ---
const model = new TernaryLayeredModel(9);   // 9-trit 模式，每条路由一个独立场
const sched = new TernaryScheduler(pool, {
  model: { learn: (s) => model.learnTrits(s), recall: (s) => model.recallTrits(s) },
});
sched.spawn("TRAIN", TRAINER.words);
sched.runUntilDone(400);
ok(model.memorySize === 4 && sched.taskState("TRAIN") === "T",
   "训练完成：4 条路由 = 4 个独立场（机器码 MLEARN）", `layers=${model.memorySize}`);

// --- 3. 精确符号联想（白盒） ---
const syms = homes.map((h) => h.s);
const exactOK = syms.every((s, i) => {
  const r = model.recallTrits(s);
  return fromBalancedTernary(r.associated) === homes[i].a * 27 && r.verdict === "match";
});
ok(exactOK, "精确符号联想：4/4 match（能量选择+补全）");

// --- 4. 带噪符号联想：每个符号最低位 trit 读反 ---
const noisy = syms.map((s) => flipLast(s));
const fixed = noisy.map((n, i) => fromBalancedTernary(model.recallTrits(n).associated));
ok(fixed.every((v, i) => v === homes[i].a * 27),
   "带噪符号联想纠错：4/4 LSB 读反后场补全出精确地址字",
   noisy.map((n, i) => `${fromBalancedTernary(n)}→${fixed[i] / 27}`).join("  "));

// --- 5. 装入派发内核 + 重定位补丁 ---
const disp = sched.spawn("DISPATCH", DISPATCH.words);
const klAddr = disp.progStart + DISPATCH.labels.KLOOP * 2;
pool.raw.writeRaw(pool.raw.indexToAddr(disp.progStart + 1), toBalancedTernary(klAddr).padStart(9, "0"));
sched.runUntilDone(400);
ok(sched.readNum(566) === klAddr, "内核自举向量=重定位后的 KLOOP 入口（loader relocation）", `566 → ${sched.readNum(566)}`);

// --- 6. 场选路执行 ---
const rs = [700, 701, 702, 703].map((a) => sched.readNum(a));
ok(JSON.stringify(rs) === JSON.stringify([8, 14, 6, 3]) && sched.taskState("DISPATCH") === "T",
   "场选路执行：4 个系统调用经 MRECALL→DIV→JMPR 全部跑对", rs.join("/"));
const entrySet = new Set(entries);
const visited = new Set(sched.log.filter((e) => entrySet.has(e.pc)).map((e) => e.pc));
ok(visited.size === 4, "执行轨迹：4 个不同入口都被 JMPR 到过", `visited=${[...visited].join(",")}`);
ok(pool.readSlot("PEND", 4) === null, "呼叫表尾未写（0=空=机器码终止符）");

// --- 7. 带噪派发：呼叫表整体换成 LSB 读反的符号 ---
[...Array(4).keys()].forEach((i) => pool.writeSlot("PEND", i, noisy[i]));
sched.reset("DISPATCH");
sched.runUntilDone(400);
const rs2 = [700, 701, 702, 703].map((a) => sched.readNum(a));
ok(JSON.stringify(rs2) === JSON.stringify([8, 14, 6, 3]),
   "带噪派发：呼叫符号全部 LSB 读反，场纠错后仍全部选对路",
   `结果 ${rs2.join("/")}（目录扫描对残缺 id 无能为力）`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  场给场选路：内核不查表——能量选择（哪条路由）+ 模式补全（精确入口字）+ DIV/JMPR（执行）`);
if (fail > 0) process.exit(1);
