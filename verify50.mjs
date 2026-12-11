/**
 * verify50：固定容量容器（存储自主论 · 容器实验）
 *
 * 用户追问："分配一个固定大小的存储，然后塞入一个超过这个大小的东西"
 *
 * 验证：
 * 1. 创建容量 5 容器，槽位全空（EMPTY 可检测，不是 0）
 * 2. 写入 4 个，filled=4，空槽仍是 EMPTY
 * 3. 写超量（idx=5 ≥ capacity=5）→ 报错
 * 4. 写负数槽位 → 报错
 * 5. 0 值槽位 ≠ 空槽（三进制语义）
 * 6. 容器与普通区块共存，隔离带互不占用
 * 7. 容量必须 > 0
 */

import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { EMPTY } from "./dist/core/ternaryMem.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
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

console.log("== 固定容量容器 ==");

// 1. 创建容器，槽位全空
console.log("\n[1] 容量 5 容器，槽位全空");
{
  const s = new TernaryFlatStore();
  const c = s.createContainer("buf", 5);
  check("容量 5", c.capacity === 5);
  check("filled = 0", c.filled === 0);
  check("槽 0 空", s.readSlot("buf", 0) === EMPTY);
  check("槽 4 空", s.readSlot("buf", 4) === EMPTY);
  check("槽 0 未写（isWritten=false）", !s.raw.isWritten(c.start));
}

// 2. 写 4 个，filled=4，空槽保持 EMPTY
console.log("\n[2] 写入部分槽位");
{
  const s = new TernaryFlatStore();
  s.createContainer("buf", 5);
  s.writeSlot("buf", 0, "1");
  s.writeSlot("buf", 1, "T");
  s.writeSlot("buf", 2, "10");
  s.writeSlot("buf", 3, "0"); // 槽 3 写 0
  const c = s.containerInfo("buf");
  check("filled = 4", c.filled === 4, `filled=${c.filled}`);
  check("槽 0 = 1", s.readSlot("buf", 0) === "1");
  check("槽 3 = 0（已写）", s.readSlot("buf", 3) === "0");
  check("槽 4 仍空（未写）", s.readSlot("buf", 4) === EMPTY);
}

// 3. 写超量报错（用户问的核心场景）
console.log("\n[3] 塞入超过固定大小 → 报错");
{
  const s = new TernaryFlatStore();
  s.createContainer("buf", 5);
  let threw = false;
  try { s.writeSlot("buf", 5, "1"); } catch (e) { threw = true; check("idx=5 越界报错", e.message.includes("超出容量 5"), e.message); }
  check("idx=5 确实报错", threw);
  threw = false;
  try { s.writeSlot("buf", 99, "1"); } catch { threw = true; }
  check("idx=99 越界报错", threw);
  threw = false;
  try { s.writeSlot("buf", -1, "1"); } catch { threw = true; }
  check("idx=-1 越界报错", threw);
  check("容器仍正常", s.containerInfo("buf").filled === 0);
}

// 4. 0 值槽位 ≠ 空槽
console.log("\n[4] 0 ≠ 空（容器语义）");
{
  const s = new TernaryFlatStore();
  const c = s.createContainer("buf", 3);
  s.writeSlot("buf", 0, "0");
  const info = s.containerInfo("buf");
  check("填 0 后 filled=1", info.filled === 1);
  check("槽 0 isWritten=true", s.raw.isWritten(c.start));
  // 槽 1 = 槽 0 地址 + 1（平衡三进制）
  const slot1 = toTern(fromBalancedTernary(c.start) + 1);
  check("槽 1 空 isWritten=false", !s.raw.isWritten(slot1));
}

// 5. 容器与普通区块共存
console.log("\n[5] 容器 + 普通区块共存");
{
  const s = new TernaryFlatStore();
  const c = s.createContainer("buf", 4, 1);
  const a = s.alloc("data", ["1", "2"], 1);
  check("两者不同区块", c.name !== a.name);
  check("data 不在 buf 的预留区里", s.gapBetween("buf", "data") >= 0);
  // buf 占 4+1=5 格，data 应在其后
  const gap = s.gapBetween("buf", "data");
  check("buf 与 data 间隔 ≥ 1", gap >= 1, `gap=${gap}`);
}

// 6. 容量必须 > 0
console.log("\n[6] 容量合法性");
{
  const s = new TernaryFlatStore();
  let threw = false;
  try { s.createContainer("bad", 0); } catch { threw = true; }
  check("容量 0 报错", threw);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
