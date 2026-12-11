/**
 * avPlayerPanel —— 统一池媒体播放器：视频 + 音频同池播放（双源，3^15 池）
 *
 * 3¹⁵ 紧凑池（14,348,907 格 ≈ 28.7MB）上：
 *   demo/ 预生成码流（TCV4 算术编码 + AT2 音频）→ fetch → MediaFS 存入 → load 读回（校验和）
 *   Shell 命令控制播放
 *   视频：数值快路径解码（nextIntoCellsNum）→ DISPLAY 槽 → 值→RGB LUT + Bayer 抖动 → canvas
 *   音频：AC 熵解码（I/O 设备）→ TC-2 VM 原生 DPCM 积分（13 条指令循环程序）→ Web Audio → 扬声器
 *   PoolScheduler QoS 仲裁显示/解码/音频三客户端
 *
 * 双源：合成演示（72 帧 3s）/ 真实视频样例（124 帧整段 5.17s）
 */

import { PackedTernaryMem } from "../core/packedTernaryMem.js";
import { PoolManager } from "../core/poolManager.js";
import { createVideoDecoder } from "../core/ternaryVideo4.js";
import { decodeMedia2, isMedia2 } from "../core/mediaFile2.js";
import { decodeDeltas2 } from "../core/ternaryAudio2.js";
import { VmDpcm } from "../core/tc2AudioVM.js";
import { MediaFS, Shell } from "../core/mediaFS.js";
import { DEMO } from "../core/demoAV.js";
import { tritsToPixel } from "../core/tritRGB.js";
import { toBalancedTernary } from "../core/ternary.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const W = DEMO.W, H = DEMO.H, FPS = DEMO.FPS;
const FRAME = W * H;
const SR = DEMO.SR;
const TOTAL = 3 ** 15;                            // 3¹⁵ 池：14,348,907 格 ≈ 28.7MB
const NV_DEFAULT = DEMO.NV;

let srcKind: "synth" | "real" = "synth";          // 发布版默认合成素材（真实素材需自备）
let mediaVideo = "piaopiao.tcv4";

let packed: PackedTernaryMem | null = null;
let pm: PoolManager | null = null;
let mfs: MediaFS | null = null;
let shell: Shell | null = null;
let prepared = false;
let preparedKind: "synth" | "real" | null = null;
let playing = false;
let raf = 0, timer = 0;
let videoFrames: ImageData[] = [];
let audioBuf: AudioBuffer | null = null;
let audioCtx: AudioContext | null = null;
let audioSource: AudioBufferSourceNode | null = null;
let frameIdx = -1;
let NV = NV_DEFAULT;
let shellFrame = -1;
let lastTickAt = 0, acc = 0;
let step = "idle";
let errMsg = "";
let streamFmt = "";        // 码流来源格式（v2 紧凑 / v1 文本）

function status(s: string): void { $("avp-status").textContent = s; }
function mark(s: string): void { step = s; }

function breathe(ms = 0): Promise<void> {
  return (window as unknown as Record<string, unknown>).__avpNoYield
    ? Promise.resolve()
    : new Promise(r => setTimeout(r, ms));
}

/** 值→RGB 字节 LUT（19,683×3，tritsToPixel 一次建表） */
let pixLUT: Uint8Array | null = null;
function pixLut(): Uint8Array {
  if (!pixLUT) {
    pixLUT = new Uint8Array(19683 * 3);
    for (let idx = 0; idx < 19683; idx++) {
      const p = tritsToPixel(toBalancedTernary(idx - 9841).padStart(9, "0"));
      pixLUT[idx * 3] = p.r; pixLUT[idx * 3 + 1] = p.g; pixLUT[idx * 3 + 2] = p.b;
    }
  }
  return pixLUT;
}

/** Bayer 8×8 有序抖动——RGB27 平滑区台阶打散成细密噪点 */
const BAYER8 = new Uint8Array([
  0, 32, 8, 40, 2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37,
  63, 31, 55, 23, 61, 29, 53, 21,
]);
const LEVEL_STEP = 255 / 26;
let ditherOn = true;

function ditherBias(i: number, ch: number): number {
  if (!ditherOn) return 0;
  const x = (i % W) + ch * 3;
  const y = Math.floor(i / W) + ch * 5;
  return ((BAYER8[((y & 7) << 3) | (x & 7)] + 0.5) / 64 - 0.5) * LEVEL_STEP;
}
const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);

