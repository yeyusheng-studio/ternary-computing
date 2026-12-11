/**
 * Video1080Panel —— TC-2 三态视频 1080p 档（verify172）
 *
 * 1920×1080 RGB27 · 24 帧 @24fps · 行级帧内预测 + P 帧 16×16 脏块。
 * 关键优化：
 *   · 帧用 Int16Array（9-trit 值），2M 像素只占 4MB
 *   · 显示端只重绘脏块（putImageData 按块/行合并），不每帧全量 2M 像素
 *   · 循环时复用缓存关键帧（不再重解码 I 帧）
 *   · 码流驻 3¹⁴ 池；池内帧缓冲镜像：I 帧整帧 + P 帧脏块增量
 */

import { PackedTernaryMem, PACK_OFFSET } from "../core/packedTernaryMem.js";
import { PoolManager } from "../core/poolManager.js";
import {
  encodeVideo2, demoSource1080, VideoDecoder2, valueToCell,
  type EncodedVideo2,
} from "../core/ternaryVideo2.js";
import { tritsToPixel } from "../core/tritRGB.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

const W = 1920, H = 1080, N = 24, FPS = 24, BS = 16, SEARCH = 4;

let packed: PackedTernaryMem | null = null;
let pm: PoolManager | null = null;
let frontBase = 0, backBase = 0;
let qosOk = true;
let enc: EncodedVideo2 | null = null;
let decoder: VideoDecoder2 | null = null;
let frameBuf: Int16Array | null = null;
let img: ImageData | null = null;
let data32: Uint32Array | null = null;
let lut: Uint32Array | null = null;

let keyFrame: Int16Array | null = null;
let keyImg: Uint8ClampedArray | null = null;

let playing = false;
let raf = 0, fallbackTimer = 0, lastTickAt = 0, acc = 0;
let frameIdx = -1;
let currentKind: "I" | "P" = "I";
let lastDirty: number[] = [];
let decodeMs = 0, renderMs = 0;
let fpsFrames = 0, fpsTs = 0, shownFps = 0;

const cols = Math.ceil(W / BS);
const rows = Math.ceil(H / BS);
const totalBlocks = cols * rows;

function status(s: string): void { $("v1080-status").textContent = s; }

function summary(): string {
  if (!enc || !pm) return "—";
  const st = pm.stats();
  return `码流 ${enc.streamCells.toLocaleString()} 格 · 压缩 ${enc.ratio.toFixed(1)}× · ` +
    `I ${enc.iFrames} / P ${enc.pFrames} · 运动矢量 ${enc.mvCount} · ` +
    `DISPLAY 双槽 ${(2 * W * H).toLocaleString()} 格 + 内核 50,000 + 码流 = 池利用率 ${(st.utilization * 100).toFixed(1)}% · 余 ${st.free.toLocaleString()} 格`;
}

function nowText(): string {
  if (!enc) return "—";
  const dirtyTxt = currentKind === "P"
    ? ` · 脏块 ${lastDirty.length}/${totalBlocks}（${((lastDirty.length / totalBlocks) * 100).toFixed(1)}%）`
    : "";
  return `帧 ${frameIdx + 1}/${N} · ${currentKind} 帧${dirtyTxt} · 解码 ${decodeMs.toFixed(1)}ms · 渲染 ${renderMs.toFixed(1)}ms · ${shownFps.toFixed(1)} fps`;
}

function buildTimeline(): void {
  const host = $("v1080-timeline");
  host.innerHTML = "";
  if (!enc) return;
  enc.frames.forEach((f, i) => {
    const d = document.createElement("div");
    d.id = `v1080-t-${i}`;
    d.className = "vid-tick" + (f.kind === "I" ? " i" : "");
    d.title = `#${i} · ${f.kind} · ${f.length} 格 · 脏块 ${f.dirty.length}`;
    host.appendChild(d);
  });
}

