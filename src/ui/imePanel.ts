/**
 * IME 输入法交互面板
 * 交互：输入 trit → 看候选（三态标记）→ 选字/点候选上屏
 */

import {
  lookupChar, lookupTrits, prefixCandidates, typeTrits,
} from "../core/tritIME.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

/** 三态标记渲染 */
function stateBadge(s: 1 | 0 | -1): string {
  if (s === 1) return `<span class="badge match">匹配</span>`;
  if (s === 0) return `<span class="badge approx">近似</span>`;
  return `<span class="badge mismatch">不符</span>`;
}

function imeRenderCandidates() {
  const input = ($("ime-input") as HTMLInputElement).value.replace(/[^012]/g, "");
  const cands = prefixCandidates(input, 12);

  if (input.length === 0) {
    $("ime-cands").innerHTML = `<span class="dim">输入 trit 前缀（0/1/2）开始。ASCII 以 0 开头（6 trit），中文/符号以 1 开头（12 trit）。</span>`;
    $("ime-preview").innerHTML = "";
    return;
  }

  // 直接上屏（完整字符）
  const typed = typeTrits(input);
  $("ime-preview").innerHTML = typed.length > 0
    ? `上屏：<span class="big">${typed}</span>`
    : `<span class="dim">不完整字符…</span>`;

  if (cands.length === 0) {
    $("ime-cands").innerHTML = `<span class="dim">无候选（前缀非法？）</span>`;
    return;
  }

  $("ime-cands").innerHTML = cands.map((c) => `
    <span class="cand" onclick="imePick('${c.char}')" title="${c.trits}">
      ${c.char} ${stateBadge(c.state)}
    </span>
  `).join("");
}

function imePick(char: string) {
  const out = ($("ime-out") as HTMLInputElement);
  out.value += char;
}

function imeClear() {
  ($("ime-input") as HTMLInputElement).value = "";
  ($("ime-out") as HTMLInputElement).value = "";
  imeRenderCandidates();
}

function imeTypeExample() {
  // 输入 "HELLO" 的完整编码
  const text = "HELLO";
  let trits = "";
  for (const ch of text) trits += lookupChar(ch) ?? "";
  ($("ime-input") as HTMLInputElement).value = trits;
  imeRenderCandidates();
}

(window as unknown as Record<string, unknown>).imePick = imePick;
(window as unknown as Record<string, unknown>).imeClear = imeClear;
(window as unknown as Record<string, unknown>).imeTypeExample = imeTypeExample;
(window as unknown as Record<string, unknown>).imeRenderCandidates = imeRenderCandidates;

// 输入监听
const inputEl = $("ime-input") as HTMLInputElement;
inputEl.addEventListener("input", imeRenderCandidates);
imeRenderCandidates();
