/**
 * verify33：文字→三态模式转换器（方向D step1）
 *
 * 验证：
 * 1. one-hot：每字符 26 维，1 个 1 + 25 个 0；空格 = 全 0 块
 * 2. 稀疏度 ≈ 3.8%
 * 3. 文本 round-trip 无损（含空格）
 * 4. 单射：不同文本 → 不同模式
 * 5. 模式长度 = 26×字符数
 */

import {
  textToPattern, patternToText, roundTrip,
} from "./dist/core/textToPattern.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 文字→三态模式转换器 ==");

// 1. one-hot 结构
console.log("\n[1] one-hot：每字符 26 维");
{
  const p = textToPattern("A");
  console.log(`  · "A" → ${p.join("")}`);
  check('"A" 长度 26', p.length === 26);
  check('"A" 索引0为 1（A=第1字母）', p[0] === 1);
  check('"A" 其他全 0', p.slice(1).every(v => v === 0));

  const h = textToPattern("H"); // H=第8个字母，索引7
  check('"H" 索引7为 1', h[7] === 1);
  check('"H" 索引7前全 0', h.slice(0, 7).every(v => v === 0));

  const sp = textToPattern(" ");
  check('" "（空格）全 0 块', sp.length === 26 && sp.every(v => v === 0));
}

// 2. 稀疏度
console.log("\n[2] 稀疏度 ≈ 3.8%");
{
  const p = textToPattern("HELLO");
  const ones = p.filter(v => v === 1).length;
  const zeros = p.filter(v => v === 0).length;
  check(`HELLO(5字符) = 130 维，5 个 1，125 个 0`, ones === 5 && zeros === 125);
  console.log(`  · 稀疏度 = ${(ones / p.length * 100).toFixed(1)}%`);
  check("稀疏度 ≈ 3.8%", Math.abs(ones / p.length - 1 / 26) < 0.001);
}

// 3. round-trip
console.log("\n[3] round-trip 无损（含空格）");
{
  const texts = ["A", "HELLO", "MINMING", "A B C", "TERNARY WORLD"];
  let allOk = true;
  for (const t of texts) {
    const r = roundTrip(t);
    if (!r.ok) allOk = false;
    console.log(`  · "${t}" → ${textToPattern(t).length}维 → "${r.restored}"`);
  }
  check("5 组文本（含空格）round-trip 全部无损", allOk);
}

// 4. 单射
console.log("\n[4] 单射：不同文本 → 不同模式");
{
  const a = textToPattern("AB");
  const b = textToPattern("AC");
  const diff = a.some((v, i) => v !== b[i]);
  check("AB ≠ AC（模式不同）", diff);
  const same = JSON.stringify(textToPattern("HI")) === JSON.stringify(textToPattern("HI"));
  check("HI = HI（确定性）", same);
}

// 5. 长度
console.log("\n[5] 长度 = 26×字符数");
{
  check('"X" → 26', textToPattern("X").length === 26);
  check('"HELLO"(5) → 130', textToPattern("HELLO").length === 130);
  check('"MINMING"(7) → 182', textToPattern("MINMING").length === 182);
}

// 6. 与三态场衔接预检
console.log("\n[6] 与三态场衔接（稀疏模式）");
{
  const p = textToPattern("HELLO");
  const zeroRatio = p.filter(v => v === 0).length / p.length;
  console.log(`  · 0 占比 = ${(zeroRatio * 100).toFixed(1)}%（P-C 稀疏优势区）`);
  check("0 占比 > 90%（P-C 验证的高稀疏区）", zeroRatio > 0.9);
  check("模式全是 -1/0/1", p.every(v => v === -1 || v === 0 || v === 1));
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
