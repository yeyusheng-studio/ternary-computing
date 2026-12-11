/** verify198 —— TDD 磁盘持久化：MediaFS exportState/importState 往返 + packWords 单元
 *
 * 磁盘镜像 = TDD 协议本身（每 MediaFS 格 = 一个 9-trit TDD 字，18 bit 无填充）。
 * 验证：a) packWords/unpackWords 直读（含跨字节、null 字）
 *      b) MediaFS 存文件 → export → 全新盘 import → 文件表 + 逐格内容一致
 *      c) localStorage 体量实测（base64 < 5MB 限制）
 */
import { TernaryDiskDevice } from "./dist/core/tdd.js";
import { MediaFS } from "./dist/core/mediaFS.js";
import { PackedTernaryMem } from "./dist/core/packedTernaryMem.js";
import { toBalancedTernary } from "./dist/core/ternary.js";

let pass = 0, fail = 0;
function ok(c, n, d = "") { if (c) { pass++; console.log(`  ✅ ${n}${d ? " —— " + d : ""}`); } else { fail++; console.log(`  ❌ ${n}${d ? " —— " + d : ""}`); } }

console.log("=== verify198 · TDD 磁盘持久化 ===\n");

/* ---------- A. packWords/unpackWords 单元 ---------- */
console.log("--- A. packWords/unpackWords ---");
const words = [null, "000000001", "1T1100TTT", "000000000", "111111111", null];
const packed = TernaryDiskDevice.packWords(words);
ok(packed.length === Math.ceil(words.length * 18 / 8), "打包长度 = ceil(N×18/8)", `${packed.length} 字节`);
const unpacked = TernaryDiskDevice.unpackWords(packed, words.length);
let pkEq = true;
for (let i = 0; i < words.length; i++) if (unpacked[i] !== words[i]) { pkEq = false; break; }
ok(pkEq, "含 null 字/全零字/首尾值字 往返一致", unpacked.map(v => v ?? "(空)").join(" | "));
// 跨字节对齐：连续 1000 个随机字
const rndWords = [];
let s = 7;
for (let i = 0; i < 1000; i++) {
  s = (s * 1103515245 + 12345) & 0x7fffffff;
  rndWords.push(s % 5 === 0 ? null : toBalancedTernary(s % 19600 - 9800).padStart(9, "0"));
}
const pk2 = TernaryDiskDevice.packWords(rndWords);
const up2 = TernaryDiskDevice.unpackWords(pk2, rndWords.length);
let rndEq = true;
for (let i = 0; i < rndWords.length; i++) if (up2[i] !== rndWords[i]) { rndEq = false; break; }
ok(rndEq, "1000 随机字（含 null 混合）往返一致");

/* ---------- B. MediaFS 持久化往返 ---------- */
console.log("\n--- B. MediaFS export → import ---");
const TOTAL = 3 ** 12;   // 531,441 格（localStorage 容量内的磁盘规模）
const mfs1 = new MediaFS({ raw: new PackedTernaryMem(TOTAL) }, TOTAL);
mfs1.store("readme.txt", "text", [..."TC-2 DISK PERSISTENCE TEST"].map(ch => toBalancedTernary(ch.charCodeAt(0)).padStart(9, "0")));
mfs1.store("data.bin", "raw", [toBalancedTernary(1).padStart(9, "0"), toBalancedTernary(-5000).padStart(9, "0"), toBalancedTernary(9841).padStart(9, "0")]);
const st = mfs1.exportState();
console.log(`镜像 ${Math.ceil(st.tdd.length * 3 / 4 / 1024)}KB（base64 ${st.tdd.length.toLocaleString()} 字符）· 文件 ${st.files.length} 个`);

// 全新盘导入
const mfs2 = new MediaFS({ raw: new PackedTernaryMem(TOTAL) }, TOTAL);
mfs2.importState(st);
ok(mfs2.list().length === 2, "文件表还原", mfs2.list().map(f => f.name).join(","));
const readme2 = mfs2.load("readme.txt");
const readme1 = mfs1.load("readme.txt");
ok(readme2 !== null && readme1 !== null && readme2.join("|") === readme1.join("|"),
  "readme.txt 逐格一致");
ok(mfs2.load("data.bin")?.join("|") === mfs1.load("data.bin")?.join("|"), "data.bin（含负值/极值）逐格一致");
ok(mfs2.list()[0].checksum === mfs1.list()[0].checksum, "校验和一致");

/* ---------- C. localStorage 体量 ---------- */
console.log("\n--- C. 体量 ---");
const json = JSON.stringify(st);
ok(json.length < 5 * 1024 * 1024, "JSON < localStorage 5MB 限制", `${(json.length / 1048576).toFixed(2)} MB`);

/* ---------- D. 全新盘写新文件（导入后盘仍可写） ---------- */
console.log("\n--- D. 导入后可继续写 ---");
const en = mfs2.store("note.txt", "text", [..."POST-IMPORT WRITE"].map(ch => toBalancedTernary(ch.charCodeAt(0)).padStart(9, "0")));
ok(en !== null, "导入后的盘继续分配/写入", en ? `${en.cells} 格` : "");
ok(mfs2.load("note.txt") !== null, "新文件可读回");

console.log(`\n=== 结果: ${pass} 过 / ${fail} 挂 ===`);
console.log(`  磁盘镜像 = TDD 协议本身——"镜像"与"真盘"同一格式，重启不丢`);
if (fail > 0) process.exit(1);
