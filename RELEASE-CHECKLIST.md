# 发布前检查清单

> 用途：今晚开源前的逐项核对。**全部勾选后再执行 `git push`。**
> 生成方式：`node _publish_build.mjs`（在源目录运行，生成 `publish/`）

---

## 一、内容安全（最重要）

- [ ] **代号已脱敏**：运行 `node _scan_leak.mjs`，`leaks=0`
  - 星绪 / 飘飘 / 星核 / 星梭 → 已替换
  - 华为 / 专利号 → 已移除
  - 本机绝对路径 → 已移除
- [ ] **未含他人素材**：`demo/` 下只有程序合成的 `intro.tcv3.v2`、`bgm.dpcm.v2`
- [ ] **未含音频/视频原素材**：`song_raw.pcm`、`real.tcv3`、`song.*.at2` 均不在 publish
- [ ] **未含内部文档**：discussion-log / patent-disclosure / SUMMARY / restart-assessment 均不在 publish
- [ ] **未含聊天记录/账号**：无 QQ 号、无群名、无截屏
- [ ] **assets 里的测试图**：确认是 AI 生成（文件名含 "A_colorful_photograph_of_a_tro"），无版权风险

## 二、许可完备

- [ ] `LICENSE` 存在且完整（Ternary Commons License 1.0）
- [ ] `COMMERCIAL.md` 存在（商业授权说明）
- [ ] `LICENSE-GRANT-TEMPLATE.md` 存在（签发模板）
- [ ] `grants-INDEX.md` 存在（登记表）
- [ ] `package.json` 的 `license` 字段为 `SEE LICENSE IN LICENSE`
- [ ] **README 明确写了"不是 OSI 开源，是 Source Available"**
- [ ] 发布平台的许可证选项选 **Other / 自定义**，不要选 MIT/Apache

## 三、可运行性

- [ ] `npm install` 成功（无报错）
- [ ] `npm run build` 成功（`tecc` 编译通过）
- [ ] `npm test`（或 `node test-all.mjs quick`）全绿，或只有明确标注的 SKIP
- [ ] `npx http-server -p 8080 -s` 后首页能打开
- [ ] 桌面面板能加载（默认合成素材，不需真实素材）
- [ ] TERM 里 `RUN FIB` 能跑出斐波那契

### 2.5 贡献与安全（新增）

- [ ] `CLA.md` 存在，README 与 PR 模板均引用
- [ ] `SECURITY.md` 存在，含报告渠道（**填入专用邮箱**）
- [ ] `.github/workflows/ci.yml` 存在
- [ ] `.github/PULL_REQUEST_TEMPLATE.md` 含 CLA 声明要求

## 四、仓库配置

- [ ] `.gitignore` 生效（`node_modules/`、`dist/`、真实素材不被提交）
- [ ] 首次 commit 信息清晰，例如：
      `Initial public release: ternary computing stack (217 verifications)`
- [ ] 仓库描述（description）写清：`Balanced-ternary computing stack: storage protocol, ISA/VM, media codecs, ternary desktop`
- [ ] Topics 标签：`ternary` `balanced-ternary` `storage` `codec` `virtual-machine` `agent-memory`
- [ ] **不要**勾选 "Open Source" 徽章或 OSI 许可证分类

## 五、发布后立即做（占位关键）

- [ ] 记下**首个 commit 的 hash 与时间**（这是最硬的时间证据）
- [ ] 若发布到 GitHub，确认 commit 时间戳为公开可见
- [ ] 把仓库链接写进 `README.md` 的引用段落（替换 `https://github.com/yeyusheng-studio/ternary-computing`）
- [ ] 发布公告时**不要**点名任何人或项目（只讲自己的东西）
- [ ] 保留发布前的原始目录（含 discussion-log / 交底书）作为**私档**，不要删除

---

## 六、公告发布后的第一周

- [ ] 观察是否有人引用/依赖；如有，礼貌回应并记录
- [ ] 若有人提出"相似方案"，回复模板见 `ANNOUNCE.md` 的「回应模板」段
- [ ] **不要在公开场合指控他人**——用"我的实现与验证已公开，欢迎依赖"这类表述

---

## 七、万一需要主张权利时的证据链

按可靠性排序（都在你手里）：

1. **git commit 历史 + 时间戳**（最硬，公开可验证）
2. **217 个验证脚本**（可运行，证明实现深度）
3. **讨论日志**（126 场，含失败与修正，证明演进过程）
4. **交底书原始文件**（看文件创建/修改时间）
5. **群聊记录**（如可导出，作为时间线佐证）

**前两项一旦公开，就构成不可撤销的公开记录**——比专利更稳（专利会被无效宣告，公开记录不会）。

---

*清单版本 v1.0 · 2026-12-11*