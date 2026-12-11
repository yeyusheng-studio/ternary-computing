/** verify212 —— 媒体格式 v2（5trit 紧凑落盘）：往返 + 体积 + 真实码流端到端
 *
 * 目标：证明 v2 能无损承载现有媒体码流，且体积降到文本格式的约 18%；
 * 同时验证 CRC、格式探测、损坏拒绝。
 */
import { readFileSync, existsSync } from "node:fs";
import {
  encodeMedia2, decodeMedia2, isMedia2, sizeReport,
  cellsToTrits, tritsToCells, MEDIA2_MAGIC, MEDIA2_VERSION, MEDIA2_HEADER,
} from "./dist/core/mediaFile2.js";

/* 仓库不含演示素材时优雅跳过 */
// SKIP_ASSET:demo/real.dpcm
if (!existsSync("demo/real.dpcm")) {
  console.log("⏭ SKIP：缺 demo/real.dpcm（可用 gen-av-demo.mjs 生成合成素材）");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify212 · 媒体格式 v2 ===\n");

console.log("--- A. 格 ↔ trit 转换 ---");
{
  const cells = ["000000001", "1T1100TTT", "TTTTTTTTT", "000000000"];
  const trits = cellsToTrits(cells);
  ok(trits.length === 36, "4 格 = 36 trit");
  const back = tritsToCells(trits, 4);
  ok(back.join("|") === cells.join("|"), "格 ↔ trit 往返一致", back.join("|"));
}

console.log("\n--- B. 编码/解码与格式探测 ---");
{
  const cells = [];
  for (let i = 0; i < 1000; i++) {
    let s = "";
    let x = (i * 7919 + 13) & 0x7fffffff;
    for (let k = 0; k < 9; k++) { x = (x * 1103515245 + 12345) & 0x7fffffff; s += ["1", "0", "T"][x % 3]; }
    cells.push(s);
  }
  const bytes = encodeMedia2(cells);
  ok(bytes.length === MEDIA2_HEADER + Math.ceil(9000 / 5), "长度 = 11 + ceil(trit/5)", `${bytes.length} B`);
  ok(isMedia2(bytes), "魔数探测");
  const back = decodeMedia2(bytes);
  ok(back.join("|") === cells.join("|"), "1000 格往返无损");
  ok(!isMedia2(new Uint8Array([1, 2, 3, 4, 5])), "非 v2 数据不误判");
}

console.log("\n--- C. 损坏拒绝 ---");
{
  const cells = Array.from({ length: 200 }, (_, i) => "00000000" + ["0", "1", "T"][i % 3]);
  const bytes = encodeMedia2(cells);
  const bad1 = bytes.slice(); bad1[50] ^= 0x01;
  let caught = false;
  try { decodeMedia2(bad1); } catch { caught = true; }
  ok(caught, "载荷篡改被 CRC 拒绝");
  const bad2 = bytes.slice(); bad2[0] ^= 0xff;
  caught = false;
  try { decodeMedia2(bad2); } catch { caught = true; }
  ok(caught, "魔数篡改被拒绝");
  const bad3 = bytes.slice(); bad3[4] = 9;
  caught = false;
  try { decodeMedia2(bad3); } catch { caught = true; }
  ok(caught, "版本不符被拒绝");
}

console.log("\n--- D. 真实码流（demo/real.dpcm 前 3 万格）---");
{
  const txt = readFileSync("demo/real.dpcm", "utf8").trim().split(/\r?\n/);
  const cells = txt.slice(0, 30000);
  const t0 = Date.now();
  const bytes = encodeMedia2(cells);
  const encMs = Date.now() - t0;
  const t1 = Date.now();
  const back = decodeMedia2(bytes);
  const decMs = Date.now() - t1;
  const rep = sizeReport(cells, bytes);
  console.log(`  ${cells.length.toLocaleString()} 格 / ${rep.trits.toLocaleString()} trit`);
  console.log(`    文本一式一格  ${rep.textBytes.toLocaleString()} B`);
  console.log(`    2bit/trit     ${rep.twoBitBytes.toLocaleString()} B`);
  console.log(`    v2（5trit/B） ${rep.v2Bytes.toLocaleString()} B  = 文本的 ${(rep.v2Bytes / rep.textBytes * 100).toFixed(1)}%`);
  console.log(`    编码 ${encMs}ms · 解码 ${decMs}ms`);
  ok(back.join("|") === cells.join("|"), "3 万格真实码流往返无损");
  ok(rep.v2Bytes < rep.twoBitBytes, "v2 小于 2bit/trit", `省 ${((1 - rep.v2Bytes / rep.twoBitBytes) * 100).toFixed(1)}%`);
  ok(rep.savingVsText > 0.75, "相对文本格式省 >75%", `${(rep.savingVsText * 100).toFixed(1)}%`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  媒体 v2：格式与校验就绪；切换现有 demo 属独立决策");
if (fail > 0) process.exit(1);