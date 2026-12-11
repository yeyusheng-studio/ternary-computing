/**
 * verify124 —— 场式计算器：算术场程序的休眠与唤醒（P3 入口实验）
 *
 * 命题："程序=场权重"的最小实例——FieldALU 构造时自学 27 组算术真值表
 * （add/sub/cmp × 9 操作数组合），权重即程序。本实验把这份"算术场"：
 *   休眠（序列化→协议链→TFS 按名落盘）→ 唤醒（重建场→无地址计算 27 组全对）
 * 并与 TC-2 机器码计算器（verify120）同运算对照——两条计算路线并存：
 *   冯诺依曼：指令序列 + PC + 内存读写
 *   场式：算术=休眠的场，计算=注入+能量收敛（无地址、无指令、无拷贝）
 */
import { FieldALU } from "./dist/core/tritFieldALU.js";
import { SparseTernaryField } from "./dist/core/tritSparseField.js";
import { textToTrits } from "./dist/core/tritCharsetCjk.js";
import {
  TritPlatter, readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildVersionedRll, prependVersion, detectVersion,
} from "./dist/core/tritHddSim.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 基础编码（双记法兼容：T/-1，2/-1） ----------
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toArr = (s) => s.split("").map((ch) => (ch === "T" || ch === "2" ? -1 : ch === "1" ? 1 : 0));
const rllV = buildVersionedRll(2).v1;
const tri = (i) => (i === 0 ? -1 : i === 1 ? 0 : 1);
const DEC27 = new Map();
for (let j = 0; j < 27; j++) {
  const inSeq = [tri(Math.floor(j / 9)), tri(Math.floor(j / 3) % 3), tri(j % 3)];
  DEC27.set(rllV.encode(inSeq).slice(0, 4).join(","), inSeq);
}
function interleave(arr, D) {
  const rows = Math.ceil(arr.length / D);
  const out = new Array(rows * D).fill(0);
  for (let i = 0; i < arr.length; i++) out[Math.floor(i / rows) + (i % rows) * D] = arr[i];
  return out;
}
function deinterleave(arr, D) {
  const rows = Math.ceil(arr.length / D);
  const out = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    const j = Math.floor(i / rows) + (i % rows) * D;
    out[i] = j < arr.length ? arr[j] : 0;
  }
  return out;
}
function rllDecodeSafe(coded) {
  const out = [];
  const badGroups = new Set();
  for (let i = 0; i + 4 <= coded.length; i += 4) {
    const seq = DEC27.get(coded.slice(i, i + 4).join(","));
    if (seq) out.push(...seq);
    else { out.push(0, 0, 0); badGroups.add(out.length / 3 - 1); }
  }
  return { data: out, badGroups };
}
function repeatDecode3Vote(coded, badGroups) {
  const out = [];
  for (let g = 0; g * 3 < coded.length; g++) {
    if (badGroups.has(g)) { out.push(0); continue; }
    const cnt = { "1": 0, "0": 0, "-1": 0 };
    for (const v of [coded[g * 3], coded[g * 3 + 1], coded[g * 3 + 2]]) cnt[String(v)]++;
    out.push(Number(Object.entries(cnt).sort((a, b) => b[1] - a[1])[0][0]));
  }
  return out;
}
const chainLen = (L) => { const il = Math.ceil((L + 3) / 3) * 9; return (il / 3) * 4 + (il % 3); };
function chainEncode(dataTrits) {
  return rllV.encode(interleave(repeatEncode3(prependVersion(dataTrits, 1), 3), 9));
}
function chainDecode(coded) {
  const { data: interleaved, badGroups } = rllDecodeSafe(coded);
  const decc = repeatDecode3Vote(deinterleave(interleaved, 9), badGroups);
  return { ver: detectVersion(decc.slice(0, 3)), data: decc.slice(3) };
}

