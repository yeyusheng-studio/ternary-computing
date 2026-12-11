/**
 * 猜数字 AI · 三向收敛面板
 *
 * 展示三分搜索（三进制语义）：每次 CMP 三态反馈 → 排除 2/3 区间。
 * 对比二分搜索（二进制语义）：每步只排除 1/2。
 * "1.585 bit/步" → 更少步数找中。
 */

import { ternarySearch, binarySearch } from "../core/ternarySearch.js";
import { toTern } from "../core/ternaryVM.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

const RANGE_LO = -40;
const RANGE_HI = 40;

function searchRun() {
  const input = $("search-secret") as HTMLInputElement;
  const secret = Number(input.value);
  if (!Number.isFinite(secret) || secret < RANGE_LO || secret > RANGE_HI) {
    $("search-status").textContent = `请输入 -40..40 之间的整数`;
    return;
  }

  const t = ternarySearch(secret, RANGE_LO, RANGE_HI);
  const b = binarySearch(secret, RANGE_LO, RANGE_HI);

  // 结果统计
  $("search-status").innerHTML =
    `秘密数 <b>${secret}</b>（三进制 <b>${toTern(secret)}</b>）` +
    `<br>三分搜索 <b style="color:#22c55e">${t.stepCount}</b> 步找到 · 二分搜索 <b style="color:#f85149">${b.stepCount}</b> 步` +
    `<br><span class="dim">每次三分排除 2/3 区间（1.585 bit/步），二分只排除 1/2（1 bit/步）</span>`;

  // 收敛过程表格（三进制）
  const rows = t.steps.map((s, i) => {
    const hitMark = s.hit ? " 🎯" : "";
    return `<tr>
      <td>${s.step}</td>
      <td>[${s.lo}, ${s.hi}]</td>
      <td>${s.m1}</td>
      <td>${s.m2}</td>
      <td>${s.hit ? "命中" + hitMark : "继续"}</td>
    </tr>`;
  }).join("");
  $("search-table").innerHTML =
    `<table><tr><th>步</th><th>区间</th><th>分点1</th><th>分点2</th><th>结果</th></tr>${rows}</table>`;

  // 区间收缩可视化
  const canvas = $("search-canvas") as HTMLCanvasElement;
  const ctx = canvas.getContext("2d")!;
  const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const total = RANGE_HI - RANGE_LO + 1;
  const stepH = H / t.steps.length;
  t.steps.forEach((s, i) => {
    const y = i * stepH + stepH / 2;
    const x0 = (s.lo - RANGE_LO) / total * W;
    const x1 = (s.hi - RANGE_LO + 1) / total * W;
    ctx.fillStyle = `rgba(124,108,240,${0.8 - i * 0.05})`;
    ctx.fillRect(x0, y - 3, x1 - x0, 6);
    // 分点
    const mx1 = (s.m1 - RANGE_LO) / total * W;
    const mx2 = (s.m2 - RANGE_LO) / total * W;
    ctx.fillStyle = "#22c55e";
    ctx.fillRect(mx1 - 2, y - 6, 4, 12);
    ctx.fillRect(mx2 - 2, y - 6, 4, 12);
  });
  // 秘密数位置
  const sx = (secret - RANGE_LO) / total * W;
  ctx.fillStyle = "#f85149";
  ctx.fillRect(sx - 2, 0, 4, H);
}

(window as unknown as Record<string, unknown>).searchRun = searchRun;

// 初始
($("search-secret") as HTMLInputElement).value = "13";
searchRun();
