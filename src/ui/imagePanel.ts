/**
 * 三态场图像联想面板（残缺图像补全）
 *
 * 三态像素（0=暗/透明，1=绿，T=红）学进三态场，
 * 擦掉一半 → 联想补全。0=不参与/透明看得见。
 */

import { TritImageModel } from "../core/tritImageModel.js";
import type { Trit } from "../core/tritImageModel.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

const ROWS = 12;
const COLS = 12;
const CELL = 20;

let model: TritImageModel | null = null;
let current: Trit[][] = [];

function ensureModel(): TritImageModel {
  if (!model) model = new TritImageModel(ROWS, COLS);
  return model;
}

function draw(canvasId: string, img: Array<Array<Trit | number>>, title: string) {
  const canvas = $(canvasId) as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const v = img[r][c];
      ctx.fillStyle = v > 0 ? "#22c55e" : v < 0 ? "#ef4444" : "#1c2333";
      ctx.fillRect(c * CELL, r * CELL, CELL - 1, CELL - 1);
    }
  }
  // 标题
  $("image-title").textContent = title;
}

/** 生成随机三态图 */
function imageNew() {
  const m = ensureModel();
  model = new TritImageModel(ROWS, COLS); // 重置记忆
  const img = TritImageModel.randomImage(ROWS, COLS, Date.now() % 100000);
  m.learn(img);
  current = img;
  draw("image-orig", img, `学习了一张随机三态图（0=暗/透明，绿=1，红=T）`);
  draw("image-damaged", TritImageModel.damage(img, 0.5), "擦掉一半（原图另一半仍显示）");
  $("image-result").textContent = "点「联想补全」看恢复";
}

/** 残缺联想 */
function imageRecall() {
  const m = ensureModel();
  if (current.length === 0) return;
  const damaged = TritImageModel.damage(current, 0.5);
  const r = m.recall(damaged, { protectZero: true });
  draw("image-result-canvas", r.image, `联想补全（内容 ${(r.contentMatch * 100).toFixed(0)}% · ${r.iters} 轮）`);
  $("image-result").innerHTML =
    `联想恢复图。0=不参与/透明：被擦的格子联想后恢复，无关区域保持暗。<br>` +
    `<span class="dim">内容保留 ${(r.contentMatch * 100).toFixed(0)}%，透明保持 ${(r.zeroKeep * 100).toFixed(0)}%</span>`;
}

(window as unknown as Record<string, unknown>).imageNew = imageNew;
(window as unknown as Record<string, unknown>).imageRecall = imageRecall;

// 初始
imageNew();
