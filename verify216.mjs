/** verify216 —— 码流健康检查（熵模型变更后的哨兵）
 *
 * 由来（第 124 场事故）：第 120 场修 BinModel 死区（改概率更新公式），
 * 导致用旧公式编码的 demo 码流在新解码器下**静默解错**——
 * 实测 real.dpcm 解出 max|delta| = 128843（Int16 差分物理上限 65535），
 * 44 个样本越界，潜伏 4 场才被发现。
 *
 * 本验证的意义：算术编码的**模型必须编解码同版本**。任何熵模型改动后，
 * 跑这个文件即可立刻知道哪些存量码流失效，而不是等到播放时才发现画面/声音不对。
 *
 * 判据（全部是物理/格式层面的硬约束，不依赖"看起来对不对"）：
 *   · 音频：|delta| ≤ 65535（Int16 差分上限）· 峰值 ≤ 32768 · 非全零
 *   · 视频：像素 ∈ [-13, 13]（RGB27）· 非零像素占比 > 50%（真实内容）
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { decodeDeltas2 } from "./dist/core/ternaryAudio2.js";
import { createVideoDecoder } from "./dist/core/ternaryVideo4.js";

/* 仓库不含演示素材时优雅跳过（可用 gen-*.mjs 以自有素材生成） */
// SKIP_ASSET:demo/real-manifest.json
if (!existsSync("demo/real-manifest.json")) {
  console.log("⏭ SKIP：缺 demo/real-manifest.json");
  process.exit(0);
}
// SKIP_ASSET:demo/real.tcv3
if (!existsSync("demo/real.tcv3")) {
  console.log("⏭ SKIP：缺 demo/real.tcv3");
  process.exit(0);
}
// SKIP_ASSET:demo/real.dpcm
if (!existsSync("demo/real.dpcm")) {
  console.log("⏭ SKIP：缺 demo/real.dpcm");
  process.exit(0);
}
// SKIP_ASSET:demo/real.tcv3.v2
if (!existsSync("demo/real.tcv3.v2")) {
  console.log("⏭ SKIP：缺 demo/real.tcv3.v2");
  process.exit(0);
}
// SKIP_ASSET:demo/real.dpcm.v2
if (!existsSync("demo/real.dpcm.v2")) {
  console.log("⏭ SKIP：缺 demo/real.dpcm.v2");
  process.exit(0);
}


let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify216 · 码流健康检查 ===\n");

const AUDIO_CAP = 65535;      // Int16 差分物理上限
const PEAK_CAP = 32768;       // Int16 幅度上限
const RGB_LO = -13, RGB_HI = 13;

/* ---------- 音频码流 ---------- */
console.log("--- 音频码流（AT2）---");
const audioFiles = readdirSync("demo").filter(f => f.endsWith(".dpcm") && !f.endsWith(".bak"));
for (const f of audioFiles) {
  const path = `demo/${f}`;
  const cells = readFileSync(path, "utf8").trim().split(/\r?\n/).filter(Boolean);
  const deltas = decodeDeltas2(cells);
  let maxD = 0, peak = 0, nonZero = 0, acc = 0;
  for (let i = 0; i < deltas.length; i++) {
    const a = Math.abs(deltas[i]);
    if (a > maxD) maxD = a;
    acc += deltas[i];
    const p = Math.abs(Math.max(-32768, Math.min(32767, acc)));
    if (p > peak) peak = p;
    if (p > 100) nonZero++;
  }
  const okD = maxD <= AUDIO_CAP, okP = peak <= PEAK_CAP, okNZ = nonZero > deltas.length * 0.05;
  ok(okD && okP && okNZ,
    `${f}（${cells.length.toLocaleString()} 格 / ${deltas.length.toLocaleString()} 样本）`,
    `max|Δ|=${maxD}${okD ? "" : " ❌超限"} · 峰值=${peak}${okP ? "" : " ❌超限"} · 有声 ${(nonZero / deltas.length * 100).toFixed(0)}%`);
}

