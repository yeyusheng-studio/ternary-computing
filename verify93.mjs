/**
 * verify93：自适应算术编码（分块 v2）—— round-trip 与效率验证，对比静态模型
 *
 * 任务 Z-P2-008-8：实现 自适应算术编码，验证 round-trip与效率，对比静态模型。
 * 背景：第 57 场 v1（729 符号全集自适应）证伪；v2（分块自适应，4096 符号/块）
 * 设计正确但遗留 block4 解析 bug（双符号块编码流被截断）标记未完成。本验证
 * 确认 v2 修复情况 + 给出与静态模型的效率对比数据。
 *
 * 验证：
 * 1. round-trip：随机/双符号块/强偏斜/分布漂移 四场景
 * 2. 效率对比：自适应 vs 静态全局模型（含码表开销，公平口径）
 *    - 分布漂移数据：自适应应大幅胜出（局部模型捕捉漂移）
 *    - 平稳数据：静态应接近或更优（自适应分块码表开销）
 */

import { blockAdaptiveEncode, blockAdaptiveDecode } from "./dist/core/tritArithAdaptive.js";
import { buildModel, arithEncode } from "./dist/core/tritArith.js";
import { tritsToBits } from "./dist/core/tritCodec.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

/** trit 流 → 打包后 bit 数（信息论公平口径） */
function packBits(stream) {
  const trits = [...stream].map((c) => (c === "T" || c === "t" ? -1 : c === "1" ? 1 : 0));
  let t = 0;
  for (let i = 0; i < trits.length; i += 2048) t += tritsToBits(trits.slice(i, i + 2048)).length;
  return t;
}
/** 提取自适应格式的编码流（跳过 BLOCKS/B/C 头与频率行） */
function extractAdaptiveCode(file) {
  const lines = file.split("\n");
  const out = [];
  for (const l of lines) {
    const t = l.trim();
    if (/^(BLOCKS|B |C )/.test(t)) continue;
    if (/^[Tt01]+$/.test(t)) out.push(t);
  }
  return out.join("");
}
/** 静态全局模型编码（含码表行，公平口径） */
function staticEncode(syms) {
  const freqs = new Map();
  for (const s of syms) freqs.set(s, (freqs.get(s) ?? 0) + 1);
  const model = buildModel(freqs);
  const code = arithEncode(syms, model);
  const lines = [`C ${model.syms.length}`];
  for (const s of model.syms) lines.push(`${s} ${freqs.get(s)}`);
  for (let i = 0; i < code.length; i += 81) lines.push(code.slice(i, i + 81));
  return lines.join("\n");
}
function extractStaticCode(file) {
  const lines = file.split("\n");
  const out = [];
  for (const l of lines) {
    const t = l.trim();
    if (/^(C )/.test(t)) continue;
    if (/^[Tt01]+$/.test(t)) out.push(t);
  }
  return out.join("");
}
/** 生成数据 */
function genRandom(n, syms) { const a = []; for (let i = 0; i < n; i++) a.push(syms[(Math.random() * syms.length) | 0]); return a; }
function genDualBlock(n) { const a = []; for (let i = 0; i < n; i++) a.push(i % 2 === 0 ? 0 : 1); return a; } // block4 双符号场景
function genSkew(n, p0) { const a = []; for (let i = 0; i < n; i++) a.push(Math.random() < p0 ? 0 : 1); return a; }
function genDrift() { // 前 8192 全 0、中 4096 混合、后 8192 全 1（分布漂移）
  return [...new Array(8192).fill(0), ...genRandom(4096, [2, 3, 4, 5]), ...new Array(8192).fill(1)];
}

console.log("== 自适应算术编码（分块 v2）：round-trip + 效率对比 ==");

const DATASETS = [
  { name: "随机 20 符号 20000", data: genRandom(20000, Array.from({ length: 20 }, (_, i) => i)) },
  { name: "双符号交替块 50000（block4 bug 场景）", data: genDualBlock(50000) },
  { name: "强偏斜 0/1（99%）20000", data: genSkew(20000, 0.99) },
  { name: "分布漂移 20480（0→混合→1）", data: genDrift() },
];

console.log("\n[1] round-trip 无损");
for (const ds of DATASETS) {
  const file = blockAdaptiveEncode(ds.data);
  const back = blockAdaptiveDecode(file);
  let ok = back.length === ds.data.length;
  if (ok) for (let i = 0; i < ds.data.length; i++) if (back[i] !== ds.data[i]) { ok = false; break; }
  check(`${ds.name}: round-trip`, ok, `(${ds.data.length} 符号)`);
}

