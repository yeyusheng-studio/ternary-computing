/** verify202 —— 记忆持久化：export/import 往返 = 权重矩阵精确复现
 *
 * 关键洞察：Hebbian 学习确定性——只持久化条目列表（file/line/text），
 * 按原序重学即复现场权重（与导出时的 denseMatrix 逐权重对照）。
 */
import { DeskMemory } from "./dist/core/deskMemory.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify202 · 记忆持久化 ===\n");

const mem1 = new DeskMemory();
mem1.learnLine("note.txt", 1, "XINGXU STARS BURN IN TERNARY SKY");
mem1.learnLine("note.txt", 2, "THE DISK KEEPS EVERY TRIT SAFE");
mem1.learnLine("readme.txt", 1, "WELCOME TO THE TERNARY DESKTOP");
mem1.learnLine("note.txt", 1, "XINGXU STARS BURN IN TERNARY SKY");   // 重复学习（强化改变权重）

const st = mem1.exportState();
const json = JSON.stringify(st);
console.log(`导出 ${st.entries.length} 条 · JSON ${json.length} 字节\n`);

/* 全新记忆导入 */
const mem2 = new DeskMemory();
mem2.importState(JSON.parse(json));

console.log("--- 权重精确复现 ---");
const d1 = mem1.field.denseMatrix, d2 = mem2.field.denseMatrix;
let wEq = true, wDiff = 0;
for (let i = 0; i < d1.length; i++)
  for (let j = 0; j < d1[i].length; j++)
    if (d1[i][j] !== d2[i][j]) { wDiff++; wEq = false; }
ok(wEq, "权重矩阵逐格一致（含强化后的重复学习）", wDiff === 0 ? "600×600 全等" : `${wDiff} 处不同`);
ok(mem2.field.exceptionCount === mem1.field.exceptionCount, "稀疏例外数一致", `${mem2.field.exceptionCount.toLocaleString()}`);
ok(mem2.entries.length === mem1.entries.length, "条目数一致", `${mem2.entries.length}`);

console.log("\n--- 联想行为一致 ---");
const r1 = mem1.recallKeyword("XINGXU", 3);
const r2 = mem2.recallKeyword("XINGXU", 3);
ok(r2[0]?.file === r1[0]?.file && r2[0]?.line === r1[0]?.line, "RECALL 命中一致", `${r2[0].file}:${r2[0].line} 锚定 ${Math.round(r2[0].anchor * 100)}%`);
ok(r2[0].text === r1[0].text, "回取文本一致", r2[0].text);
const r3 = mem2.recallKeyword("TRITS", 3);
ok(r3[0]?.text.includes("TRIT SAFE"), "另一关键词也命中", r3[0].text);

console.log("\n--- 导出体量 ---");
ok(json.length < 100000, "条目列表 JSON < 100KB（模式重算，不存权重）", `${json.length} 字节`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  记忆持久化：条目列表 + 确定性重学 = 权重精确复现——记忆重启不丢`);
if (fail > 0) process.exit(1);
