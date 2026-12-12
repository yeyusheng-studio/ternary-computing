/**
 * verify224：TDD 块层擦除纠错（v1.2 研究层）
 *
 * 1024 块 = 63 个 GF(9)[8,6] 码字（1008 trits）+ 16 trit CRC
 * 数据 756 trits；每码字任意 ≤2 符号擦除可恢复。
 */

import { encodeBlockEcc, decodeBlockEcc, TDD_ECC_BLOCK, TDD_ECC_DATA, TDD_ECC_PAYLOAD, TDD_ECC_CODEWORDS } from "./dist/core/tddEcc.js";

let pass = 0, fail = 0;
const check = (name, cond, d = "") => { if (cond) { pass++; console.log(`  ✅ ${name} ${d}`); } else { fail++; console.log(`  ❌ ${name} ${d}`); } };

const TRITS = ["T", "0", "1"];
let seed = 987654321;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
const randTrit = () => TRITS[rnd() % 3];
const data = Array.from({ length: TDD_ECC_DATA }, randTrit);
const block = encodeBlockEcc(data);

console.log("== TDD 块 ECC ==");
console.log(`  块 ${block.length} trits · 载荷 ${TDD_ECC_PAYLOAD} · 数据 ${TDD_ECC_DATA} · 码字 ${TDD_ECC_CODEWORDS} · 开销 ${((1 - TDD_ECC_DATA / TDD_ECC_PAYLOAD) * 100).toFixed(1)}%`);

check("块长度 1024", block.length === TDD_ECC_BLOCK);
const clean = decodeBlockEcc(block);
check("无擦除：数据逐 trit 相等", clean && clean.data.join() === data.join());
check("无擦除：CRC 通过", clean && clean.crcOk);
check("无擦除：纠正计数 0", clean && clean.correctedSymbols === 0);

// 每码字 1 个符号擦除
const e1 = block.slice();
for (let c = 0; c < 20; c++) {
  const s = c % 8;
  e1[c * 16 + 2 * s] = null; e1[c * 16 + 2 * s + 1] = null;
}
const d1 = decodeBlockEcc(e1);
check("20 个码字各 1 符号擦除可恢复", d1 && d1.data.join() === data.join() && d1.crcOk, `corrected=${d1 && d1.correctedSymbols}`);

// 每码字 2 个符号擦除
const e2 = block.slice();
for (let c = 0; c < 20; c++) {
  for (const s of [c % 8, (c + 1) % 8]) { e2[c * 16 + 2 * s] = null; e2[c * 16 + 2 * s + 1] = null; }
}
const d2 = decodeBlockEcc(e2);
check("20 个码字各 2 符号擦除可恢复", d2 && d2.data.join() === data.join() && d2.crcOk, `corrected=${d2 && d2.correctedSymbols}`);

// 单码字 3 符号擦除 → 不可恢复
const e3 = block.slice();
for (const s of [0, 1, 2]) { e3[2 * s] = null; e3[2 * s + 1] = null; }
check("单码字 3 符号擦除拒绝", decodeBlockEcc(e3) === null);

// 16 trit 连续突发（一个码字 8 符号）→ 拒绝
const e4 = block.slice();
for (let i = 0; i < 16; i++) e4[i] = null;
check("16 trit 突发擦除拒绝", decodeBlockEcc(e4) === null);

// CRC 篡改：数据仍可解，crcOk=false
const e5 = block.slice();
e5[TDD_ECC_PAYLOAD] = e5[TDD_ECC_PAYLOAD] === "T" ? "1" : "T";
const d5 = decodeBlockEcc(e5);
check("CRC 篡改：crcOk=false", d5 && d5.crcOk === false);

// CRC 区擦除：数据可解，crcOk=false
const e6 = block.slice();
e6[TDD_ECC_PAYLOAD] = null;
const d6 = decodeBlockEcc(e6);
check("CRC 区擦除：crcOk=false 但数据恢复", d6 && d6.crcOk === false && d6.data.join() === data.join());

// 非擦除数据错值：不纠，返回 null
const e7 = block.slice();
e7[0] = e7[0] === "T" ? "1" : "T";
check("非擦除错值：拒绝（交给 CRC/上层）", decodeBlockEcc(e7) === null);

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
console.log("  容量：756/1008 数据 trits（75%），每码字纠 2 符号擦除；对比原 TDD 1008 数据 trits（无 ECC）。");
process.exit(fail === 0 ? 0 : 1);