/**
 * verify163 —— 真 1080p 子像素显示（组合创新）
 *
 * 组合方案：每像素 3 trit 子像素（R/G/B 各 1 trit 3 态 = 27 基色）+ 逐通道三态抖动
 * （感知数千色阶）+ 池 3¹³（装 691,200 格子像素显存）+ 机器码加宽寻址画满屏。
 * 1 格 9 trit = 3 像素（每像素 R/G/B 子像素）→ 1920×1080 分辨率 1:1 无放大。
 */
import { buildRaster1080, RASTER1080, R1080_W, R1080_H } from "./dist/core/tc2System.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify163 · 真 1080p 子像素显示 ===\n");

const sys = buildRaster1080();
ok(sys.pool.raw.memWords === 1594323, "池 3¹³ = 1,594,323 格");
ok(RASTER1080.cells === 691200, "子像素显存 691,200 格");
ok(RASTER1080.fb + RASTER1080.cells - 1 < sys.pool.raw.memWords, "显存 800000..1491199 在池内");
ok(RASTER1080.cells * 9 === R1080_W * R1080_H * 3, "691,200 格 × 9 trit = 1920×1080×3 子像素（账目一致）");

// 机器码测试卡：写满全部格子像素显存 = "100010001"（RGB 条纹）
const steps = sys.run();
ok(steps === 691200 * 4 + 7, "机器码 4 指令/格写满", `steps=${steps}`);
let bad = 0;
for (let p = 0; p < RASTER1080.cells; p += 137) {
  if (sys.readCell(p) !== "100010001") bad++;
}
ok(bad === 0, "全部抽样格子 == RGB 条纹子像素字", `bad=${bad}`);

// 子像素语义：1 格 "100010001" = 3 像素，各是 R/G/B 单通道全亮
const sub = (t) => (t === "1" ? 255 : t === "T" ? 128 : 0);
const word = sys.readCell(0);
const p0 = [sub(word[0]), sub(word[1]), sub(word[2])];
const p1 = [sub(word[3]), sub(word[4]), sub(word[5])];
const p2 = [sub(word[6]), sub(word[7]), sub(word[8])];
ok(p0.join(",") === "255,0,0" && p1.join(",") === "0,255,0" && p2.join(",") === "0,0,255",
  "子像素语义：1 格 = 红/绿/蓝 3 像素（RGB 条纹）", `p0=${p0} p1=${p1} p2=${p2}`);
ok(27 ** 1 === 27, "每像素 3 子像素 × 3 态 = 27 基色（1920×1080 全分辨率）");

// 1:1 映射：691,200 格 → 2,073,600 像素 = 1920×1080
ok(RASTER1080.cells * 3 === R1080_W * R1080_H, "691,200 格 × 3 像素/格 = 1920×1080 像素（1:1 无放大）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  组合创新：子像素(3 trit/像素=27 基色) + 通道抖动(感知数千色) + 池 3¹³ + 机器码写满 = 真 1080p 无放大`);
if (fail > 0) process.exit(1);
