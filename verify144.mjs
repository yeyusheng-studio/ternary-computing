/**
 * verify144 —— TC-FS v0：统一三态存储池上的文件系统
 *
 * "三态存储集成了硬盘"的最后一环：目录进池、盘面自描述、按名读写。
 * 没有独立的文件系统层——目录尾=未写=0=终止，文件边界=0 隔离带，未分配=空。
 *
 * 盘面：[超级块 600..602（魔数/目录指针/容量）][目录块 604..（每条目 5 字：
 * inode/名字trits串/contentLen/start/len）][数据区块（9-trit 字块，0 隔离带）]
 *
 * 双名字体系：inode = 机器的名字（条目首字，BIOS 可比对）；
 * name = 人的名字（tritCharsetCjk，支持中文/π）。
 *
 * 断言核心：冷盘重建（新 TcFs 只看池 → 列目录+逐 trit 读回一致）、
 * 中文文件名与内容、程序文件 → 装载 → 真机执行（FS→执行闭环，无"外存搬运"）、
 * inode 机器可读、write-once、0=空语义。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryScheduler } from "./dist/core/ternaryScheduler.js";
import { TcFs } from "./dist/core/tcfs.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import { textToTrits, tritsToText } from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ========== 测试 ==========
console.log("=== verify144 · TC-FS v0 统一池文件系统 ===\n");

// --- 1. 建池：程序驻留 + 参数/结果区 ---
const pool = new TernaryFlatStore(6); // 729 字
const CALC = ["LOAD R0, [572]", "LOAD R1, [573]", "ADD R0, R1", "STORE [700], R0", "HALT"];
const calcWords = programToWords(CALC);
pool.createContainer("PARAMS", 4, 1, 572);
pool.createContainer("RESULTS", 2, 1, 700);
[[572, 5], [573, 3]].forEach(([a, v]) => pool.writeSlot("PARAMS", a - 572, toBalancedTernary(v)));

// --- 2. 格式化 + 写 5 个文件 ---
const fs = new TcFs(pool);
fs.format();
const calcTrits = calcWords.join("");
const docText = "三进制文件系统：目录进池，0=空。";
const files = [
  { name: "KERNEL.TBC", content: calcTrits },
  { name: "三进制.md", content: textToTrits(docText) },
  { name: "CONFIG.DAT", content: toBalancedTernary(42).padStart(9, "0") + toBalancedTernary(7).padStart(9, "0") },
  { name: "π.txt", content: textToTrits("π≈3.14159") },
  { name: "README", content: textToTrits("TC-FS v0") },
];
const inodes = files.map((f) => fs.write(f.name, f.content));
ok(fs.fileCount === 5 && inodes.join(",") === "1,2,3,4,5",
   "写入 5 文件：inode 自动编号 1..5", inodes.join(","));

let dupThrew = false;
try { fs.write("README", "11"); } catch { dupThrew = true; }
ok(dupThrew, "同名再写被拒（v0 write-once）");

// --- 3. 冷盘重建：新 TcFs 只看池 ---
const cold = new TcFs(pool);
cold.attach();
const listed = cold.list();
ok(listed.map((e) => e.nameText).join("|") === files.map((f) => f.name).join("|"),
   "冷盘重建：目录 5 条目名全部一致（含中文/π 名）", listed.map((e) => e.nameText).join(" | "));

const tritExact = files.every((f) => cold.read(f.name) === f.content);
ok(tritExact, "冷读逐 trit 一致：5/5 文件内容与写入串完全相等");

ok(tritsToText(cold.read("三进制.md")) === docText, "中文内容解码还原", tritsToText(cold.read("三进制.md")));
ok(cold.read("KERNEL.TBC") === calcTrits, "程序文件内容=机器码字流");

// --- 4. FS→执行闭环：程序从文件装载到真机 ---
const loaded = cold.read("KERNEL.TBC");
const loadedWords = [];
for (let i = 0; i + 9 <= loaded.length; i += 9) loadedWords.push(loaded.slice(i, i + 9));
ok(loadedWords.join("|") === calcWords.join("|"), "文件→机器码字重组：与源程序逐字一致");
const sched = new TernaryScheduler(pool);
sched.spawn("RUN", loadedWords);
sched.runUntilDone(400);
ok(sched.readNum(700) === 8 && sched.taskState("RUN") === "T",
   "FS→执行闭环：文件装载的程序在真机跑出 5+3=8");

// --- 5. inode 机器视角 ---
const dirAt = 604;
const inodeOK = inodes.every((ino, i) => sched.readNum(dirAt + i * 5) === ino);
ok(inodeOK, "目录条目首字=inode（机器可比对的名字）", `BIOS 视角 1..5 连续`);
ok(pool.readSlot("TCFS_DIR", 5 * 5) === null, "目录尾条目未写（EMPTY=0=机器码终止符）");

// --- 6. 文件区块 0 隔离带 ---
const gapsOK = [0, 1, 2, 3].every((i) =>
  pool.gapBetween(`FILE_${files[i].name}`, `FILE_${files[i + 1].name}`) >= 1);
ok(gapsOK, "文件区块间 0 隔离带划界（4 对相邻文件）");

// --- 7. 未格式化的盘 attach 报错 + attach 幂等 ---
let magicThrew = false;
try { new TcFs(new TernaryFlatStore(6)).attach(); } catch { magicThrew = true; }
ok(magicThrew, "空盘 attach：魔数校验拒绝（不是 TC-FS 盘）");
const cold2 = new TcFs(pool);
cold2.attach();
cold2.attach();
ok(cold2.fileCount === 5 && cold2.read("README") === textToTrits("TC-FS v0"),
   "attach 幂等：二次重建结果一致");

const st = pool.stats();
console.log(`\n  池面统计：${st.total} 格 = 已写 ${st.written} + 空 ${st.empty}（程序+参数+超级块+目录+5 文件）`);
console.log(`=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TC-FS v0：目录进池+盘面自描述+按名读写+程序文件直接上机——硬盘=池的语义区块`);
if (fail > 0) process.exit(1);
