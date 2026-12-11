/**
 * verify49：无分区存储（存储自主论实验）
 *
 * 验证："0=空 作分区边界"——不用预先划分地址段，
 * 程序/数据/栈共用同一块三态存储，区块由数据+0隔离带自然划出。
 *
 * 1. 自动分配：两个数据块共存，中间是空隔离带（0=空=边界）
 * 2. 区块 round-trip：写入/读取一致
 * 3. 隔离带确实是空白（不是 0，是 EMPTY）
 * 4. 指定起始位置（startHint）可用
 * 5. 自动找连续空位：块之间无重叠
 * 6. 空间不足报错（找连续空位失败）
 * 7. 存储统计：物理/已用/空白
 */

import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { EMPTY } from "./dist/core/ternaryMem.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 无分区存储（0=空 作分区边界） ==");

// 1. 自动分配两个数据块
console.log("\n[1] 两个数据块共存，0 隔离带分界");
{
  const s = new TernaryFlatStore();
  const a = s.alloc("数组A", ["1", "T", "0"], 1);
  const b = s.alloc("数组B", ["1T", "10"], 1);
  check("A 从索引 0 起（地址 TTTT）", a.start === "TTTT", `A@${a.start}`);
  check("A 占 3 格", a.size === 3);
  check("B 从索引 4 起（A 3 格 + 1 隔离）", b.start === TernaryFlatStoreIndexToAddr(4), `B@${b.start}`);
  check("A 与 B 间隔 1 格", s.gapBetween("数组A", "数组B") === 1, `gap=${s.gapBetween("数组A", "数组B")}`);
  check("B 与 A 无重叠", s.gapBetween("数组A", "数组B") >= 0);
  const list = s.listRegions();
  check("区块数 = 2", list.length === 2);
}

// 2. 区块 round-trip
console.log("\n[2] 区块读回一致");
{
  const s = new TernaryFlatStore();
  s.alloc("fib", ["1", "1", "10", "11"], 0);
  const got = s.readRegion("fib");
  check("fib = 1,1,2,3", got.join(",") === "1,1,10,11", got.join(","));
  check("读回 4 格", got.length === 4);
}

// 3. 隔离带是 EMPTY（不是 0）
console.log("\n[3] 隔离带 = 空（EMPTY），不是数值 0");
{
  const s = new TernaryFlatStore();
  const x = s.alloc("X", ["1"], 2);  // 后面留 2 格隔离带
  // X 在索引 0 起，隔离带是索引 1,2
  const gap1 = TernaryFlatStoreIndexToAddr(1);
  const gap2 = TernaryFlatStoreIndexToAddr(2);
  check("X 从索引 0 起", x.start === TernaryFlatStoreIndexToAddr(0));
  check("隔离带第 1 格空", s.raw.read(gap1) === EMPTY);
  check("隔离带第 2 格空", s.raw.read(gap2) === EMPTY);
  // 写入一块带 0 值的，验证 0 ≠ 空
  const y = s.alloc("Y", ["0"], 0);  // Y 内容是 0
  check("Y 写入 0 后是已写", s.raw.isWritten(y.start));
  check("Y 读回 = 0", s.readRegion("Y")[0] === "0");
}

// 4. 指定起始位置
console.log("\n[4] startHint 指定位置");
{
  const s = new TernaryFlatStore();
  const r = s.alloc("A", ["1", "T"], 1, 10); // 从内部索引 10 开始
  check("起点索引 10", r.start === TernaryFlatStoreIndexToAddr(10));
  check("A 大小 2", r.size === 2);
  check("A 读回", s.readRegion("A").join(",") === "1,T");
  check("B 自动分配避开 A", s.alloc("B", ["5"], 0).start !== TernaryFlatStoreIndexToAddr(10));
}

// 5. 空间不足报错
console.log("\n[5] 空间不足");
{
  const s = new TernaryFlatStore();
  let threw = false;
  try { s.alloc("big", Array(82).fill("1"), 0); } catch { threw = true; }
  check("81 格塞 82 格 → 报错", threw);
}

// 6. 统计
console.log("\n[6] 存储统计");
{
  const s = new TernaryFlatStore();
  s.alloc("A", ["1", "T"], 1);
  s.alloc("B", ["0"], 0);
  const st = s.stats();
  check("总 81", st.total === 81);
  check("已用 3", st.written === 3, `written=${st.written}`);
  check("空白 78", st.empty === 78, `empty=${st.empty}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);

function TernaryFlatStoreIndexToAddr(idx) {
  // 内部索引 → 平衡三进制地址（与 TernaryMem.indexToAddr 一致）
  const HALF = 40;
  return toTern(idx - HALF);
}
function toTern(n) {
  if (n === 0) return "0";
  let x = Math.trunc(n), d = "";
  while (x !== 0) {
    let rem = x % 3, q = Math.trunc(x / 3);
    if (rem === 2) { rem = -1; q += 1; }
    else if (rem === -2) { rem = 1; q -= 1; }
    d = (rem === -1 ? "T" : rem === 1 ? "1" : "0") + d;
    x = q;
  }
  return d;
}
