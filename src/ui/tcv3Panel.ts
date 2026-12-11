/**
 * Tcv3Panel —— 池内播放器：PoolScheduler + TCV3 + 显示帧缓冲同池
 *
 * 3¹⁴ 池上：内核 + DISPLAY 双槽（704×1024 RGB27 各 720,896 格）+ TCV3 Q2 码流。
 * 解码用 nextIntoCells 直接写 DISPLAY 槽（前一帧从另一槽读），零拷贝交换；
 * 每帧过 PoolScheduler 带宽 QoS（显示保底 / 解码预算）；预渲染后按帧播放。
 */

import { TernaryFlatStore } from "../core/ternaryFlatStore.js";
import { PoolManager } from "../core/poolManager.js";
import { encodeVideo3, VideoDecoder3, demoSource3, type EncodedVideo3 } from "../core/ternaryVideo3.js";
import { tritsToPixel } from "../core/tritRGB.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const W = 704, H = 1024, N = 12, FPS = 24;
const FRAME = W * H;
const TOTAL = 3 ** 14;

let pool: TernaryFlatStore | null = null;
let pm: PoolManager | null = null;
let enc: EncodedVideo3 | null = null;
let dec: VideoDecoder3 | null = null;
let frames: ImageData[] = [];
let frameTypes: string[] = [];
let prepared = false;
let playing = false, raf = 0, fallbackTimer = 0, lastTickAt = 0, acc = 0;
let frameIdx = -1;
let qosOk = true;
const cellPix = new Map<string, [number, number, number]>();

function status(s: string): void { $("tv3-status").textContent = s; }

function summary(): string {
  if (!pm || !enc) return "—";
  const st = pm.stats();
  return `码流 ${enc.cells.toLocaleString()} 格 · 压缩 ${enc.ratio.toFixed(1)}× · ` +
    `DISPLAY 双槽 ${(2 * FRAME).toLocaleString()} 格 · 内核 50,000 格 · ` +
    `池利用率 ${(st.utilization * 100).toFixed(1)}% · 余 ${st.free.toLocaleString()} 格`;
}

async function prepare(): Promise<void> {
  if (prepared) return;
  status("编码中（TCV3 Q2 · 704×1024 × 12 帧）…");
  await new Promise((r) => setTimeout(r, 30));
  const t0 = performance.now();

  enc = encodeVideo3(demoSource3(W, H, N, FPS), { q: 2, gop: N });
  pool = new TernaryFlatStore(14);
  pm = new PoolManager(pool, TOTAL, { bandwidthCellsPerSec: 80_000_000, frameRate: FPS });
  pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
  const front = pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
  const back = pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: FRAME, pinned: true });
  const streamR = pm.alloc({ name: "video.tcv3", owner: "video", cls: "PERSISTENT", cells: enc.cells, opts: { compressible: false } });
  if (!streamR) throw new Error("码流分配失败");
  for (let i = 0; i < enc.cells; i++) pool.raw.writeRawAt(streamR.base + i, enc.stream[i]);
  const streamBack = new Array<string>(enc.cells);
  for (let i = 0; i < enc.cells; i++) streamBack[i] = pool.raw.readAt(streamR.base + i) ?? "0";
  dec = new VideoDecoder3(streamBack);

  // 池内解码：读 front 槽（参考帧）→ 写 back 槽 → 交换；每帧渲染成 ImageData
  let frontId = front.id, backId = back.id;
  let decodeMs = 0;
  qosOk = true;
  frames = [];
  frameTypes = [];
  for (let t = 0; t < N; t++) {
    status(`池内解码 ${t + 1}/${N}（直接写 DISPLAY 槽）…`);
    await new Promise((r) => setTimeout(r, 0));
    pm.beginFrame();
    if (!pm.charge("display", FRAME) || !pm.charge("video", 2 * FRAME)) qosOk = false;
    const basePrev = frontId === front.id ? front.base : back.base;
    const baseCur = backId === back.id ? back.base : front.base;
    const tA = performance.now();
    const got = dec.nextIntoCells(
      (i) => pool!.raw.readAt(basePrev + i) ?? "0",
      (i) => pool!.raw.readAt(baseCur + i) ?? "0",
      (i, cell) => pool!.raw.writeRawAt(baseCur + i, cell),
    );
    decodeMs += performance.now() - tA;
    if (!got) throw new Error("解码提前结束");
    frameTypes.push(got.type);
    frames.push(renderBase(baseCur));
    const tmp = frontId; frontId = backId; backId = tmp;   // present：新帧成为 front
  }
  const prepMs = performance.now() - t0;
  buildTimeline();
  $("tv3-summary").textContent = summary();
  $("tv3-detail").textContent =
    `编码+布局+解码 ${prepMs.toFixed(0)}ms（其中池内解码 ${decodeMs.toFixed(0)}ms ≈ ${(decodeMs / N).toFixed(0)}ms/帧）· ` +
    `帧序 ${frameTypes.join("")} · QoS ${qosOk ? "全部保底" : "有节流"}`;
  frameIdx = -1;
  showFrame(0);
  status(`就绪：点「播放」`);
}