/* ---------- 视频码流 ---------- */
console.log("\n--- 视频码流（TCV4）---");
const videoFiles = readdirSync("demo").filter(f => f.endsWith(".tcv3") && !f.endsWith(".bak"));
for (const f of videoFiles) {
  const path = `demo/${f}`;
  const cells = readFileSync(path, "utf8").trim().split(/\r?\n/).filter(Boolean);
  let okDecode = true, err = "";
  let frames = 0, mn = 99, mx = -99, nonZero = 0, total = 0;
  try {
    const dec = createVideoDecoder(cells);
    for (;;) {
      const r = dec.next();
      if (!r) break;
      frames++;
      const fr = r.frame;
      for (let i = 0; i < fr.r.length; i++) {
        for (const v of [fr.r[i], fr.g[i], fr.b[i]]) {
          if (v < mn) mn = v;
          if (v > mx) mx = v;
          if (v !== 0) nonZero++;
          total++;
        }
      }
      if (frames > 200) break;   // 安全检查，避免异常文件跑太久
    }
  } catch (e) {
    okDecode = false;
    err = (e instanceof Error ? e.message : String(e)).slice(0, 80);
  }
  const okPix = mn >= RGB_LO && mx <= RGB_HI;
  const nz = total ? nonZero / total : 0;
  ok(okDecode && frames > 0 && okPix && nz > 0.5,
    `${f}（${cells.length.toLocaleString()} 格 / ${frames} 帧）`,
    okDecode
      ? `像素[${mn},${mx}]${okPix ? "" : " ❌越界"} · 非零 ${(nz * 100).toFixed(1)}%${nz > 0.5 ? "" : " ❌偏低"}`
      : `解码失败: ${err}`);
}

/* ---------- v2 与 v1 一致性 ---------- */
console.log("\n--- v2 落盘一致性 ---");
{
  const { decodeMedia2, isMedia2 } = await import("./dist/core/mediaFile2.js");
  const pairs = [
    ["demo/real.tcv3", "demo/real.tcv3.v2"],
    ["demo/real.dpcm", "demo/real.dpcm.v2"],
    ["demo/intro.tcv3", "demo/intro.tcv3.v2"],
    ["demo/bgm.dpcm", "demo/bgm.dpcm.v2"],
  ];
  for (const [v1, v2] of pairs) {
    if (!existsSync(v1) || !existsSync(v2)) { ok(false, `${v2} 缺失`); continue; }
    const txt = readFileSync(v1, "utf8").trim().split(/\r?\n/).filter(Boolean);
    const bin = new Uint8Array(readFileSync(v2));
    if (!isMedia2(bin)) { ok(false, `${v2} 魔数不符`); continue; }
    const fromBin = decodeMedia2(bin);
    const eq = fromBin.length === txt.length && fromBin.every((c, i) => c === txt[i]);
    ok(eq, `${v2} 与 ${v1} 逐格一致`, `${fromBin.length.toLocaleString()} 格`);
  }
}

/* ---------- manifest 与实况一致 ---------- */
console.log("\n--- manifest 一致性 ---");
{
  const mf = JSON.parse(readFileSync("demo/real-manifest.json", "utf8"));
  const vCells = readFileSync("demo/real.tcv3", "utf8").trim().split(/\r?\n/).length;
  const aCells = readFileSync("demo/real.dpcm", "utf8").trim().split(/\r?\n/).length;
  ok(mf.vCells === vCells, "vCells 与文件一致", `${vCells.toLocaleString()}`);
  ok(mf.aCells === aCells, "aCells 与文件一致", `${aCells.toLocaleString()}`);
  const v2 = mf.v2 ?? {};
  ok(v2.videoBytes === readFileSync("demo/real.tcv3.v2").length, "v2 视频体积记录一致");
  ok(v2.audioBytes === readFileSync("demo/real.dpcm.v2").length, "v2 音频体积记录一致");
}

/* ---------- 哨兵自检：故意用错模型，必须能被抓到 ---------- */
console.log("\n--- 哨兵自检（故意用错模型）---");
{
  const { BinModel } = await import("./dist/core/ternaryAC.js");
  const NEW = BinModel.prototype.update;
  // 错误模型：把更新步长改大（模拟"编解码模型不一致"）
  BinModel.prototype.update = function (bit) {
    if (bit === 0) this.p += (4096 - this.p) >> 2;
    else this.p -= this.p >> 2;
    if (this.p < 1) this.p = 1;
    if (this.p > 4095) this.p = 4095;
  };
  let caught = false, maxD = 0;
  try {
    const cells = readFileSync("demo/real.dpcm", "utf8").trim().split(/\r?\n/).slice(0, 5000);
    const d = decodeDeltas2(cells);
    for (const v of d) maxD = Math.max(maxD, Math.abs(v));
    caught = maxD > 65535;
  } catch { caught = true; }
  finally { BinModel.prototype.update = NEW; }
  ok(caught, "错误模型解码会被判据抓到", `max|Δ|=${maxD}${caught ? "（>65535）" : " ❌ 未抓到！"}`);

  // 恢复后应能正常解码（证明自检不留副作用）
  const d2 = decodeDeltas2(readFileSync("demo/real.dpcm", "utf8").trim().split(/\r?\n/).slice(0, 5000));
  let m2 = 0;
  for (const v of d2) m2 = Math.max(m2, Math.abs(v));
  ok(m2 <= 65535, "恢复后解码正常（自检无副作用）", `max|Δ|=${m2}`);
}

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  码流健康哨兵：熵模型改动后跑此文件，即可发现存量数据是否失效");
if (fail > 0) process.exit(1);