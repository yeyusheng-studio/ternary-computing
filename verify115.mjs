/**
 * verify115：场式ALU×稀疏存储（无地址计算）——主线 P1
 *
 * 验证点：
 * 1. 三算子真值表：add/sub/cmp 全场收敛正确（3×3×3=27 组合）
 * 2. 收敛性：联想迭代收敛（converged=true）
 * 3. 稀疏存储：put/get round-trip 无损
 * 4. 0=空语义：未存的 key 取回全 0（空）
 * 5. 无地址：取值靠内容（key 模式），不靠位置
 * 6. 与稀疏存储一体：FieldALU 用的是 SparseTernaryField（0不存在模型）
 */
import { FieldALU, SparseStore } from "./dist/core/tritFieldALU.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}
const T = -1;
function tritMod(v) {
  const m = ((v % 3) + 3) % 3;
  return m === 0 ? 0 : m === 1 ? 1 : -1;
}

console.log("== 场式ALU×稀疏存储（无地址计算）==");

console.log("\n[1] 三算子真值表：27 组合收敛正确");
{
  const alu = new FieldALU();
  let allOk = true;
  const wrong = [];
  const vals = [T, 0, 1];
  for (const a of vals) for (const b of vals) {
    const add = alu.compute(a, b, 'add');
    const wantAdd = tritMod(a + b);
    if (add.result !== wantAdd) { allOk = false; wrong.push(`add(${a},${b})=${add.result} 期望${wantAdd}`); }
    const sub = alu.compute(a, b, 'sub');
    const wantSub = tritMod(a - b);
    if (sub.result !== wantSub) { allOk = false; wrong.push(`sub(${a},${b})=${sub.result} 期望${wantSub}`); }
    const cmp = alu.compute(a, b, 'cmp');
    const wantCmp = (a > b ? 1 : a < b ? -1 : 0);
    if (cmp.result !== wantCmp) { allOk = false; wrong.push(`cmp(${a},${b})=${cmp.result} 期望${wantCmp}`); }
  }
  check("add/sub/cmp 27 组合全对", allOk, wrong.length ? wrong.slice(0, 3).join(" ") : "全对");
}

console.log("\n[2] 收敛性");
{
  const alu = new FieldALU();
  const r = alu.compute(1, T, 'add'); // 1+(-1)=0
  check("联想收敛", r.converged, `iters=${r.iters}`);
  check("1+T=0", r.result === 0);
}

console.log("\n[3] 稀疏存储 round-trip");
{
  const store = new SparseStore(6, 6);
  const key = [1, 0, T, 1, 0, 0];
  const val = [1, 1, T, 0, 1, T];
  store.put(key, val);
  const got = store.get(key);
  check("put/get 无损", JSON.stringify(got.value) === JSON.stringify(val), `iters=${got.iters}`);
}

console.log("\n[4] 0=空语义：未存的 key 判空（置信回检）");
{
  const store = new SparseStore(6, 6);
  store.put([1, 1, 1, 0, 0, 0], [1, 1, 1, 1, 1, 1]);
  const got = store.get([T, T, T, 0, 0, 0]); // 没存过的 key
  check("未存 key 判空（0=空，置信回检）", got.value === null);
}

console.log("\n[5] 无地址：靠内容不靠位置");
{
  const store = new SparseStore(6, 6);
  store.put([1, 0, 0, 0, 0, 0], [1, 0, 0, 0, 0, 0]);
  store.put([0, 1, 0, 0, 0, 0], [0, 1, 0, 0, 0, 0]);
  const g1 = store.get([1, 0, 0, 0, 0, 0]);
  const g2 = store.get([0, 1, 0, 0, 0, 0]);
  check("同位置不同内容按 key 分别取回", g1.value && g1.value[0] === 1 && g2.value && g2.value[1] === 1);
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
