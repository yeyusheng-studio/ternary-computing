/**
 * demoAV —— A/V 演示内容（面板与 gen-av-demo.mjs 共用，单一事实源）
 *
 * 视频：27 色带背景（压缩参考）+ 缓移方块（整段一个来回）+ 慢速抛物线弹跳球（整段两次落地）
 * 音频：C 大调五声音阶拱形旋律，每音衰减包络
 * 码流由 gen-av-demo.mjs 预生成到 demo/（TCV3 Q1 + DPCM）——浏览器端只加载、入池、解码、播放，
 * 不做开机重编码（真实设备也是放磁盘上的媒体文件）。
 */
import type { VideoSource3 } from "./ternaryVideo3.js";

export const DEMO = { W: 704, H: 1024, NV: 72, FPS: 24, SR: 44100, SECONDS: 3 };

export function demoSourceAV(w = DEMO.W, h = DEMO.H, count = DEMO.NV, fps = DEMO.FPS): VideoSource3 {
  return {
    w, h, fps, count,
    frame(t: number) {
      const n = w * h;
      const r = new Int8Array(n), g = new Int8Array(n), b = new Int8Array(n);
      const bandW = w / 27;
      for (let y = 0; y < h; y++) {
        const base = y * w;
        for (let x = 0; x < w; x++) {
          const l = Math.min(26, Math.floor(x / bandW)) - 13;
          r[base + x] = l; g[base + x] = -5; b[base + x] = 5;
        }
      }
      const side = Math.max(6, Math.floor(Math.min(w, h) / 10));
      const span = Math.max(1, w - side);
      const u = (t / count) * span * 2;
      const sx = Math.round(u <= span ? u : span * 2 - u);
      const sy = Math.floor(h * 0.08);
      for (let y = sy; y < Math.min(h, sy + side); y++) {
        for (let x = sx; x < Math.min(w, sx + side); x++) {
          r[y * w + x] = 13; g[y * w + x] = 10; b[y * w + x] = 2;
        }
      }
      const rad = Math.max(3, Math.floor(Math.min(w, h) / 16));
      const cx = Math.round(w * 0.5 + (w * 0.3) * Math.sin((2 * Math.PI * t) / count));
      const half = count / 2;
      const ph = (t % half) / half;
      const cy = Math.round(h * 0.2 + h * 0.6 * 4 * ph * (1 - ph));
      for (let y = Math.max(0, cy - rad); y <= Math.min(h - 1, cy + rad); y++) {
        const dy = y - cy;
        const halfW = Math.floor(Math.sqrt(rad * rad - dy * dy));
        for (let x = Math.max(0, cx - halfW); x <= Math.min(w - 1, cx + halfW); x++) {
          r[y * w + x] = 13; g[y * w + x] = -5; b[y * w + x] = -5;
        }
      }
      return { r, g, b };
    },
  };
}

export function melodyAudio(n = DEMO.SR * DEMO.SECONDS, sampleRate = DEMO.SR): Int16Array {
  const NOTES = [523.25, 587.33, 659.25, 783.99, 880.0, 783.99, 659.25, 587.33,
                 523.25, 659.25, 783.99, 1046.5];
  const pcm = new Int16Array(n);
  const noteN = Math.floor(n / NOTES.length);
  const dur = noteN / sampleRate;
  for (let k = 0; k < NOTES.length; k++) {
    const f = NOTES[k];
    for (let i = 0; i < noteN && k * noteN + i < n; i++) {
      const tl = i / sampleRate;
      const env = Math.min(1, tl / 0.004) * Math.exp(-2.2 * tl / dur);
      pcm[k * noteN + i] = Math.round(9000 * env * Math.sin(2 * Math.PI * f * tl));
    }
  }
  return pcm;
}
