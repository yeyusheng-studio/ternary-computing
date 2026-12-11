/** verify211 —— 文件级 CRC 接入 MediaFS（抓住旧校验和的两个盲区）
 *
 * 旧校验和缺陷：① 只覆盖前 100 格；② 线性累加存在抵消盲区。
 * 本验证：文件第 500 格损坏、以及首部线性抵消型成对损坏，都必须被检出。
 */
import { MediaFS } from "./dist/core/mediaFS.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { crc16OfCells } from "./dist/core/crc16.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const TOTAL = 3 ** 13;
const cell = (v) => toBalancedTernary(v).padStart(9, "0");
const mkMfs = () => {
  const packed = new PackedTernaryMem(TOTAL);
  return { packed, mfs: new MediaFS({ raw: packed }, TOTAL) };
};

console.log("=== verify211 · 文件级 CRC ===\n");

console.log("--- A. 基本存取 ---");
{
  const { mfs } = mkMfs();
  const data = [];
  for (let i = 0; i < 800; i++) data.push(cell((i * 977) % 9000 - 4500));
  const en = mfs.store("t.bin", "raw", data);
  ok(en !== null && typeof en.crc16 === "number", "store 时计算 crc16", `crc=0x${en.crc16.toString(16)}`);
  const back = mfs.load("t.bin");
  ok(back !== null && back.length === 800, "正常读回成功");
}

console.log("\n--- B. 第 500 格损坏（旧校验和盲区①）---");
{
  const { packed, mfs } = mkMfs();
  const data = [];
  for (let i = 0; i < 800; i++) data.push(cell((i * 977) % 9000 - 4500));
  mfs.store("t.bin", "raw", data);
  // 找文件区基址
  const r = mfs.getPool().regionsAll().find(v => v.name === "file:t.bin");
  ok(!!r, "定位文件区域", `base=${r ? r.base : "?"}`);
  const at = r.base + 500;
  const prev = packed.readValueAt(at);
  packed.writeValueAt(at, prev === 1 ? -1 : 1);
  const back = mfs.load("t.bin");
  ok(back === null, "第 500 格损坏被检出（旧校验和只看前 100 格）");
}

console.log("\n--- C. 线性抵消型成对损坏（旧校验和盲区②）---");
{
  const { packed, mfs } = mkMfs();
  const data = [];
  for (let i = 0; i < 300; i++) data.push(cell(1000));
  mfs.store("t.bin", "raw", data);
  const r = mfs.getPool().regionsAll().find(v => v.name === "file:t.bin");
  // 格 10: 1000 → +1（值 +1），格 11: 1000 → −1（值 −1），和为 0 → 旧校验和不变
  packed.writeValueAt(r.base + 10, 1);
  packed.writeValueAt(r.base + 11, -1);
  const back = mfs.load("t.bin");
  ok(back === null, "成对抵消损坏被检出（旧线性校验和不变）");
}

console.log("\n--- D. 未损坏时不受影响 ---");
{
  const { mfs } = mkMfs();
  const data = [];
  for (let i = 0; i < 300; i++) data.push(cell(i - 150));
  mfs.store("t.bin", "raw", data);
  ok(mfs.load("t.bin") !== null, "正常文件读回（无误报）");
  ok(crc16OfCells(data) === crc16OfCells(data), "CRC 确定性");
}

console.log("\n--- E. 旧数据兼容（无 crc16 字段）---");
{
  const { mfs } = mkMfs();
  const data = [];
  for (let i = 0; i < 150; i++) data.push(cell(i));
  const en = mfs.store("old.bin", "raw", data);
  delete en.crc16;                     // 模拟旧版本保存的元数据
  ok(mfs.load("old.bin") !== null, "缺 crc16 时退回旧校验和（向后兼容）");
}

console.log("\n--- F. 持久化往返后仍校验 ---");
{
  const { mfs } = mkMfs();
  const data = [];
  for (let i = 0; i < 400; i++) data.push(cell((i * 37) % 5000));
  mfs.store("p.bin", "raw", data);
  const st = mfs.exportState();
  const { mfs: mfs2 } = mkMfs();
  mfs2.importState(st);
  ok(mfs2.load("p.bin") !== null, "导出/导入后 CRC 仍通过");
  const entry = mfs2.list().find(f => f.name === "p.bin");
  ok(entry && entry.crc16 !== undefined, "CRC 随元数据一起持久化");
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  文件级 CRC：覆盖全部格，抓住位置盲区与抵消盲区");
if (fail > 0) process.exit(1);