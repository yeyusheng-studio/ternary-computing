/**
 * gen-av-demo —— 预生成 A/V 演示码流（Node 构建期，浏览器不重编码）
 *
 * 产出：
 *   demo/intro.tcv3     视频 TCV3 Q1 码流（每行一格 9-trit）
 *   demo/bgm.dpcm       音频 DPCM 码流
 *   demo/manifest.json  参数 + 压缩率
 * 自检：首帧解码与源逐格相等（Q1 无损）。
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { encodeVideo4, createVideoDecoder } from "./dist/core/ternaryVideo4.js";
import { encodeAudio2 as encodeAudio } from "./dist/core/ternaryAudio2.js";
import { encodeMedia2 } from "./dist/core/mediaFile2.js";
import { demoSourceAV, melodyAudio, DEMO } from "./dist/core/demoAV.js";

const t0 = Date.now();
const src = demoSourceAV();
const ve = encodeVideo4(src, { q: 1, gop: DEMO.NV });
const ae = encodeAudio(melodyAudio(), DEMO.SR, 7);

// 自检：首帧 roundtrip（数组空间逐格相等）
const dec = createVideoDecoder(ve.stream);
const f0 = dec.next().frame;
const s0 = src.frame(0);
let bad = 0;
for (let i = 0; i < DEMO.W * DEMO.H; i++) {
  for (const k of ["r", "g", "b"]) if (f0[k][i] !== s0[k][i]) bad++;
}
if (bad) { console.error(`首帧 roundtrip 失败：${bad} 处不符`); process.exit(1); }

mkdirSync("demo", { recursive: true });
writeFileSync("demo/intro.tcv3", ve.stream.join("\n") + "\n");
writeFileSync("demo/bgm.dpcm", ae.stream.join("\n") + "\n");
writeFileSync("demo/intro.tcv3.v2", encodeMedia2(ve.stream));
writeFileSync("demo/bgm.dpcm.v2", encodeMedia2(ae.stream));
writeFileSync("demo/manifest.json", JSON.stringify({
  w: DEMO.W, h: DEMO.H, fps: DEMO.FPS, count: DEMO.NV, q: 1,
  vCells: ve.cells, vRatio: +ve.ratio.toFixed(1),
  aCells: ae.cells, aRatio: +ae.ratio.toFixed(2),
  seconds: DEMO.SECONDS,
}, null, 2));

console.log(`intro.tcv3 ${ve.cells.toLocaleString()} 格（${ve.ratio.toFixed(1)}×）· bgm.dpcm ${ae.cells.toLocaleString()} 格（${ae.ratio.toFixed(2)}×）· 首帧自检通过 · ${Date.now() - t0}ms`);