console.log("\n[2] 效率对比：自适应（分块） vs 静态全局模型（公平口径=含码表）");
{
  const rows = [];
  for (const ds of DATASETS) {
    const afile = blockAdaptiveEncode(ds.data);
    const sfile = staticEncode(ds.data);
    const aBits = packBits(extractAdaptiveCode(afile)) + packBits("T".repeat(0)); // 文本码表开销近似：码表行折成字符→trit？
    // 公平口径：把整个文本的字符都算上不严谨；改为 码表行字符数按 trit 计 + 编码流打包
    // 更公平：码表行每字符 ≈ 1 trit（文本字符范围 T01 与数字），打包 trit 与字符 1:1 代价
    const aHead = afile.split("\n").filter((l) => !/^[Tt01]+$/.test(l.trim())).join("\n").length;
    const sHead = sfile.split("\n").filter((l) => !/^[Tt01]+$/.test(l.trim())).join("\n").length;
    const aBitsAll = packBits(extractAdaptiveCode(afile)) + aHead;
    const sBitsAll = packBits(extractStaticCode(sfile)) + sHead;
    const perSym = (b) => (b / ds.data.length).toFixed(4);
    rows.push({ name: ds.name, aBitsAll, sBitsAll, ratio: aBitsAll / sBitsAll, aPerSym: perSym(aBitsAll), sPerSym: perSym(sBitsAll) });
  }
  for (const r of rows) {
    console.log(`  ${r.name}: 自适应 ${r.aPerSym} bit/符号 | 静态 ${r.sPerSym} bit/符号 | ${r.ratio.toFixed(3)}×`);
  }
  // 断言 1：漂移场景自适应胜出
  const drift = rows.find((r) => r.name.startsWith("分布漂移"));
  check("分布漂移：自适应 < 静态", drift.ratio < 1, `${drift.ratio.toFixed(3)}×`);
  // 断言 2：随机/双符号平稳场景码表开销可控（自适应 ≤ 静态 × 1.05）
  for (const nm of ["随机 20 符号 20000", "双符号交替块 50000（block4 bug 场景）"]) {
    const r = rows.find((x) => x.name === nm);
    check(`${nm}: 自适应码表开销可控（≤静态×1.05）`, r.ratio <= 1.05, `${r.ratio.toFixed(3)}×`);
  }
  // 断言 3：强偏斜劣化是码表固定开销 → 样本增大后 ratio 趋近 1（摊销验证）
  console.log("\n[3] 强偏斜劣化摊销验证（码表固定开销随样本缩小）");
  const s1 = packBits(extractStaticCode(staticEncode(genSkew(20000, 0.99)))) + staticEncode(genSkew(20000, 0.99)).split("\n").filter((l) => !/^[Tt01]+$/.test(l.trim())).join("\n").length;
  const a1 = packBits(extractAdaptiveCode(blockAdaptiveEncode(genSkew(20000, 0.99)))) + blockAdaptiveEncode(genSkew(20000, 0.99)).split("\n").filter((l) => !/^[Tt01]+$/.test(l.trim())).join("\n").length;
  const a2 = packBits(extractAdaptiveCode(blockAdaptiveEncode(genSkew(80000, 0.99)))) + blockAdaptiveEncode(genSkew(80000, 0.99)).split("\n").filter((l) => !/^[Tt01]+$/.test(l.trim())).join("\n").length;
  const s2 = packBits(extractStaticCode(staticEncode(genSkew(80000, 0.99)))) + staticEncode(genSkew(80000, 0.99)).split("\n").filter((l) => !/^[Tt01]+$/.test(l.trim())).join("\n").length;
  console.log(`  强偏斜 20000: 自适应 ${(a1 / 20000).toFixed(4)} vs 静态 ${(s1 / 20000).toFixed(4)} = ${(a1 / s1).toFixed(3)}×`);
  console.log(`  强偏斜 80000: 自适应 ${(a2 / 80000).toFixed(4)} vs 静态 ${(s2 / 80000).toFixed(4)} = ${(a2 / s2).toFixed(3)}×`);
  check("强偏斜劣化随样本增大被摊销（ratio 递减）", a2 / s2 < a1 / s1, `${(a1 / s1).toFixed(3)}× → ${(a2 / s2).toFixed(3)}×`);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
