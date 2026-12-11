/**
 * verify48：TC-1 程序存储（step7）
 *
 * 验证：
 * 1. serialize → parse round-trip（代码原文一致）
 * 2. 内存快照 round-trip（addr=value 保留）
 * 3. 名字保留
 * 4. 无内存快照（代码-only）
 * 5. 空代码报错
 * 6. 非法行容错（@mem 区里非 addr=val 行恢复为代码）
 */

import { serializeProgram, parseProgram } from "./dist/core/tritProgramStore.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== TC-1 程序存储 ==");

const CODE = [
  "; 找最大值",
  ".def TERM, 0",
  "LOAD R0, 5",
  "STORE [1], R0",
  "LOAD R2, 0",
  "scan:",
  "LOAD R1, [R0]",
  "JZ  R1, done",
  "JMP scan",
  "done:",
  "HALT",
].join("\n");

// 1. 代码 round-trip
console.log("\n[1] 代码 round-trip");
{
  const text = serializeProgram("找最大值", CODE);
  const f = parseProgram(text);
  check("名字保留", f.name === "找最大值", f.name);
  check("代码一致", f.code === CODE);
  check("无内存快照", f.mem === undefined);
}

// 2. 内存快照 round-trip
console.log("\n[2] 内存快照 round-trip");
{
  const mem = { "1T0": "101", T: "5", "0": "0" };
  const text = serializeProgram("带数据", CODE, mem);
  const f = parseProgram(text);
  check("解析成功", f.name === "带数据");
  check("快照 3 格", f.mem && Object.keys(f.mem).length === 3);
  check("1T0=101", f.mem && f.mem["1T0"] === "101");
  check("T=5", f.mem && f.mem["T"] === "5");
  check("0=0（空≠0 语义保留）", f.mem && f.mem["0"] === "0");
  check("代码仍一致", f.code === CODE);
}

// 3. 无头容错（没写 # 头）
console.log("\n[3] 无头容错");
{
  const text = `@name 简易\nLOAD R0, 1\nHALT`;
  const f = parseProgram(text);
  check("名字 = 简易", f.name === "简易");
  check("代码 2 行", f.code.includes("LOAD R0, 1") && f.code.includes("HALT"));
}

// 4. 空代码报错
console.log("\n[4] 空代码报错");
{
  let threw = false;
  try { parseProgram("@name 空\n; 只有注释"); } catch { threw = true; }
  check("只有注释 → 报错", threw);
  threw = false;
  try { parseProgram("# TC-1 Ternary Program\n@name 空\n\n"); } catch { threw = true; }
  check("完全空 → 报错", threw);
}

// 5. @mem 非法行恢复为代码
console.log("\n[5] @mem 区非法行容错");
{
  const text = serializeProgram("x", CODE) + "\n@mem\n1T0=101\nLOAD R0, 9\n";
  const f = parseProgram(text);
  check("LOAD R0, 9 被当代码恢复", f.code.includes("LOAD R0, 9"), f.code.split("\n").slice(-1)[0]);
  check("快照仍保留 1T0", f.mem && f.mem["1T0"] === "101");
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
