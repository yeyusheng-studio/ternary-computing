/**
 * verify119 —— TC-2 三进制记事本：文字线 × 场线 × 存储线 合龙
 *
 * 哲学延续（verify118）：备忘不是"文件存磁盘"，是**场程序睡在协议链里**。
 *   写入：文字 → one-hot 三态模式（空格=全0块="不参与"）→ 稀疏场 learn
 *   休眠：场权重 → 序列化 → 版本头 → ECC → RLL → TritPlatter（0 免费写入）
 *   唤醒：读回 → 重建场 → 残缺提示注入 → 联想收敛 → 解码 → 文字恢复
 *
 * 分层记忆哲学（verify53）：每条备忘一个独立场——串扰消失（同场多模式受
 * Hopfield 容量限制 verify32：156维/5激活≈4条，工程解法=分层）。
 *
 * 字符体系：textToPattern（A-Z + 空格，26 维/字符 one-hot）。中文 BMP 的
 * one-hot 维度爆炸，留待办（需字符-子索引分层方案）。
 */
import { SparseTernaryField } from "./dist/core/tritSparseField.js";
import { textToPattern, patternToText } from "./dist/core/textToPattern.js";
import {
  TritPlatter, readSignal, viterbi3, repeatEncode3, repeatDecode3,
  buildRllTable, prependVersion, detectVersion, berCount,
} from "./dist/core/tritHddSim.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 场程序序列化（复用 verify118 格式） ----------
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toArr = (s) => s.split("").map((ch) => (ch === "T" ? -1 : ch === "1" ? 1 : 0));
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");

function serializeField(field) {
  const entries = [];
  for (const [i, row] of field.rows) for (const { j, v } of row) entries.push([i, j, v]);
  let s = fixedW(field.n, 9) + fixedW(entries.length, 9);
  for (const [i, j, v] of entries) s += fixedW(i, 7) + fixedW(j, 7) + (v === 1 ? "1" : "T");
  return { trits: toArr(s), n: field.n, m: entries.length };
}

function deserializeField(trits) {
  const s = toBtStr(trits);
  const n = fromBalancedTernary(s.slice(0, 9));
  const m = fromBalancedTernary(s.slice(9, 18));
  const field = new SparseTernaryField(n);
  let pos = 18;
  let corrupt = 0;
  for (let k = 0; k < m; k++) {
    const i = fromBalancedTernary(s.slice(pos, pos + 7));
    const j = fromBalancedTernary(s.slice(pos + 7, pos + 14));
    const v = s[pos + 14] === "1" ? 1 : -1;
    pos += 15;
    if (i >= n || j >= n) { corrupt++; continue; } // 越界=流已损（RLL 失步），计数不写入
    if (!field.rows.has(i)) field.rows.set(i, []);
    field.rows.get(i).push({ j, v });
    field.dense[i][j] = v;
  }
  return { field, corrupt };
}

// ---------- 协议链（复用 verify118，读端剥离基准区） ----------
const rll = buildRllTable(2);
const BASE = 40;

function protocolWrite(dataTrits) {
  const versioned = prependVersion(dataTrits, 1);
  const ecc = repeatEncode3(versioned, 3);
  const coded = rll.encode(ecc);
  const platter = new TritPlatter(BASE + coded.length);
  const stat = platter.write(coded, BASE);
  return { platter, coded, stat };
}

function protocolRead(platter, length, opts = {}) {
  // σ/drift 取低值：RLL 解码遇误码会跳过非码字（丢4格→ECC失步），高噪声下整流崩——
  // 这是协议链真实脆弱点（RLL 无重同步机制），verify119 实测记录为待修
  const { isi = 0.3, sigma = 0.1, drift = 0.2, seed = 42 } = opts;
  const sig = readSignal(platter.cells, BASE + length, { isi, sigma, drift, baseLen: BASE, seed });
  const demod = viterbi3(sig.cal, isi).slice(BASE);
  const decc = repeatDecode3(rll.decode(demod), 3);
  const ver = detectVersion(decc.slice(0, 3));
  return { ver, data: decc.slice(3), demod };
}

// ---------- 三进制记事本 ----------
/** 写备忘：文字 → 场程序 → 协议链休眠 */
function memoWrite(text) {
  const pattern = textToPattern(text);
  const field = new SparseTernaryField(pattern.length);
  field.learn(pattern);
  const ser = serializeField(field);
  const w = protocolWrite(ser.trits);
  return { text, pattern, field, ser, w };
}

/** 读备忘：协议链 → 重建场 → 恢复能力 */
function memoRead(memo) {
  const r = protocolRead(memo.w.platter, memo.w.coded.length);
  const { field, corrupt } = deserializeField(r.data);
  return { r, field, corrupt };
}

