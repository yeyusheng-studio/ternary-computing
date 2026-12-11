/**
 * TFF 三进制浮点计算器面板
 * 交互：输入两个十进制数，选运算（+−×÷），显示 TFF 表示与结果
 */

import {
  fromNumber, toNumber, add, subtract, multiply, divide,
  toString as tffToString, negate as tffNegate, ZERO,
} from "../core/tff.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

function fmt(x: number): string {
  if (Math.abs(x) < 1e-6 && x !== 0) return x.toExponential(4);
  return String(parseFloat(x.toPrecision(10)));
}

/** 渲染三进制 trit（含小数点和指数） */
function renderTritText(s: string): string {
  return s.split("").map((ch) => {
    if (ch === "T" || ch === "t") return `<span class="trit tn">T</span>`;
    if (ch === "1") return `<span class="trit t1">1</span>`;
    if (ch === "." || ch === "^" || ch === "×" || ch === " ") return `<span class="dim">${ch}</span>`;
    return `<span class="trit t0">0</span>`;
  }).join("");
}

function tffRun() {
  const aStr = ($("tff-a") as HTMLInputElement).value;
  const bStr = ($("tff-b") as HTMLInputElement).value;
  const op = ($("tff-op") as HTMLSelectElement).value;
  const frac = Number(($("tff-frac") as HTMLSelectElement).value);

  const a = Number(aStr);
  const b = Number(bStr);
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    $("tff-out").innerHTML = `<span class="dim">请输入有效数字</span>`;
    return;
  }

  try {
    const ta = fromNumber(a, frac);
    const tb = fromNumber(b, frac);

    let result;
    switch (op) {
      case "add": result = add(ta, tb); break;
      case "sub": result = subtract(ta, tb); break;
      case "mul": result = multiply(ta, tb); break;
      case "div":
        if (toNumber(tb) === 0) throw new Error("除数为零");
        result = divide(ta, tb, frac + 8);
        break;
      default: result = ZERO;
    }
    const resultNum = toNumber(result);
    const exactA = a === 0 ? "0.0×3^0" : tffToString(fromNumber(a, frac));
    const exactB = b === 0 ? "0.0×3^0" : tffToString(fromNumber(b, frac));

    // 误差展示：TFF 结果 vs 精确（JS double 作参考）
    let exact;
    switch (op) {
      case "add": exact = a + b; break;
      case "sub": exact = a - b; break;
      case "mul": exact = a * b; break;
      case "div": exact = a / b; break;
      default: exact = resultNum;
    }
    const err = Math.abs(resultNum - exact);

    $("tff-out").innerHTML = `
      <div class="dim">A = ${renderTritText(exactA)}</div>
      <div class="dim">B = ${renderTritText(exactB)}</div>
      <div style="margin-top:8px;">
        <span class="dim">结果（TFF 三进制浮点）：</span>
      </div>
      <div class="big">${renderTritText(tffToString(result))}</div>
      <div class="dim">十进制 ≈ ${fmt(resultNum)}（误差 ${err.toExponential(2)}）</div>
    `;
  } catch (e) {
    $("tff-out").innerHTML = `<span class="dim">错误：${(e as Error).message}</span>`;
  }
}

function tffShowRoundtrip() {
  const aStr = ($("tff-a") as HTMLInputElement).value;
  const frac = Number(($("tff-frac") as HTMLSelectElement).value);
  const a = Number(aStr);
  if (!Number.isFinite(a)) { $("tff-out").innerHTML = `<span class="dim">请输入有效数字</span>`; return; }

  const ta = fromNumber(a, frac);
  const back = toNumber(ta);
  const err = Math.abs(back - a);

  $("tff-out").innerHTML = `
    <div>十进制 ${a}</div>
    <div style="margin-top:6px;">→ TFF：${renderTritText(tffToString(ta))}</div>
    <div style="margin-top:6px;">→ 回转：${fmt(back)}</div>
    <div class="dim" style="margin-top:6px;">往返误差 ${err.toExponential(3)}</div>
  `;
}

function tffDemo() {
  // 演示：1/3 系列（三进制干净）vs 1/2（三进制不干净）
  const cases = [
    { name: "1/3（三进制干净，有限位精确）", x: 1 / 3 },
    { name: "1/9（三进制干净）", x: 1 / 9 },
    { name: "1/27（三进制干净）", x: 1 / 27 },
    { name: "1/2（三进制无限循环，有误差）", x: 0.5 },
    { name: "1/4（三进制无限循环）", x: 0.25 },
  ];
  const frac = Number(($("tff-frac") as HTMLSelectElement).value);
  let html = "<table><tr><th>数</th><th>TFF 表示</th><th>回转</th><th>误差</th></tr>";
  for (const c of cases) {
    const t = fromNumber(c.x, frac);
    const back = toNumber(t);
    const err = Math.abs(back - c.x);
    const clean = err < 1e-10 ? "✅" : "❌";
    html += `<tr>
      <td>${c.name}</td>
      <td style="text-align:left;font-size:12px;">${renderTritText(tffToString(t))}</td>
      <td>${fmt(back)}</td>
      <td>${err.toExponential(2)} ${clean}</td>
    </tr>`;
  }
  html += "</table>";
  $("tff-out").innerHTML = html;
}

(window as unknown as Record<string, unknown>).tffRun = tffRun;
(window as unknown as Record<string, unknown>).tffShowRoundtrip = tffShowRoundtrip;
(window as unknown as Record<string, unknown>).tffDemo = tffDemo;

// 初始展示
tffRun();
