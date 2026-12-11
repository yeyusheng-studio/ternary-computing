/**
 * verify39：三进制输入法核心（step0/1：查表 + 候选 + 三态判定）
 *
 * 验证：
 * 1. 字符→trit 查表（ASCII 6 trit / BMP 12 trit）
 * 2. trit→字符 查表
 * 3. 前缀候选生成（输入部分 trit → 候选字符）
 * 4. 三态判定：匹配/近似/不符
 * 5. typeTrits：完整输入串上屏
 * 6. 与 tritCharsetCjk 一致性
 */

import {
  lookupChar, lookupTrits, prefixCandidates, judgeCandidate, typeTrits,
} from "./dist/core/tritIME.js";
import * as cjk from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三进制输入法核心 ==");

// 1. 字符→trit 查表
console.log("\n[1] 字符→trit 查表");
{
  const a = lookupChar("A");
  const cn = lookupChar("三");
  const pi = lookupChar("π");
  console.log(`  · A → ${a}（${a.length} trit）  三 → ${cn}（${cn.length} trit）  π → ${pi}（${pi.length} trit）`);
  check("A 编码 6 trit", a !== null && a.length === 6);
  check("三 编码 12 trit", cn !== null && cn.length === 12);
  check("π 编码 12 trit（BMP）", pi !== null && pi.length === 12);
  check("空格可查", lookupChar(" ") !== null);
  check("字符集外返回 null", lookupChar("😀") === null);
}

// 2. trit→字符 查表
console.log("\n[2] trit→字符 查表");
{
  const aTrits = lookupChar("A");
  const cnTrits = lookupChar("三");
  check("A 编码解码回 A", lookupTrits(aTrits) === "A");
  check("三 编码解码回 三", lookupTrits(cnTrits) === "三");
  check("非法编码返回 null", lookupTrits("00000") === null); // 只有5位不是完整编码
}

// 3. 前缀候选
console.log("\n[3] 前缀候选生成");
{
  const c0 = prefixCandidates("000", 10);
  console.log(`  · 前缀 "000" → ${c0.length} 个候选（前3: ${c0.slice(0, 3).map(c => c.char).join(",")}）`);
  check("前缀 000 有候选", c0.length > 0);
  check("候选带三态标记", c0.every(c => c.state === 0 || c.state === 1));
  check("候选编码以 000 开头", c0.every(c => c.trits.startsWith("000")));

  const c1 = prefixCandidates("1000000", 5);
  console.log(`  · 前缀 "1000000" → ${c1.length} 个候选`);
  check("BMP 前缀有候选", c1.length > 0);
  check("空前缀无候选", prefixCandidates("", 10).length === 0);
}

// 4. 三态判定
console.log("\n[4] 三态判定");
{
  const target = lookupChar("A");
  check("完整匹配 → 1", judgeCandidate(target, target) === 1);
  const approx = target.slice(0, 4) + (target[4] === "0" ? "1" : "0") + target[5];
  check("错1位 → 近似(0)", judgeCandidate(approx, target) === 0, `approx=${approx} target=${target}`);
  check("前缀不同 → 不符(-1)", judgeCandidate("1", target) === -1);
  check("空输入 → 近似(0)", judgeCandidate("", target) === 0);
}

// 5. typeTrits 上屏
console.log("\n[5] 完整输入串上屏");
{
  const aTrits = lookupChar("A");
  const cnTrits = lookupChar("三");
  const hello = lookupChar("H") + lookupChar("E") + lookupChar("L") + lookupChar("L") + lookupChar("O");
  const mixed = aTrits + cnTrits;

  const r1 = typeTrits(hello);
  console.log(`  · HELLO → "${r1}"`);
  check("HELLO 完整上屏", r1 === "HELLO");

  const r2 = typeTrits(mixed);
  console.log(`  · A+三 → "${r2}"`);
  check("混合 A+三 上屏", r2 === "A三");

  const r3 = typeTrits(aTrits + "000");
  check("不完整字符截断", r3 === "A");
}

// 6. 一致性
console.log("\n[6] 与 tritCharsetCjk 一致性");
{
  const sample = "三进制输入法测试123π→";
  let ok = true;
  for (const ch of sample) {
    const viaIme = lookupTrits(cjk.charToTrits(ch));
    if (viaIme !== ch) ok = false;
  }
  check("输入法查表与字符集完全一致", ok);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
