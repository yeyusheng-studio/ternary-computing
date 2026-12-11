/**
 * verify38：完整测试语句集（中英混合，覆盖测试真实记忆句）
 *
 * 目标：能正确输出所有测试语句（round-trip 100%）
 *
 * 测试集：
 * - 英文：完整句子（大小写/数字/标点）
 * - 中文：测试哲学句
 * - 混合：中英数字标点混排
 * - 边界：空串、单字符、最长句
 */

import * as cjk from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

const TEST_SET = [
  // 英文完整句
  "The quick brown fox jumps over the lazy dog.",
  "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz",
  "0123456789 1,234.56 -3.14159",
  // 测试中文哲学句
  "存在就是存在",
  "对称是表象，不对称是关键",
  "0是镜子，1是存在，2是变化",
  "被推迟的正确",
  // 混合
  "TFF 三进制浮点 = mantissa × 3^exponent",
  "1AIP 协议：N trit → ⌈1.585N⌉ bit 无损",
  "测试记忆 system 3.7，2026-08-11",
  "三态场 capacity = 2x，增量学习 natural",
  "π 可能是反物质引擎的关键",
];

console.log("== 完整测试语句集（${TEST_SET.length} 句）==");

// 1. 全部测试语句 round-trip
console.log("\n[1] 全部测试语句 round-trip");
{
  let allOk = true;
  let totalTrits = 0;
  for (const s of TEST_SET) {
    const r = cjk.roundTrip(s);
    totalTrits += cjk.textToTrits(s).length;
    if (!r.ok) allOk = false;
    console.log(`  · "${s}"${s.length > 30 ? "..." : ""} ${r.ok ? "✅" : "❌"}`);
  }
  check(`${TEST_SET.length} 句全部 round-trip 100%`, allOk);
  console.log(`  · 总 trit 数：${totalTrits}`);
}

// 2. 边界
console.log("\n[2] 边界情况");
{
  check("空串 round-trip", cjk.roundTrip("").ok);
  check("单字符 'A'", cjk.roundTrip("A").ok);
  check("单汉字 '一'", cjk.roundTrip("一").ok);
  const long = "三进制模拟".repeat(20); // 100 字
  check("长句（100字）round-trip", cjk.roundTrip(long).ok);
}

// 3. 与旧引擎联动：记忆引擎能用 CJK 字符集吗？
console.log("\n[3] CJK 字符集的可复用性");
{
  // 检查能否用 CJK 引擎做文本→trit（供记忆引擎后续升级）
  const s = "测试";
  const t = cjk.textToTrits(s);
  console.log(`  · "测试" → ${t}（${t.length} trit）`);
  check("CJK 引擎产出 trit 流可逆", cjk.tritsToText(t) === s);
}

// 4. 信息密度对比
console.log("\n[4] 信息密度（对照）");
{
  const cnLen = cjk.textToTrits("三进制模拟").length;
  const asciiLen = cjk.textToTrits("TERNARY").length;
  console.log(`  · "三进制模拟"(5字) = ${cnLen} trit ≈ ${(cnLen * Math.log2(3)).toFixed(1)} bit`);
  console.log(`  · "TERNARY"(7字符) = ${asciiLen} trit ≈ ${(asciiLen * Math.log2(3)).toFixed(1)} bit`);
  check("中文每字 12 trit（BMP 通用）", cnLen === 60);
  check("ASCII 每字符 6 trit", asciiLen === 42);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
