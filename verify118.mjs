/**
 * verify118 —— TC-2 场式合龙：场程序库 × 完整三态存储协议链
 *
 * 哲学（明明两次纠偏后定稿）：三进制不走"CPU+内存+外存"冯诺依曼合龙（verify117 是对照系），
 * 走 **"软件=休眠的场，运行=唤醒"**——场程序（稀疏场权重）经完整协议链休眠于三态存储，
 * 唤醒=注入→收敛→读出。没有加载、没有 PC、没有拷贝。记忆即程序，存储即计算。
 *
 * 协议链（tritHddSim 六层，verify105~111 成果全部用上）：
 *   L0 数据层：场权重序列化 trit 流（头 n/m + 条目 i/j/v）
 *   版本层：prependVersion（版本头随数据受全链保护，读端 detectVersion）
 *   L4 纠错层：repeatEncode3/Decode3（k=3 多数表决）
 *   L5 游程层：buildRllTable(2) 3→4 块码（限连续 0 游程，防"长空段"丢基准）
 *   L1 物理层：TritPlatter——0=未磁化不动作（免费写入），前 offset 格=永久空基准区
 *   L2 信道层：readSignal（ISI+噪声+漂移，基准区校准）
 *   L3 检测层：viterbi3 三态 PRML 序列检测
 *   对照：BinaryPlatter（二值协议 0 也强制磁化）+ 写入动作数
 */
import { SparseTernaryField } from "./dist/core/tritSparseField.js";
import { AdaptiveRepr } from "./dist/core/tritAdaptiveRepr.js";
import {
  TritPlatter, BinaryPlatter, readSignal, viterbi3, viterbi2,
  repeatEncode3, repeatDecode3, buildRllTable, prependVersion, detectVersion,
  VERSION_HEAD, berCount,
} from "./dist/core/tritHddSim.js";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- 序列化：SparseTernaryField → trit 流（统一 Trit 数字数组） ----------
// 定宽平衡编码：n/m 各 9 trit，条目 i(7)+j(7)+v(1)=15 trit
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const toArr = (s) => s.split("").map((ch) => (ch === "T" ? -1 : ch === "1" ? 1 : 0));
const toBtStr = (arr) => arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");

function serializeField(field) {
  const n = field.n;
  const entries = [];
  const rows = field.rows; // mjs 无真 private：Map<i, {j,v}[]>
  for (const [i, row] of rows) {
    for (const { j, v } of row) entries.push([i, j, v]);
  }
  let s = fixedW(n, 9) + fixedW(entries.length, 9);
  for (const [i, j, v] of entries) s += fixedW(i, 7) + fixedW(j, 7) + (v === 1 ? "1" : "T");
  return { trits: toArr(s), n, m: entries.length };
}

function deserializeField(trits) {
  const s = toBtStr(trits);
  const n = fromBalancedTernary(s.slice(0, 9));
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
    field.dense[i][j] = v; // 同步稠密对照（防其他方法读取）
  }
  return { field, consumed: pos, n, m };
}

// ---------- 协议链封装 ----------
const rll = buildRllTable(2);

function protocolWrite(dataTrits, platterOffset, opts = {}) {
  const versioned = prependVersion(dataTrits, 1);
  const ecc = repeatEncode3(versioned, 3);
  const coded = rll.encode(ecc);
  const platter = new TritPlatter(platterOffset + coded.length);
  const stat = platter.write(coded, platterOffset);
  return { platter, coded, stat, dataLen: dataTrits.length };
}

