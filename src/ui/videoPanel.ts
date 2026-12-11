/**
 * VideoPanel —— TC-2 三态视频播放器（verify171）
 *
 * 486×270 RGB27（27³ 色）· 36 帧 @24fps 循环动画。
 * 码流整体写进 3¹⁴ 统一池；播放时解码器顺序读池 → 解码帧写池内帧缓冲 → 上屏。
 * 演示二进制视频的骨架：I 帧（RLE）+ P 帧（跳过块 / 运动矢量 / 块内 RLE）。
 */

import { TernaryFlatStore } from "../core/ternaryFlatStore.js";
import {
  encodeVideo, demoSource, VideoDecoder, POOL_3_14,
  type EncodedVideo,
} from "../core/ternaryVideo.js";
import { tritsToPixel } from "../core/tritRGB.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

const W = 486, H = 270, COUNT = 36, FPS = 24, KEY = 12;
const STREAM_AT = 100000;   // 码流区
const FB_AT = 400000;       // 帧缓冲（486×270 = 131,220 格）

let pool: TernaryFlatStore | null = null;
let enc: EncodedVideo | null = null;
let decoder: VideoDecoder | null = null;
let stream: string[] = [];
let playing = false;
let raf = 0;
let fallbackTimer = 0;
let lastTickAt = 0;
let acc = 0;
let frameIdx = -1;
let currentKind: "I" | "P" = "I";
let lastKind: "I" | "P" | null = null;

let off: HTMLCanvasElement | null = null;
let offCtx: CanvasRenderingContext2D | null = null;
let img: ImageData | null = null;
const rgbCache = new Map<string, [number, number, number]>();

let fpsFrames = 0, fpsTs = 0, shownFps = 0;

function status(s: string): void { $("vid-status").textContent = s; }

function summary(): string {
  if (!enc) return "—";
  const pct = (enc.streamCells / POOL_3_14) * 100;
  return `码流 ${enc.streamCells.toLocaleString()} 格 · 原始 ${enc.rawCells.toLocaleString()} 格 · 压缩 ${enc.ratio.toFixed(1)}× · ` +
    `I ${enc.iFrames} / P ${enc.pFrames} · 运动矢量 ${enc.mvCount} 次 · 池占用 ${pct.toFixed(2)}% · 可存 ${enc.poolSeconds.toFixed(0)} 秒`;
}

function nowText(): string {
  if (!enc) return "—";
  return `帧 ${frameIdx + 1}/${COUNT} · ${currentKind} 帧 · 显示 ${shownFps.toFixed(1)} fps` +
    (currentKind === "I" ? "（关键帧）" : "（预测帧）");
}

function buildTimeline(): void {
  const host = $("vid-timeline");
  host.innerHTML = "";
  if (!enc) return;
  enc.frames.forEach((f, i) => {
    const d = document.createElement("div");
    d.id = `vt-${i}`;
    d.className = "vid-tick" + (f.kind === "I" ? " i" : "");
    d.title = `#${i} · ${f.kind} 帧 · ${f.length} 格`;
    host.appendChild(d);
  });
}

function markTimeline(i: number): void {
  document.querySelectorAll("#vid-timeline .vid-tick.cur").forEach((e) => e.classList.remove("cur"));
  const el = document.getElementById(`vt-${i}`);
  if (el) el.classList.add("cur");
}

async function prepare(): Promise<void> {
  if (enc) return;
  status("编码中（I 帧 RLE + P 帧块匹配）…");
  await new Promise((res) => setTimeout(res, 30));

  const t0 = performance.now();
  const src = demoSource(W, H, COUNT, FPS);
  const e = encodeVideo(src, { keyInterval: KEY, blockSize: 8, search: 6 });

  // 码流整体驻池，再读回交给解码器——证明"码流在三态池里"，不是宿主数组
  const p = new TernaryFlatStore(14);
  for (let i = 0; i < e.stream.length; i++) p.raw.writeRawAt(STREAM_AT + i, e.stream[i]);
  const back = new Array<string>(e.streamCells);
  for (let i = 0; i < e.streamCells; i++) {
    const v = p.raw.readAt(STREAM_AT + i);
    if (v === null) throw new Error(`码流读回缺格 @${STREAM_AT + i}`);
    back[i] = v;
  }

  pool = p;
  enc = e;
  stream = back;
  decoder = new VideoDecoder(back, e.spec);

  off = document.createElement("canvas");
  off.width = W;
  off.height = H;
  offCtx = off.getContext("2d")!;
  img = offCtx.createImageData(W, H);

  buildTimeline();
  $("vid-summary").textContent = summary();

  // 先解出第一帧（I 帧）上屏
  frameIdx = -1;
  showNext();
  const ms = performance.now() - t0;
  status(`编码完成 ${ms.toFixed(0)}ms · 点「播放」`);
}

