/** verify201 —— 桌面记忆：文本行 → 三态场学习 → 关键词滑窗联想回取
 *
 * 管线（方向 D 产品化第一环）：NOTE/WRITE 文本行 → 字符零均值 ±1 随机投影
 *   → 600 维稀疏场 Hebbian 学习 → RECALL 关键词滑窗多重种子入场收敛
 *   → 锚定存活率（相关性）+ 完成度（对照记忆库）排名 → 命中原行。
 *
 * 教训（首版两处）：① ASCII 平衡三进制均值偏正 → Hebbian 全正互串（随机 ±1
 * 投影修复）；② 关键词种子只在行首位置 → 行中词对不上（滑窗多重种子修复）。
 */
import { DeskMemory } from "./dist/core/deskMemory.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify201 · 桌面记忆（三态场 × 桌面） ===\n");

const mem = new DeskMemory();

console.log("--- 学习 6 行（关键词分布在行内不同位置） ---");
mem.learnLine("note.txt", 1, "XINGXU STARS BURN IN TERNARY SKY");
mem.learnLine("note.txt", 2, "THE DISK KEEPS EVERY TRIT SAFE");
mem.learnLine("note.txt", 3, "MEMORY IS A FIELD NOT A TABLE");
mem.learnLine("readme.txt", 1, "WELCOME TO THE TERNARY DESKTOP");
mem.learnLine("readme.txt", 2, "TYPE HELP FOR AVAILABLE CMDS");
mem.learnLine("readme.txt", 3, "EVERY PIXEL WEIGHS NINE TRITS");
const st0 = mem.stats();
ok(st0.entries === 6, "6 行入库");
ok(st0.noZero === true, "0 不存在：场权重无零");
ok(st0.sparsity > 0.9, "场高度稀疏", `稀疏度 ${(st0.sparsity * 100).toFixed(1)}% · 非零权重 ${st0.weights.toLocaleString()}`);
console.log(`维度 ${st0.dim} · 容量估算 ${st0.capacityEst} 行\n`);

console.log("--- 精确关键词联想 ---");
const r1 = mem.recallKeyword("XINGXU", 3);
ok(r1[0]?.file === "note.txt" && r1[0]?.line === 1, "XINGXU → note.txt:1 命中",
  `锚定 ${Math.round(r1[0].anchor * 100)}% · 完成 ${Math.round(r1[0].ratio * 100)}% · 收敛 ${r1[0].iters} 轮`);
ok(r1[0].anchor >= 0.8, "锚定率 ≥80%（关键词在吸引子中存活）");
ok(r1[0].text.includes("TERNARY SKY"), "回取完整原句", r1[0].text);
const r2 = mem.recallKeyword("TRITS", 3);
ok(r2[0]?.text.includes("NINE TRITS"), "行中词 TRITS → 命中", `锚定 ${Math.round(r2[0].anchor * 100)}%`);

console.log("\n--- 噪声容错 ---");
const r3 = mem.recallKeyword("XINGX", 3);
ok(r3[0]?.text.includes("TERNARY SKY"), "缺尾字符 XINGX → 仍命中", `锚定 ${Math.round(r3[0].anchor * 100)}%`);
const r4 = mem.recallKeyword("XINGYU", 3);
ok(r4[0]?.text.includes("TERNARY SKY"), "错字符 XINGYU → 仍命中", `锚定 ${Math.round(r4[0].anchor * 100)}%`);

console.log("\n--- 强化 ---");
ok(mem.reinforceLine("note.txt", 1, "XINGXU STARS BURN IN TERNARY SKY"), "reinforceLine 命中已学行");
const r5 = mem.recallKeyword("STARS", 3);
ok(r5[0]?.text.includes("TERNARY SKY"), "行中词 STARS → 强化后命中", `锚定 ${Math.round(r5[0].anchor * 100)}%`);

console.log("\n--- 无关关键词不硬凑 ---");
const r6 = mem.recallKeyword("ZZZZZ", 1);
ok(r6[0]?.anchor < 0.8, "无关词锚定率 <80%（诚实不匹配）", `${Math.round(r6[0].anchor * 100)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  桌面记忆：三态场 × 桌面——NOTE/WRITE 学习，RECALL 滑窗联想（方向 D 第一环）`);
if (fail > 0) process.exit(1);
