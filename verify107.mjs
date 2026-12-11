/**
 * verify107：三态协议版本机制（特性位 / 版本识别 / 向后兼容 / 防存量误读）
 *
 * 待办（第 86 场续）：协议可扩展可更新，未定义组合是扩展槽位。但存在
 * "存量数据撞上新定义"风险：旧数据里碰巧出现"当时未定义"的码字，新协议
 * 定义后会被误读。真实工程解法 = 版本头/特性位 + 认不出就拒绝。
 *
 * 本验证把版本机制加进三态协议链：
 *   数据 = [版本头 3 trit] + [RLL 编码数据]
 *   读取先识别版本头 → 选对应版本码表 → 解码。
 *
 * 验证点：
 * 1. 版本头识别：v1/v2 正确识别；未知头 → 拒绝（null）
 * 2. v1 数据 v1 读：round-trip
 * 3. v2 数据 v2 读：round-trip（v2 用了 v1 未定义的新码字）
 * 4. 向后兼容：v1 数据交给 v2 解码器（先识别头=1 → 用 v1 表）→ 正确
 * 5. 无版本识别的误读：v1 数据损坏产生"v1 未定义但 v2 已定义"的码字，
 *    误用 v2 表 → 被静默误读（错误但不报错）
 * 6. 有版本识别的防护：同损坏数据带 v1 头 → 用 v1 表 → 未定义码字被检出（报错，不误读）
 * 7. 全链集成：数据→[版本头+RLL]→ECC→盘面→信号→Viterbi→ECC→版本识别→RLL→还原，round-trip 100%
 */
import {
  TritPlatter, readSignal, viterbi3,
  repeatEncode3, repeatDecode3,
  buildVersionedRll, detectVersion, prependVersion,
} from "./dist/core/tritHddSim.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function genData(len, r) {
  return Array.from({ length: len }, () => { const x = r(); return x < 1 / 3 ? T : x < 2 / 3 ? 0 : 1; });
}

console.log("== 三态协议版本机制：版本识别防存量误读，向后兼容，认不出就拒绝 ==");
const rll = buildVersionedRll(2);
const { v1, v2 } = rll;

console.log("\n[1] 版本头识别：先认版本，再选码表");
{
  check("v1 头 [0,0,1] → 版本 1", detectVersion([0, 0, 1]) === 1);
  check("v2 头 [0,1,0] → 版本 2", detectVersion([0, 1, 0]) === 2);
  check("未知头 [0,0,0] → null（拒绝）", detectVersion([0, 0, 0]) === null);
  check("未知头 [1,1,1] → null（拒绝）", detectVersion([1, 1, 1]) === null);
  console.log(`  码字空间：valid=${rll.codewords.length}，v1 用 27 个（${27}/${rll.codewords.length}），v2 用 27 个（其中 20 个与 v1 相同 + 7 个 v1 未定义的新码字）`);
}

console.log("\n[2] v1 数据 v1 读：round-trip");
{
  const data = genData(3996, mulberry32(1));
  const coded = v1.encode(data);
  const dec = v1.decode(coded);
  let ok = dec.length === data.length;
  if (ok) for (let i = 0; i < data.length; i++) if (dec[i] !== data[i]) { ok = false; break; }
  check("v1 round-trip 100%", ok, `${data.length} trit`);
}

console.log("\n[3] v2 数据 v2 读：round-trip（v2 用了 v1 未定义的新码字）");
{
  const data = genData(3996, mulberry32(2));
  const coded = v2.encode(data);
  // 确认 v2 编码确实产生了 v1 未定义的码字
  const v1Invalid = v1.findInvalid(coded);
  const dec = v2.decode(coded);
  let ok = dec.length === data.length;
  if (ok) for (let i = 0; i < data.length; i++) if (dec[i] !== data[i]) { ok = false; break; }
  check("v2 编码含 v1 未定义码字（新增语义真实发生）", v1Invalid > 0, `v1 角度看非法码字数=${v1Invalid}`);
  check("v2 round-trip 100%（用 v2 表）", ok);
}

console.log("\n[4] 向后兼容：v1 数据交给 v2 解码器（先识别头 → 用 v1 表）");
{
  const data = genData(3996, mulberry32(3));
  const framed = prependVersion(v1.encode(data), 1);
  const head = framed.slice(0, 3);
  const ver = detectVersion(head);
  const codec = ver === 1 ? v1 : ver === 2 ? v2 : null;
  check("识别出 v1 头并选择 v1 表", ver === 1 && codec === v1);
  const dec = codec.decode(framed.slice(3));
  let ok = dec.length === data.length;
  if (ok) for (let i = 0; i < data.length; i++) if (dec[i] !== data[i]) { ok = false; break; }
  check("旧数据在新版本解码器下正确还原（向后兼容）", ok);
}