function renderBase(base: number): ImageData {
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d")!;
  const img = ctx.createImageData(W, H);
  const data = img.data;
  for (let i = 0; i < FRAME; i++) {
    const cell = pool!.raw.readAt(base + i) ?? "000000000";
    let pix = cellPix.get(cell);
    if (!pix) { const p = tritsToPixel(cell); pix = [p.r, p.g, p.b]; cellPix.set(cell, pix); }
    const o = i * 4;
    data[o] = pix[0]; data[o + 1] = pix[1]; data[o + 2] = pix[2]; data[o + 3] = 255;
  }
  return img;
}

function showFrame(k: number): void {
  if (!frames[k]) return;
  const cv = $("tv3-screen") as HTMLCanvasElement;
  cv.getContext("2d")!.putImageData(frames[k], 0, 0);
  frameIdx = k;
  markTimeline(k);
  $("tv3-now").textContent = `帧 ${k + 1}/${N} · ${frameTypes[k]} 帧 · ${playing ? `${FPS} fps` : "暂停"}`;
}

function buildTimeline(): void {
  const host = $("tv3-timeline");
  host.innerHTML = "";
  enc!.frames.forEach((f, i) => {
    const d = document.createElement("div");
    d.id = `tv3-t-${i}`;
    d.className = "vid-tick" + (f.type === "I" ? " i" : "");
    d.title = `#${i} · ${f.type} 帧`;
    host.appendChild(d);
  });
}
function markTimeline(i: number): void {
  document.querySelectorAll("#tv3-timeline .vid-tick.cur").forEach((e) => e.classList.remove("cur"));
  document.getElementById(`tv3-t-${i}`)?.classList.add("cur");
}

async function play(): Promise<void> {
  try {
    if (!prepared) await prepare();
    if (playing) return;
    playing = true;
    lastTickAt = 0; acc = 0;
    status("播放中（帧指针交换 · 24fps）…");
    const fm = 1000 / FPS;
    const tick = () => {
      if (!playing) return;
      const now = performance.now();
      if (!lastTickAt) lastTickAt = now;
      acc += Math.min(200, now - lastTickAt);
      lastTickAt = now;
      let n = 0;
      while (acc >= fm && n < 3) {
        showFrame((frameIdx + 1) % N);
        acc -= fm; n++;
      }
      if (acc > fm * 5) acc = 0;
    };
    const loop = () => { if (!playing) return; tick(); raf = requestAnimationFrame(loop); };
    const fallback = () => { if (!playing) return; tick(); fallbackTimer = window.setTimeout(fallback, 100); };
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
  fallbackTimer = 0; lastTickAt = 0; acc = 0;
  status("已暂停");
}

async function replay(): Promise<void> {
  if (!prepared) { await prepare(); return; }
  const was = playing;
  stop();
  showFrame(0);
  status("回到关键帧");
  if (was) await play();
}

async function step(): Promise<void> {
  if (!prepared) await prepare();
  stop();
  showFrame((frameIdx + 1) % N);
  status(`逐帧：${frameTypes[frameIdx]} 帧`);
}

function boot(): void {
  status("就绪——点「编码并播放」");
  $("tv3-summary").textContent = "—";
  $("tv3-now").textContent = "—";
  $("tv3-detail").textContent = "—";
}

(window as unknown as Record<string, unknown>).tv3Play = play;
(window as unknown as Record<string, unknown>).tv3Stop = stop;
(window as unknown as Record<string, unknown>).tv3Replay = replay;
(window as unknown as Record<string, unknown>).tv3Step = step;
(window as unknown as Record<string, unknown>).__tv3 = () => ({
  prepared, playing, frameIdx,
  types: frameTypes.join(""),
  summary: $("tv3-summary").textContent,
  detail: $("tv3-detail").textContent,
});

boot();