function markTimeline(i: number): void {
  document.querySelectorAll("#v1080-timeline .vid-tick.cur").forEach((e) => e.classList.remove("cur"));
  const el = document.getElementById(`v1080-t-${i}`);
  if (el) el.classList.add("cur");
}

function ctx2d(): CanvasRenderingContext2D {
  return ($("v1080-screen") as HTMLCanvasElement).getContext("2d")!;
}

function buildLut(): Uint32Array {
  // 按紧凑池格值索引：0 = EMPTY（黑），c = v + 9842
  const out = new Uint32Array(19684);
  out[0] = 0xff000000;
  for (let c = 1; c <= 19683; c++) {
    const p = tritsToPixel(valueToCell(c - PACK_OFFSET));
    out[c] = p.r | (p.g << 8) | (p.b << 16) | 0xff000000;
  }
  return out;
}

/** 解码帧 → DISPLAY 槽（整帧） */
function blitFull(frame: Int16Array, base: number): void {
  if (!packed) return;
  for (let i = 0; i < W * H; i++) packed.writeValueAt(base + i, frame[i]);
}

/** 整帧渲染（I 帧/关键帧）——读 DISPLAY 槽 */
function renderFull(): void {
  if (!data32 || !lut || !packed) return;
  for (let i = 0; i < W * H; i++) data32[i] = lut[packed.cells[frontBase + i]];
}

/** 只更新脏块 + 按行合并 putImageData——读 DISPLAY 槽 */
function renderDirty(frame: Int16Array, dirty: number[]): void {
  if (!img || !data32 || !lut || !frameBuf || !packed) return;
  for (const idx of dirty) {
    const bx = idx % cols, by = Math.floor(idx / cols);
    const x = bx * BS, y = by * BS;
    const bw = Math.min(BS, W - x), bh = Math.min(BS, H - y);
    for (let yy = 0; yy < bh; yy++) {
      const base = (y + yy) * W + x;
      for (let xx = 0; xx < bw; xx++) {
        const p = base + xx;
        const v = frame[p];
        frameBuf[p] = v;
        data32[p] = lut[packed.cells[frontBase + p]];
      }
    }
  }

  // 脏块在码流里按行优先排列；合并同一块行里连续的块，减少 putImageData 次数
  const ctx = ctx2d();
  let runRow = -1, runStart = -1, runEnd = -1;
  const flush = () => {
    if (runStart < 0) return;
    const x = runStart * BS, y = runRow * BS;
    const wpx = Math.min(W, (runEnd + 1) * BS) - x;
    const hpx = Math.min(H, (runRow + 1) * BS) - y;
    ctx.putImageData(img!, 0, 0, x, y, wpx, hpx);
    runStart = -1;
  };
  for (const idx of dirty) {
    const by = Math.floor(idx / cols), bx = idx % cols;
    if (by === runRow && bx === runEnd + 1) {
      runEnd = bx;
    } else {
      flush();
      runRow = by;
      runStart = runEnd = bx;
    }
  }
  flush();

  if (($("v1080-dirty") as HTMLInputElement).checked) {
    ctx.strokeStyle = "#f85149";
    ctx.lineWidth = 1;
    for (const idx of dirty) {
      const bx = idx % cols, by = Math.floor(idx / cols);
      const x = bx * BS, y = by * BS;
      const bw = Math.min(BS, W - x), bh = Math.min(BS, H - y);
      ctx.strokeRect(x + 0.5, y + 0.5, bw - 1, bh - 1);
    }
  }
}

