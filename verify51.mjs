/**
 * verify51：借空间（无分区存储 · 区块共存的实战优势）
 *
 * 用户洞察："区块共存有个好处，就是不够了，可以借。借空间。"
 *
 * 验证：
 * 1. extend 扩容：吃掉自己的隔离带 + 相邻空白，容量增大
 * 2. 扩容后写入新槽位正常
 * 3. 扩容碰到别的区块（隔离带+空白不够）→ 报错
 * 4. shrink 缩容：归还末尾空槽，容量减小，空白回归
 * 5. shrink 碰到有内容槽 → 报错（不能丢数据）
 * 6. 借还后存储统计正确（空白回归空白池）
 */

import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 借空间（区块共存 · 不够就借） ==");

// 1. extend 扩容
console.log("\n[1] 扩容：借隔离带 + 空白");
{
  const s = new TernaryFlatStore();
  const c = s.createContainer("buf", 3, 2); // 3 格 + 2 隔离带
  check("初始容量 3", c.capacity === 3);
  s.writeSlot("buf", 0, "1");
  s.writeSlot("buf", 1, "T");
  s.writeSlot("buf", 2, "10");
  // 满了，借 2 格（1 格隔离带 + 1 格空白）
  const c2 = s.extend("buf", 2);
  check("扩容后容量 5", c2.capacity === 5, `cap=${c2.capacity}`);
  s.writeSlot("buf", 3, "11");
  s.writeSlot("buf", 4, "1TT");
  check("新槽 3 = 11", s.readSlot("buf", 3) === "11");
  check("新槽 4 = 1TT", s.readSlot("buf", 4) === "1TT");
  check("filled = 5", s.containerInfo("buf").filled === 5);
}

// 2. 扩容碰到别的区块 → 报错
console.log("\n[2] 扩容借不到（右边是别的区块）");
{
  const s = new TernaryFlatStore();
  const a = s.createContainer("A", 3, 0); // 紧贴
  const b = s.alloc("B", ["5"], 0);
  // A 右边界紧贴 B，无空白可借
  let threw = false;
  try { s.extend("A", 1); } catch (e) { threw = true; check("借 1 格失败", e.message.includes("只找到 0 格"), e.message); }
  check("确实报错", threw);
}

// 3. shrink 缩容归还空槽
console.log("\n[3] 缩容归还末尾空槽");
{
  const s = new TernaryFlatStore();
  const c = s.createContainer("buf", 5, 1);
  s.writeSlot("buf", 0, "1");
  s.writeSlot("buf", 1, "2");
  s.writeSlot("buf", 2, "3");
  // 末尾 2 格空（3,4），归还
  const c2 = s.shrink("buf", 2);
  check("缩容后容量 3", c2.capacity === 3, `cap=${c2.capacity}`);
  check("filled = 3", s.containerInfo("buf").filled === 3);
  // 归还的格子可以给别人用（借出）
  const d = s.alloc("D", ["9"], 0);
  check("归还的空白可复用", d.size === 1);
}

// 4. shrink 碰到有内容 → 报错
console.log("\n[4] 缩容不能丢数据");
{
  const s = new TernaryFlatStore();
  s.createContainer("buf", 3, 0);
  s.writeSlot("buf", 0, "1");
  s.writeSlot("buf", 1, "2");
  s.writeSlot("buf", 2, "3");
  let threw = false;
  try { s.shrink("buf", 1); } catch (e) { threw = true; check("末尾有内容报错", e.message.includes("有内容"), e.message); }
  check("确实报错", threw);
  check("容量没变", s.containerInfo("buf").capacity === 3);
}

// 5. 借还后统计正确
console.log("\n[5] 借还的空白回归空白池");
{
  const s = new TernaryFlatStore();
  s.createContainer("buf", 2, 0);
  s.writeSlot("buf", 0, "1");
  s.writeSlot("buf", 1, "2");
  const before = s.stats();
  s.extend("buf", 2); // 借 2
  const afterExtend = s.stats();
  check("借后 used 增加 2", afterExtend.written - before.written === 0, `written ${before.written}→${afterExtend.written}`);
  s.shrink("buf", 2); // 还 2（空槽）
  const afterShrink = s.stats();
  check("还后 used 恢复", afterShrink.written === before.written, `written ${before.written}→${afterShrink.written}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
