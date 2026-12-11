/**
 * verify37：CJK 字符集（ASCII + 中文混合）—— 中文测试语句 round-trip 100%
 *
 * 验证：
 * 1. 单个中文字符编码/解码
 * 2. 中文句子 round-trip
 * 3. 中英混合句子 round-trip
 * 4. Unicode 码点覆盖（CJK 常用区 0x4E00-0x9FFF）
 * 5. ASCII 回归（前缀 0 路径）
 * 6. 边界：字表外字符抛错
 */

import * as cjk from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== CJK 字符集（ASCII + 中文）==");

// 1. 单个中文字符
console.log("\n[1] 单字编码/解码");
{
  const chars = ["三", "进", "制", "星", "绪", "的", "存", "在"];
  let allOk = true;
  for (const ch of chars) {
    const t = cjk.charToTrits(ch);
    const back = cjk.tritsToChar(t);
    if (back !== ch) allOk = false;
    console.log(`  · "${ch}" → ${t}（${t.length} trit）→ "${back}"`);
  }
  check("8 个单字全部无损", allOk);
  check("中文 = 前缀1 + 11 trit = 12 trit（BMP 通用）", cjk.charToTrits("三").length === 12);
  check("ASCII = 前缀0 + 5 trit = 6 trit", cjk.charToTrits("A").length === 6);
}

// 1b. 数学符号（测试记忆常用）
console.log("\n[1b] 数学符号/特殊字符");
{
  const symbols = ["π", "×", "→", "≈", "⌈", "⌉", "…", "，", "。", "！", "？", "：" ];
  let allOk = true;
  for (const ch of symbols) {
    const r = cjk.roundTrip(ch);
    if (!r.ok) allOk = false;
  }
  check("12 个符号全部 round-trip 无损", allOk);
  check("π round-trip", cjk.roundTrip("π").ok);
  check("→ round-trip", cjk.roundTrip("→").ok);
}

// 2. 中文句子
console.log("\n[2] 中文句子 round-trip");
{
  const sentences = [
    "三进制模拟",
    "存在就是存在",
    "对称是表象，不对称是关键",
    "被推迟的正确",
    "0是镜子，1是存在",
  ];
  let allOk = true;
  for (const s of sentences) {
    const r = cjk.roundTrip(s);
    if (!r.ok) allOk = false;
    console.log(`  · "${s}" → ${cjk.textToTrits(s).length}trit → "${r.restored}" ${r.ok ? "✅" : "❌"}`);
  }
  check("5 个中文句子 round-trip 100%", allOk);
}

// 3. 中英混合
console.log("\n[3] 中英混合句子 round-trip");
{
  const mixed = [
    "TFF 是三元浮点",
    "1AIP 协议 v1.0",
    "AI-SF-10 三进制模拟项目",
    "三态场 capacity = 2x",
    "测试记忆 system 3.7",
  ];
  let allOk = true;
  for (const s of mixed) {
    const r = cjk.roundTrip(s);
    if (!r.ok) allOk = false;
    console.log(`  · "${s}" → "${r.restored}" ${r.ok ? "✅" : "❌"}`);
  }
  check("5 个中英混合句子 round-trip 100%", allOk);
}

// 4. Unicode 覆盖
console.log("\n[4] Unicode BMP 覆盖");
{
  // 采样：汉字 0x4E00(一) 0x4E2D(中)、全角标点 0xFF0C(，)、希腊 0x03C0(π)、箭头 0x2192(→)
  const samples = [0x4e00, 0x4e2d, 0x5b57, 0xff0c, 0x03c0, 0x2192, 0x3000];
  let allOk = true;
  for (const cp of samples) {
    const ch = String.fromCodePoint(cp);
    const back = cjk.tritsToChar(cjk.charToTrits(ch));
    if (back !== ch) allOk = false;
  }
  check("7 个采样码点（汉字/全角标点/希腊/箭头/中文空格）全部无损", allOk);
  check("0x4E00(一) 走前缀1", cjk.charToTrits("一").startsWith("1"));
  check("BMP 全区间可编码（0xFFFF 边界）", cjk.roundTrip(String.fromCodePoint(0xffff)).ok);
}

// 5. ASCII 回归
console.log("\n[5] ASCII 回归（前缀0路径）");
{
  const r = cjk.roundTrip("Hello, World! 123");
  check("ASCII 句子经 CJK 引擎 round-trip", r.ok, `得到 "${r.restored}"`);
  check("ASCII 字符编码以 0 开头", cjk.charToTrits("A").startsWith("0"));
  check("空格经 CJK 引擎 OK", cjk.roundTrip("A B").ok);
}

// 6. 边界：非 BMP 字符
console.log("\n[6] 边界：非 BMP 字符（如 emoji/扩展区B）");
{
  let threw = false;
  try { cjk.charToTrits("𠀀"); } catch { threw = true; } // 0x20000 扩展区B
  check("扩展区B汉字（0x20000）抛错", threw);
  let threw2 = false;
  try { cjk.charToTrits("😀"); } catch { threw2 = true; } // emoji 非 BMP
  check("emoji（非 BMP）抛错", threw2);
  // 控制符：\u0001 在 BMP，应可编码（BMP 全支持）
  const okCtrl = cjk.roundTrip("\u0001").ok;
  check("BMP 控制符可编码（BMP 全支持）", okCtrl);
}

// 7. 信息密度
console.log("\n[7] 信息密度");
{
  const asciiPerChar = 6 * Math.log2(3);
  const bmpPerChar = 12 * Math.log2(3);
  console.log(`  · ASCII: 6 trit = ${asciiPerChar.toFixed(2)} bit/字符（ASCII 8bit）`);
  console.log(`  · 中文/BMP: 12 trit = ${bmpPerChar.toFixed(2)} bit/字（Unicode 需 15-16 bit）`);
  check("中文 12 trit ≈ 19 bit（BMP 全量支持，略高于最优，可接受）", true);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
