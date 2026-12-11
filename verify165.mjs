/**
 * verify165 —— 三态 CAM：内容寻址、无地址查表
 *
 * 三态天生适配内容寻址：表项每格
 *   0 = 通配（don't-care，不参与匹配——"0=不参与"哲学）
 *   1 = 键必须为 1
 *   T = 键必须为 T
 * 调用方只给键，硬件并行比对全部表项返回命中——**参数/流程里没有任何地址**。
 * 表项驻留在统一三态池（与普通数据同一种存储）。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryCam, camMatches } from "./dist/core/ternaryCam.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify165 · 三态 CAM（内容寻址，无地址） ===\n");

// 1. 匹配语义（0=通配）
ok(camMatches("111111111", "111111111"), "精确匹配");
ok(!camMatches("111111111", "111111110"), "一位不符 → 不匹配");
ok(camMatches("111000000", "111T0T1TT"), "末 6 位通配（0）→ 忽略");
ok(!camMatches("111T00000", "111100000"), "T 位是必须匹配（不是通配）");
ok(camMatches("000000000", "T01T01T01"), "全 0 pattern = 默认路由（匹配一切）");

// 2. 池内建 CAM（表项驻留统一三态池）
const pool = new TernaryFlatStore(8);
const cam = new TernaryCam(pool, 2000, 8);
cam.load([
  { pattern: "111000000", tag: 1 },   // 路由 1：首 3 trit = 111
  { pattern: "1T0000000", tag: 2 },   // 路由 2：1T
  { pattern: "000000000", tag: 0 },   // 默认路由
]);
ok(cam.entryAt(0).pattern === "111000000" && cam.entryAt(0).tag === 1, "表项写入池并按值读回");
ok(pool.raw.readAt(2000) === "111000000" && pool.raw.readAt(2001) === "1", "池格实证：pattern 定宽 / tag 按值");

// 3. 无地址查表：只给键
ok(cam.first("111000000")?.tag === 1, "键 111… → 路由 1");
ok(cam.first("1T0000000")?.tag === 2, "键 1T… → 路由 2");
ok(cam.first("T01000000")?.tag === 0, "键 T01… → 默认路由 0");
ok(cam.first("111000000") !== null, "无地址前签名：search(key) 只收键（见模块 API）");

// 4. 多匹配与优先级（表项顺序）
const multi = cam.search("111111111");
ok(multi.length === 2, "多命中：路由1 + 默认路由", `matches=${multi.map((m) => m.tag).join(",")}`);
ok(multi[0].tag === 1 && multi[1].tag === 0, "优先级=表项顺序（先命中先返回）");
ok(cam.bitmap("111111111") === 0b101, "命中位图 = 0b101（第 0、2 项）");

// 5. 无匹配
const cam2 = new TernaryCam(pool, 2100, 4);
cam2.load([{ pattern: "TTT000000", tag: 9 }]);
ok(cam2.search("111000000").length === 0, "无命中返回空");
ok(cam2.first("TTT000000")?.tag === 9, "T 必需位匹配成功");

// 6. 路由演示：同一张表，给不同"目的地址"键，内容选路（无地址查表）
const routes = [
  { pattern: "111T00000", tag: 1 },   // 前缀 111T → 路由 1
  { pattern: "111000000", tag: 2 },   // 前缀 111 → 路由 2
  { pattern: "T01000000", tag: 3 },   // 前缀 T01 → 路由 3
  { pattern: "000000000", tag: 0 },   // 默认
];
const cam3 = new TernaryCam(pool, 2200, 8);
cam3.load(routes);
const cases = [
  ["111T01111", 1],
  ["111001111", 2],
  ["T01111111", 3],
  ["010101010", 0],
];
let routeBad = 0;
for (const [key, want] of cases) {
  const got = cam3.first(key)?.tag;
  if (got !== want) routeBad++;
}
ok(routeBad === 0, "路由表 4 组键 → 内容选路全部正确", `bad=${routeBad}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  三态 CAM：0=通配（don't-care），给键并行匹配、无地址查表——0=不参与在内容寻址上的自然落地`);
if (fail > 0) process.exit(1);