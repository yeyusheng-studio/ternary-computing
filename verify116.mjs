/**
 * verify116：多 trit 场式 ALU 全闭环（主线 P2）
 *
 * 验证点：
 * 1. 3-trit 加法：随机数全对（含负数/跨零）
 * 2. 3-trit 减法：a+(-b) 全对
 * 3. 3-trit 比较：大小于等全对
 * 4. 溢出：超出字长报 carryOut 非零
 * 5. 时序语义：rounds = 字长（每级进位一次收敛轮）
 * 6. 存储闭环：运算结果写回稀疏存储，内容寻址取回无损
 * 7. 0=空：未算过的组合取回判空
 */
import { MultiTritFieldALU, tritsToDec, decToTrits } from "./dist/core/tritMultiFieldALU.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

console.log("== 多 trit 场式 ALU 全闭环 ==");

console.log("\n[1] 3-trit 加法（随机数全对）");
{
  const alu = new MultiTritFieldALU(3);
  const rnd = mulberry32(42);
  let allOk = true;
  for (let i = 0; i < 50; i++) {
    const x = Math.floor(rnd() * 27) - 13; // -13..13
    const y = Math.floor(rnd() * 27) - 13;
    const sum = x + y;
    if (sum < -13 || sum > 13) continue;
    const r = alu.add(decToTrits(x, 3), decToTrits(y, 3));
    if (tritsToDec(r.result) !== sum) { allOk = false; console.log(`    错: ${x}+${y}=${tritsToDec(r.result)} 期望${sum}`); }
  }
  check("50 组随机加法全对", allOk);
}

console.log("\n[2] 3-trit 减法（a+(-b)）");
{
  const alu = new MultiTritFieldALU(3);
  let allOk = true;
  for (let x = -5; x <= 5; x++) for (let y = -5; y <= 5; y++) {
    const diff = x - y;
    if (diff < -13 || diff > 13) continue;
    const r = alu.sub(decToTrits(x, 3), decToTrits(y, 3));
    if (tritsToDec(r.result) !== diff) { allOk = false; console.log(`    错: ${x}-${y}=${tritsToDec(r.result)} 期望${diff}`); }
  }
  check("减法全对（平衡三进制取反）", allOk);
}

console.log("\n[3] 3-trit 比较");
{
  const alu = new MultiTritFieldALU(3);
  const a = alu.cmp(decToTrits(5, 3), decToTrits(3, 3));
  const b = alu.cmp(decToTrits(-2, 3), decToTrits(0, 3));
  const c = alu.cmp(decToTrits(7, 3), decToTrits(7, 3));
  check("5>3=1, -2<0=-1, 7=7=0", a === 1 && b === -1 && c === 0);
}

console.log("\n[4] 溢出检测");
{
  const alu = new MultiTritFieldALU(2); // 2-trit 范围 -4..4
  const r = alu.add(decToTrits(4, 2), decToTrits(4, 2)); // 4+4=8 超出
  check("4+4 溢出 carryOut 非零", r.carryOut !== 0, `carryOut=${r.carryOut}`);
}

console.log("\n[5] 时序语义：rounds=字长");
{
  const alu = new MultiTritFieldALU(3);
  const r = alu.add(decToTrits(1, 3), decToTrits(1, 3));
  check("rounds=字长(3)", r.rounds === 3, `rounds=${r.rounds}`);
}

console.log("\n[6] 存储闭环：写回+内容寻址取回");
{
  const alu = new MultiTritFieldALU(3);
  const ka = decToTrits(5, 3), kb = decToTrits(7, 3);
  const r = alu.add(ka, kb); // 5+7=12
  alu.storeResult(ka, kb, r.result);
  const got = alu.recallResult(ka, kb);
  check("写回后取回=12", got !== null && tritsToDec(got) === 12, got ? `got=${tritsToDec(got)}` : "null");
}

console.log("\n[7] 0=空：未算过的组合判空");
{
  const alu = new MultiTritFieldALU(3);
  const got = alu.recallResult(decToTrits(1, 3), decToTrits(2, 3));
  check("未算组合取回 null（0=空）", got === null);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
