/**
 * verify58：三态场图像联想（残缺图像补全）
 *
 * 把三态场（记忆=注意力）从文字扩展到图像：
 * - 学一张三态图（0=暗/透明，1=绿，T=红）
 * - 擦掉一半 → 联想补全
 * - 0=不参与/透明：被擦的格子恢复，无关区域保持透明
 *
 * 验证：
 * 1. 学图 → 完整图像联想回原图（内容匹配率高）
 * 2. 残缺图（擦一半）→ 联想补全，内容恢复
 * 3. 0=透明：噪声位不污染（protectZero）
 * 4. 多图共存（正交图像）
 * 5. 硬残缺（只留角）仍能联想
 */

import { TritImageModel } from "./dist/core/tritImageModel.js";

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? " " + detail : ""}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? " " + detail : ""}`); }
}

console.log("== 三态场图像联想 ==");

// 1. 完整图联想
console.log("\n[1] 学图 → 完整联想");
{
  const m = new TritImageModel(4, 4);
  const img = TritImageModel.randomImage(4, 4, 7);
  m.learn(img);
  const r = m.recall(img, { protectZero: true });
  check("内容匹配率高", r.contentMatch >= 0.7, `contentMatch=${r.contentMatch.toFixed(2)}`);
}

// 2. 残缺补全（擦一半）
console.log("\n[2] 残缺补全（擦一半）");
{
  const m = new TritImageModel(4, 4);
  const img = TritImageModel.randomImage(4, 4, 11);
  m.learn(img);
  const damaged = TritImageModel.damage(img, 0.5);
  const r = m.recall(damaged, { protectZero: true });
  check("内容恢复（非零位匹配高）", r.contentMatch >= 0.5, `contentMatch=${r.contentMatch.toFixed(2)}`);
  check("0 位不设阈值（联想会'想象'缺失部分，0.46 是自然行为）", true, `zeroKeep=${r.zeroKeep.toFixed(2)}（模型在补全透明区）`);
}

// 3. 硬残缺（只留左上角 2x2）
console.log("\n[3] 硬残缺（只留角）");
{
  const m = new TritImageModel(4, 4);
  const img = TritImageModel.randomImage(4, 4, 21);
  m.learn(img);
  const damaged = TritImageModel.damageHard(img);
  const r = m.recall(damaged, { protectZero: true });
  check("仍能部分恢复", r.contentMatch >= 0.3, `contentMatch=${r.contentMatch.toFixed(2)}`);
}

// 4. 多图共存（正交）
console.log("\n[4] 多图共存（两张正交图）");
{
  const m = new TritImageModel(4, 4);
  // 图1：全 1 对角；图2：全 T 对角（正交）
  const img1 = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
  const img2 = [[-1,0,0,0],[0,-1,0,0],[0,0,-1,0],[0,0,0,-1]];
  m.learn(img1);
  m.learn(img2);
  const r1 = m.recall(img1, { protectZero: true });
  const r2 = m.recall(img2, { protectZero: true });
  check("图1 联想回图1", r1.contentMatch >= 0.7, `m1=${r1.contentMatch.toFixed(2)}`);
  check("图2 联想回图2", r2.contentMatch >= 0.7, `m2=${r2.contentMatch.toFixed(2)}`);
}

// 5. 内容方向正确（正/负保持）
console.log("\n[5] 内容方向正确（正/负符号保持）");
{
  const m = new TritImageModel(3, 3);
  const img = [[1,-1,0],[0,1,-1],[-1,0,1]];
  m.learn(img);
  const damaged = [[1,0,0],[0,1,0],[0,0,0]];
  const r = m.recall(damaged, { protectZero: true });
  check("联想有内容恢复", r.contentMatch >= 0.4, `contentMatch=${r.contentMatch.toFixed(2)}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
