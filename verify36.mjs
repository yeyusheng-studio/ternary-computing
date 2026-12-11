/**
 * verify36：扩展字符集（全 ASCII）—— 能正确输出所有测试语句
 *
 * 验证：
 * 1. 96 符号 = 5 trit 全覆盖（3⁵=243 ≥ 96）
 * 2. 所有可打印 ASCII round-trip 无损
 * 3. 完整英文句子（大小写/数字/标点/空格）
 * 4. 数字、标点专项
 * 5. 与旧字符集（tritCharset）兼容：tritCharset 回归
 */

import * as full from "./dist/core/tritCharsetFull.js";
import * as old from "./dist/core/tritCharset.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 扩展字符集（全 ASCII）==");

// 1. 覆盖 95 可打印 ASCII
console.log("\n[1] 95 可打印 ASCII = 5 trit");
{
  // ASCII 32-126 共 95 个：空格1+大写26+小写26+数字10+标点32
  check("字符表长度 95（空格+52字母+10数字+32标点）", full.CHARSET_FULL_SIZE === 95, `len=${full.CHARSET_FULL_SIZE}`);
  check("5 trit 容量 243 ≥ 95", 3 ** 5 >= 95);
}

// 2. 所有可打印 ASCII round-trip
console.log("\n[2] 可打印 ASCII (32..126) 全 round-trip");
{
  let allOk = true;
  let failChars = [];
  for (let code = 32; code <= 126; code++) {
    const ch = String.fromCharCode(code);
    const r = full.roundTrip(ch);
    if (!r.ok) { allOk = false; failChars.push(ch); }
  }
  check("95 个可打印 ASCII 全部 round-trip 无损", allOk, failChars.length ? `失败: ${failChars.join("")}` : "");
}

// 3. 完整句子（大小写/数字/标点/空格）
console.log("\n[3] 完整英文句子 round-trip");
{
  const sentences = [
    "HELLO WORLD!",
    "The quick brown fox jumps over the lazy dog.",
    "3.14159 is PI.",
    "A-B+C*D/E",
    "hello, WORLD! 2026-08-11",
    "Is 42 the answer? (maybe)",
    "[]{}()<>!@#$%^&*",
  ];
  let allOk = true;
  for (const s of sentences) {
    const r = full.roundTrip(s);
    if (!r.ok) allOk = false;
    console.log(`  · "${s}" → ${full.textToTrits(s).length}trit → "${r.restored}" ${r.ok ? "✅" : "❌"}`);
  }
  check("7 个完整句子 round-trip 100%", allOk);
}

// 4. 数字专项
console.log("\n[4] 数字专项");
{
  check("'0123456789' round-trip", full.roundTrip("0123456789").ok);
  check("'3.14159' round-trip", full.roundTrip("3.14159").ok);
  check("'1e-10' round-trip", full.roundTrip("1e-10").ok);
}

// 5. 旧字符集回归（不破坏）
console.log("\n[5] 旧字符集（A-Z 3trit）回归");
{
  check("旧 tritCharset 'HELLO' round-trip", old.roundTrip("HELLO").ok);
  check("旧字符集 A=001", old.charToTrits("A") === "001");
  check("旧字符集 Z=222", old.charToTrits("Z") === "222");
}

// 6. 新字符集信息密度
console.log("\n[6] 信息密度");
{
  const perChar = 5 * Math.log2(3);
  console.log(`  · 1 字符 = 5 trit = ${perChar.toFixed(3)} bit（ASCII 8 bit）`);
  check("5 trit/字符 ≈ 7.925 bit < ASCII 8 bit", perChar < 8);
}

// 7. 确定性与单射
console.log("\n[7] 确定性 + 单射");
{
  const a = full.textToTrits("ABC");
  const b = full.textToTrits("ABC");
  check("同一文本两次编码相同", a === b);
  const diff = full.textToTrits("ABC") !== full.textToTrits("ABD");
  check("不同文本不同编码", diff);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
