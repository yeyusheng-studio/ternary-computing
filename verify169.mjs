/**
 * verify169 —— 机器码解压上屏：RLE 解压由 TC-2 机器码完成
 *
 * 验证167/168 的压缩管线是宿主 JS 在做；本实验把解压搬进机器码：
 *   压缩流（[值格][次数格] 的 RLE 令牌流）驻池 @2000 →
 *   机器码循环：读值+次数 → 重复写显存 @4000 → 到终点 HALT。
 * 全程机器码，宿主只负责搬入压缩流和最后比对。
 *
 * 图像 54×30：实心块 + 渐变条 + 棋盘（同时检验长游程与短游程）。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { assemble } from "./dist/core/tc2asm.js";
import { rgbLevel } from "./dist/core/tritRGB.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 54, H = 30, PIX = W * H;   // 1620 像素
const FB = 4000, STREAM = 2000, DST = 3500;   // 流占 2000..3129，DST 必须避开
const FB_END = FB + PIX;

// ---- 生成测试图（RGB27 量化，无抖动）→ 每像素 9-trit 格值 ----
function pixelValue(kind) {
  let r, g, b;
  if (kind === "red") { r = 220; g = 40; b = 40; }
  else if (kind === "green") { r = 40; g = 200; b = 60; }
  else if (kind === "checkerA") { r = 200; g = 200; b = 40; }
  else if (kind === "checkerB") { r = 30; g = 60; b = 200; }
  else { r = kind * 4; g = 120; b = 120; }   // 渐变（kind 为 0..53）
  const lv = [rgbLevel(r), rgbLevel(g), rgbLevel(b)];
  return lv.map((v) => toBalancedTernary(v).padStart(3, "0")).join("");
}
const img = [];
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    let kind;
    if (y < 8) kind = "red";
    else if (y < 16) kind = "green";
    else if (y < 22) kind = x;                       // 渐变条（每像素不同）
    else kind = (x + y) % 2 === 0 ? "checkerA" : "checkerB";
    img.push(pixelValue(kind));
  }
}

// ---- RLE：令牌 = [值格][次数格]（次数 ≤ 1620 < 9841，9 trit 够） ----
const stream = [];
let i = 0;
while (i < PIX) {
  const v = img[i];
  let j = i + 1;
  while (j < PIX && img[j] === v) j++;
  stream.push(v, toBalancedTernary(j - i));
  i = j;
}
console.log("=== verify169 · 机器码解压上屏 ===\n");
console.log(`  图像 ${W}×${H} = ${PIX} 像素；RLE 令牌 ${stream.length / 2} 个 = ${stream.length} 格（原始 ${PIX} 格，${(PIX / stream.length).toFixed(2)}×）\n`);

// ---- 机器码：RLE 解压 → 写显存 ----
const program = [
  `MOV R3, ${FB}`, `STORE [${DST}], R3`,      // 目标指针
  `MOV R2, ${STREAM}`,                        // 源指针
  "TOKEN:",
  "LOAD R0, [R2]", "ADD R2, 1",               // 值
  "LOAD R1, [R2]", "ADD R2, 1",               // 次数
  "COPT:",
  `LOAD R3, [${DST}]`, "STORE [R3], R0", "ADD R3, 1", `STORE [${DST}], R3`,
  "ADD R1, T", "CMP R1, 0", "JP R3, COPT",    // 循环 count 次
  `LOAD R3, [${DST}]`, `MOV R1, ${FB_END}`, "CMP R3, R1", "JZ R3, DONE",
  "JMP TOKEN",
  "DONE:", "HALT",
];
const A = assemble(program);
const pool = new TernaryFlatStore(8);
for (let k = 0; k < A.words.length; k++) pool.raw.writeRawAt(k, A.words[k]);
for (let k = 0; k < stream.length; k++) pool.raw.writeRawAt(STREAM + k, stream[k]);
const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
let g = 0;
while (vm.stateSnap.running && g++ < 200000) {
  const r = vm.step();
  if (!r.ok) throw new Error(`解压 @${g}: ${r.msg}`);
  if (g % 400 === 0) vm.clearTrace();
}
ok(g > 0, "机器码解压执行完成", `steps=${g}`);

// ---- 比对：显存 == 原图（按值） ----
let bad = 0;
for (let p = 0; p < PIX; p++) {
  const got = fromBalancedTernary(pool.raw.readAt(FB + p) ?? "0");
  const want = fromBalancedTernary(img[p]);
  if (got !== want) bad++;
}
ok(bad === 0, "显存 1620 格 == 原图（机器码解压逐像素无损）", `bad=${bad}`);
ok(stream.length < PIX, "压缩流 < 原始格数", `${PIX} → ${stream.length} 格（${(PIX / stream.length).toFixed(2)}×）`);

// ---- 长/短游程都正确：抽查实心块与棋盘 ----
const cell = (x, y) => fromBalancedTernary(pool.raw.readAt(FB + y * W + x) ?? "0");
ok(cell(10, 2) === fromBalancedTernary(pixelValue("red")), "实心块（长游程）图案正确");
ok(cell(10, 24) === fromBalancedTernary(pixelValue("checkerA")) && cell(11, 24) === fromBalancedTernary(pixelValue("checkerB")),
  "棋盘（短游程）图案正确");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  机器码解压上屏：RLE 令牌流→机器循环展开→显存，逐像素无损（不依赖宿主解压）`);
if (fail > 0) process.exit(1);
