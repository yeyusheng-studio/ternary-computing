/**
 * 猜数字游戏面板（三进制真实应用 C）
 *
 * TC-1 上跑真东西：秘密数存内存，玩家猜数，CMP 三向给反馈。
 * 展示三进制猜数字的味道：反馈是三态（太大/太小/猜中），
 * 且整个过程跑在真三进制 VM 上（ternaryArith 运算）。
 */

import { playGuess } from "./guessGame.js";
import { toTern } from "../core/ternaryVM.js";
import { fromBalancedTernary } from "../core/ternary.js";

const $ = (id: string) => document.getElementById(id) as HTMLElement;

let secret = 42; // 默认秘密数

function guessNew() {
  secret = Math.floor(Math.random() * 99) - 49; // -49..49
  $("guess-status").innerHTML = `已定一个新秘密数（区间 -49..49）。猜吧！<span class="dim">（三进制 ${toTern(secret)}）</span>`;
  $("guess-feedback").textContent = "";
  $("guess-history").innerHTML = "";
}

function guessRun() {
  const input = $("guess-input") as HTMLInputElement;
  const g = Number(input.value);
  if (!Number.isFinite(g)) { $("guess-status").textContent = "输入一个数字"; return; }
  const r = playGuess(secret, g);
  const history = $("guess-history");
  history.innerHTML = `<div>猜 ${g}（三进制 ${r.guess}）→ <b>${r.feedbackText}</b></div>` + history.innerHTML;
  $("guess-feedback").textContent = r.feedbackText;
  if (r.feedback === "0") {
    $("guess-status").innerHTML = `🎉 猜中了！秘密数是 ${secret}（三进制 ${r.secret}）。<button class="ghost" onclick="guessNew()">再来一局</button>`;
  } else {
    $("guess-status").textContent = "没猜中，继续。";
  }
  input.value = "";
  input.focus();
}

(window as unknown as Record<string, unknown>).guessNew = guessNew;
(window as unknown as Record<string, unknown>).guessRun = guessRun;

// 初始
guessNew();