async function prepare(): Promise<void> {
  if (enc) return;
  status("编码中（1920×1080 · 24 帧 · 行预测 + 块匹配）…");
  await new Promise((res) => setTimeout(res, 30));

  const t0 = performance.now();
  const e = encodeVideo2(demoSource1080(W, H, N, FPS), { blockSize: BS, search: SEARCH, keyInterval: N });

  // 紧凑池 + 调度器布局：内核 + 1080p DISPLAY 双槽 + 码流（同池）
  const pk = new PackedTernaryMem(3 ** 14);
  pm = new PoolManager({ raw: pk }, 3 ** 14, { bandwidthCellsPerSec: 80_000_000, frameRate: FPS });
  pm.setBudget("display", Infinity);
  pm.setBudget("video", 2 * W * H + 200_000);
  pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
  const frontR = pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: W * H, pinned: true });
  const backR = pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: W * H, pinned: true });
  const streamR = pm.alloc({ name: "video.tcv3", owner: "video", cls: "PERSISTENT", cells: e.streamCells, opts: { compressible: false } });
  if (!streamR) throw new Error("码流分配失败");
  for (let i = 0; i < e.streamCells; i++) pk.writeRawAt(streamR.base + i, e.stream[i]);
  const back = new Array<string>(e.streamCells);
  for (let i = 0; i < e.streamCells; i++) {
    const sv = pk.readAt(streamR.base + i);
    if (sv === null) throw new Error(`码流读回缺格 @${streamR.base + i}`);
    back[i] = sv;
  }
  frontBase = frontR.base;
  backBase = backR.base;

  packed = pk;
  enc = e;
  decoder = new VideoDecoder2(back, e.spec);
  frameBuf = new Int16Array(W * H);
  lut = buildLut();

  const cv = $("v1080-screen") as HTMLCanvasElement;
  const ctx = cv.getContext("2d")!;
  img = ctx.createImageData(W, H);
  data32 = new Uint32Array(img.data.buffer);

  buildTimeline();
  $("v1080-summary").textContent = summary();

  // 首帧 I：解码 → 写 back 槽 → 交换 → 从 front 槽整帧渲染 → 缓存关键帧
  const got = decoder.next();
  if (!got) throw new Error("首帧解码失败");
  frameBuf.set(got.frame);
  blitFull(got.frame, backBase);
  const oldF = frontBase; frontBase = backBase; backBase = oldF;
  renderFull();
  ctx.putImageData(img, 0, 0);
  keyFrame = got.frame.slice();
  keyImg = new Uint8ClampedArray(img.data);
  frameIdx = 0;
  currentKind = "I";
  lastDirty = [];
  markTimeline(0);

  const ms = performance.now() - t0;
  status(`就绪：编码+首帧 ${ms.toFixed(0)}ms · 点「播放」`);
  $("v1080-now").textContent = nowText();
}

function loopReset(): void {
  if (!decoder || !keyFrame || !keyImg || !img || !frameBuf || !packed) return;
  const t0 = performance.now();
  // 显示回关键帧（解码帧缓冲 4MB Int16，不经过池字符串）
  frameBuf.set(keyFrame);
  img.data.set(keyImg);
  blitFull(keyFrame, frontBase);      // 池内 DISPLAY 槽同步回关键帧
  ctx2d().putImageData(img, 0, 0);
  if (!decoder.restartFromKey(keyFrame)) decoder.reset();
  frameIdx = 0;
  currentKind = "I";
  lastDirty = [];
  markTimeline(0);
  renderMs = performance.now() - t0;
}