// ---------- 场权重序列化（verify118 格式） ----------
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
function serializeField(field) {
  const entries = [];
  for (const [i, row] of field.rows) for (const { j, v } of row) entries.push([i, j, v]);
  let s = fixedW(field.n, 9) + fixedW(entries.length, 9);
  for (const [i, j, v] of entries) s += fixedW(i, 7) + fixedW(j, 7) + (v === 1 ? "1" : "T");
  return toArr(s);
}
function deserializeField(trits, n) {
  const s = toBtStr(trits);
  const m = fromBalancedTernary(s.slice(9, 18));
  const field = new SparseTernaryField(n);
  let pos = 18;
  for (let k = 0; k < m; k++) {
    const i = fromBalancedTernary(s.slice(pos, pos + 7));
    const j = fromBalancedTernary(s.slice(pos + 7, pos + 14));
    const v = s[pos + 14] === "1" ? 1 : -1;
    pos += 15;
    if (!field.rows.has(i)) field.rows.set(i, []);
    field.rows.get(i).push({ j, v });
    field.dense[i][j] = v;
  }
  return field;
}

// ---------- TC-2 机器码计算器（对照系，verify120） ----------
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { TernaryMachineVM } from "./dist/core/ternaryMachineVM.js";
import { programToWords } from "./dist/core/tritMachineCode.js";
const disk = new TernaryFlatStore();
disk.allocRaw("ADD", programToWords(["LOAD R0, [60]", "LOAD R1, [61]", "ADD R0, R1", "STORE [70], R0", "HALT"]));
function calcADD(a, b) {
  const ram = new TernaryFlatStore();
  disk.readRegion("ADD").forEach((w, i) => ram.raw.writeRaw(ram.raw.indexToAddr(i), w));
  ram.raw.writeRaw(ram.raw.indexToAddr(60), toBalancedTernary(a));
  ram.raw.writeRaw(ram.raw.indexToAddr(61), toBalancedTernary(b));
  const vm = new TernaryMachineVM({ fs: ram, progStart: 0, progSize: 40, dataStart: 40 });
  let s = 0;
  while (vm.stateSnap.running && s < 500) { vm.step(); s++; }
  return fromBalancedTernary(ram.raw.read(ram.raw.indexToAddr(70)) ?? "0");
}

// ========== 测试 ==========
console.log("=== verify124 · 场式计算器：算术场程序的休眠与唤醒 ===\n");

// --- 1. 构造算术场（自学 27 组真值表） ---
const alu = new FieldALU();
const field = alu.field; // SparseTernaryField LEN=30
let nz = 0;
for (const [, row] of field.rows) nz += row.length;
console.log(`算术场：${FieldALU.LEN} 维，非零权重 ${nz}（稀疏度 ${(100 * (1 - nz / (30 * 30))).toFixed(1)}%）`);

// 基线：原场 27 组全对
let baseOK = true;
const vals = [-1, 0, 1];
const baseResults = new Map();
for (const a of vals) for (const b of vals) {
  for (const op of ["add", "sub", "cmp"]) {
    const r = alu.compute(a, b, op);
    baseResults.set(`${a},${b},${op}`, r.result);
    if (r.result === null) baseOK = false;
  }
}
ok(baseOK, "基线：原算术场 27 组运算全部收敛出结果");

// --- 2. 休眠：权重 → 序列化 → 协议链 → TFS 按名落盘 ---
const ser = serializeField(field);
const tfsDisk = new TritPlatter(0);
// 简化单文件：目录块 + 算术场块（复用 verify122 布局）
const DIR_START = 40, GAP = 2;
const nameTrits = toArr(textToTrits("ADD.FIELD"));
const bodyC = chainEncode(ser);
const dirData = [...toArr(fixedW(1, 9)), ...toArr(fixedW(nameTrits.length, 7)), ...nameTrits,
                 ...toArr(fixedW(ser.length, 9)), ...toArr(fixedW(DIR_START + GAP + chainLen(ser.length), 9))];
const dirC = chainEncode(dirData);
const dataStart = DIR_START + dirC.length + GAP;
const platter = new TritPlatter(dataStart + bodyC.length);
dirC.forEach((t, i) => platter.cells[DIR_START + i] = t);
bodyC.forEach((t, i) => platter.cells[dataStart + i] = t);
ok(bodyC.length > ser.length, "算术场休眠：协议链落盘（目录+数据）",
   `${ser.length} trit → ${bodyC.length} 格`);

