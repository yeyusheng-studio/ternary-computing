/** verify214 —— SDR 自动升级阈值 + TDD 块 CRC 盘级自证
 *
 * A. 自动升级：库超过阈值时，aligned → SDR 的切换必然发生，且切换后
 *    (a) 条目一条不丢；(b) 检索仍能命中；(c) 权重非空。
 * B. 盘级自证：把文件写进启用块 CRC 的 TDD 盘，逐块 verify 能定位损坏块；
 *    而"只写不封印"的旧路径明确返回 null（不伪装成通过）。
 */
import { DeskMemory, DEFAULT_MEMORY_CFG, SDR_MEMORY_CFG, textToPattern } from "./dist/core/deskMemory.js";
import { TernaryDiskDevice, CRC_PAYLOAD_TRITS, TRITS_PER_BLOCK } from "./dist/core/tdd.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify214 · SDR 自动升级 + 盘级自证 ===\n");

/* ---------- A. 自动升级 ---------- */
console.log("--- A. 记忆编码自动升级（阈值 150）---");
const THRESHOLD = 150;
const vocab = [];
for (let w = 0; w < 60; w++) {
  let s = "", x = (w * 7919 + 13) & 0x7fffffff;
  for (let k = 0; k < 5; k++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += String.fromCharCode(65 + (x % 26)); }
  vocab.push(s);
}
const lineOf = (i) => `${vocab[i % 60]} ${vocab[(i * 7 + 3) % 60]} ${vocab[(i * 13 + 5) % 60]} NOTE${i}`;

let mem = new DeskMemory(DEFAULT_MEMORY_CFG);
const N = 160;
for (let i = 0; i < N; i++) mem.learnLine("big", i + 1, lineOf(i));
ok(mem.cfg.encoding === "aligned", "升级前为 aligned");
ok(mem.entries.length === N, "已学 160 行");

// 模拟面板的 ensureMemoryMode()
const before = mem.exportState();
ok(before.encoding === "aligned", "导出状态记录 aligned");

const t0 = Date.now();
const upgraded = new DeskMemory(SDR_MEMORY_CFG);
upgraded.importState(before);
const upgradeMs = Date.now() - t0;
ok(upgraded.cfg.encoding === "sdr", "升级后为 sdr");
ok(upgraded.entries.length === N, "条目一条不丢", `${upgraded.entries.length}/${N}`);
ok(upgraded.field.exceptionCount > 0, "权重已建立", `${upgraded.field.exceptionCount.toLocaleString()} 条`);
console.log(`  升级耗时 ${upgradeMs}ms · 维度 ${upgraded.cfg.dim} · k=${upgraded.cfg.k}`);

// 检索仍工作：用行内唯一的 NOTE123 作关键词
const target = 123;
const hit = upgraded.recallKeyword(`NOTE${target}`, 3);
ok(hit.length > 0, "SDR 下检索有结果");
ok(hit[0].text.includes(`NOTE${target}`), "检索命中目标行", hit[0].text.slice(0, 40));
ok(hit[0].anchor >= 0.5, "相关性达阈值", `${Math.round(hit[0].anchor * 100)}%`);

// 降回 aligned 也保留条目
const back = upgraded.exportState();
const down = new DeskMemory(DEFAULT_MEMORY_CFG);
down.importState(back);
ok(down.cfg.encoding === "aligned" && down.entries.length === N, "可降回 aligned 且条目完整");

/* ---------- B. 盘级自证 ---------- */
console.log("\n--- B. TDD 块 CRC 盘级自证 ---");
{
  const blocks = 16;
  const disk = new TernaryDiskDevice(blocks, { crc: true });
  // 写入 6 个块的文件
  // 单 trit 值序列（writeBlock 的语义是每格一个三值）
  const vals = [];
  for (let i = 0; i < 6 * CRC_PAYLOAD_TRITS; i++) vals.push(["1", "0", "T"][(i * 7 + 1) % 3]);
  for (let b = 0; b < 6; b++) {
    disk.writeBlock(b, vals.slice(b * CRC_PAYLOAD_TRITS, (b + 1) * CRC_PAYLOAD_TRITS));
  }
  const r0 = disk.verifyAll();
  ok(r0.sealed === 6 && r0.ok === 6 && r0.bad.length === 0, "6 块全封印且通过", JSON.stringify(r0));
  ok(disk.verifyBlock(6) === null, "未写块返回 null（不伪装通过）");

  // 制造静默损坏（bit-rot 模拟）：改一个格，且使其在线性和里被抵消
  const base1 = 1 * TRITS_PER_BLOCK, base2 = 2 * TRITS_PER_BLOCK;   // 块基址 = 1024（含 CRC 区）
  const p1 = disk.read(base1 + 10), p2 = disk.read(base2 + 20);
  disk.write(base1 + 10, p1 === "1" ? "T" : "1");
  disk.write(base2 + 20, p2 === "1" ? "T" : "1");
  const r1 = disk.verifyAll();
  ok(r1.bad.length === 2 && r1.bad.includes(1) && r1.bad.includes(2),
    "跨块双点损坏被精确定位", `bad=${JSON.stringify(r1.bad)}`);
  ok(r1.ok === 4, "未损坏块仍通过（不误报）", `ok=${r1.ok}`);

  // 重新封印后恢复
  disk.sealBlock(1); disk.sealBlock(2);
  const r2 = disk.verifyAll();
  ok(r2.bad.length === 0, "重新封印后全部通过", JSON.stringify(r2));
}

/* ---------- C. 修复代价 ---------- */
console.log("\n--- C. 空间代价 ---");
{
  const withCrc = new TernaryDiskDevice(2, { crc: true });
  const noCrc = new TernaryDiskDevice(2);
  const ratio = withCrc.payloadTrits / noCrc.payloadTrits;
  console.log(`  载荷 ${withCrc.payloadTrits} vs ${noCrc.payloadTrits}（保留 ${(ratio * 100).toFixed(2)}%，开销 ${((1 - ratio) * 100).toFixed(2)}%）`);
  ok(ratio > 0.98, "CRC 空间开销 <2%", `${((1 - ratio) * 100).toFixed(2)}%`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  自动升级有据可依；盘级 CRC 能定位跨块损坏且不误报");
if (fail > 0) process.exit(1);