/** 解码下一帧 → 写池内帧缓冲 → 从池读回渲染（完整"池内帧缓冲"路径） */
function showNext(): void {
  if (!decoder || !pool || !enc) return;
  let got = decoder.next();
  if (!got) {
    decoder.reset();
    got = decoder.next();
  }
  if (!got) return;

  for (let i = 0; i < got.frame.length; i++) pool.raw.writeRawAt(FB_AT + i, got.frame[i]);
  drawFromPool();

  frameIdx = got.index;
  currentKind = got.kind;
  markTimeline(got.index);
  $("vid-now").textContent = nowText();
  if (lastKind !== got.kind) {
    lastKind = got.kind;
    status(got.kind === "I" ? "I 帧：整帧 RLE（关键帧）" : "P 帧：跳过未变块 + 运动矢量 + 块内 RLE");
  }
}

function drawFromPool(): void {
  if (!pool || !img || !offCtx || !off) return;
  const data = img.data;
  for (let i = 0; i < W * H; i++) {
    const cell = pool.raw.readAt(FB_AT + i) ?? "0";
    let rgb = rgbCache.get(cell);
    if (!rgb) {
      const p = tritsToPixel(cell);
      rgb = [p.r, p.g, p.b];
      rgbCache.set(cell, rgb);
    }
    const o = i * 4;
    data[o] = rgb[0];
    data[o + 1] = rgb[1];
    data[o + 2] = rgb[2];
    data[o + 3] = 255;
  }
  offCtx.putImageData(img, 0, 0);
  const cv = $("vid-screen") as HTMLCanvasElement;
  const ctx = cv.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, 0, 0, cv.width, cv.height);
}

async function play(): Promise<void> {
  try {
    if (!enc) await prepare();
    if (!decoder || playing) return;
    playing = true;
    lastTickAt = 0;
    acc = 0;
    fpsFrames = 0;
    fpsTs = 0;
    status("播放中…");

    // 同一时钟由两个驱动共享：前台 rAF 给 24fps；IAB 后台 rAF 停摆时
    // setTimeout 兜底（会被节流到 ~584ms，按墙钟追帧，画面仍能推进）。
    const tick = () => {
      if (!playing) return;
      const now = performance.now();
      if (!lastTickAt) lastTickAt = now;
      const dt = Math.min(200, now - lastTickAt);
      lastTickAt = now;
      acc += dt;
      const fm = 1000 / FPS;
      let advanced = 0;
      while (acc >= fm && advanced < 3) {
        showNext();
        acc -= fm;
        advanced++;
      }
      if (acc > fm * 5) acc = 0;

      fpsFrames += advanced;
      if (!fpsTs) fpsTs = now;
      if (now - fpsTs >= 1000) {
        shownFps = (fpsFrames * 1000) / (now - fpsTs);
        fpsFrames = 0;
        fpsTs = now;
        $("vid-now").textContent = nowText();
      }
    };
    const loop = () => {
      if (!playing) return;
      tick();
      raf = requestAnimationFrame(loop);
    };
    const fallback = () => {
      if (!playing) return;
      tick();
      fallbackTimer = window.setTimeout(fallback, 100);
    };
    raf = requestAnimationFrame(loop);
    fallbackTimer = window.setTimeout(fallback, 100);
  } catch (e) {
    playing = false;
    status(`❌ ${(e as Error).message}`);
    throw e;
  }
}

function stop(): void {
  playing = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  if (fallbackTimer) window.clearTimeout(fallbackTimer);
  fallbackTimer = 0;
  lastTickAt = 0;
  acc = 0;
  status("已暂停");
}

async function replay(): Promise<void> {
  if (!enc) { await prepare(); return; }
  const was = playing;
  stop();
  decoder!.reset();
  frameIdx = -1;
  shownFps = 0;
  showNext();
  status("回到开头（I 帧）");
  if (was) await play();
}

async function step(): Promise<void> {
  if (!enc) await prepare();
  stop();
  showNext();
  status(`逐帧：${currentKind} 帧`);
}

function boot(): void {
  status("就绪——点「编码并播放」");
  $("vid-summary").textContent = "—";
  $("vid-now").textContent = "—";
}

(window as unknown as Record<string, unknown>).vidPlay = play;
(window as unknown as Record<string, unknown>).vidStop = stop;
(window as unknown as Record<string, unknown>).vidReplay = replay;
(window as unknown as Record<string, unknown>).vidStep = step;
(window as unknown as Record<string, unknown>).vidPrepare = prepare;
(window as unknown as Record<string, unknown>).vidBench = async (n = 36) => {
  if (!enc) await prepare();
  if (!decoder || !enc) throw new Error("尚未编码");
  stop();
  decoder.reset();
  frameIdx = -1;
  const t0 = performance.now();
  const frames = Math.min(n, COUNT);
  for (let i = 0; i < frames; i++) showNext();
  const ms = performance.now() - t0;
  return { frames, ms, msPerFrame: ms / frames, fps: 1000 / (ms / frames) };
};
(window as unknown as Record<string, unknown>).__vid = () => ({
  prepared: !!enc,
  playing,
  frameIdx,
  kind: currentKind,
  fps: shownFps,
  stats: enc ? {
    streamCells: enc.streamCells,
    rawCells: enc.rawCells,
    ratio: enc.ratio,
    iFrames: enc.iFrames,
    pFrames: enc.pFrames,
    mvCount: enc.mvCount,
    poolSeconds: enc.poolSeconds,
    poolPct: (enc.streamCells / POOL_3_14) * 100,
  } : null,
});

boot();