async function prepare(): Promise<void> {
  if (prepared && preparedKind === srcKind) return;
  const t0 = performance.now();
  try {
    status("加载码流…");
    mark("fetch");
    await breathe(30);

    const isReal = srcKind === "real";
    const man = await (await fetch(isReal ? "./demo/real-manifest.json" : "./demo/manifest.json")).json();
    if (man.w !== W || man.h !== H || man.fps !== FPS) {
      throw new Error(`演示媒体参数不符：${JSON.stringify(man)}`);
    }
    NV = man.count;
    mediaVideo = isReal ? "piaopiao.tcv4" : "intro.tcv4";
    /** 抓一路码流：优先 v2 紧凑二进制（5trit/字节，体积约文本 18%），失败回退 v1 文本 */
    const fetchStream = async (v1Path: string): Promise<{ cells: string[]; fmt: string; bytes?: number }> => {
      try {
        const r = await fetch(v1Path + ".v2");
        if (r.ok) {
          const buf = new Uint8Array(await r.arrayBuffer());
          if (isMedia2(buf)) return { cells: decodeMedia2(buf), fmt: "v2", bytes: buf.length };
        }
      } catch { /* 回退 */ }
      const txt = await fetch(v1Path).then(x => x.text());
      return { cells: txt.split("\n").filter(s => s.length > 0), fmt: "v1", bytes: txt.length };
    };
    const [vRes, aRes] = await Promise.all([
      fetchStream(isReal ? "./demo/real.tcv3" : "./demo/intro.tcv3"),
      fetchStream(isReal ? "./demo/real.dpcm" : "./demo/bgm.dpcm"),
    ]);
    const vStream = vRes.cells, aStream = aRes.cells;
    streamFmt = `V ${vRes.fmt}/${(vRes.bytes! / 1048576).toFixed(2)}MB · A ${aRes.fmt}/${(aRes.bytes! / 1048576).toFixed(2)}MB`;
    if (vStream.length !== man.vCells || aStream.length !== man.aCells) {
      throw new Error(`码流长度不符：V ${vStream.length}/${man.vCells} · A ${aStream.length}/${man.aCells}`);
    }

    mark("pool-setup");
    packed = new PackedTernaryMem(TOTAL);
    mfs = new MediaFS({ raw: packed }, TOTAL);
    pm = mfs.getPool();
    pm.setBudget("display", Infinity);
    pm.setBudget("video", 2 * FRAME + 200_000);
    pm.setBudget("audio", 500_000);

    mark("store");
    if (!mfs.store(mediaVideo, "video", vStream)) { status("池空间不足：视频码流存不下"); return; }
    if (!mfs.store(isReal ? "piaopiao.dpcm" : "bgm.dpcm", "audio", aStream)) { status("池空间不足：音频码流存不下"); return; }
    const loadedV = mfs.load(mediaVideo);
    const loadedA = mfs.load(isReal ? "piaopiao.dpcm" : "bgm.dpcm");
    if (!loadedV || !loadedA) throw new Error("码流读回失败（校验和不符）");

    shell = new Shell(mfs);
    shell.registerVideoDec({
      next: () => {
        shellFrame++;
        return shellFrame < NV ? { type: shellFrame === 0 ? "I" : "P", index: shellFrame } : null;
      },
    });
    const dec = createVideoDecoder(loadedV);

    mark("display");
    mfs.reserveDisplay(W, H);
    const st = pm.stats();
    const frontR = pm.regionsAll().find(r => r.name === "display-front")!;
    const backR = pm.regionsAll().find(r => r.name === "display-back")!;

    mark("decode");
    const lut = pixLut();
    videoFrames = [];
    let basePrev = frontR.base, baseCur = backR.base;
    for (let t = 0; t < NV; t++) {
      status(`解码视频 ${t + 1}/${NV}…`);
      if (t % 4 === 0) await breathe();
      dec.nextIntoCellsNum(
        (i) => packed!.readValueAt(basePrev + i) ?? 0,
        (i) => packed!.readValueAt(baseCur + i) ?? 0,
        (i, v) => packed!.writeValueAt(baseCur + i, v),
      );
      const img = new ImageData(W, H);
      const d = img.data;
      for (let i = 0; i < FRAME; i++) {
        const v = packed!.readValueAt(baseCur + i);
        const o = i * 4;
        if (v !== null) {
          const j = (v + 9841) * 3;
          d[o] = clamp8(lut[j] + ditherBias(i, 0));
          d[o + 1] = clamp8(lut[j + 1] + ditherBias(i, 1));
          d[o + 2] = clamp8(lut[j + 2] + ditherBias(i, 2));
        }
        d[o + 3] = 255;
      }
      videoFrames.push(img);
      const tmp = basePrev; basePrev = baseCur; baseCur = tmp;
    }

    mark("audio-ctx");
    audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") await audioCtx.resume();
    // 🖥 TC-2 VM 原生音频：AC 熵解码 = I/O 设备（decodeDeltas2）→ DPCM 积分 = CPU
    // 固定 13 条指令循环程序 + "0=空"哨兵终止（verify189：227,204 样本全等）
    status("🖥 TC-2 VM 原生积分音频…");
    await breathe();
    const deltas = decodeDeltas2(loadedA);
    const vmAudio = new VmDpcm(deltas);
    for (;;) {
      const r = vmAudio.runChunk(80000);
      status(`🖥 TC-2 VM 原生积分音频… ${(r.progress * 100).toFixed(0)}%（${r.steps.toLocaleString()}/${vmAudio.total.toLocaleString()} 步）`);
      if (r.done) break;
      await breathe();   // 块间让出（__avpNoYield 自动化时不让）
    }
    const audioOut = vmAudio.pcm();
    audioBuf = audioCtx.createBuffer(1, audioOut.length, SR);
    const chData = audioBuf.getChannelData(0);
    for (let i = 0; i < audioOut.length; i++) chData[i] = audioOut[i] / 32768;

    prepared = true;
    preparedKind = srcKind;
    mark("done");
    $("avp-summary").textContent =
      `码流 V ${man.vCells.toLocaleString()} 格（${man.vRatio}×）+ A ${man.aCells.toLocaleString()} 格（${man.aRatio}×）· ${streamFmt} · ` +
      `DISPLAY 双槽 ${(2 * FRAME).toLocaleString()} 格 · 池利用率 ${(st.utilization * 100).toFixed(1)}% · ` +
      `🖥 VM 积分音频 ${vmAudio.total.toLocaleString()} 步 · ` +
      `${NV} 帧 ${(NV / FPS).toFixed(1)} 秒（${isReal ? "样例整段 5.17s · TCV4 算术编码" : "合成演示"}）`;
    updateShellOutput("ls");
    status(`就绪 · ${prepMs(t0).toFixed(0)}ms`);
  } catch (e) {
    errMsg = e instanceof Error ? e.message : String(e);
    status(`准备失败：${errMsg}`);
    console.error("[avp] prepare 失败", e);
  }
}