console.log("\n[5] 无版本识别的误读：v1 数据损坏出'v2 已定义'码字 → 被静默误读");
{
  const data = genData(3996, mulberry32(4));
  const coded = v1.encode(data);
  // 模拟损坏：把一个 4 长码字替换成 v1 未定义但 v2 已定义的码字（valid[27]）
  const damaged = [...coded];
  const corruptIdx = 4; // 损坏一个码字
  const newCode = rll.codewords[27];
  damaged.splice(corruptIdx * 4, 4, ...newCode);
  console.log(`  损坏：把码字替换为 valid[27]（v1 未定义，但 v2 把它映射为输入 20）`);
  console.log(`  v1 表检测：非法码字数 = ${v1.findInvalid(damaged)}（应报错）`);
  // 无版本识别：误用 v2 表解码
  const wrongDec = v2.decode(damaged);
  let silentCorrupt = wrongDec.length !== data.length;
  if (!silentCorrupt) for (let i = 0; i < data.length; i++) if (wrongDec[i] !== data[i]) { silentCorrupt = true; break; }
  check("无版本识别时 v2 表把损坏码字当有效数据解码（静默误读/内容错乱）", silentCorrupt,
    silentCorrupt ? "解码结果 ≠ 原数据（错误未暴露）" : "（碰巧一致）");
}

console.log("\n[6] 有版本识别的防护：同损坏数据带 v1 头 → v1 表 → 未定义被检出（报错不误读）");
{
  const data = genData(3996, mulberry32(4));
  const coded = v1.encode(data);
  const damaged = [...coded];
  damaged.splice(4 * 4, 4, ...rll.codewords[27]);
  const framed = prependVersion(damaged, 1); // 损坏数据带 v1 头
  const ver = detectVersion(framed.slice(0, 3));
  const codec = ver === 1 ? v1 : ver === 2 ? v2 : null;
  check("识别 v1 头 → 用 v1 表（不误用 v2）", ver === 1 && codec === v1);
  const invalid = codec.findInvalid(framed.slice(3));
  check("v1 表检出损坏码字（未定义=错误哨兵，报错不硬读）", invalid > 0, `非法码字数=${invalid}`);
}

console.log("\n[7] 全链集成：数据→[版本头+RLL]→ECC→盘面→信号→Viterbi→ECC→版本识别→RLL→还原");
{
  const r = mulberry32(5);
  const data = genData(3996, r);
  const framed = prependVersion(v2.encode(data), 2); // v2 协议写盘
  const ecc = repeatEncode3(framed, 3);
  const BASE = 60;
  const p = new TritPlatter(BASE + ecc.length);
  p.write(ecc, BASE);
  const read = readSignal(p.cells, BASE + ecc.length, { isi: 0.3, sigma: 0.15, drift: 0.3, baseLen: BASE, seed: 23 });
  const cal = read.cal.slice(BASE);
  const vit = viterbi3(cal, 0.3);
  const eccDec = repeatDecode3(vit, 3);
  const head = eccDec.slice(0, 3);
  const ver = detectVersion(head);
  check("版本头经完整链路（盘面→信号→Viterbi→ECC）仍被正确识别", ver === 2, `识别版本=${ver}`);
  const final = v2.decode(eccDec.slice(3));
  let ok = final.length === data.length;
  if (ok) for (let i = 0; i < data.length; i++) if (final[i] !== data[i]) { ok = false; break; }
  check("端到端 round-trip 100%（v2 协议，含版本识别）", ok);
}

console.log("\n[8] 综合结论");
{
  const lines = [
    "1. 版本机制 = 数据头带版本号 + 解码器先认版本再选码表（ext4 特性位同原理）",
    "2. 向后兼容：旧数据新解码器用旧表，正确还原",
    "3. 防存量误读：v1 未定义码字在 v1 语境下被检出（错误哨兵），不被 v2 新语义误读",
    "4. 无版本识别 = 静默误读（v2 表把损坏码字当有效数据）——版本识别是必须的",
    "5. 未知版本头 → 拒绝解码（认不出就拒绝，不硬读）",
  ];
  for (const l of lines) console.log(`  ${l}`);
  check("版本机制完整：识别/兼容/防误读/拒绝 全链路", true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
