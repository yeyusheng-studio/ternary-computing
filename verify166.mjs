/**
 * verify166 —— 无地址派发：CAM 接入执行路径
 *
 * 机器码里**没有任何地址计算**：只把"键"写进 CAM 键端口 → CAM（硬件模型，
 * 三态内容寻址：0=通配）匹配 → 机器读回 tag → JMPR tag。
 * 跳转目标不在代码里，由内容匹配产生——地址被降级为可选项。
 *
 * 布局：
 *   code @0（派发器 + 3 个 handler）
 *   CAM 表 @2000（每项 pattern 9trit + tag）
 *   端口 @3000：KEYSRC(输入键) CAMKEY(键端口) CAMTAG(匹配输出) CAMSTATUS(命中状态) RESULT(结果)
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { TernaryCam } from "./dist/core/ternaryCam.js";
import { assemble } from "./dist/core/tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const L = { keysrc: 3000, camkey: 3001, camtag: 3002, camstatus: 3003, result: 3010, camAt: 2000, camSlots: 8 };

// 派发器：写键 → 读 CAM 给的 tag → 直接跳（无地址计算）
const program = [
  `LOAD R0, [${L.keysrc}]`,
  `STORE [${L.camkey}], R0`,
  `LOAD R1, [${L.camtag}]`,
  "JMPR R1",
  "H1:", "MOV R0, 1", `STORE [${L.result}], R0`, "HALT",
  "H2:", "MOV R0, 2", `STORE [${L.result}], R0`, "HALT",
  "H3:", "MOV R0, 3", `STORE [${L.result}], R0`, "HALT",
];
const A = assemble(program);
const H1 = A.labels.H1 * 2, H2 = A.labels.H2 * 2, H3 = A.labels.H3 * 2;

console.log("=== verify166 · 无地址派发（CAM 接入执行路径） ===\n");
console.log(`  派发器代码（无地址计算）：${A.insts.slice(0, 4).join(" | ")}`);
console.log(`  CAM 表 tag → handler 地址：H1=${H1} H2=${H2} H3=${H3}\n`);

function buildMachine() {
  const pool = new TernaryFlatStore(8);
  for (let i = 0; i < A.words.length; i++) pool.raw.writeRawAt(i, A.words[i]);
  const cam = new TernaryCam(pool, L.camAt, L.camSlots);
  cam.load([
    { pattern: "111T00000", tag: H1 },   // 内容规则 1
    { pattern: "111000000", tag: H2 },   // 内容规则 2
    { pattern: "000000000", tag: H3 },   // 默认
  ]);
  return { pool, cam };
}

/** 跑一次：写输入键，机器跑到底（CAM 在每步后由"硬件"匹配），返回结果 */
function runWithKey(keyTrits) {
  const { pool, cam } = buildMachine();
  pool.raw.writeRawAt(L.keysrc, toBalancedTernary(fromBalancedTernary(keyTrits)));
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
  let lastKey = null;
  let g = 0;
  while (vm.stateSnap.running && g++ < 200) {
    const r = vm.step();
    if (!r.ok) throw new Error(r.msg);
    // CAM 硬件模型：键端口变化 → 并行匹配 → 写 tag/status（机器下一步即可读到）
    const key = pool.raw.readAt(L.camkey);
    if (key !== lastKey) {
      lastKey = key;
      const m = cam.first(key ?? "0");
      pool.raw.writeRawAt(L.camtag, toBalancedTernary(m ? m.tag : 0));
      pool.raw.writeRawAt(L.camstatus, m ? "1" : "T");
    }
  }
  const result = fromBalancedTernary(pool.raw.readAt(L.result) ?? "0");
  const tag = fromBalancedTernary(pool.raw.readAt(L.camtag) ?? "0");
  const status = pool.raw.readAt(L.camstatus);
  return { result, tag, status, steps: g };
}

// 1. 代码结构：派发器不含地址计算（只有 LOAD/STORE/JMPR）
const dispatcher = A.insts.slice(0, 4).join(" ");
ok(!/\bJMP\b|\bJZ\b|\bJN\b|\bJP\b|\bMOV R\d+, \d+\s*$/.test(dispatcher.replace("MOV R0", "")),
  "派发器无地址计算（写键 → 读 CAM tag → JMPR）", dispatcher);
ok(A.insts[3] === "JMPR R1", "跳转目标是寄存器（CAM 返回值），不是常量地址");

// 2. 三组键 → 内容选路到正确 handler
const r1 = runWithKey("111T11111");   // 匹配规则 1（111T）
ok(r1.result === 1 && r1.tag === H1 && r1.status === "1", "键 111T… → 规则1 → H1（RESULT=1）", JSON.stringify(r1));
const r2 = runWithKey("111000000");   // 匹配规则 2（111）
ok(r2.result === 2 && r2.tag === H2, "键 111… → 规则2 → H2（RESULT=2）", JSON.stringify(r2));
const r3 = runWithKey("010101010");   // 默认路由
ok(r3.result === 3 && r3.tag === H3, "键 010… → 默认 → H3（RESULT=3）", JSON.stringify(r3));

// 3. CAM 端口证据：tag/status 由"硬件"写入，机器只读
ok(r1.tag === H1 && r2.tag === H2 && r3.tag === H3, "CAM 输出 tag 随内容变化（同一段代码、不同结果）");
ok(r1.steps > 0 && r1.steps < 20, "每次派发 ≤ 20 条指令（纯内容路由，无扫描循环）", `steps=${r1.steps}`);

// 4. 对照：若无 CAM（tag 为 0），JMPR 0 回派发器 → 死循环（证明派发真的依赖内容）
const { pool, cam } = buildMachine();
cam.load([]);   // 清空规则：无命中 → tag=0
pool.raw.writeRawAt(L.keysrc, toBalancedTernary(9477));
const vm2 = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
let lastKey2 = null, g2 = 0, looped = false;
while (vm2.stateSnap.running && g2++ < 100) {
  const r = vm2.step();
  if (!r.ok) break;
  const key = pool.raw.readAt(L.camkey);
  if (key !== lastKey2) {
    lastKey2 = key;
    const m = cam.first(key ?? "0");
    pool.raw.writeRawAt(L.camtag, toBalancedTernary(m ? m.tag : 0));
    pool.raw.writeRawAt(L.camstatus, m ? "1" : "T");
  }
  if (g2 > 20) looped = true;   // 无规则 → JMPR 0 → 回到派发器循环
}
ok(looped, "无规则时 tag=0 → JMPR 0 回派发器（派发依赖内容证据）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  无地址派发：机器码不计算目标，写键→CAM 内容匹配→JMPR 返回值——地址降级为可选项`);
if (fail > 0) process.exit(1);