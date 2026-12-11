/**
 * verify170 —— CAM 派发面板的逻辑内核
 *
 * 面板展示的三件事必须与机器语义一致：
 *   ① 并行命中：一个键可以同时命中多条规则（0=通配，不参与）
 *   ② 优先级：命中多条时取表序第一条（硬件 priority encoder）
 *   ③ tag → handler：tag 是 CAM 返回的唯一输出，机器 JMPR 过去
 * 另外固化面板位图的语义：位图按"规则数"画（●=命中），不是按命中条数。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { TernaryCam } from "./dist/core/ternaryCam.js";
import { assemble } from "./dist/core/tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const L = { keysrc: 3000, camkey: 3001, camtag: 3002, camstatus: 3003, result: 3010, camAt: 2000, camSlots: 8 };

const PROGRAM = [
  `LOAD R0, [${L.keysrc}]`,
  `STORE [${L.camkey}], R0`,
  `LOAD R1, [${L.camtag}]`,
  "JMPR R1",
  "H1:", "MOV R0, 1", `STORE [${L.result}], R0`, "HALT",
  "H2:", "MOV R0, 2", `STORE [${L.result}], R0`, "HALT",
  "H3:", "MOV R0, 3", `STORE [${L.result}], R0`, "HALT",
];
const A = assemble(PROGRAM);
const H1 = A.labels.H1 * 2, H2 = A.labels.H2 * 2, H3 = A.labels.H3 * 2;
const RULES = [
  { pattern: "111T00000", tag: H1 },
  { pattern: "111000000", tag: H2 },
  { pattern: "000000000", tag: H3 },
];

console.log("=== verify170 · CAM 派发面板（命中位图 / 优先级 / tag→handler） ===\n");

function buildMachine() {
  const pool = new TernaryFlatStore(8);
  for (let i = 0; i < A.words.length; i++) pool.raw.writeRawAt(i, A.words[i]);
  const cam = new TernaryCam(pool, L.camAt, L.camSlots);
  cam.load(RULES);
  return { pool, cam };
}

/** 与面板完全相同的派发流程；返回面板要展示的全部字段 */
function dispatch(key) {
  const { pool, cam } = buildMachine();
  pool.raw.writeRawAt(L.keysrc, toBalancedTernary(fromBalancedTernary(key)));
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
  let lastKey = null, matches = [], steps = 0;
  while (vm.stateSnap.running && steps++ < 200) {
    const r = vm.step();
    if (!r.ok) throw new Error(r.msg);
    const cur = pool.raw.readAt(L.camkey);
    if (cur !== lastKey) {
      lastKey = cur;
      matches = cam.search(cur ?? "0");
      const m = matches.length ? matches[0] : null;
      pool.raw.writeRawAt(L.camtag, toBalancedTernary(m ? m.tag : 0));
      pool.raw.writeRawAt(L.camstatus, m ? "1" : "T");
    }
  }
  const idx = matches.map((m) => m.index);
  return {
    key,
    hits: idx,
    /* 面板位图：按规则数逐位 ●/○ */
    bitmap: RULES.map((_, i) => (idx.includes(i) ? "●" : "○")).join(""),
    tag: fromBalancedTernary(pool.raw.readAt(L.camtag) ?? "0"),
    result: fromBalancedTernary(pool.raw.readAt(L.result) ?? "0"),
    status: pool.raw.readAt(L.camstatus),
    steps,
  };
}

// 1. 并行命中：一个键命中多条（0 = 通配不参与）
const k1 = dispatch("111T11111");
ok(k1.hits.join(",") === "0,1,2" && k1.bitmap === "●●●",
  "键 111T… 同时命中全部 3 条（●=命中，按规则序）", `${k1.bitmap} hits=${k1.hits}`);
const k2 = dispatch("111000000");
ok(k2.hits.join(",") === "1,2" && k2.bitmap === "○●●",
  "键 1110… 跳过规则 0（第 4 位须 T），命中 1、2");
const k3 = dispatch("T00000000");
ok(k3.hits.join(",") === "2" && k3.bitmap === "○○●",
  "键 T00… 只命中默认规则（全通配）");

// 2. 优先级：多条命中取表序第一条（不是 tag 最小/最大）
ok(k1.tag === H1 && k2.tag === H2 && k3.tag === H3,
  "优先级 = 表序：H1 压过 H2/H3，H2 压过 H3", `tags=${k1.tag},${k2.tag},${k3.tag}`);
ok(k1.steps === 7 && k2.steps === 7 && k3.steps === 7,
  "派发路径固定 7 条指令（无扫描循环，与命中条数无关）", `steps=${k1.steps}`);

// 3. tag → handler：同一段代码，内容决定执行哪一支
ok(k1.result === 1 && k2.result === 2 && k3.result === 3,
  "tag → JMPR → handler：RESULT 随键变化（1/2/3）");

// 4. 通配语义边界：pattern 的 1/T 必须精确相等
const k4 = dispatch("111011111");   // 第 4 位 0 ≠ T，但前三位 111 → 规则 1/2
ok(k4.hits.join(",") === "1,2" && k4.result === 2,
  "通配只看 pattern 的非 0 位：1110… 与 111T… 在前三位一致 → H2");

// 5. 面板位图语义回归：长度恒等于规则数（不是命中条数）
ok(k3.bitmap.length === RULES.length,
  "位图长度 = 规则数（3），固定按表序展示", k3.bitmap);

// 6. 无命中：tag=0 / 状态 T，面板应显示"无路由"
const { pool, cam } = buildMachine();
cam.load([]);
const m = cam.first("111T11111");
ok(m === null, "空表 → 无命中（面板显示「无命中」，tag 缺省 0）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  面板展示的命中集、优先级、tag、handler、位图与机器语义逐项对齐");
if (fail > 0) process.exit(1);