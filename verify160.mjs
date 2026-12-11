/**
 * verify160 —— ISA FAR 加宽寻址 + 真栅格显示
 *
 * 一、FAR 寻址模式（加法式 ISA 扩展，零回归）：
 *    `LOAD/STORE/TESTE [Rb+off]` —— 有效地址 = 寄存器 Rb 的值 + 9-trit 偏移（±9841）。
 *    8086 分段式：直接寻址从"9 trit 绝对"（±9841）扩成"任意宽基址 + 9-trit 窗口"，
 *    触达 3¹²=531441 字大池（远超 9-trit 直接寻址）。现有指令/模式零改动。
 *    铁律：宽基址不能走 9-trit 立即数（解码 slice(-9) 截断），必须内存注入或算术合成。
 *
 * 二、buildRaster 真栅格显示整机：
 *    池 3¹²=531441 字；机器码测试卡程序（29,163 条指令）用 14,580 条 FAR 写
 *    把 486×270 三态测试卡（绿/红/暗横带 + 边框）画进远栅格显存（265000）。
 *    基址 270000 由 `MOV R2,9000; MUL R2,30` 算术合成。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords, wordsToInst } from "./dist/core/tritMachineCode.js";
import { buildRaster, RASTER_W, RASTER_H, RASTER_LAYOUT } from "./dist/core/tc2System.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

// ========== 一、FAR 模式 ==========
console.log("=== verify160 · ISA FAR 加宽寻址 ===\n");

// 1.1 编码/解码往返
const prog = [
  "LOAD R2, [2000]",           // 宿主注入格载宽基址
  "MOV R1, 123",
  "STORE [R2+55], R1",
  "LOAD R3, [R2+55]",
  "STORE [R2-10], R1",
  "MOV R0, 9841",
  "STORE [R2], R0",
  "HALT",
];
const words = programToWords(prog);
const texts = [];
for (let i = 0; i < words.length; i += 2) texts.push(wordsToInst(words[i], words[i + 1]));
ok(texts.includes("STORE [R2+55], R1"), "FAR 编码/解码往返：STORE [R2+55]");
ok(texts.includes("LOAD R3, [R2+55]"), "FAR 编码/解码往返：LOAD [R2+55]");
ok(texts.includes("STORE [R2-10], R1"), "FAR 负偏移往返：STORE [R2-10]");
ok(texts.includes("STORE [R2], R0"), "FAR 偏移 0 往返（与寄存器间接同形）");

// 1.2 执行语义（3¹² 大池，基址 200000 远超 9-trit 直接寻址）
const BASE = 200000;
const store = new TernaryFlatStore(12);
const vm = new TernaryMachineVM({ fs: store, progStart: 0, progSize: store.raw.memWords, dataStart: 0 });
for (let i = 0; i < words.length; i++) store.raw.writeRaw(store.raw.indexToAddr(i), words[i]);
store.raw.writeRaw(store.raw.indexToAddr(2000), toBalancedTernary(BASE));
let g = 0;
while (vm.stateSnap.running && g++ < 200) vm.step();
const rd = (i) => { const v = store.raw.read(store.raw.indexToAddr(i)); return v ? fromBalancedTernary(v) : 0; };
ok(rd(BASE + 55) === 123, "FAR 写远 cell base+55 == 123");
ok(rd(BASE - 10) === 123, "FAR 负偏移写 base-10 == 123");
ok(store.raw.read(store.raw.indexToAddr(BASE)) === "111111111", "FAR 偏移0 写全 1 字");
ok(fromBalancedTernary(vm.stateSnap.regs.R3) === 123, "FAR 读回 R3 == 123");

// 1.3 窗口边界 + 现有模式零回归
const probe = programToWords(["LOAD R0, [9841]", "LOAD R1, [R2]", "MOV R2, 500"]);
const ptext = [0, 1].map((i) => wordsToInst(probe[i * 2], probe[i * 2 + 1]));
ok(ptext[0] === "LOAD R0, [9841]", "直接寻址 MODE_MEM 不变：[9841]");
ok(ptext[1] === "LOAD R1, [R2]", "寄存器间接 MODE_REG_IND 不变：[R2]");

// ========== 二、buildRaster 真栅格 ==========
console.log("\n=== verify160 · 真栅格显示（FAR 驱动远显存） ===\n");

const ras = buildRaster();
ok(ras.pool.raw.memWords === 531441, "池 3¹²=531,441 字");
const rounds = ras.run();
ok(rounds > 0 && rounds < 200, "机器码测试卡执行完成", `rounds=${rounds}`);

// 测试卡期望
const G = 9841, R = -9841, COLS = RASTER_W / 9;
const expVal = (row, col) =>
  row < 9 || row >= RASTER_H - 9 ? G : col === 0 || col === COLS - 1 ? R : row < 93 ? G : row < 177 ? R : 0;
let bad = 0;
for (let row = 0; row < RASTER_H; row++) for (let col = 0; col < COLS; col++) {
  const got = fromBalancedTernary(ras.readWord(row, col));
  if (got !== expVal(row, col)) bad++;
}
ok(bad === 0, "栅格 14,580 字 == 测试卡期望（FAR 寻址真正驱动远显存）", `bad=${bad}`);

// 三态像素计数（与测试卡几何一致）
let one = 0, T = 0, zero = 0;
for (let row = 0; row < RASTER_H; row++) for (let col = 0; col < COLS; col++) {
  for (const ch of ras.readWord(row, col).padStart(9, "0")) { if (ch === "1") one++; else if (ch === "T") T++; else zero++; }
}
ok(one === 48060 && zero === 39312 && T === 43848, "三态像素计数 == 测试卡几何",
  `绿=${one} 红=${T} 暗=${zero}`);
ok(ras.readWord(0, 10) === "111111111" && ras.readWord(135, 20) === "TTTTTTTTT", "抽查：上框绿 / 中带2 红");
ok(ras.fbBase === RASTER_LAYOUT.fb && ras.fbBase > 9841, "远显存基址 265000 远超 9-trit 直接寻址");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  FAR 加宽寻址：直接寻址突破 9-trit 墙（基址+偏移触达 3¹² 池）+ 真栅格显示（机器码画 1080P 测试卡）`);
if (fail > 0) process.exit(1);
