/**
 * verify60：原生三进制照片（round-trip）
 *
 * "用三进制存一张照片并恢复，原生三进制，不是翻译后的三进制"——
 * 照片像素值本身就是三进制数，存进三态内存，恢复时直接读出。
 *
 * 验证：
 * 1. 通道值 → 6 trit 平衡三进制 → 通道值 round-trip
 * 2. 像素数组 → 三态内存 → 恢复像素，逐通道相等
 * 3. 边界值：0 / 128 / 255（最暗/中灰/最亮）
 * 4. 0=空 语义保留：内存里未写入的字仍是 EMPTY
 * 5. 随机像素批量 round-trip
 * 6. 负数通道（暗像素）也能表达
 */

import { channelToTrits, tritsToChannel, photoToMem, memToPhoto } from "./dist/core/tritPhoto.js";
import { TernaryMem } from "./dist/core/ternaryMem.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 原生三进制照片 round-trip ==");

// 1. 通道 round-trip
console.log("\n[1] 通道值 → trit → 通道值");
{
  const cases = [0, 1, 64, 128, 200, 255];
  for (const v of cases) {
    const t = channelToTrits(v);
    const back = tritsToChannel(t);
    check(`通道 ${v} → ${t} → ${back}`, back === v, `t=${t}`);
  }
  check("固定 6 trit", channelToTrits(128).length === 6);
  check("中灰 128 = 000000（0 平衡值）", channelToTrits(128) === "000000", channelToTrits(128));
  check("0 通道 = -128 平衡三进制", fromBalancedTernary(channelToTrits(0)) === -128, `${channelToTrits(0)} = -128`);
}

// 2. 像素 round-trip
console.log("\n[2] 像素数组 → 内存 → 恢复");
{
  const mem = new TernaryMem();
  const px = [
    { r: 255, g: 0, b: 128 },
    { r: 100, g: 200, b: 50 },
    { r: 0, g: 0, b: 255 },
  ];
  const meta = photoToMem(px, mem, 3, 1);
  check("元数据 3 像素", meta.pixelWords.length === 3);
  check("宽高保留", meta.width === 3 && meta.height === 1);
  const back = memToPhoto(mem, meta.width, meta.height);
  check("恢复 3 像素", back.length === 3);
  check("像素0 round-trip", back[0].r === 255 && back[0].g === 0 && back[0].b === 128, JSON.stringify(back[0]));
  check("像素1 round-trip", back[1].r === 100 && back[1].g === 200 && back[1].b === 50, JSON.stringify(back[1]));
  check("像素2 round-trip", back[2].r === 0 && back[2].g === 0 && back[2].b === 255, JSON.stringify(back[2]));
}

// 3. 边界值
console.log("\n[3] 边界值（0/128/255）");
{
  const mem = new TernaryMem();
  const px = [
    { r: 0, g: 0, b: 0 },
    { r: 128, g: 128, b: 128 },
    { r: 255, g: 255, b: 255 },
  ];
  const meta = photoToMem(px, mem, 3, 1);
  const back = memToPhoto(mem, meta.width, meta.height);
  check("全黑恢复", back[0].r === 0 && back[0].g === 0 && back[0].b === 0);
  check("中灰恢复", back[1].r === 128 && back[1].g === 128 && back[1].b === 128);
  check("全白恢复", back[2].r === 255 && back[2].g === 255 && back[2].b === 255);
}

// 4. 0=空 语义保留
console.log("\n[4] 内存 0=空 语义");
{
  const mem = new TernaryMem();
  photoToMem([{ r: 128, g: 128, b: 128 }], mem, 1, 1);
  check("写入 2 字（1 像素）", mem.writtenCount === 2, `written=${mem.writtenCount}`);
  check("下界 TTTT（-40）已写", mem.isWritten("TTTT"));
  check("TTT0（-39）已写", mem.isWritten("TTT0"));
  check("TTT1（-38）空（EMPTY）", !mem.isWritten("TTT1"));
}

// 5. 随机像素批量
console.log("\n[5] 随机 20 像素 round-trip");
{
  const mem = new TernaryMem();
  const px = Array.from({ length: 20 }, () => ({
    r: Math.floor(Math.random() * 256),
    g: Math.floor(Math.random() * 256),
    b: Math.floor(Math.random() * 256),
  }));
  const meta = photoToMem(px, mem, 5, 4); // 20 像素 = 5×4
  const back = memToPhoto(mem, meta.width, meta.height);
  let ok = true;
  for (let i = 0; i < 20; i++) {
    if (back[i].r !== px[i].r || back[i].g !== px[i].g || back[i].b !== px[i].b) { ok = false; break; }
  }
  check("20 像素全部 round-trip", ok);
  check("写入 40 字", mem.writtenCount === 40, `written=${mem.writtenCount}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
