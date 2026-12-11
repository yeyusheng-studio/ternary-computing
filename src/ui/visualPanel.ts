/**
 * VisualPanel —— 三进制可视化面板
 * 把 trit 流渲染成三态像素（canvas），让三进制以三进制的样子被看见。
 */

import { tritsToBlocks, textToBlocks, tritStats } from "../core/tritVisual.js";
import { charToTrits } from "../core/tritCharsetCjk.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

function visDraw(canvas: HTMLCanvasElement, trits: string) {
  const ctx = canvas.getContext("2d")!;
  const { rows, cols } = tritsToBlocks(trits, Math.min(24, Math.max(6, colsOf(trits))));
  const cell = 18;
  const w = cols * cell;
  const h = rows.length * cell;
  canvas.width = Math.max(1, w);
  canvas.height = Math.max(1, h);

  ctx.clearRect(0, 0, w, h);
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      const b = rows[r][c];
      ctx.fillStyle = b.color;
      ctx.fillRect(c * cell, r * cell, cell - 1, cell - 1);
    }
  }
}

/** 估算合理列数：每字符一行时取首行 trit 数 */
function colsOf(trits: string): number {
  const clean = trits.replace(/[^012]/g, "");
  return Math.min(clean.length, 64);
}

function visRender() {
  const input = ($("vis-input") as HTMLInputElement).value;
  const canvas = $("vis-canvas") as HTMLCanvasElement;
  const statsEl = $("vis-stats");

  if (input.length === 0) {
    const ctx = canvas.getContext("2d")!;
    canvas.width = 240; canvas.height = 40;
    ctx.clearRect(0, 0, 240, 40);
    statsEl.textContent = "输入 trit 或文本…";
    return;
  }

  // 支持两种输入：纯 trit（0/1/2）或文本（自动编码）
  const onlyTrits = /^[012]+$/.test(input);
  let trits: string;
  let label: string;
  if (onlyTrits) {
    trits = input;
    label = `trit 流（${trits.length} trit）`;
  } else {
    trits = "";
    for (const ch of input) {
      try { trits += charToTrits(ch); } catch { /* skip */ }
    }
    label = `文本 "${input}" → 编码（${trits.length} trit）`;
  }

  visDraw(canvas, trits);
  const s = tritStats(trits);
  statsEl.innerHTML =
    `${label} · ` +
    `<span style="color:#22c55e">1=正 ${s.ones}</span> · ` +
    `<span style="color:#ef4444">2=负 ${s.twos}</span> · ` +
    `<span style="color:#6b7280">0=不参与 ${s.zeros}</span>`;
}

(window as unknown as Record<string, unknown>).visRender = visRender;
($("vis-input") as HTMLInputElement).addEventListener("input", visRender);
visRender();
