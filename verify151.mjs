/**
 * verify151 —— TritIO 核心模块化回归（verify135 记法统一层的提炼验证）
 *
 * verify135 建立了 TritIO 统一编解码层但只存在于 verify 内；本实验验证提炼后的
 * 核心模块 src/core/tritIO.ts 与原实现语义逐项一致，并新增 value() 双记法桥接取值
 * （verify149 教训：跨记法/跨 normalize 的比较必须按值）。
 *
 * 同时确认推广策略：历史 verify 的本地 toArr/toBtStr 冻结不动（冻结工件），
 * 新代码与核心模块一律 import tritIO。
 */
import { parse, toBalanced, toPositive, fixedW, detectNotation, value } from "./dist/core/tritIO.js";
import { fromBalancedTernary } from "./dist/core/ternary.js";
import { textToTrits, tritsToText } from "./dist/core/tritCharsetCjk.js";

let pass = 0, fail = 0;
function ok(cond, name, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " —— " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " —— " + detail : ""}`); }
}

console.log("=== verify151 · TritIO 核心模块化回归 ===\n");

// --- 1. 双记法解析一致（同 verify135 断言 1） ---
const bal = "1T0T1T0";
const pos = "1202120"; // T→2 逐位替换的同值串
const arrB = parse(bal);
const arrP = parse(pos);
ok(JSON.stringify(arrB) === JSON.stringify(arrP), "双记法解析一致：1T0T1T0 ≡ 1201210",
   JSON.stringify(arrB));

// --- 2. 记法检测 ---
ok(detectNotation("1T0T1T0") === "balanced", "检测：T→balanced");
ok(detectNotation("1201210") === "positive", "检测：2→positive");
ok(detectNotation("101010") === "ambiguous", "检测：纯0/1→ambiguous");

// --- 3/4/5. 三种往返无损 ---
const t1 = "T0T1T0T1T0";
const a1 = parse(t1);
ok(parse(toBalanced(a1)).join() === a1.join(), "平衡记法往返无损");
const t2 = "2010201020";
const a2 = parse(t2);
ok(parse(toPositive(a2)).join() === a2.join(), "正记法往返无损");
ok(parse(toPositive(a1)).join() === a1.join(), "跨记法互通：balanced → positive → parse 无损");

// --- 6. 与 tritCharsetCjk 互通 ---
const text = "HELLO";
const back = tritsToText(toPositive(parse(textToTrits(text))));
ok(back === text, "与 tritCharsetCjk 互通：text → trits → parse → toPositive → text", `"${back}"`);

// --- 7. 边界 ---
ok(parse("").length === 0, "空串解析");
ok(parse("T").length === 1 && parse("T")[0] === -1, "单字符 T");
ok(parse("2").length === 1 && parse("2")[0] === -1, "单字符 2（=T）");

// --- 8. value()：双记法桥接取值（新增，verify149 教训） ---
ok(value("1T0") === 6 && fromBalancedTernary("1T0") === 6, "value()：平衡串取值 == fromBalancedTernary");
ok(value("120") === 6, "value()：正记法串桥接取值（120 ≡ 1T0 = 6，fromBalancedTernary 拒收 2）",
   `value("120")=${value("120")}`);
ok(value("0000100TT") === value("100TT"),
   "value()：normalize 前后同值（verify149 的 FS 写路径比较教训）",
   `77 == ${value("100TT")}`);
ok(value("1T0T1T0") === value("1202120"), "value()：双记法同串同值");

// --- 9. fixedW 定宽 ---
ok(fixedW(6, 5) === "001T0", "fixedW 定宽补零：6→001T0");
ok(fixedW(-4, 4) === "00TT", "fixedW 负数定宽：-4→00TT", fixedW(-4, 4));
ok(fixedW(0, 3) === "000", "fixedW 零定宽：0→000");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  TritIO 已入核心（src/core/tritIO.ts）：新代码一律 import，历史 verify 冻结不动`);
if (fail > 0) process.exit(1);
