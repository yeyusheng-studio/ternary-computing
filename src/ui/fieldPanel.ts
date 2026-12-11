/**
 * 三态场 UI 面板
 * 可视化"记忆→联想→反哺"闭环，展示 0=不参与（镜子）哲学
 */

import { TernaryField } from "../field/ternaryField.js";

const FIELD_N = 48;    // 场大小
const PATTERN_N = 48;  // 模式长度

let field: TernaryField | null = null;
let patterns: number[][] = [];
let currentPattern = -1;
let learnedCount = 0;

const $ = (id: string) => document.getElementById(id) as HTMLElement;

/** 生成一个区段正交模式（每模式活跃 8 位，随机 ±1） */
function makePattern(idx: number): number[] {
  const arr = new Array(PATTERN_N).fill(0);
  let s = 1000 + idx * 77;
  const rand = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const seg = 8;
  const base = idx * seg;
  for (let i = 0; i < seg; i++) {
    if (base + i < PATTERN_N) arr[base + i] = rand() < 0.5 ? 1 : -1;
  }
  return arr;
}

function drawWeights() {
  const canvas = $("tf-canvas") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d");
  if (!ctx || !field) return;
  const mem = field.memory;
  const cell = 300 / FIELD_N;
  for (let i = 0; i < FIELD_N; i++) {
    for (let j = 0; j < FIELD_N; j++) {
      const w = mem[i][j];
      ctx.fillStyle = w === 1 ? "#3fb950" : w === -1 ? "#f85149" : "#1c2333";
      ctx.fillRect(j * cell, i * cell, cell, cell);
    }
  }
}

function drawPattern(p: number[], label: string) {
  const s = p.map((v) => (v > 0 ? "1" : v < 0 ? "T" : "0")).join("");
  $("tf-pattern").innerHTML = `<div>${label}</div><div style="margin-top:4px;font-size:11px;color:var(--dim);word-break:break-all;">${s}</div>`;
}

function log(msg: string) {
  const el = $("tf-log");
  el.innerHTML = `<div style="color:var(--accent2);">${msg}</div>` + el.innerHTML;
  // 保留最近 8 条
  while (el.children.length > 8) el.removeChild(el.lastChild as Node);
}

// ---------- 操作 ----------
function tfInit() {
  field = new TernaryField(FIELD_N);
  patterns = [];
  learnedCount = 0;
  currentPattern = -1;
  drawWeights();
  $("tf-status").textContent = `已初始化：N=${FIELD_N}，可学 ${Math.floor(PATTERN_N / 8)} 个模式`;
  $("tf-pattern").textContent = "等待学习模式...";
  log("场已初始化（权重全 0 = 全镜子，等待记忆）");
}

function tfLearn() {
  if (!field) { tfInit(); field = new TernaryField(FIELD_N); }
  const idx = learnedCount;
  if (idx >= Math.floor(PATTERN_N / 8)) { log("⚠️ 模式已学满（区段用尽）"); return; }
  const p = makePattern(idx);
  patterns.push(p);
  field.learn(p);
  learnedCount++;
  currentPattern = idx;
  drawWeights();
  drawPattern(p, `已学习模式 ${idx}（区段 ${idx * 8}~${idx * 8 + 7}）`);
  $("tf-status").textContent = `记忆 ${learnedCount} 个模式 | 权重矩阵已更新`;
  log(`记忆+1：模式${idx} 写入权重（0=隔离带生效）`);
}

function tfRecall() {
  if (!field || learnedCount === 0) { log("⚠️ 先学习一个模式"); return; }
  const idx = currentPattern >= 0 ? currentPattern : 0;
  const p = patterns[idx];
  // 残缺输入：只留一半
  const partial = p.map((v, i) => (i % 2 === 0 ? v : 0));
  drawPattern(partial, `联想输入：模式${idx} 残缺一半（第${idx * 8}~${idx * 8 + 7}区段）`);
  const r = field.recall(partial);
  const m = TernaryField.matchMetrics(r.result, p);
  drawPattern(r.result, `联想结果 → 记忆内容匹配 ${(m.nonzeroMatch * 100).toFixed(0)}%`);
  $("tf-status").textContent = `联想完成（${r.iters} 次迭代收敛）| 内容 ${(m.nonzeroMatch * 100).toFixed(0)}% 保留`;
  log(`联想：残缺 → 恢复模式${idx}（内容${(m.nonzeroMatch * 100).toFixed(0)}%，0位残留${(m.zeroKeep * 100).toFixed(0)}%）`);
}

function tfReinforce() {
  if (!field || learnedCount === 0) { log("⚠️ 先学习一个模式"); return; }
  const idx = currentPattern >= 0 ? currentPattern : 0;
  const p = patterns[idx];
  const partial = p.map((v, i) => (i % 2 === 0 ? v : 0));
  const r = field.recall(partial);
  field.reinforce(r.result);   // 反哺：联想结果写回
  drawWeights();
  $("tf-status").textContent = `反哺完成：联想结果写回权重，模式${idx} 被强化`;
  log(`反哺：模式${idx} 权重强化（越用越懂）`);
}

function tfReset() {
  field = null;
  patterns = [];
  learnedCount = 0;
  currentPattern = -1;
  drawWeights();
  $("tf-status").textContent = "已重置";
  $("tf-pattern").textContent = "—";
  $("tf-log").innerHTML = "";
  log("已重置");
}

// 暴露给全局
(window as unknown as Record<string, unknown>).tfInit = tfInit;
(window as unknown as Record<string, unknown>).tfLearn = tfLearn;
(window as unknown as Record<string, unknown>).tfRecall = tfRecall;
(window as unknown as Record<string, unknown>).tfReinforce = tfReinforce;
(window as unknown as Record<string, unknown>).tfReset = tfReset;

// 自动初始化
tfInit();
