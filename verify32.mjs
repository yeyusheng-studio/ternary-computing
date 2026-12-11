/**
 * verify32：三进制字符集（方向D step0）
 *
 * 验证：
 * 1. 27 符号 = 3 trit 全覆盖（3³=27）
 * 2. 字符↔trit 双向映射正确
 * 3. 文本 round-trip 无损
 * 4. 单射：不同文本 → 不同 trit 串
 * 5. 信息密度：1 字符 = 3 trit ≈ 4.755 bit（vs ASCII 7-8 bit）
 */

import {
  charToTrits, tritsToChar, textToTrits, tritsToText, roundTrip,
} from "./dist/core/tritCharset.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制字符集 ==");

// 1. 27 符号全覆盖
console.log("\n[1] 27 符号 = 3 trit");
{
  const alphabet = " ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  check("字符集长度 27", alphabet.length === 27);
  const allTrits = new Set();
  for (const ch of alphabet) allTrits.add(charToTrits(ch));
  check("27 个字符映射到 27 个不同 3-trit 串", allTrits.size === 27);
  // 检查是否覆盖全部 000..222
  let full = true;
  for (let i = 0; i < 27; i++) {
    const t = String(Math.floor(i / 9)) + String(Math.floor((i % 9) / 3)) + String(i % 3);
    if (!allTrits.has(t)) full = false;
  }
  check("覆盖全部 000..222（0/1/2 三进制 3 位）", full);
}

// 2. 映射示例
console.log("\n[2] 映射示例");
{
  console.log(`  · 空格 → ${charToTrits(" ")}`);
  console.log(`  · A → ${charToTrits("A")}   B → ${charToTrits("B")}   Z → ${charToTrits("Z")}`);
  check("空格=000", charToTrits(" ") === "000");
  check("A=001", charToTrits("A") === "001");
  check("Z=222", charToTrits("Z") === "222");
  check("tritsToChar(000)=空格", tritsToChar("000") === " ");
  check("tritsToChar(001)=A", tritsToChar("001") === "A");
  check("tritsToChar(222)=Z", tritsToChar("222") === "Z");
}

// 3. 文本 round-trip
console.log("\n[3] 文本 round-trip 无损");
{
  const texts = ["HELLO", "TERNARY", "MINMING", "A B C", "SPACES ARE OK"];
  let allOk = true;
  for (const t of texts) {
    const r = roundTrip(t);
    if (!r.ok) allOk = false;
    console.log(`  · "${t}" → ${textToTrits(t)} → "${r.restored}"`);
  }
  check("5 组文本 round-trip 全部无损", allOk);
}

// 4. 单射
console.log("\n[4] 单射：不同文本 → 不同 trit 串");
{
  const texts = ["ABC", "ABD", "ABA", "ZZZ", "AAA"];
  const seen = new Set();
  let collision = false;
  for (const t of texts) {
    const ts = textToTrits(t);
    if (seen.has(ts)) collision = true;
    seen.add(ts);
  }
  check("5 个不同文本无碰撞", !collision);
  check("ABC=001002010", textToTrits("ABC") === "001002010");
}

// 5. 信息密度
console.log("\n[5] 信息密度");
{
  const perChar = 3 * Math.log2(3); // 3 trit × 1.585
  console.log(`  · 1 字符 = 3 trit = ${perChar.toFixed(3)} bit（ASCII 字母 7 bit，小写 ASCII 5.7 bit）`);
  check("3 trit/字符 ≈ 4.755 bit（比 ASCII 紧凑）", perChar < 7);
  // 与 verify15 呼应：熵编码可用更少
  check("3 trit 能装 27 符号（3³=27≥26）", 3 ** 3 >= 27);
}

// 6. 错误处理
console.log("\n[6] 错误处理");
{
  let threw1 = false, threw2 = false, threw3 = false;
  try { charToTrits("!"); } catch { threw1 = true; }
  try { charToTrits("ab"); } catch { threw2 = true; }
  try { tritsToText("00100"); } catch { threw3 = true; }
  check("字符集外字符抛错", threw1);
  check("多字符仅取首字符（设计行为，不抛错）", !threw2);
  check("长度非 3 倍数抛错", threw3);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
