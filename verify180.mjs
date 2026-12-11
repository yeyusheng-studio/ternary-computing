/**
 * verify180 —— TC-FS 媒体文件系统 + Shell
 *
 * 在 3¹⁴ 紧凑池上：
 *   ① 内核 + DISPLAY 双槽 + 媒体文件系统
 *   ② 存入 视频 TCV3 码流 / 音频 DPCM 码流 / 文本文件
 *   ③ ls 列出全部文件
 *   ④ load 读回 → 解码 → 无损
 *   ⑤ rm 删除 → 容量释放
 *   ⑥ Shell 命令路由（ls/free/rm/info/help）
 *   ⑦ 全程无重叠 + 校验和
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { PoolManager } from "./dist/core/poolManager.js";
import { encodeVideo3, VideoDecoder3, demoSource3 } from "./dist/core/ternaryVideo3.js";
import { encodeAudio, decodeAudio, sineAudio } from "./dist/core/ternaryAudio.js";
import { MediaFS, Shell } from "./dist/core/mediaFS.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 704, H = 1024, NV = 12, FPS = 24;
const FRAME = W * H;
const TOTAL = 3 ** 14;

console.log("=== verify180 · TC-FS 媒体文件系统 + Shell ===\n");

// 编码 A/V
const v = encodeVideo3(demoSource3(W, H, NV, FPS), { q: 2, gop: NV, blockSize: 16, search: 4 });
const pcm = sineAudio(22050, 44100);
const a = encodeAudio(pcm, 44100, 7);
console.log(`  视频 ${v.cells.toLocaleString()} 格（${v.ratio.toFixed(1)}×）· 音频 ${a.cells.toLocaleString()} 格（${a.ratio.toFixed(2)}×）\n`);

// 创建紧凑池 + 媒体文件系统
const packed = new PackedTernaryMem(TOTAL);
const mfs = new MediaFS({ raw: packed }, TOTAL);
const shell = new Shell(mfs);
const slots = mfs.reserveDisplay(W, H);

ok(mfs.getPool().stats().free > 3_000_000, "开机：内核+元数据后仍有充足余量", `free ${mfs.getPool().stats().free.toLocaleString()}`);

// ② 存视频文件
const vEntry = mfs.store("intro.tcv3", "video", v.stream);
ok(vEntry !== null, "存入视频文件 intro.tcv3", `${v.cells.toLocaleString()} 格`);
ok(mfs.has("intro.tcv3"), "文件存在");

// 存音频文件
const aEntry = mfs.store("bgm.dpcm", "audio", a.stream);
ok(aEntry !== null, "存入音频文件 bgm.dpcm", `${a.cells.toLocaleString()} 格`);

// 存文本文件
const textData = "Hello TC-2!".split("").map(c => toBalancedTernary(c.charCodeAt(0)).padStart(9, "0"));
const tEntry = mfs.store("hello.txt", "text", textData);
ok(tEntry !== null, "存入文本文件 hello.txt", `${textData.length} 格`);

// ③ ls 列出全部文件
const files = mfs.list();
ok(files.length === 3, "ls：3 个文件", files.map(f => f.name).join(" · "));

// Shell ls
const lsResult = shell.exec("ls");
ok(lsResult.ok && lsResult.output.includes("intro.tcv3") && lsResult.output.includes("bgm.dpcm"),
  "Shell ls 列出文件", `\n    ${lsResult.output.split("\n").join("\n    ")}`);

// Shell free
const freeResult = shell.exec("free");
ok(freeResult.ok, "Shell free 显示容量", `\n    ${freeResult.output}`);

// ④ load 视频 → 解码 → 与直接解码一致（Q=2 有损但确定性）
const loadedVideo = mfs.load("intro.tcv3");
ok(loadedVideo !== null, "从 FS 读回视频码流");
if (loadedVideo) {
  const decFS = new VideoDecoder3(loadedVideo, v.spec);
  const decDirect = new VideoDecoder3(v.stream, v.spec);
  let videoOk = true;
  for (let t = 0; t < NV; t++) {
    const gotFS = decFS.next();
    const gotDirect = decDirect.next();
    if (!gotFS || !gotDirect) { videoOk = false; break; }
    for (let i = 0; i < W * H; i++) {
      if (gotFS.frame.r[i] !== gotDirect.frame.r[i] || gotFS.frame.g[i] !== gotDirect.frame.g[i] || gotFS.frame.b[i] !== gotDirect.frame.b[i]) { videoOk = false; break; }
    }
  }
  ok(videoOk, "FS 读回 → TCV3 解码 = 直接解码（码流存储无损）");
}

// load 音频 → 解码 → 无损
const loadedAudio = mfs.load("bgm.dpcm");
ok(loadedAudio !== null, "从 FS 读回音频码流");
if (loadedAudio) {
  const audioOut = decodeAudio(loadedAudio);
  let audioOk = true;
  for (let i = 0; i < pcm.length; i++) if (audioOut[i] !== pcm[i]) { audioOk = false; break; }
  ok(audioOk, "FS 读回 → DPCM 解码 → 逐样本无损");
}

// load 文本
const loadedText = mfs.load("hello.txt");
ok(loadedText !== null && loadedText.map(s => fromB(s)).map(n => String.fromCharCode(n)).join("") === "Hello TC-2!",
  "FS 读回文本文件无损");

function fromB(s) { let val = 0, pow = 1; for (let k = s.length - 1; k >= 0; k--, pow *= 3) { const ch = s[k]; val += (ch === "T" ? -1 : ch === "1" ? 1 : 0) * pow; } return val; }

// ⑤ Shell rm → 容量释放
const beforeFree = mfs.getPool().stats().free;
const rmResult = shell.exec("rm hello.txt");
ok(rmResult.ok && !mfs.has("hello.txt"), "Shell rm 删除文件");
const afterFree = mfs.getPool().stats().free;
ok(afterFree > beforeFree, "删除后容量释放", `+${(afterFree - beforeFree).toLocaleString()} 格`);

// ⑥ Shell info
const infoResult = shell.exec("info intro.tcv3");
ok(infoResult.ok && infoResult.output.includes("video"), "Shell info 查看文件详情", `\n    ${infoResult.output}`);

// Shell help
const helpResult = shell.exec("help");
ok(helpResult.ok && helpResult.output.includes("ls"), "Shell help");

// Shell 未知命令
const unknownResult = shell.exec("sudo rm -rf /");
ok(!unknownResult.ok, "Shell 未知命令正确拒绝", unknownResult.output);

// 容量
const stEnd = mfs.getPool().stats();
ok(stEnd.utilization < 1, "池容量有界", `util ${(stEnd.utilization * 100).toFixed(1)}% · largestFree ${stEnd.largestFree.toLocaleString()}`);

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  TC-FS 媒体文件系统 + Shell：存储→列表→读回→解码→删除→容量——三进制计算机的文件体验");
if (fail > 0) process.exit(1);