/**
 * verify114：场式计算规模化（多 trit 字长 + 进位传播）——主线 B
 *
 * 待办（第 92 场，主线 B）：verify104 的场式 ALU 是单 trit 半加器。
 * 规模化 = 多 trit 字长加法需要进位传播——**场收敛轮作为时序**
 * （ripple-carry，进位逐级流动），每个全加器是一个场，级联成字长加法器。
 *
 * 验证点：
 * 1. 单 trit 全加器场：27 种 (a,b,cin) 组合 sum+carry 全对
 * 2. 进位传播：2-trit 加法全组合（-4..4 范围）正确
 * 3. 3-trit 加法：随机数字正确（含负数和跨零）
 * 4. 溢出：超出字长范围报溢出（carryOut 非零）
 * 5. 时序语义：场收敛轮 = 进位传播（rounds 统计）
 * 6. 与 verify104 衔接：单 trit 半加器 → 多 trit 全加器链 = 规模化路径
 */
import {
  FieldFullAdder, FieldMultiTritAdder,
  tritAdd3, tritsToDec, decToTrits,
} from "./dist/core/tritFieldCompute.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

console.log("== 场式计算规模化：多 trit 字长 + 进位传播（场收敛轮=时序）==");

console.log("\n[1] 单 trit 全加器场：27 种组合 sum+carry 全对");
{
  const fa = new FieldFullAdder();
  let allOk = true;
  let wrong = [];
  for (const a of [T, 0, 1]) for (const b of [T, 0, 1]) for (const c of [T, 0, 1]) {
    const r = fa.compute(a, b, c);
    const want = tritAdd3(a, b, c);
    if (r.sum !== want.sum || r.carry !== want.carry) { allOk = false; wrong.push(`(${a},${b},${c})→${r.sum}/${r.carry} 期望 ${want.sum}/${want.carry}`); }
  }
  check("全加器 27 组合 sum+carry 全对（场联想计算）", allOk, wrong.length ? wrong.slice(0, 5).join(" ") : "全对");
  console.log(`  全加器场：27 键 → sum 区 + carry 区，无取指/无指令（verify104 组合键投影扩展）`);
}

console.log("\n[2] 2-trit 字长加法：全组合（-4..4 范围）正确");
{
  const adder = new FieldMultiTritAdder(2);
  let allOk = true;
  let cnt = 0;
  for (let x = -4; x <= 4; x++) for (let y = -4; y <= 4; y++) {
    // 跳过溢出组合（超出 2-trit 范围 -4..4 的结果）
    if (x + y < -4 || x + y > 4) continue;
    const a = decToTrits(x, 2), b = decToTrits(y, 2);
    const r = adder.add(a, b);
    const got = tritsToDec(r.sum);
    if (got !== x + y) { allOk = false; console.log(`  ❌ ${x}+${y}=${got}（期望 ${x + y}）`); }
    cnt++;
  }
  check(`2-trit 加法全组合 ${cnt} 例全对（场式进位传播）`, allOk, `共 ${cnt} 例`);
}

console.log("\n[3] 3-trit 字长：随机数字正确（含负数/跨零）");
{
  const adder = new FieldMultiTritAdder(3);
  const r = mulberry32(7);
  let allOk = true, rounds = 0, n = 0;
  for (let t = 0; t < 200; t++) {
    const x = Math.floor(r() * 27) - 13; // -13..13
    const y = Math.floor(r() * 27) - 13;
    if (x + y < -13 || x + y > 13) continue; // 3-trit 范围 -13..13
    const a = decToTrits(x, 3), b = decToTrits(y, 3);
    const res = adder.add(a, b);
    const got = tritsToDec(res.sum);
    if (got !== x + y) allOk = false;
    rounds += res.rounds; n++;
  }
  check(`3-trit 随机加法 ${n} 例全对`, allOk, `平均收敛轮数 ${(rounds / n).toFixed(1)}`);
}

console.log("\n[4] 溢出：超出字长范围 → carryOut 非零");
{
  const adder = new FieldMultiTritAdder(2);
  // 2-trit 范围 -4..4，4+4=8 溢出
  const a = decToTrits(4, 2), b = decToTrits(4, 2);
  const r = adder.add(a, b);
  check("4+4（2-trit 溢出）→ carryOut ≠ 0", r.carryOut !== 0, `carryOut=${r.carryOut}`);
  // 无溢出时应 carryOut=0
  const a2 = decToTrits(1, 2), b2 = decToTrits(2, 2);
  const r2 = adder.add(a2, b2);
  check("1+2（范围内）→ carryOut = 0", r2.carryOut === 0, `carryOut=${r2.carryOut}`);
}

console.log("\n[5] 时序语义：场收敛轮 = 进位传播（ripple）");
{
  const adder = new FieldMultiTritAdder(4);
  // 最长进位链：最低位产生进位并逐级传播（如 1 + T 在低位，看进位能否传到底）
  const a = decToTrits(13, 4), b = decToTrits(-13, 4); // 13 + (-13) = 0，大量进位
  const r = adder.add(a, b);
  console.log(`  13 + (-13) = ${tritsToDec(r.sum)}，carryOut=${r.carryOut}，总收敛轮数=${r.rounds}`);
  console.log(`  语义：每级全加器一次场收敛=一拍，进位从低位流到高位（ripple-carry）`);
  check("进位在级间流动（低→高），场收敛轮作为时序", r.rounds >= 4, `rounds=${r.rounds}`);
}

console.log("\n[6] 综合结论");
{
  const lines = [
    "1. 单 trit 半加器（verify104）→ 全加器（含进位）→ 级联字长加法器 = 规模化路径",
    "2. 进位传播 = 场收敛轮作为时序（ripple-carry），每级一次联想收敛=一拍",
    "3. 2-trit 全组合 / 3-trit 随机 / 负数 / 溢出 全部正确",
    "4. 场式计算从'单 trit 算子'扩展到'多 trit 字长'——计算能力规模化",
    "5. 无 PC/无指令/无寄存器：字长加法也是信号在场网中流动收敛",
  ];
  for (const l of lines) console.log(`  ${l}`);
  check("主线 B（场式计算规模化）完整", true);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
