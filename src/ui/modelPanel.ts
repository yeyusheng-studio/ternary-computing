/**
 * 三态场原生模型面板（分层记忆版）
 *
 * 用 TernaryLayeredModel：每条记忆一个独立场，联想 = 输入 vs 各场能量选最低。
 * 串扰消失（verify53）——HELL 干净联想回 HELLO。
 *
 * 展示：
 * - 记忆列表（每条记忆 = 一个独立场）
 * - 联想时选中的场（能量最低）高亮
 * - 三态判定（匹配/近似/不符）
 * - 权重矩阵可视化（记忆/注意力）
 */

import { TernaryLayeredModel } from "../core/ternaryModel.js";
import { TernaryField } from "../field/ternaryField.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let model: TernaryLayeredModel | null = null;

function ensureModel(): TernaryLayeredModel {
  if (!model) model = new TernaryLayeredModel(5);
  return model;
}

function renderMemories() {
  const m = ensureModel();
  const mems = m.memories;
  $("model-memories").innerHTML = mems.length === 0
    ? "<span class='dim'>还没学过单词。学几个（如 HELLO / WORLD / THREE）再联想。</span>"
    : mems.map((t, i) => `<span class="badge match" style="cursor:pointer;" title="第 ${i} 个场" onclick="modelFocus(${i})">${t}</span>`).join(" ");
}

function renderVerdict(vt: number, verdict: string, conf: number) {
  const map: Record<string, { label: string; cls: string }> = {
    match: { label: "匹配（1）", cls: "match" },
    approx: { label: "近似（0）", cls: "approx" },
    mismatch: { label: "不符（T）", cls: "mismatch" },
  };
  const m = map[verdict] ?? map.mismatch;
  $("model-verdict").innerHTML =
    `<span class="badge ${m.cls}" style="font-size:14px;">${m.label}</span>` +
    `<span class="dim" style="margin-left:8px;">内容保留 ${(conf * 100).toFixed(0)}%</span>`;
}

/** 画某个场的权重矩阵（记忆/注意力可视化） */
function drawField(field: TernaryField | null, title: string) {
  const canvas = $("model-canvas") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $("model-canvas-title").textContent = title;
  if (!field) return;
  const mem = field.memory;
  const N = field.n;
  const cell = Math.max(1, Math.floor(canvas.width / N));
  const size = cell * N;
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const w = mem[i][j];
      ctx.fillStyle = w === 1 ? "#22c55e" : w === -1 ? "#ef4444" : "#1c2333";
      ctx.fillRect(j * cell, i * cell, cell, cell);
    }
  }
}

function modelFocus(idx: number) {
  const m = ensureModel();
  const mems = m.memories;
  if (idx >= mems.length) return;
  const f = m.getLayer(idx);
  if (f) drawField(f, `聚焦「${mems[idx]}」的场（权重矩阵 = 记忆/注意力）`);
  $("model-status").textContent = `聚焦记忆「${mems[idx]}」（第 ${idx} 场）`;
}

function modelLearn() {
  const m = ensureModel();
  const input = $("model-input") as HTMLInputElement;
  const word = input.value.trim().toUpperCase();
  if (!word) { $("model-status").textContent = "先输入一个单词"; return; }
  if (word.length > 5) { $("model-status").textContent = `单词太长（最多 5 字符）：${word}`; return; }
  m.learn(word);
  renderMemories();
  // 显示这个新场
  drawLastField(m);
  $("model-status").textContent = `已学习「${word}」（第 ${m.memorySize} 条记忆 = 第 ${m.memorySize - 1} 个独立场）`;
  input.value = "";
}

/** 画出最近一条记忆的场 */
function drawLastField(m: TernaryLayeredModel) {
  const f = m.getLayer(m.memorySize - 1);
  if (f) drawField(f, `记忆「${m.memories[m.memories.length - 1]}」的场（权重矩阵 = 记忆/注意力）`);
}

function modelRecall() {
  const m = ensureModel();
  if (m.memorySize === 0) { $("model-status").textContent = "先学一个单词再联想"; return; }
  const input = $("model-input") as HTMLInputElement;
  const q = input.value.trim().toUpperCase() || m.memories[0];
  const r = m.recall(q, { protectZero: true });
  renderVerdict(r.verdictTrit, r.verdict, r.confidence);
  $("model-status").textContent = `输入「${q}」→ 联想「${r.associated.trim()}」（${r.iters} 轮收敛，记忆 ${r.memorySize} 条）`;
  $("model-assoc").textContent = `联想结果：${r.associated.trim()}`;
}

/** 真自回归生成（续写） */
function modelGenerate() {
  const m = ensureModel();
  if (m.memorySize === 0) { $("model-status").textContent = "先学一个单词再生成"; return; }
  const input = $("model-input") as HTMLInputElement;
  const seed = input.value.trim().toUpperCase() || m.memories[0].slice(0, 2);
  const g = m.generate(seed, 6);
  $("model-assoc").textContent = `生成：${g.text}`;
  const stepsHtml = g.steps.map((s, i) =>
    `<div>第${i + 1}步：上下文「${s.ctx.trimEnd()}」→ 预测「${s.next}」（置信度 ${(s.conf * 100).toFixed(0)}%）</div>`
  ).join("");
  $("model-status").innerHTML = `续写完成，共 ${g.steps.length} 步：<br>${stepsHtml}`;
  input.value = "";
}

function modelReset() {
  model = new TernaryLayeredModel(5);
  renderMemories();
  $("model-verdict").innerHTML = "";
  $("model-assoc").textContent = "";
  $("model-status").textContent = "已重置（记忆清空）";
  drawField(null, "（无记忆）");
}

(window as unknown as Record<string, unknown>).modelLearn = modelLearn;
(window as unknown as Record<string, unknown>).modelRecall = modelRecall;
(window as unknown as Record<string, unknown>).modelGenerate = modelGenerate;
(window as unknown as Record<string, unknown>).modelReset = modelReset;
(window as unknown as Record<string, unknown>).modelFocus = modelFocus;

renderMemories();
drawField(null, "（先学习一个单词，这里会显示它的权重矩阵 = 记忆/注意力）");
