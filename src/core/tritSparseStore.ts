/**
 * TritSparseStore —— 0 不存在的稀疏例外存储（第 88 场概念验证）
 *
 * 核心命题（第 85~88 场反复确认）：**0 不是状态，是"例外列表中不存在"**。
 * 存储结构里一个 0 都没有。
 *
 * 模型：
 *   · 固定网格：n 个位置（位置编号天然存在，不需要存储）
 *   · 例外列表：[(pos, ±1)]，只记录"写了什么"
 *   · 0 = 例外列表中没有条目（无数据），读取时由协议补全
 *
 * 与三值数组模型的本质区别：
 *   数组模型：cells = [-1,0,1,0,...]，0 是真实元素（只是优化成"不写"）
 *   本模型：exceptions = {pos→±1}，类型上 0 根本进不来
 *
 * 注意：数据表示层无 0；物理信号层（模拟信道时）用 0 表示"无信号"是合理的物理量。
 * "0 不存在"针对的是符号/数据层。
 */

export type Trit = -1 | 0 | 1;

/** 例外：位置 + 值。值的类型只有 ±1——**0 在类型层面就没有这个选项**。 */
export interface Exception {
  pos: number;
  val: 1 | -1;
}

export class SparseStore {
  private ex = new Map<number, 1 | -1>();

  constructor(readonly n: number) {}

  /** 写入：0 = 什么都不做（例外列表不产生条目）；±1 = 设置条目 */
  write(pos: number, val: Trit): void {
    if (val === 0) return; // 0 不存在：不动作
    this.ex.set(pos, val as 1 | -1);
  }

  /** 批量写入整段数据，返回实际写入的例外数 */
  writeAll(data: Trit[], offset = 0): { exceptions: number } {
    let cnt = 0;
    for (let i = 0; i < Math.min(data.length, this.n - offset); i++) {
      if (data[i] !== 0) { this.ex.set(offset + i, data[i] as 1 | -1); cnt++; }
    }
    return { exceptions: cnt };
  }

  /** 读取位置 p：有例外 → ±1；无例外 → 协议补 0 */
  read(pos: number): Trit {
    const v = this.ex.get(pos);
    return v === undefined ? 0 : v;
  }

  /** 读取整段：逐位置查例外，空位补 0（协议补全） */
  readAll(offset = 0, len?: number): Trit[] {
    const n = len ?? Math.max(0, this.n - offset);
    const out: Trit[] = [];
    for (let i = 0; i < n; i++) {
      const v = this.ex.get(offset + i);
      out.push(v === undefined ? 0 : v);
    }
    return out;
  }

  /** 存储结构完整性检查：值里绝无 0，位置在网格内 */
  verifyNoZero(): boolean {
    for (const [pos, val] of this.ex) {
      // 类型上 val 已是 1|-1（0 进不来），这里 `as number` 做运行时防御
      if ((val as number) === 0) return false; // 0 不该存在
      if (pos < 0 || pos >= this.n) return false;
    }
    return true;
  }

  /** 例外条目数 = 存储占用（与格子数无关，只跟非零值数量相关） */
  get exceptionCount(): number {
    return this.ex.size;
  }

  /** 序列化展示：如 "1@0 T@3 1@6 T@9"（没有任何 0） */
  dump(): string {
    const items: string[] = [];
    for (const [pos, val] of [...this.ex.entries()].sort((a, b) => a[0] - b[0])) {
      items.push(`${val === 1 ? "1" : "T"}@${pos}`);
    }
    return items.join(" ");
  }
}