function showNext(): void {
  if (!decoder || !enc || !pm) return;
  const tDec0 = performance.now();
  let got = decoder.next();
  if (!got) {
    loopReset();
    got = decoder.next();
  }
  decodeMs = performance.now() - tDec0;
  if (!got) return;

  pm.beginFrame();
  if (got.kind === "I") {
    frameBuf!.set(got.frame);
    const tR = performance.now();
    blitFull(got.frame, backBase);                 // I 帧：整帧写 back 槽
    const tmpF = frontBase; frontBase = backBase; backBase = tmpF;   // present：新帧成为 front
    renderFull();
    ctx2d().putImageData(img!, 0, 0);
    renderMs = performance.now() - tR;
    keyFrame = got.frame.slice();
    keyImg = new Uint8ClampedArray(img!.data);
    lastDirty = [];
  } else {
    lastDirty = got.dirty;
    const tR = performance.now();
    blitFull(got.frame, backBase);                 // P 帧：双槽镜像必须整帧 blit
    const tmpF = frontBase; frontBase = backBase; backBase = tmpF;   // present
    renderDirty(got.frame, got.dirty);
    renderMs = performance.now() - tR;
  }
  if (!pm.charge("display", W * H) || !pm.charge("video", got.kind === "I" ? W * H : lastDirty.length * BS * BS)) qosOk = false;

  frameIdx = got.index;
  currentKind = got.kind;
  markTimeline(got.index);
  $("v1080-now").textContent = nowText();
  $("v1080-detail").textContent =
    `解码 ${decodeMs.toFixed(1)}ms · 渲染 ${renderMs.toFixed(1)}ms · ` +
    `脏块 ${lastDirty.length}/${totalBlocks}（${((lastDirty.length / totalBlocks) * 100).toFixed(1)}%）`;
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
        $("v1080-now").textContent = nowText();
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
  if (keyFrame && decoder) {
    loopReset();
  } else {
    decoder!.reset();
  }
  shownFps = 0;
  $("v1080-now").textContent = nowText();
  status("回到关键帧");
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
  $("v1080-summary").textContent = "—";
  $("v1080-now").textContent = "—";
  $("v1080-detail").textContent = "—";
}

(window as unknown as Record<string, unknown>).v1080Play = play;
(window as unknown as Record<string, unknown>).v1080Stop = stop;
(window as unknown as Record<string, unknown>).v1080Replay = replay;
(window as unknown as Record<string, unknown>).v1080Step = step;
(window as unknown as Record<string, unknown>).v1080Prepare = prepare;
(window as unknown as Record<string, unknown>).v1080Bench = async (n = 24) => {
  if (!enc) await prepare();
  if (!decoder || !enc) throw new Error("尚未编码");
  stop();
  decoder.reset();
  frameIdx = -1;
  const iTimes: number[] = [], pTimes: number[] = [];
  const t0 = performance.now();
  const frames = Math.min(n, N);
  for (let k = 0; k < frames; k++) {
    const tA = performance.now();
    const got = decoder.next();
    if (!got) break;
    const ms = performance.now() - tA;
    (got.kind === "I" ? iTimes : pTimes).push(ms);
    if (got.kind === "I") {
      frameBuf!.set(got.frame);
      blitFull(got.frame, backBase);
      const tmpF = frontBase; frontBase = backBase; backBase = tmpF;
      renderFull();
      ctx2d().putImageData(img!, 0, 0);
      keyFrame = got.frame.slice();
      keyImg = new Uint8ClampedArray(img!.data);
    } else {
      blitFull(got.frame, backBase);
      const tmpF = frontBase; frontBase = backBase; backBase = tmpF;
      renderDirty(got.frame, got.dirty);
    }
    frameIdx = got.index;
    currentKind = got.kind;
  }
  const total = performance.now() - t0;
  return {
    frames,
    totalMs: total,
    msPerFrame: total / frames,
    iAvg: iTimes.length ? iTimes.reduce((a, b) => a + b, 0) / iTimes.length : 0,
    pAvg: pTimes.length ? pTimes.reduce((a, b) => a + b, 0) / pTimes.length : 0,
    fpsUpper: 1000 / (total / frames),
  };
};
(window as unknown as Record<string, unknown>).__v1080 = () => ({
  prepared: !!enc,
  playing,
  frameIdx,
  kind: currentKind,
  dirty: lastDirty.length,
  totalBlocks,
  decodeMs,
  renderMs,
  qosOk,
  fps: shownFps,
  pool: pm ? (() => { const s = pm.stats(); return { used: s.used, util: +(s.utilization * 100).toFixed(1), free: s.free }; })() : null,
  stats: enc ? {
    streamCells: enc.streamCells,
    rawCells: enc.rawCells,
    ratio: enc.ratio,
    iFrames: enc.iFrames,
    pFrames: enc.pFrames,
    mvCount: enc.mvCount,
    poolSeconds: enc.poolSeconds,
  } : null,
});

boot();