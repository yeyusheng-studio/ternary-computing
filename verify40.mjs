/**
 * verify40：三进制可视化核心（step0）
 *
 * 验证：
 * 1. trit 字符 → 色块（0暗/1绿/2红）
 * 2. trit 流 → 矩阵（行列正确）
 * 3. 文本 → 矩阵（用字符集编码，每字符一行）
 * 4. 非法字符过滤
 * 5. 三态分布统计
 */

import {
  tritToBlock, tritsToBlocks, textToBlocks, tritStats,
} from "./dist/core/tritVisual.js";
import { charToTrits } from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制可视化核心 ==");

// 1. trit → 色块
console.log("\n[1] trit → 色块");
{
  const b0 = tritToBlock("0");
  const b1 = tritToBlock("1");
  const b2 = tritToBlock("2");
  console.log(`  · 0 → ${b0.color}（${b0.label}）  1 → ${b1.color}（${b1.label}）  2 → ${b2.color}（${b2.label}）`);
  check("0=暗色", b0.color === "#1f2937");
  check("1=绿色（正）", b1.color === "#22c55e");
  check("2=红色（负）", b2.color === "#ef4444");
  let threw = false;
  try { tritToBlock("x"); } catch { threw = true; }
  check("非法 trit 抛错", threw);
}

// 2. trit 流 → 矩阵
console.log("\n[2] trit 流 → 矩阵");
{
  const r = tritsToBlocks("012");
  console.log(`  · "012" → ${r.rows.length} 行 × ${r.cols} 列`);
  check("3 trit → 1 行 3 列", r.rows.length === 1 && r.cols === 3);
  check("块颜色正确", r.rows[0].map(b => b.color).join(",") === "#1f2937,#22c55e,#ef4444");

  // 只有 0/1/2 是合法 trit，"012012012012" = 12 个 → cols=8 → 2 行（8+4）
  const r2 = tritsToBlocks("012012012012", 8);
  check("指定 cols=8 → 2 行（12 trit）", r2.rows.length === 2 && r2.cols === 8);
  check("不足位补暗块", tritsToBlocks("012", 4).rows[0].length === 4);
}

// 3. 文本 → 矩阵
console.log("\n[3] 文本 → 矩阵（字符集编码）");
{
  const r = textToBlocks("三", charToTrits);
  console.log(`  · "三" → ${r.rows.length} 行 × ${r.cols} 列`);
  check("单字符 → 1 行", r.rows.length === 1);
  check("中文 12 trit → 12 列", r.cols === 12);
  check("行内无非法", r.rows[0].every(b => b.trit === 0 || b.trit === 1 || b.trit === 2));

  const r2 = textToBlocks("AB", charToTrits);
  check("AB → 2 行", r2.rows.length === 2);
  check("ASCII 6 trit → 6 列", r2.cols === 6);
}

// 4. 非法过滤
console.log("\n[4] 非法字符处理");
{
  const r = tritsToBlocks("01x2");
  check("非法字符被过滤", r.cols === 3, `cols=${r.cols}`);
  const r2 = textToBlocks("😀", charToTrits); // emoji 不在字符集
  check("字符集外字符跳过", r2.rows.length === 0);
}

// 5. 三态统计
console.log("\n[5] 三态分布统计");
{
  const s = tritStats("012012");
  check("012012 → 2/2/2", s.zeros === 2 && s.ones === 2 && s.twos === 2 && s.total === 6);
  const s2 = tritStats("000x");
  check("非法位忽略", s2.total === 3 && s2.zeros === 3);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