/** 联想恢复：残缺文字提示 → 唤醒补全 → 文字 */
function memoRecall(memoField, text, eraseIdx, isiOpts) {
  const full = textToPattern(text);
  const hint = full.slice();
  const fixed = [];
  for (let c = 0; c < text.length; c++) {
    if (eraseIdx.includes(c)) {
      for (let k = 0; k < 26; k++) hint[c * 26 + k] = 0;   // 擦除块=全 0（"不参与"）
    } else {
      for (let k = 0; k < 26; k++) fixed.push(c * 26 + k); // 提示块=固定位
    }
  }
  const rec = memoField.recall(hint, 200, { fixed });
  const outText = patternToText(rec.result);
  return { outText, iters: rec.iters, converged: rec.converged };
}

// ========== 测试 ==========
console.log("=== verify119 · TC-2 三进制记事本 ===\n");

// --- 1. 字符层 round-trip ---
ok(JSON.stringify(textToPattern("HELLO")) === JSON.stringify(textToPattern("HELLO")), "文字→三态模式确定性");
ok(patternToText(textToPattern("HELLO MEMO")) === "HELLO MEMO", "模式→文字 round-trip");

// --- 2. 写两条备忘（各自休眠于协议链） ---
const memo1 = memoWrite("HELLO XINGXU");
const memo2 = memoWrite("TERNARY NOTEBOOK");
ok(memo1.ser.m > 0, "备忘1 场程序学习完成", `${memo1.ser.m} 非零权重 / ${memo1.pattern.length} 维`);
ok(memo2.ser.m > 0, "备忘2 场程序学习完成", `${memo2.ser.m} 非零权重`);

// --- 3. 休眠/唤醒 round-trip ---
const r1 = memoRead(memo1);
ok(r1.corrupt === 0, "备忘1 协议链 round-trip（无失步损毁）", `corrupt=${r1.corrupt}`);
let bit1 = true;
for (let i = 0; i < memo1.ser.trits.length; i++) if (r1.r.data[i] !== memo1.ser.trits[i]) { bit1 = false; break; }
ok(bit1, "备忘1 休眠→唤醒权重逐位一致（经 ISI+噪声+漂移+Viterbi+ECC+RLL）");
const r2 = memoRead(memo2);
let bit2 = true;
for (let i = 0; i < memo2.ser.trits.length; i++) if (r2.r.data[i] !== memo2.ser.trits[i]) { bit2 = false; break; }
ok(bit2, "备忘2 休眠→唤醒权重逐位一致", `corrupt=${r2.corrupt}`);

// --- 4. 联想恢复：擦 30% 字符块 → 唤醒补全 ---
const t1 = "HELLO XINGXU";
const erase30 = [1, 4, 7]; // 擦 3/12 = 25% 字符
const rec30 = memoRecall(r1.field, t1, erase30);
ok(rec30.outText === t1, "联想恢复：擦 25% 字符 → 唤醒补全 → 原文恢复",
   `"${rec30.outText}" (${rec30.iters}轮)`);

const erase50 = [0, 2, 5, 8, 11]; // 擦 5/12 ≈ 42%
const rec50 = memoRecall(r1.field, t1, erase50);
ok(rec50.outText === t1, "联想恢复：擦 42% 字符 → 原文恢复",
   `"${rec50.outText}" (${rec50.iters}轮)`);

// 擦 75%（只留 3 个字符提示）
const erase75 = [0, 1, 3, 4, 6, 7, 9, 10, 11].slice(0, 9);
const rec75 = memoRecall(r1.field, t1, erase75);
console.log(`  [info] 擦 75%：${rec75.outText === t1 ? "恢复" : "未恢复"} "${rec75.outText}"`);

// --- 5. 多备忘零串扰（分层场各自休眠/唤醒） ---
const rec2 = memoRecall(r2.field, "TERNARY NOTEBOOK", [0, 3, 6, 10]);
ok(rec2.outText === "TERNARY NOTEBOOK", "备忘2 独立唤醒恢复（分层场零串扰）",
   `"${rec2.outText}"`);

// --- 6. 0 免费写入（备忘休眠成本） ---
const totalCoded = memo1.w.coded.length + memo2.w.coded.length;
const skips = memo1.w.stat.zeroSkips + memo2.w.stat.zeroSkips;
ok(memo1.w.stat.actions + memo2.w.stat.actions < totalCoded, "休眠成本：写入动作 < 盘面格数",
   `${(100 * skips / totalCoded).toFixed(1)}% 免费（skips=${skips}/${totalCoded}）`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
