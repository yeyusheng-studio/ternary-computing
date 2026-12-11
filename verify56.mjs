/**
 * verify56：猜数字游戏（三进制真实应用 C）
 *
 * TC-1 上跑真东西：秘密数 vs 猜数，CMP 三向给反馈。
 *
 * 验证：
 * 1. 猜太大 → 反馈 1
 * 2. 猜太小 → 反馈 T
 * 3. 猜中 → 反馈 0
 * 4. 负数也能猜（三进制天然支持）
 * 5. 一轮完整流程（secret=7 猜 7 中）
 */

import { playGuess } from "./dist/ui/guessGame.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 猜数字（TC-1 真实应用） ==");

// 1. 猜太大
console.log("\n[1] secret=5, guess=8 → 太大");
{
  const r = playGuess(5, 8);
  check("反馈 = 1", r.feedback === "1", `feedback=${r.feedback}`);
  check("文字提示", r.feedbackText === "太大了 ↑", r.feedbackText);
}

// 2. 猜太小
console.log("\n[2] secret=5, guess=3 → 太小");
{
  const r = playGuess(5, 3);
  check("反馈 = T", r.feedback === "T", `feedback=${r.feedback}`);
  check("文字提示", r.feedbackText === "太小了 ↓", r.feedbackText);
}

// 3. 猜中
console.log("\n[3] secret=5, guess=5 → 猜中");
{
  const r = playGuess(5, 5);
  check("反馈 = 0", r.feedback === "0", `feedback=${r.feedback}`);
  check("文字提示", r.feedbackText === "猜中了 ✓", r.feedbackText);
}

// 4. 负数
console.log("\n[4] secret=-3, guess=-3 → 猜中（负数）");
{
  const r = playGuess(-3, -3);
  check("反馈 = 0", r.feedback === "0", `feedback=${r.feedback}`);
  const r2 = playGuess(-3, -5);
  check("-5 更小 → T", r2.feedback === "T", `feedback=${r2.feedback}`);
}

// 5. 一轮完整
console.log("\n[5] secret=7, 猜 7 中");
{
  const r = playGuess(7, 7);
  check("反馈 = 0", r.feedback === "0");
  check("秘密数三进制", r.secret === "1T1", `secret=${r.secret}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
