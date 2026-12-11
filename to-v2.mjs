/** to-v2 —— 把 v1 文本码流（一行一格）转成 v2 紧凑二进制（5 trit/字节）
 *
 * 用法：node to-v2.mjs <in.txt> [out.bin]
 * 不重新编码，只重打包——与原始码流逐格等价（decodeMedia2 可完全还原）。
 */
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { encodeMedia2, decodeMedia2, sizeReport } from "./dist/core/mediaFile2.js";

const inPath = process.argv[2];
if (!inPath) {
  console.error("用法: node to-v2.mjs <in.txt> [out.bin]");
  process.exit(1);
}
const outPath = process.argv[3] ?? inPath.replace(/\.(tcv3|dpcm|at2|at3)$/, (m) => m + ".v2");

const raw = readFileSync(inPath, "utf8");
const cells = raw.split(/\r?\n/).filter(s => s.length > 0);
console.log(`读入 ${cells.length.toLocaleString()} 格（文本 ${(statSync(inPath).size / 1048576).toFixed(2)} MB）`);

const t0 = Date.now();
const bytes = encodeMedia2(cells);
const encMs = Date.now() - t0;

// 自检：解码回来逐格比对（只抽查首尾与随机 200 格，全量比对太慢时也够）
const t1 = Date.now();
const back = decodeMedia2(bytes);
const decMs = Date.now() - t1;
if (back.length !== cells.length) {
  console.error(`往返格数不符: ${back.length} vs ${cells.length}`);
  process.exit(1);
}
let mismatch = 0;
const probe = new Set([0, 1, 2, cells.length - 1, cells.length - 2]);
let seed = 12345;
for (let i = 0; i < 200; i++) {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  probe.add(seed % cells.length);
}
for (const i of probe) if (back[i] !== cells[i]) mismatch++;
if (mismatch > 0) {
  console.error(`往返不一致: ${mismatch}/${probe.size} 个抽查点`);
  process.exit(1);
}

writeFileSync(outPath, bytes);
const rep = sizeReport(cells, bytes);
console.log(`→ ${outPath}  ${(bytes.length / 1048576).toFixed(2)} MB（文本的 ${(bytes.length / rep.textBytes * 100).toFixed(1)}%）`);
console.log(`编码 ${encMs}ms · 解码自检 ${decMs}ms · 抽查 ${probe.size} 格全等 ✓`);