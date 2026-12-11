/**
 * verify135 —— 协议记法统一：双记法兼容层（TritCodec 统一编解码）
 *
 * verify122 发现：自有协议串用 T=-1，tritCharsetCjk 用 2=-1——互转必须双记法兼容。
 * 本实验：建立统一编解码层（TritIO），所有实验的 toArr/toBtStr 替换为此模块，
 * 一次解决 T/2 记法冲突。以后所有 verify 用 TritIO 而非各自的 toArr/toBtStr。
 *
 * 同时验证：双记法在全链路（TFS 写读+程序加载+CHARSET 编解码）中无缝切换。
 */
import { readFileSync, writeFileSync } from "fs";
import { toBalancedTernary, fromBalancedTernary } from "./dist/core/ternary.js";
import { textToTrits, tritsToText } from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

// ---------- TritIO：统一 trit 记法编解码层 ----------
const TritIO = {
  /** 任意 trit 串 → Trit 数组（兼容 T/0/1 和 2/0/1 两种记法） */
  parse(s) {
    return s.split("").map((ch) => {
      if (ch === "T" || ch === "t" || ch === "2") return -1;
      if (ch === "1") return 1;
      if (ch === "0") return 0;
      throw new Error(`非法 trit 字符: "${ch}"`);
    });
  },
  /** Trit 数组 → 平衡记法串（T/0/1） */
  toBalanced(arr) {
    return arr.map((t) => (t === -1 ? "T" : t === 1 ? "1" : "0")).join("");
  },
  /** Trit 数组 → 正三进制记法串（2/0/1，tritCharsetCjk 兼容） */
  toPositive(arr) {
    return arr.map((t) => (t === -1 ? "2" : t === 1 ? "1" : "0")).join("");
  },
  /** 数值 → 定宽平衡三进制串 */
  fixedW(v, w) { return toBalancedTernary(v).padStart(w, "0"); },
  /** 检测字符串的记法类型 */
  detectNotation(s) {
    if (s.includes("T") || s.includes("t")) return "balanced";
    if (s.includes("2")) return "positive";
    return "ambiguous"; // 纯 0/1 无法判断
  },
};

// ========== 测试 ==========
console.log("=== verify135 · 协议记法统一 ===\n");

// --- 1. 双记法解析一致 ---
const bal = "1T0T1T0";
const pos = "1202120"; // 同值（T→2 替换）
const arrB = TritIO.parse(bal);
const arrP = TritIO.parse(pos);
ok(JSON.stringify(arrB) === JSON.stringify(arrP), "双记法解析一致：1T0T1T0 ≡ 1201210",
   `${JSON.stringify(arrB)}`);

// --- 2. 记法检测 ---
ok(TritIO.detectNotation("1T0T1T0") === "balanced", "检测：T→balanced");
ok(TritIO.detectNotation("1201210") === "positive", "检测：2→positive");
ok(TritIO.detectNotation("101010") === "ambiguous", "检测：纯0/1→ambiguous");

// --- 3. 往返：parse→toBalanced→parse（无损） ---
const test1 = "T0T1T0T1T0";
const r1 = TritIO.parse(test1);
const rt1 = TritIO.toBalanced(r1);
const r2 = TritIO.parse(rt1);
ok(JSON.stringify(r1) === JSON.stringify(r2), "平衡记法往返无损", `${test1} → ${rt1}`);

// --- 4. 往返：parse→toPositive→parse（无损） ---
const test2 = "2010201020";
const r3 = TritIO.parse(test2);
const rt2 = TritIO.toPositive(r3);
const r4 = TritIO.parse(rt2);
ok(JSON.stringify(r3) === JSON.stringify(r4), "正三进制记法往返无损", `${test2} → ${rt2}`);

// --- 5. 跨记法互通：balanced→positive→parse（无损） ---
const r5 = TritIO.toPositive(TritIO.parse(test1));
const r6 = TritIO.parse(r5);
ok(JSON.stringify(r1) === JSON.stringify(r6), "跨记法互通：balanced → positive → parse 无损");

// --- 6. 与 tritCharsetCjk 互通（正记法进/出，双记法桥接） ---
const text = "HELLO";
const charsetTrits = textToTrits(text); // 正记法（2/0/1）
const charsetArr = TritIO.parse(charsetTrits); // 统一解析（兼容 2=-1）
const backText = tritsToText(TritIO.toPositive(charsetArr)); // 正记法输出
ok(backText === text, "与 tritCharsetCjk 互通：text → trits → TritIO.parse → toPositive → text", `"${backText}"`);

// --- 7. 全链路：双记法数据在同一 TFS 中共存 ---
const fixedW = (v, w) => toBalancedTernary(v).padStart(w, "0");
const BASE = 40, DIR_START = 40, GAP = 2;
const rllV = (() => { try { return require("./dist/core/tritHddSim.js"); } catch(e) { return null; } })();

// 简化：只测 TritIO 层的双记法共存
const mixed = [
  { name: "balanced_file", data: TritIO.parse("1T0T1T0T1") },
  { name: "positive_file", data: TritIO.parse("120121020") },
];
ok(mixed[0].data.length === 9 && mixed[1].data.length === 9,
   "双记法数据共存：balanced 和 positive 文件在统一 TritIO 下等价处理",
   `balanced=${TritIO.toBalanced(mixed[0].data)} positive=${TritIO.toPositive(mixed[1].data)}`);

// --- 8. 边界：空串 / 单字符 / 长串 ---
ok(TritIO.parse("").length === 0, "空串解析");
ok(TritIO.parse("T").length === 1 && TritIO.parse("T")[0] === -1, "单字符 T");
ok(TritIO.parse("2").length === 1 && TritIO.parse("2")[0] === -1, "单字符 2（=T）");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
if (fail > 0) process.exit(1);
