/**
 * CamPanel —— TC-2 三态 CAM · 无地址派发可视化
 *
 * 展示：CAM 规则表（0=通配位高亮）、键输入、并行命中（位图/优先级）、
 * 机器码派发轨迹（写键 → CAM 匹配 → 读 tag → JMPR → handler）。
 * 代码里没有地址计算——跳转目标由内容匹配产生。
 */

import { TernaryFlatStore } from "../core/ternaryFlatStore.js";
import { TernaryMachineVM } from "../core/ternaryMachineVM.js";
import { TernaryCam } from "../core/ternaryCam.js";
import { assemble } from "../core/tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "../core/ternary.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

const L = {
  keysrc: 3000, camkey: 3001, camtag: 3002, camstatus: 3003, result: 3010,
  camAt: 2000, camSlots: 8,
};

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

interface Rule { pattern: string; tag: number; name: string }
const RULES: Rule[] = [
  { pattern: "111T00000", tag: H1, name: "H1 · 前缀 111T" },
  { pattern: "111000000", tag: H2, name: "H2 · 前缀 111" },
  { pattern: "000000000", tag: H3, name: "H3 · 默认（全通配）" },
];

function buildMachine() {
  const pool = new TernaryFlatStore(8);
  for (let i = 0; i < A.words.length; i++) pool.raw.writeRawAt(i, A.words[i]);
  const cam = new TernaryCam(pool, L.camAt, L.camSlots);
  cam.load(RULES.map((r) => ({ pattern: r.pattern, tag: r.tag })));
  return { pool, cam };
}

/** 展示 pattern：0 标成通配（淡色），1/T 保留 */
function patternHtml(p: string): string {
  return [...p].map((c) =>
    c === "0" ? `<span style="color:#3d4b5c;">·</span>` : `<b style="color:#58a6ff;">${c}</b>`
  ).join("");
}

function renderTable(highlight: number[]): void {
  const rows = RULES.map((r, i) => {
    const hit = highlight.includes(i);
    return `<tr style="${hit ? "background:rgba(63,185,80,.12);" : ""}">
      <td>${i}</td>
      <td style="font-family:Consolas,monospace; letter-spacing:2px;">${patternHtml(r.pattern)}</td>
      <td>${r.tag}</td>
      <td>${r.name}</td>
      <td>${hit ? "✅ 命中" : ""}</td></tr>`;
  }).join("");
  $("cam-table").innerHTML =
    `<table><tr><th>#</th><th>pattern（·=通配）</th><th>tag</th><th>目标</th><th></th></tr>${rows}</table>`;
}

function status(s: string): void { $("cam-status").textContent = s; }

function dispatch(keyTrits: string): void {
  const key = keyTrits.trim().toUpperCase();
  if (!/^[T01]{1,9}$/.test(key)) { status("❌ 键需为 1~9 个 T/0/1"); return; }
  const { pool, cam } = buildMachine();
  pool.raw.writeRawAt(L.keysrc, toBalancedTernary(fromBalancedTernary(key)));
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
  let lastKey: string | null = null;
  let matches: Array<{ index: number; tag: number }> = [];
  const trace: string[] = [];
  let steps = 0;
  while (vm.stateSnap.running && steps++ < 200) {
    const r = vm.step();
    if (!r.ok) { status(`❌ ${r.msg}`); return; }
    trace.push(`${vm.stateSnap.pc}: ${r.line}`);
    const cur = pool.raw.readAt(L.camkey);
    if (cur !== lastKey) {
      lastKey = cur;
      matches = cam.search(cur ?? "0");
      const m = matches.length ? matches[0] : null;
      pool.raw.writeRawAt(L.camtag, toBalancedTernary(m ? m.tag : 0));
      pool.raw.writeRawAt(L.camstatus, m ? "1" : "T");
    }
  }
  const result = fromBalancedTernary(pool.raw.readAt(L.result) ?? "0");
  const tag = fromBalancedTernary(pool.raw.readAt(L.camtag) ?? "0");
  const idx = matches.map((m) => m.index);
  renderTable(idx);
  const winner = matches.length ? RULES[matches[0].index] : null;
  const bitmap = RULES.map((_, i) => (idx.includes(i) ? "●" : "○")).join("");
  $("cam-out").innerHTML =
    `<b>键</b> ${key.padStart(9, "·")} → 命中 ${matches.length} 条 ${matches.length ? "（" + idx.join(",") + "）" : ""}<br>` +
    `<b>优先级</b> ${winner ? winner.name : "无命中"} → <b>tag=${tag}</b> → 执行 ${winner ? winner.name.split(" ")[0] : "—"}（RESULT=${result}）<br>` +
    `<span class="dim">位图 ${bitmap}（按表序，●=命中） · ${steps} 条指令</span>`;
  status(`已派发 ${key} · ${matches.length} 条命中 · ${winner ? winner.name.split(" ")[0] : "无路由"}`);
  $("cam-trace").innerHTML = trace.slice(-12).reverse().map((t) => `<div>${t}</div>`).join("");
}

function boot(): void {
  status("就绪——输入键或点「派发」");
  renderTable([]);
  $("cam-out").textContent = "—";
  $("cam-trace").innerHTML = "";
}

(window as unknown as Record<string, unknown>).camBoot = boot;
(window as unknown as Record<string, unknown>).camDispatch = dispatch;
(window as unknown as Record<string, unknown>).camGo = () =>
  dispatch(($("cam-key") as HTMLInputElement).value || "111T11111");
(window as unknown as Record<string, unknown>).camRandom = () => {
  const digits = "T01";
  let k = "";
  for (let i = 0; i < 9; i++) k += digits[Math.floor(Math.random() * 3)];
  ($("cam-key") as HTMLInputElement).value = k;
  dispatch(k);
};
(window as unknown as Record<string, unknown>).camPreset = (k: string) => {
  ($("cam-key") as HTMLInputElement).value = k;
  dispatch(k);
};

boot();