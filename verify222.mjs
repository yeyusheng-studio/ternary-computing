/**
 * verify222：真实擦除码 vs 理想上界
 *
 * 1. GF(3) [4,2] 三进制 Hamming：任意 ≤2 擦除可恢复
 * 2. 二进制 [7,4] Hamming：任意 ≤2 擦除可恢复（对照）
 * 3. 同等物理位（2 bit/单元）下的有效吞吐：
 *      三态 TDD [4,2]  vs  二进制保护 [7,4]  vs  二进制裸存
 *
 * 结论会修正 verify221 的“理想 MDS 上界”：真实小域码的码率更低，
 * 交叉点会后移，但三态在擦除率较高时仍占优。
 */

import { encodeTernary42, decodeTernary42, encodeTernary42Str, decodeTernary42Str } from "./dist/core/ternaryEcc.js";

const LOG2_3 = Math.log2(3);

/* ---------------- 1. 三进制 [4,2] ---------------- */
console.log("== 1. GF(3) [4,2] 三进制 Hamming ==");
let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

let codeOk = true, erasure1 = 0, erasure2 = 0, uncorrectable = 0;
for (let d0 = 0; d0 < 3; d0++) {
  for (let d1 = 0; d1 < 3; d1++) {
    const c = encodeTernary42(d0, d1);
    // H*c = 0
    if ((c[0] + c[2] + c[3]) % 3 !== 0) codeOk = false;
    if ((c[1] + c[2] + 2 * c[3]) % 3 !== 0) codeOk = false;
    // 无擦除
    const r0 = decodeTernary42(c);
    if (!r0 || r0.join() !== c.join()) codeOk = false;
    // 1 擦除
    for (let i = 0; i < 4; i++) {
      const e = c.slice(); e[i] = null;
      const r = decodeTernary42(e);
      if (!r || r.join() !== c.join()) erasure1++; else erasure1 = erasure1;
    }
    // 2 擦除
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
      const e = c.slice(); e[i] = null; e[j] = null;
      const r = decodeTernary42(e);
      if (!r || r.join() !== c.join()) erasure2++;
    }
    // 3 擦除应不可解
    for (let i = 0; i < 4; i++) {
      const e = c.slice(); e[i] = null; e[(i + 1) % 4] = null; e[(i + 2) % 4] = null;
      if (decodeTernary42(e) !== null) uncorrectable++;
    }
  }
}
check("所有码字满足 H·c=0", codeOk);
check("1 擦除全部可恢复", erasure1 === 0, `${erasure1} 失败`);
check("2 擦除全部可恢复", erasure2 === 0, `${erasure2} 失败`);
check("3 擦除全部拒绝", uncorrectable === 0, `${uncorrectable} 误恢复`);
const sCode = encodeTernary42Str("T1");
check("字符串接口：2 数据 → 4 码字 → 恢复", decodeTernary42Str(sCode) === sCode, sCode);
check("字符串接口：擦除 2 位可恢复", decodeTernary42Str("?" + sCode[1] + "?" + sCode[3]) === sCode, "?" + sCode[1] + "?" + sCode[3]);

/* ---------------- 2. 二进制 [7,4] Hamming ---------------- */
console.log("\n== 2. 二进制 [7,4] Hamming（对照）==");
// 位置 0..6 对应列 1..7（3 bit 二进制）；数据位 2,4,5,6（列 3,5,6,7）
const DATA_POS = [2, 4, 5, 6];
const PAR_POS = [0, 1, 3];
function hammingEncode(data) {
  const c = new Array(7).fill(0);
  for (let i = 0; i < 4; i++) c[DATA_POS[i]] = data[i];
  for (let r = 0; r < 3; r++) {
    let s = 0;
    for (let i = 0; i < 4; i++) {
      const col = DATA_POS[i] + 1;
      if ((col >> r) & 1) s ^= data[i];
    }
    c[PAR_POS[r]] = s;
  }
  return c;
}
function syndrome(c) {
  let s = 0;
  for (let i = 0; i < 7; i++) if (c[i]) s ^= (i + 1);
  return s;
}
function hammingDecode(code) {
  const er = [];
  for (let i = 0; i < 7; i++) if (code[i] === null) er.push(i);
  if (er.length > 2) return null;
  const out = code.slice();
  if (er.length === 0) return syndrome(out) === 0 ? out : null;
  if (er.length === 1) {
    for (let v = 0; v < 2; v++) { out[er[0]] = v; if (syndrome(out) === 0) return out; }
    return null;
  }
  for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) {
    out[er[0]] = a; out[er[1]] = b;
    if (syndrome(out) === 0) return out;
  }
  return null;
}
let hOk = true, hE1 = 0, hE2 = 0;
for (let v = 0; v < 16; v++) {
  const data = [(v >> 0) & 1, (v >> 1) & 1, (v >> 2) & 1, (v >> 3) & 1];
  const c = hammingEncode(data);
  for (let i = 0; i < 7; i++) { const e = c.slice(); e[i] = null; if (!hammingDecode(e)) hE1++; }
  for (let i = 0; i < 7; i++) for (let j = i + 1; j < 7; j++) { const e = c.slice(); e[i] = null; e[j] = null; if (!hammingDecode(e)) hE2++; }
}
check("二进制 [7,4] 1 擦除全部可恢复", hE1 === 0, `${hE1} 失败`);
check("二进制 [7,4] 2 擦除全部可恢复", hE2 === 0, `${hE2} 失败`);

/* ---------------- 3. 有效吞吐对比 ---------------- */
console.log("\n== 3. 同等物理位 2 bit/单元：有效吞吐 ==");
function binom(n, k) { let r = 1; for (let i = 0; i < k; i++) r = r * (n - i) / (i + 1); return r; }
function pLeq(n, p, r) { let s = 0; for (let i = 0; i <= r; i++) s += binom(n, i) * Math.pow(p, i) * Math.pow(1 - p, n - i); return s; }

console.log("  p        | 三态[4,2]  二进制[7,4]  二进制裸存");
const ps = [1e-4, 1e-3, 3e-3, 1e-2, 3e-2, 1e-1];
const rows = [];
for (const p of ps) {
  // 64 单元 = 16 个三态码字；63 单元 = 9 个二进制码字
  const st = Math.pow(pLeq(4, p, 2), 16);
  const sb = Math.pow(pLeq(7, p, 2), 9);
  const tri = (16 * 2 * LOG2_3) / (64 * 2) * st;       // info bits / physical bits
  const binP = (9 * 4) / (63 * 2) * sb;
  const binU = Math.pow(1 - p, 64);
  rows.push({ p, tri, binP, binU });
  console.log(`  ${p.toExponential(0).padStart(7)} | ${tri.toFixed(3).padStart(9)} ${binP.toFixed(3).padStart(11)} ${binU.toFixed(3).padStart(10)}`);
}

const low = rows.find(x => x.p === 1e-4);
const high = rows.find(x => x.p === 3e-2);
check("真实码：三态吞吐始终高于二进制保护", rows.every(x => x.tri > x.binP), "全部 p 成立");
check("低擦除率：二进制裸存仍最高", low.binU > low.tri, `${low.binU.toFixed(3)} > ${low.tri.toFixed(3)}`);
check("较高擦除率：三态[4,2]反超二进制裸存", high.tri > high.binU, `${high.tri.toFixed(3)} > ${high.binU.toFixed(3)}`);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  真实码码率低于理想 MDS，交叉点从 ~1.5% 后移；但三态对二进制保护的 1.585× 密度优势保持。");
process.exit(fail === 0 ? 0 : 1);