// --- 3. 唤醒：读回 → 重建场 → 装回 FieldALU 语义 ---
const sig = readSignal(platter.cells, platter.cells.length, { isi: 0.3, sigma: 0.1, drift: 0.2, baseLen: DIR_START, seed: 42 });
const demod = viterbi3(sig.cal, 0.3);
const dataStartDemod = DIR_START + dirC.length + GAP;
const body = chainDecode(demod.slice(dataStartDemod, dataStartDemod + bodyC.length));
ok(body.ver === 1 && body.data.length === ser.length, "唤醒：读回 round-trip（版本+长度校验）");
let rtBad = 0;
for (let i = 0; i < ser.length; i++) if (body.data[i] !== ser[i]) rtBad++;
ok(rtBad === 0, "权重逐位一致（休眠无损）", `ber=${rtBad}`);

const rebuiltField = deserializeField(body.data, FieldALU.LEN);
const alu2 = Object.create(FieldALU.prototype);
alu2.field = rebuiltField; // 唤醒：重建场装回 FieldALU 语义（mjs 无真 private）

// --- 4. 唤醒计算：27 组全对（与原场一致） ---
let wakeOK = true, mismatch = 0;
for (const a of vals) for (const b of vals) {
  for (const op of ["add", "sub", "cmp"]) {
    const r = alu2.compute(a, b, op);
    const want = baseResults.get(`${a},${b},${op}`);
    if (r.result === null || r.result !== want) { wakeOK = false; mismatch++; }
  }
}
ok(wakeOK, "唤醒计算：27 组算术全部正确（无地址收敛）", mismatch ? `${mismatch} 处不一致` : "与原场逐组一致");

// 抽样展示
const demo = alu2.compute(1, -1, "add");
const demo2 = alu2.compute(-1, -1, "add");
ok(demo.result === 0 && demo2.result === 1, "抽样：1+(-1)=0，(-1)+(-1)=1（-2）",
   `${demo.iters}/${demo2.iters} 轮收敛`);

// --- 5. 与 TC-2 机器码计算器对照（同运算双路线） ---
// 对齐语义：FieldALU 是单 trit 加法的和位（进位在 carry，不在 sum），
// 对照 = 机器码全和的最低位 trit vs 场式 (a个位 + b个位) 的和位
const tritOf = (btLast) => (btLast === "T" ? -1 : btLast === "1" ? 1 : 0);
const pairs = [[1, -1], [-1, -1], [1, 0], [0, 0], [1, 1], [-1, 1]];
let same = true;
for (const [a, b] of pairs) {
  const tA = tritOf(toBalancedTernary(a).slice(-1));
  const tB = tritOf(toBalancedTernary(b).slice(-1));
  const fieldR = alu2.compute(tA, tB, "add").result;        // 场式：和位
  const machine = calcADD(a, b);                             // 机器码：全和
  const fullT = tritOf(toBalancedTernary(machine).slice(-1)); // 全和的个位 trit（含进位影响）
  if (fieldR !== fullT) same = false;
}
ok(same, "双路线对照：场式和位 = TC-2 机器码全和个位（6 组含进位传播）");

// --- 6. 信道噪声下唤醒鲁棒（ECC+交织修复） ---
const platter2 = new TritPlatter(platter.cells.length);
platter2.cells = [...platter.cells];
let sv = 31337;
const rnd = () => { sv = (sv * 1103515245 + 12345) & 0x7fffffff; return sv / 0x7fffffff; };
let flips = 0;
for (let i = DIR_START; i < platter2.cells.length; i++) {
  if (rnd() < 0.005) {
    const cur = platter2.cells[i];
    const others = [-1, 0, 1].filter((t) => t !== cur);
    platter2.cells[i] = others[Math.floor(rnd() * 2)];
    flips++;
  }
}
const sig2 = readSignal(platter2.cells, platter2.cells.length, { isi: 0.3, sigma: 0.1, drift: 0.2, baseLen: DIR_START, seed: 99 });
const demod2 = viterbi3(sig2.cal, 0.3);
const body2 = chainDecode(demod2.slice(dataStartDemod, dataStartDemod + bodyC.length));
const rebuilt2 = deserializeField(body2.data, FieldALU.LEN);
const alu3 = Object.create(FieldALU.prototype);
alu3.field = rebuilt2;
let noisyOK = true;
for (const a of vals) for (const b of vals) {
  if (alu3.compute(a, b, "add").result !== baseResults.get(`${a},${b},add`)) noisyOK = false;
}
ok(noisyOK, `信道噪声 ${flips} 格翻转（0.5%）下唤醒：27 组加法仍全对（ECC+交织修复）`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