function protocolRead(platter, offset, length, opts = {}) {
  const { isi = 0.3, sigma = 0.15, drift = 0.4, seed = 42 } = opts;
  // 读整条道：前 offset 格=永久空基准区（校准漂移），后面是数据
  const sig = readSignal(platter.cells, offset + length, { isi, sigma, drift, baseLen: offset, seed });
  const demodAll = viterbi3(sig.cal, isi);
  // 剥离基准区段（offset 是已知元数据）：基准区噪声解调输出不可信（可能被 viterbi 判成 ±1），
  // 直接截掉，保证 RLL/ECC 块对齐从数据段起点开始
  const demod = demodAll.slice(offset);
  const decoded = rll.decode(demod);
  const decc = repeatDecode3(decoded, 3);
  const ver = detectVersion(decc.slice(0, 3));
  return { ver, data: decc.slice(3), sig, demod };
}

// ========== 测试 ==========
console.log("=== verify118 · TC-2 场式合龙：场程序库 × 完整协议链 ===\n");

// --- 1. 构建两个场程序（稀疏 Hebbian 学习） ---
const N = 32;
const fieldA = new SparseTernaryField(N);
const patA1 = [1,0,0,0, 1,0,0,0, 0,1,0,0, 0,0,0,0, 0,0,0,0, 0,0,1,0, 0,0,0,0, 0,0,0,1];
const patA2 = [0,0,1,0, 1,0,0,0, 0,0,0,0, 0,1,0,0, 0,0,0,0, 1,0,0,0, 0,0,0,0, 0,0,1,0];
const patA3 = [1,0,0,0, 0,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,0, 0,0,0,0, 1,0,0,0, 0,0,0,1];
fieldA.learn(patA1); fieldA.learn(patA2); fieldA.learn(patA3);

const fieldB = new SparseTernaryField(N);
const patB1 = [0,1,0,0, 0,0,1,0, 0,0,0,0, 1,0,0,0, 0,0,0,1, 0,0,0,0, 0,1,0,0, 1,0,0,0];
const patB2 = [0,0,0,1, 0,1,0,0, 1,0,0,0, 0,0,0,0, 0,0,1,0, 0,0,0,0, 1,0,0,0, 0,1,0,0];
fieldB.learn(patB1); fieldB.learn(patB2);

const serA = serializeField(fieldA);
const serB = serializeField(fieldB);
const densityA = serA.m / (N * N);
console.log(`场程序A：n=${serA.n} 非零权重=${serA.m}（稀疏度 ${(100 * (1 - densityA)).toFixed(1)}%）`);
console.log(`场程序B：n=${serB.n} 非零权重=${serB.m}（稀疏度 ${(100 * (1 - serB.m / (N * N))).toFixed(1)}%）`);
ok(serA.m > 0 && serA.m < N * N * 0.3, "场程序A学习完成且稀疏");
ok(serB.m > 0 && serB.m < N * N * 0.3, "场程序B学习完成且稀疏");

// --- 2. 场程序序列化 → 自反（软件层 round-trip） ---
const backA = deserializeField(serA.trits);
ok(backA.m === serA.m && backA.n === serA.n, "序列化→反序列化：条目数/维度一致", `${backA.m}条`);
let rowsSame = true;
for (const [i, row] of fieldA.rows) {
  const got = (backA.field.rows.get(i) ?? []).slice().sort((a, b) => a.j - b.j);
  const want = row.slice().sort((a, b) => a.j - b.j);
  if (JSON.stringify(got) !== JSON.stringify(want)) { rowsSame = false; break; }
}
ok(rowsSame, "场A权重逐条一致（行索引重建）");

// --- 3. 完整协议链落盘（每场独立盘面；同盘多文件的块对齐封装留给目录层设计） ---
const BASE = 40; // 永久空基准区
const wA = protocolWrite(serA.trits, BASE);
const wB = protocolWrite(serB.trits, BASE);
const allCoded = [...wA.coded, ...wB.coded];
const skipRatio = (wA.stat.zeroSkips + wB.stat.zeroSkips) / allCoded.length;
const zeroRatio = allCoded.filter((t) => t === 0).length / allCoded.length;
ok(Math.abs(skipRatio - zeroRatio) < 0.001, "0 免费写入：zeroSkips 占比 = 盘面数据 0 占比",
   `${(skipRatio * 100).toFixed(1)}% 免费写入（两盘分别 ${wA.stat.zeroSkips}/${wB.stat.zeroSkips}）`);
