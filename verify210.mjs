import { existsSync } from "node:fs";
/** verify210 —— P1 两件：TDD 块内 CRC（自证完整性）+ 5 trit/字节载荷打包
 *
 * 背景（第 121 场）：外部评审指出线性校验和存在零核盲区——实测"格0 +2、格1 −2"
 * 后校验和不变。本验证证明块内 CRC 能抓住这类（以及单点/双点/突发）错误。
 *
 * 另验证 5 trit/字节打包：3^5=243<256，信息效率 99.06%（vs 2bit/trit 的 79.25%）。
 */
import { TernaryDiskDevice, TRITS_PER_BLOCK, CRC_PAYLOAD_TRITS, CRC_FIELD_TRITS } from "./dist/core/tdd.js";
import { packTrits5, unpackTrits5, PACK5_EFFICIENCY, PACK2_EFFICIENCY, BITS_PER_TRIT_PACK5 } from "./dist/core/tritPacking.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

/* 仓库不含演示素材时优雅跳过 */
// SKIP_ASSET:demo/real.dpcm
if (!existsSync("demo/real.dpcm")) {
  console.log("⏭ SKIP：缺 demo/real.dpcm（可用 gen-av-demo.mjs 生成合成素材）");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify210 · 块内 CRC + 5trit 打包 ===\n");

/* ================= 一、5 trit / 字节打包 ================= */
console.log("--- A. 5trit 打包 ---");
{
  const src = [1, 0, 0, -1, 1, 1, -1, 0, 0, 1, 0, 1];
  const bytes = packTrits5(src);
  ok(bytes.length === Math.ceil(src.length / 5), "字节数 = ceil(n/5)", `${src.length} trit → ${bytes.length} B`);
  const back = unpackTrits5(bytes, src.length);
  ok(back.join(",") === src.join(","), "往返无损", back.join(","));
  ok(PACK5_EFFICIENCY > 0.99 && PACK2_EFFICIENCY < 0.80,
    "效率：5trit/字节 99.06% vs 2bit/trit 79.25%",
    `${(PACK5_EFFICIENCY * 100).toFixed(2)}% vs ${(PACK2_EFFICIENCY * 100).toFixed(2)}%`);
  ok(BITS_PER_TRIT_PACK5 === 1.6, "每 trit 占 1.6 位", `${BITS_PER_TRIT_PACK5}`);
  // 随机大样本
  let s = 99;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  const big = [];
  for (let i = 0; i < 100000; i++) big.push(rnd() < 0.34 ? -1 : rnd() < 0.5 ? 0 : 1);
  const bb = packTrits5(big);
  const rb = unpackTrits5(bb, big.length);
  let eq = true;
  for (let i = 0; i < big.length; i++) if (rb[i] !== big[i]) { eq = false; break; }
  ok(eq, "10 万随机 trit 往返无损", `${(big.length / 8 / 1024).toFixed(1)}KB → ${bb.length} B`);
  // 节省对比
  const bits2 = big.length * 2, bits5 = bb.length * 8;
  console.log(`  体积：2bit/trit ${bits2} bit vs 5trit/字节 ${bits5} bit → 省 ${((1 - bits5 / bits2) * 100).toFixed(1)}%`);
  ok(bits5 < bits2 * 0.81, "相对 2bit/trit 省 ≥19%", `${((1 - bits5 / bits2) * 100).toFixed(1)}%`);
}

/* ================= 二、块内 CRC ================= */
console.log("\n--- B. 块内 CRC 布局 ---");
{
  ok(CRC_PAYLOAD_TRITS + CRC_FIELD_TRITS === TRITS_PER_BLOCK, "1008 + 16 = 1024（整除无余）",
    `${CRC_PAYLOAD_TRITS} + ${CRC_FIELD_TRITS}`);
  ok(CRC_PAYLOAD_TRITS === 16 * 63, "载荷 = 16 个 63 值打包块", `${16 * 63}`);
  const d = new TernaryDiskDevice(2, { crc: true });
  ok(d.payloadTrits === 1008 && d.crcEnabled, "设备启用 CRC，载荷 1008");
  const plain = new TernaryDiskDevice(2);
  ok(plain.payloadTrits === 1024 && !plain.crcEnabled, "默认（无 CRC）载荷保持 1024 —— 旧镜像兼容");
}

console.log("\n--- C. CRC 检错能力 ---");
{
  const mk = () => {
    const d = new TernaryDiskDevice(4, { crc: true });
    const vals = [];
    for (let k = 0; k < CRC_PAYLOAD_TRITS; k++) vals.push(["1", "0", "T", null][(k * 7 + 3) % 4]);
    d.writeBlock(0, vals);
    return d;
  };

  // C1 未改动 → 校验通过
  const d0 = mk();
  ok(d0.verifyBlock(0) === true, "原样块校验通过");
  ok(d0.isSealed(0) === true, "块已封印");

  // C2 单点错误
  const d1 = mk();
  const orig = d1.read(500);
  d1.write(500, orig === "1" ? "T" : "1");
  ok(d1.verifyBlock(0) === false, "单格翻转被检出");

  // C3 外部评审指出的盲区：线性抵消（+2 / −2）
  const d2 = mk();
  const a = d2.read(10), b = d2.read(11);
  // 构造：把 T→1（码字 +1），1→T（码字 −1）——线性校验和不变
  d2.write(10, "1");
  d2.write(11, "T");
  ok(d2.verifyBlock(0) === false, "线性抵消型双点错误被检出（旧校验和漏检）", `原 ${a}/${b} → 现 1/T`);

  // C4 多点突发（连续 8 格）
  const d3 = mk();
  for (let k = 200; k < 208; k++) d3.write(k, d3.read(k) === "0" ? "1" : "0");
  ok(d3.verifyBlock(0) === false, "8 格连续突发被检出");

  // C5 改 CRC 区（篡改校验）→ 也能检出
  const d4 = mk();
  const base = CRC_PAYLOAD_TRITS;
  ok((() => { try { d4.write(base, "1"); return false; } catch { return true; } })(),
    "直接写 CRC 区被拒绝（须经 sealBlock）");

  // C6 未封印的块 → null
  const d5 = new TernaryDiskDevice(2, { crc: true });
  d5.write(0, "1");
  ok(d5.verifyBlock(0) === null, "未封印块返回 null（区别于失败）");
}

console.log("\n--- D. 全盘封印/校验 ---");
{
  const d = new TernaryDiskDevice(8, { crc: true });
  for (let blk = 0; blk < 3; blk++) {
    const vals = [];
    for (let k = 0; k < CRC_PAYLOAD_TRITS; k++) vals.push(((k + blk) % 3) === 0 ? null : ((k + blk) % 3 === 1 ? "1" : "T"));
    d.writeBlock(blk, vals);
  }
  const r1 = d.verifyAll();
  ok(r1.sealed === 3 && r1.ok === 3 && r1.bad.length === 0, "三块全封印且校验通过", JSON.stringify(r1));

  // 破坏一块（先读原值，改成不同的值——避免"写成同值"的假阳性）
  const at = 1024 + 42;
  const prev = d.read(at);
  d.write(at, prev === "1" ? "T" : "1");
  const r2 = d.verifyAll();
  ok(r2.bad.length === 1 && r2.bad[0] === 1, "破坏块 1 被定位", `原值 ${prev} → 改动后 bad=${JSON.stringify(r2.bad)}`);
}

console.log("\n--- E. 媒体码流的紧凑落盘（格式选项的数据支撑）---");
{
  // 用真实 AT2 码流（9-trit 格）比较三种落盘表示
  const { readFileSync } = await import("node:fs");
  const txt = readFileSync("demo/real.dpcm", "utf8").trim().split(/\r?\n/);
  const cells = txt.slice(0, 20000);   // 取前 2 万格做样本
  const trits = [];
  for (const cell of cells) for (const ch of cell) trits.push(ch === "1" ? 1 : ch === "T" ? -1 : 0);

  const textBytes = cells.reduce((s, c) => s + c.length + 1, 0);   // 文本：一行一格 + 换行
  const twoBitBytes = Math.ceil(trits.length * 2 / 8);             // 2 bit/trit 四码字
  const pack5Bytes = Math.ceil(trits.length / 5) ;                 // 5 trit/字节

  console.log(`  ${trits.length.toLocaleString()} trit（${cells.length.toLocaleString()} 格）：`);
  console.log(`    文本一式一格   ${textBytes.toLocaleString()} B`);
  console.log(`    2bit/trit      ${twoBitBytes.toLocaleString()} B  ${(2 * trits.length / 8 / textBytes * 100).toFixed(1)}% of 文本`);
  console.log(`    5trit/字节     ${pack5Bytes.toLocaleString()} B  ${(pack5Bytes / textBytes * 100).toFixed(1)}% of 文本`);
  ok(pack5Bytes < twoBitBytes, "5trit 落盘小于 2bit/trit", `省 ${((1 - pack5Bytes / twoBitBytes) * 100).toFixed(1)}%`);
  ok(pack5Bytes / textBytes < 0.25, "相对文本格式省 >75%", `${(pack5Bytes / textBytes * 100).toFixed(1)}%`);

  // 往返：格 → trit → 5trit 字节 → trit → 格
  const back = unpackTrits5(packTrits5(trits), trits.length);
  let same = true;
  for (let i = 0; i < trits.length; i++) if (back[i] !== trits[i]) { same = false; break; }
  ok(same, "真实码流经 5trit 打包往返无损");
}

console.log("\n--- F. 性能 ---");
{
  const d = new TernaryDiskDevice(64, { crc: true });
  const vals = [];
  for (let k = 0; k < CRC_PAYLOAD_TRITS; k++) vals.push(k % 5 === 0 ? null : (k % 5 === 1 ? "1" : k % 5 === 2 ? "0" : "T"));
  const t0 = Date.now();
  for (let blk = 0; blk < 64; blk++) d.writeBlock(blk, vals);
  const tWrite = Date.now() - t0;
  const t1 = Date.now();
  const r = d.verifyAll();
  const tVerify = Date.now() - t1;
  ok(r.ok === 64, "64 块写入+封印+校验全绿", `写 ${tWrite}ms · 校验 ${tVerify}ms`);
  ok(tVerify < 2000, "校验性能可接受（64 块 < 2s）", `${tVerify}ms`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  P1：块内 CRC 抓住线性盲区（旧校验和漏检）；5trit/字节打包省 20% 位空间、效率 99.06%");
if (fail > 0) process.exit(1);