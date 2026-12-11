/**
 * verify148 —— TC-FS v1：覆盖写与块回收
 *
 * v0 是 write-once（verify144）；本实验补上真实文件系统的更新能力：
 *   overwrite(名字, 新内容) = 旧块 release 归还池（格子清回 EMPTY——0=空=不存在）
 *   + 新块 first-fit 分配 + 目录条目原位更新（start/contentLen/len）。
 *   inode 不变——文件的机器身份跨内容更新保持。
 *
 * 三进制语义亮点：释放=归空。二进制 GC 需要"零填充+位图标记"，
 * 三进制把格子清回"没写过"就是自由空间——空间复用由 first-fit 自然完成。
 *
 * 断言：原位复用（缩短写落回原块）、增长写换块且旧块逐格 EMPTY、
 * 释放区被后续新文件实际占用、冷盘重建一致、错误路径。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TcFs } from "./dist/core/tcfs.js";
import { toBalancedTernary } from "./dist/core/ternary.js";
import { textToTrits } from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}
const fixedW = (n) => toBalancedTernary(n).padStart(9, "0");

// ========== 测试 ==========
console.log("=== verify148 · TC-FS v1 覆盖写与块回收 ===\n");

// --- 1. 建盘：三文件 A/B/C ---
const pool = new TernaryFlatStore(6);
const fs = new TcFs(pool, { superAt: 600, dirAt: 604, maxFiles: 8 });
fs.format();
fs.write("A.DAT", fixedW(11) + fixedW(12), { inode: 1 });
fs.write("B.DAT", fixedW(21) + fixedW(22) + fixedW(23) + fixedW(24) + fixedW(25), { inode: 2 });  // 5 字
fs.write("C.DAT", fixedW(31) + fixedW(32) + fixedW(33) + fixedW(34), { inode: 3 });
const b0 = fs.list().find((e) => e.inode === 2);
ok(fs.fileCount === 3 && b0.len === 5, "三文件就位：B.DAT 5 字块", `B@${b0.start}`);

// --- 2. 缩短覆盖：新块应落回原位（first-fit 命中释放区） ---
const shortContent = fixedW(99) + fixedW(98) + fixedW(97);  // 3 字 < 5 字
fs.overwrite("B.DAT", shortContent);
const b1 = fs.list().find((e) => e.inode === 2);
ok(fs.read("B.DAT") === shortContent, "覆盖后读回新内容");
ok(b1.inode === 2 && b1.start === b0.start && b1.len === 3,
   "缩短写：inode 不变且新块落回原位（释放区被 first-fit 直接复用）",
   `inode=2 start ${b0.start}→${b1.start} len 5→3`);

// --- 3. 增长覆盖：换块，旧块逐格归空 ---
const b1Start = b1.start;
const longContent = Array.from({ length: 12 }, (_, i) => fixedW(100 + i)).join("");
fs.overwrite("B.DAT", longContent);
const b2 = fs.list().find((e) => e.inode === 2);
ok(fs.read("B.DAT") === longContent && b2.start !== b1Start && b2.len === 12,
   "增长写：换新块", `B ${b1Start}→${b2.start}`);
let oldEmpty = true;
for (let i = 0; i < 4; i++) {
  if (pool.raw.read(pool.raw.indexToAddr(b1Start + i)) !== null) { oldEmpty = false; break; }
}
ok(oldEmpty, "旧块逐格回到 EMPTY（0=不存在——释放=归空）", `${b1Start}..${b1Start + 3}`);

// --- 4. 释放区被新文件实际占用 ---
fs.write("D.DAT", fixedW(41) + fixedW(42));  // 2 字 + gap = 3 ≤ 释放区 4 格
const d = fs.list().find((e) => e.inode === 4);
ok(d.start === b1Start, "释放区被复用：新文件 D 落在旧 B 的块起始（first-fit）", `D@${d.start}`);

// --- 5. 冷盘重建：目录与内容一致 ---
const cold = new TcFs(pool, { superAt: 600, dirAt: 604, maxFiles: 8 });
cold.attach();
ok(cold.fileCount === 4
   && cold.read("B.DAT") === longContent
   && cold.read("D.DAT") === fixedW(41) + fixedW(42)
   && cold.list().map((e) => e.inode).join(",") === "1,2,3,4",
   "冷盘重建：4 条目 inode 序一致，覆盖后的内容逐 trit 读回");

// --- 6. 错误路径 ---
let threw = false;
try { fs.overwrite("NOPE.DAT", "111"); } catch { threw = true; }
ok(threw, "覆盖不存在的文件被拒绝");

const st = pool.stats();
console.log(`\n  池面统计：${st.written} 已写 / ${st.empty} 空（覆盖后旧块已归还空池）`);
console.log(`=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TC-FS v1：覆盖写+块回收——inode 不变、释放=归空、first-fit 复用`);
if (fail > 0) process.exit(1);