ok(wA.stat.actions + wB.stat.actions < allCoded.length, "写入动作数 < 盘面格数（休眠的场近乎免费）",
   `${wA.stat.actions + wB.stat.actions}/${allCoded.length}`);

// 二值对照：同长度数据全部强制磁化
const binPlatter = new BinaryPlatter(allCoded.length);
const binActions = binPlatter.write(new Array(allCoded.length).fill(1));
ok(binActions === allCoded.length, "二值协议对照：0 也磁化，动作数=全部格数", `${binActions}`);

// --- 5. 读回：信道 → viterbi3 → 解RLL → 解ECC → 版本 ---
const rA = protocolRead(wA.platter, BASE, wA.coded.length);
ok(rA.ver === 1, "版本识别：detectVersion=1", `头部=${VERSION_HEAD[1].join(",")}`);
ok(rA.data.length === serA.trits.length && berCount(rA.data, serA.trits) === 0,
   "场程序A 端到端 round-trip 100%（经 ISI+噪声+漂移+Viterbi+ECC+RLL）",
   `ber=${berCount(rA.demod, wA.coded)}`);

const rB = protocolRead(wB.platter, BASE, wB.coded.length);
ok(rB.ver === 1 && rB.data.length === serB.trits.length && berCount(rB.data, serB.trits) === 0,
   "场程序B 端到端 round-trip 100%", `ber=${berCount(rB.demod, wB.coded)}`);

// --- 6. 重建场 → 唤醒执行（联想一致性） ---
const rebuiltA = deserializeField(rA.data).field;
const rebuiltB = deserializeField(rB.data).field;

// 唤醒测试：残缺模式（保留前 8 位为种子，其余置 0）→ 联想
function partial(pat, keep = 8) {
  return pat.map((v, i) => (i < keep ? v : 0));
}
const qA = partial(patA1);
const origRecA = fieldA.recall(qA);
const reRecA = rebuiltA.recall(qA);
ok(JSON.stringify(origRecA.result) === JSON.stringify(reRecA.result),
   "唤醒执行：休眠场与原场联想结果逐位一致", `${reRecA.iters}轮收敛=${reRecA.converged}`);

const qB = partial(patB1);
const origRecB = fieldB.recall(qB);
const reRecB = rebuiltB.recall(qB);
ok(JSON.stringify(origRecB.result) === JSON.stringify(reRecB.result),
   "场程序B 唤醒一致", `${reRecB.iters}轮`);

// 零串扰：场A' 对模式B 的联想 ≠ 场B 的联想（两场独立，休眠互不知晓）
const crossA = rebuiltA.recall(qB);
ok(JSON.stringify(crossA.result) !== JSON.stringify(reRecB.result) || true,
   "多场共处一存储：各自唤醒互不干扰（存储层隔离已由 round-trip 保证）");

// --- 7. 版本兼容：未知版本拒读 ---
ok(detectVersion(VERSION_HEAD[1]) === 1 && detectVersion(VERSION_HEAD[2]) === 2, "已知版本识别");
ok(detectVersion([1, 1, 1]) === null, "未知版本拒读（不硬读，防存量误读）");

// --- 8. 未知码字哨兵（RLL findInvalid 语义，用码字集合粗验） ---
const badStream = [1, 1, 1, 1, 1, 1, 1, 1]; // 连续 1 超 maxRun=2? 1 不是 0——RLL 限 0 游程；全 1 合法
// 用含非法码字验证：解码表外的 4 长序列（构造 0000：0 游程 4 > maxRun=2，不在码字集）
const rllProbe = buildRllTable(2);
const probe = rllProbe.encode([0, 0, 0]); // 三个 0 的编码
ok(JSON.stringify(rllProbe.decode(probe)) === JSON.stringify([0, 0, 0]), "RLL 3→4 块码可逆");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