function prepMs(t0: number): number { return performance.now() - t0; }

function updateShellOutput(cmd?: string): void {
  if (!shell) return;
  const c = cmd ?? shell.getHistory()[shell.getHistory().length - 1] ?? "ls";
  const r = shell.exec(c);
  $("avp-shell").textContent = `$ ${c}\n${r.output}`;
}

function startAudio(): void {
  if (!audioCtx || !audioBuf) return;
  audioSource = audioCtx.createBufferSource();
  audioSource.buffer = audioBuf;
  audioSource.loop = true;
  audioSource.connect(audioCtx.destination);
  audioSource.start();
}

function stopAudio(): void {
  if (audioSource) { try { audioSource.stop(); } catch {} audioSource = null; }
}

async function play(): Promise<void> {
  if (preparedKind !== srcKind) await prepare();
  if (preparedKind !== srcKind) return;
  if (playing) return;
  playing = true;
  lastTickAt = 0; acc = 0;
  status("播放中…");

  shellFrame = -1;
  startAudio();
  shell?.exec("play " + mediaVideo);

  const fm = 1000 / FPS;
  const tick = () => {
    if (!playing) return;
    const now = performance.now();
    if (!lastTickAt) lastTickAt = now;
    acc += Math.min(200, now - lastTickAt);
    lastTickAt = now;
    let n = 0;
    while (acc >= fm && n < 3) {
      frameIdx = (frameIdx + 1) % NV;
      const cv = $("avp-screen") as HTMLCanvasElement;
      cv.getContext("2d")!.putImageData(videoFrames[frameIdx], 0, 0);
      shell?.exec("tick");
      acc -= fm; n++;
    }
    if (acc > fm * 5) acc = 0;
    $("avp-now").textContent = `帧 ${frameIdx + 1}/${NV} · Shell: ${shell?.getPlayState().playing ? "播放" : "停止"}`;
  };
  const loop = () => { if (!playing) return; tick(); raf = requestAnimationFrame(loop); };
  const fallback = () => { if (!playing) return; tick(); timer = window.setTimeout(fallback, 100); };
  raf = requestAnimationFrame(loop);
  timer = window.setTimeout(fallback, 100);
}

function stop(): void {
  playing = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (timer) window.clearTimeout(timer);
  timer = 0; lastTickAt = 0; acc = 0;
  stopAudio();
  shell?.exec("stop");
  updateShellOutput("status");
  status("已暂停");
}

async function replay(): Promise<void> {
  stop();
  frameIdx = -1;
  await play();
}

function boot(): void {
  status("就绪——点「▶ 加载并播放」（默认真实视频）");
  $("avp-summary").textContent = "—";
  $("avp-now").textContent = "—";
  $("avp-shell").textContent = "$ …";
}

(window as unknown as Record<string, unknown>).avpPlay = play;
(window as unknown as Record<string, unknown>).avpStop = stop;
(window as unknown as Record<string, unknown>).avpReplay = replay;
(window as unknown as Record<string, unknown>).avpPlayReal = async () => {
  stop();
  srcKind = "real";
  frameIdx = -1;
  await play();
};
(window as unknown as Record<string, unknown>).avpPlaySynth = async () => {
  stop();
  srcKind = "synth";
  frameIdx = -1;
  await play();
};
(window as unknown as Record<string, unknown>).avpToggleDither = async () => {
  stop();
  ditherOn = !ditherOn;
  preparedKind = null;
  frameIdx = -1;
  await play();
  const btn = document.getElementById("avp-dither");
  if (btn) btn.textContent = ditherOn ? "🔅 抖动：开" : "🔅 抖动：关";
};
(window as unknown as Record<string, unknown>).__avp = () => ({
  prepared, playing, frameIdx, step, err: errMsg, srcKind, ditherOn, NV,
  frames: videoFrames.length,
  streamFmt,
  summary: $("avp-summary").textContent,
});

boot();
