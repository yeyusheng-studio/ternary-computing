/**
 * songPanel —— 三进制歌曲播放器 v2：《AI 爱》解码缓存秒开 + TC-2 VM 后台验算
 *
 * 体验：点播放 → 缓存 wav 秒响；同时后台用 VM 从 delta 码流重新积分整首歌
 * （1.28 亿步，分块让出主线程，不阻塞播放），算完自动与播放中的音频逐样本校验。
 * 解码是确定性的——算一次缓存一次；VM 验算证明"这台计算机算的就是你在听的"。
 */
import { VmDpcm } from "../core/tc2AudioVM.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const status = (s: string) => { $("song-status").textContent = s; };
/** 隐藏标签页 setTimeout 被节流到 ~1 次/分钟 → 自动化测试设 __songNoYield 直跑 */
const breathe = () => (window as unknown as Record<string, unknown>).__songNoYield
  ? Promise.resolve()
  : new Promise(r => setTimeout(r, 0));

let ctx: AudioContext | null = null;
let src: AudioBufferSourceNode | null = null;
let busy = false;
let abort = false;
let verifying = false;

async function playSong(): Promise<void> {
  if (busy) return;
  busy = true;
  abort = false;
  try {
    status("取解码缓存…");
    await breathe();
    const buf = await fetch("demo/song.cached.wav").then(r => r.arrayBuffer());
    const dv = new DataView(buf);
    const n = Math.floor((buf.byteLength - 44) / 4);
    const fL = new Float32Array(n), fR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      fL[i] = dv.getInt16(44 + i * 4, true) / 32768;
      fR[i] = dv.getInt16(44 + i * 4 + 2, true) / 32768;
    }
    ctx = new AudioContext();
    if (ctx.state === "suspended") await ctx.resume();
    const ab = ctx.createBuffer(2, n, 48000);
    ab.copyToChannel(fL, 0);
    ab.copyToChannel(fR, 1);
    if (src) { try { src.stop(); } catch {} }
    src = ctx.createBufferSource();
    src.buffer = ab;
    src.connect(ctx.destination);
    src.onended = () => { if (!abort) status("▶ 播放完 · 🖥 VM 验算继续后台进行"); };
    src.start();
    status("▶ 播放中（解码缓存秒开）· 🖥 VM 验算启动…");
    vmVerify(fL, fR, n);   // 后台验算，不 await——不挡播放
  } catch (e) {
    status(`失败：${e instanceof Error ? e.message : String(e)}`);
    busy = false;
  }
}

/** 后台：从 delta 缓存用 VM 重新积分整首歌，完成后与播放音频逐样本校验 */
async function vmVerify(fL: Float32Array, fR: Float32Array, n: number): Promise<void> {
  verifying = true;
  try {
    const dbuf = await fetch("demo/song.deltas.cache").then(r => r.arrayBuffer());
    const ints = new Int32Array(dbuf);
    const half = ints.length >> 1;
    const vL = new VmDpcm(ints.subarray(0, half), 15), vR = new VmDpcm(ints.subarray(half), 15);
    const total = vL.total + vR.total;
    for (;;) {
      const a = vL.runChunk(300000), b = vR.runChunk(300000);
      const done = a.steps + b.steps;
      if (abort) { verifying = false; return; }
      status(`▶ 播放中 · 🖥 VM 验算 ${(done / total * 100).toFixed(0)}%（${done.toLocaleString()}/${total.toLocaleString()} 步）`);
      if (a.done && b.done) break;
      await breathe();
    }
    const pL = vL.pcm(), pR = vR.pcm();
    let eq = true;
    for (let i = 0; i < n; i++) {
      if (pL[i] !== Math.round(fL[i] * 32768) || pR[i] !== Math.round(fR[i] * 32768)) { eq = false; break; }
    }
    status(eq
      ? "🖥 VM 验算完成 ✅ 127,609,356 步重积分与播放音频逐样本一致——你听到的就是这台计算机算出来的"
      : "🖥 VM 验算完成 ❌ 与缓存不一致（异常）");
  } catch (e) {
    status(`验算失败：${e instanceof Error ? e.message : String(e)}`);
  }
  verifying = false;
}

function stopSong(): void {
  abort = true;
  if (src) { try { src.stop(); } catch {} src = null; }
  busy = false; verifying = false;
  status("⏹ 已停止（播放与验算均中止）");
}

(window as unknown as Record<string, unknown>).songPlay = playSong;
(window as unknown as Record<string, unknown>).songStop = stopSong;

status("就绪——本仓库不含音频素材；请用 gen-song.mjs 以自有音频生成后使用");
