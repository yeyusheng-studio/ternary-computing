# 三进制字符集（ASCII + Unicode BMP 通用）

> 2026-08-11 · Z-P2-004 · verify36~38 全过
> 目标：能正确输出所有测试语句（中英混合、含数学符号），round-trip 100%

---

## 一、设计

三套字符集，按场景选用：

| 模块 | 覆盖 | 编码 | 信息密度 |
|:--|:--|:--|:--|
| `tritCharset.ts`（旧） | A-Z + 空格 | 3 trit 固定 | 4.755 bit/字符 |
| `tritCharsetFull.ts` | 95 可打印 ASCII | 5 trit 固定 | 7.925 bit/字符 |
| `tritCharsetCjk.ts` | ASCII + Unicode BMP 全量 | 前缀变长 | ASCII 9.51 / BMP 19 bit |

**CJK 引擎（主用）** 前缀设计：
- `0` + 5 trit = ASCII（0x20-0x7E，紧凑常用区）
- `1` + 11 trit = 任意 BMP 字符（0x0000-0xFFFF，65536 个）

覆盖：汉字、中文标点（，。！？）、全角标点、**数学符号（π × → ≈ ⌈⌉ …）**、希腊字母、BMP 控制符。

前缀 0/1 呼应哲学：**0=ASCII（低密度常用），1=BMP（通用全量）**。

## 二、验证结果

### verify36 · 扩展 ASCII（13/13）
- 95 可打印 ASCII 全部 round-trip 无损
- 7 个完整英文句子（大小写/数字/标点/空格）100%
- 旧字符集回归通过

### verify37 · CJK/BMP（18/18）
- 中文单字/句子/中英混合 100% round-trip
- **数学符号 π/→/×/⌈⌉ 全部支持**
- Unicode BMP 采样（汉字/全角标点/希腊/箭头）无损
- 非 BMP（emoji/扩展区B）正确抛错

### verify38 · 完整测试语句集（8/8）
- **12 句测试语句（测试哲学句 + 英文 + 混合 + π句）全部 100%**
- 边界：空串、单字符、100 字长句
- 总编码量 2226 trit

## 三、测试语句集示例

```
存在就是存在
对称是表象，不对称是关键
0是镜子，1是存在，2是变化
TFF 三进制浮点 = mantissa × 3^exponent
1AIP 协议：N trit → ⌈1.585N⌉ bit 无损
π 可能是反物质引擎的关键
```

## 四、关键决策

1. **Unicode BMP 通用方案**：最初分 CJK 区（0x3000-0x9FFF）+ 全角区（0xFF00）+ 前缀2，但遇到 π/→/× 不在任何区 → 重构为 BMP 全量（前缀1+11trit），一劳永逸
2. **前缀 0/1 分叉**：ASCII 紧凑（6 trit），BMP 通用（12 trit）——常用文本省 trit
3. **非 BMP 明确抛错**：emoji/生僻扩展区暂不支持（可后续加第三前缀）

## 五、与记忆引擎的关系

- 记忆引擎 `ternaryMemory.ts` 目前用**旧 A-Z one-hot**（维度约束 26×字符数）
- CJK 引擎提供**完整文本编码**（可逆 trit 流）
- 下一步可升级：记忆引擎换用 CJK 字符集，支持中文记忆

## 六、代码与验证

- src/core/tritCharsetFull.ts（扩展 ASCII）+ verify36
- src/core/tritCharsetCjk.ts（BMP 通用）+ verify37
- verify38（完整测试语句集）
