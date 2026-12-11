/**
 * verify181 —— Shell 媒体播放：完整命令行控制 A/V 播放
 *
 * Shell 命令演示完整媒体流程：
 *   ls → play video → tick (decode) → play audio → tick → stop → status
 * Shell 是用户与 TC-2 全部子系统（FS + 解码器 + 池）的统一接口。
 */
import { TernaryFlatStore } from "./dist/core/ternaryFlatStore.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { encodeVideo3, VideoDecoder3, demoSource3 } from "./dist/core/ternaryVideo3.js";
import { encodeAudio, decodeAudio, sineAudio } from "./dist/core/ternaryAudio.js";
import { MediaFS, Shell } from "./dist/core/mediaFS.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

const W = 704, H = 1024, NV = 12, FPS = 24;
const SR = 44100, NA = 22050;
const TOTAL = 3 ** 14;

console.log("=== verify181 · Shell 媒体播放命令 ===\n");

// 编码 A/V
const v = encodeVideo3(demoSource3(W, H, NV, FPS), { q: 2, gop: NV, blockSize: 16, search: 4 });
const pcm = sineAudio(NA, SR);
const a = encodeAudio(pcm, SR, 7);

// 创建紧凑池 + MediaFS + Shell
const packed = new PackedTernaryMem(TOTAL);
const mfs = new MediaFS({ raw: packed }, TOTAL);
const shell = new Shell(mfs);

// 注册视频解码器（Shell play video 时使用）
const streamVideo = v.stream;
const dec = new VideoDecoder3(streamVideo, v.spec);
shell.registerVideoDec({ next: () => dec.next() });
// 注册音频数据
shell.registerAudioData(pcm);

// Shell: 存文件
mfs.store("video.tcv3", "video", v.stream);
mfs.store("audio.dpcm", "audio", a.stream);

// ① ls 列出文件
const ls = shell.exec("ls");
ok(ls.ok && ls.output.includes("video.tcv3") && ls.output.includes("audio.dpcm"), "Shell ls 列出 A/V 文件");

// ② play video
const playV = shell.exec("play video.tcv3");
ok(playV.ok && playV.output.includes("播放视频"), "Shell play video");

// ③ tick 解码帧
let frames = 0;
for (let f = 0; f < NV; f++) {
  const tick = shell.exec("tick");
  if (tick.ok) frames++;
}
ok(frames === NV, "Shell tick 解码全部帧", `${frames}/${NV}`);

// ④ status
const st1 = shell.exec("status");
ok(st1.ok, "Shell status", st1.output);

// ⑤ play audio
const playA = shell.exec("play audio.dpcm");
ok(playA.ok && playA.output.includes("播放音频"), "Shell play audio", playA.output);

// ⑥ tick 音频推进
let audioTicks = 0;
for (let f = 0; f < 30; f++) {
  const tick = shell.exec("tick");
  if (tick.ok) audioTicks++;
}
ok(audioTicks > 0, "Shell tick 音频推进", `${audioTicks} ticks`);

// ⑦ status
const st2 = shell.exec("status");
ok(st2.ok, "Shell status (audio)", st2.output);

// ⑧ stop
const stopR = shell.exec("stop");
ok(stopR.ok, "Shell stop");
const st3 = shell.exec("status");
ok(st3.output === "未在播放", "停止后 status = 未在播放");

// ⑨ play 不存在的文件
const playBad = shell.exec("play nonexistent.tcv3");
ok(!playBad.ok, "播放不存在的文件正确拒绝", playBad.output);

// ⑩ help
const help = shell.exec("help");
ok(help.ok && help.output.includes("play"), "Shell help 包含 play");

// ⑪ MediaFS 数据完整性：音频读回无损
const loadedAudio = mfs.load("audio.dpcm");
const audioOut = loadedAudio ? decodeAudio(loadedAudio) : null;
let audioLossless = audioOut !== null;
if (audioOut) for (let i = 0; i < pcm.length; i++) if (audioOut[i] !== pcm[i]) { audioLossless = false; break; }
ok(audioLossless, "MediaFS 读回音频 → 解码逐样本无损");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log("  Shell 是用户与 TC-2 全部子系统的统一接口：ls → play → tick → stop");
if (fail > 0) process.exit(1);