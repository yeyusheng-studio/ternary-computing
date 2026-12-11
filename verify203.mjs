/** verify203 —— 桌面记忆 v1.2：CJK 字符集接入——中文关键词/中文笔记进同一记忆域
 *
 * TritCharsetCJK（ASCII 6 trit / BMP 中文 12 trit 前缀变长）替换 ASCII-only 编码：
 *   中文笔记学习 → 中文关键词 RECALL → 命中；中英混排统一处理。
 */
import { DeskMemory } from "./dist/core/deskMemory.js";
import { roundTrip as cjkRoundTrip } from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify203 · 记忆 v1.2（CJK 接入） ===\n");

/* 字符集健全性 */
const rt = cjkRoundTrip("测试在三进制天空中燃烧 Hello 123");
ok(rt.ok, "CJK 字符集 round-trip", rt.restored.slice(0, 20) + "...");

const mem = new DeskMemory();

console.log("--- 中文笔记学习 ---");
mem.learnLine("日记.txt", 1, "测试在三进制天空中燃烧");
mem.learnLine("日记.txt", 2, "三态场记住每一行字");
mem.learnLine("日记.txt", 3, "记忆是场不是表格");
mem.learnLine("readme.txt", 1, "欢迎来到三进制桌面");
mem.learnLine("readme.txt", 2, "TYPE HELP FOR AVAILABLE CMDS");
mem.learnLine("readme.txt", 3, "每个像素都是九个三态");
const st0 = mem.stats();
ok(st0.entries === 6, "6 行入库（含 5 行中文）");
ok(st0.noZero === true, "0 不存在：场权重无零");
console.log(`稀疏度 ${(st0.sparsity * 100).toFixed(1)}% · 非零权重 ${st0.weights.toLocaleString()}\n`);

console.log("--- 中文关键词联想 ---");
const r1 = mem.recallKeyword("测试", 3);
ok(r1[0]?.file === "日记.txt" && r1[0]?.line === 1, "「测试」→ 日记.txt:1 命中",
  `锚定 ${Math.round(r1[0].anchor * 100)}%`);
ok(r1[0].text.includes("三进制天空"), "回取完整原句", r1[0].text);
const r2 = mem.recallKeyword("三态场", 3);
ok(r2[0]?.text.includes("记住每一行字"), "行中词「三态场」→ 命中", `锚定 ${Math.round(r2[0].anchor * 100)}%`);
const r3 = mem.recallKeyword("桌面", 3);
ok(r3[0]?.text.includes("欢迎来到"), "「桌面」→ 欢迎行命中", `锚定 ${Math.round(r3[0].anchor * 100)}%`);

console.log("\n--- 中英混排 ---");
const r4 = mem.recallKeyword("HELP", 3);
ok(r4[0]?.text.includes("AVAILABLE CMDS"), "英文关键词仍工作", `锚定 ${Math.round(r4[0].anchor * 100)}%`);

console.log("\n--- 噪声容错 ---");
const r5 = mem.recallKeyword("测试在", 3);
ok(r5[0]?.text.includes("三进制天空"), "缺尾「测试在」→ 仍命中", `锚定 ${Math.round(r5[0].anchor * 100)}%`);

console.log("\n--- 无关不硬凑 ---");
const r6 = mem.recallKeyword("呱呱呱", 1);
ok(r6[0]?.anchor < 0.85, "无关词锚定率 <85%（诚实不匹配）", `${Math.round(r6[0].anchor * 100)}%`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  记忆 v1.2：TritCharsetCJK 接入——中文进入三态场记忆域`);
if (fail > 0) process.exit(1);
