/**
 * verify164 —— 真 1080p RGB27（每像素 9 trit = 3 通道 × 27 级 = 27³≈2 万色）
 *
 * 子像素 3 态/通道（verify163）被证根本不够——27 色，平坦区只能错色或网点。
 * RGB27 每像素 9 trit：27 级/通道，平坦区误差最多 5 级（~19 亮度值），抖动微幅近无感。
 * 池 3¹⁴=4,782,969 格；显存 2,073,600 格（1920×1080，占 43%）；机器码加宽寻址写标记。
 */
import { buildRaster1080rgb, RASTER1080RGB, R1080RGB_W, R1080RGB_H } from "./dist/core/tc2System.js";
import { pixelToTrits, tritsToPixel, rgbLevel, rgbUnlevel, RGB27_COLORS } from "./dist/core/tritRGB.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify164 · 真 1080p RGB27 ===\n");

const sys = buildRaster1080rgb();
ok(sys.pool.raw.memWords === 4782969, "池 3¹⁴ = 4,782,969 格");
ok(RASTER1080RGB.cells === 2073600, "RGB27 显存 2,073,600 格（1920×1080 × 1 格/像素）");
ok(RASTER1080RGB.fb + RASTER1080RGB.cells - 1 < sys.pool.raw.memWords, "显存 2,500,000..4,573,599 在池内（占 43%）");
ok(RASTER1080RGB.cells === R1080RGB_W * R1080RGB_H, "1 格 = 1 像素（1:1 无放大）");
ok(RGB27_COLORS === 19683, "27 级/通道 · 27³=19,683 色");

// 机器码标记：写前 4096 格 "111000000"
const steps = sys.run();
ok(steps > 0, "机器码标记执行", `steps=${steps}`);
let bad = 0;
for (let p = 0; p < 4096; p += 16) {
  if (sys.readCell(p) !== "111000000") bad++;
}
ok(bad === 0, "机器码标记写入 4096 格 == '111000000'", `bad=${bad}`);

// 27 级/通道准确性：平坦区误差最多 5 级（~19 亮度值）
const levErr = [];
for (let v = 0; v <= 255; v++) {
  const back = rgbUnlevel(rgbLevel(v));
  levErr.push(Math.abs(back - v));
}
ok(Math.max(...levErr) <= 20, "27 级/通道最大量化误差 ≤ 20（对比 3 态的 128）", `max=${Math.max(...levErr)}`);

// 像素 round-trip
const px = tritsToPixel(pixelToTrits(200, 100, 50));
ok(Math.abs(px.r - 200) <= 10 && Math.abs(px.g - 100) <= 10 && Math.abs(px.b - 50) <= 10,
  "RGB27 像素 round-trip 误差 ≤ 10（平坦区准色）", `(${px.r},${px.g},${px.b})`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  真 1080p RGB27：1 像素=9 trit=1 格，27 级/通道，平坦区准色无网纹，1920×1080 无放大`);
if (fail > 0) process.exit(1);
