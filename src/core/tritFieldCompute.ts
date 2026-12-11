/**
 * 场式计算（Field-based Computation, FCS）—— 脱框第四实验
 *
 * 待办（discussion-log 第 82 场末）：学习型 2CM 仍是二进制惯性——它还是
 * "指令序列 + PC + 计数器"。本模块做真正的场式计算：
 * 计算 = 信号在权重场上流动收敛（能量最小化），而非指令序列在 PC 上走。
 *
 * ── 核心命题 ──
 *   冯诺依曼（含 2CM）：程序 = 指令列表（时间序），计算 = 取指+执行，
 *       "下一步"由 PC+1 决定（机械步进，与结果无关）
 *   场式计算：程序 = 场的权重（空间分布），计算 = 注入+收敛，
 *       "下一步"由能量梯度决定（有方向：向稳定态流，结果驱动走向）
 *
 * ── 架构（全部从三态场长出来，无 PC/寄存器/指令译码器）──
 *   · 算子 = 吸引子盆地场（OpField：把算子真值表学成权重分布）
 *   · 选算子 = 三向路由（FieldALU：按 op 信号路由到对应算子场）
 *                 = verify100 的"决策=空间路径"：算子的选择是空间路由，不是取指
 *   · 计算 = 能量收敛（联想补全：给输入位，场补全输出位）
 *                 = "推理是信号在分布上流动"（三态场灵魂）
 *   · 程序 = 场网拓扑（FieldChain：级联算子场 = 表达式）
 *                 = 改程序是改权重/改拓扑（可学习），不是重写指令列表
 *   · 0=空  = 不激活的位不参与；空输入→空输出；键空间天然稀疏
 *
 * ── 关键设计（verify104 实证后定型）──
 *
 * (1) 组合键投影：三体约束（a,b 共同决定 r）直接进二阶 Hopfield 会串扰——
 *     a 位出现在多条模式里，与所有 r 位"全连接"形成共享偏置，联想全模糊。
 *     架构解法：把 (a,b) 投影成 9 位组合键（one-hot，每个组合一个键位），
 *     每个键位只属于一条模式 → 无证据混合。投影层本身可用 verify100 的
 *     三向决策树实现（决策=空间路径），场层只做"键→值"联想收敛。
 *
 * (2) 抑制性输出编码（第三态的关键用法）：
 *     二进制 one-hot 只能表达"有证据/无证据"（0/1），无法表达"明确不是"。
 *     三值 r 区：目标位 +1（正证据：应激活），其余位 -1（反证据：明确不应激活）。
 *     联想时正确位被强正证据拉起、错误位被反证据压住 → 输出锐利。
 *     0=空 仍用于"未知位"（学习时的 r 区 0 不参与；联想时 r 区空着等补全）。
 *
 * 编码：键区 one-hot（T→0, 0→1, 1→2 映射索引），r 区抑制性三值（+1/-1/0）
 */

import { TernaryField, type Trit } from "../field/ternaryField.js";

/** 平衡三进制 mod-3 加法（T=-1, 1 → 2 mod 3 = -1） */
export function tritSum(a: Trit, b: Trit): Trit {
  const m = ((a + b) % 3 + 3) % 3;
  return (m === 0 ? 0 : m === 1 ? 1 : -1) as Trit;
}

/** 三值 → 索引（T→0, 0→1, 1→2） */
function triIdx(v: Trit): number {
  return v === -1 ? 0 : v === 1 ? 2 : 1;
}

/** 解码 r 区：取最大激活位；全 0 → 0（0=空） */
function decodeR(r: Array<number | Trit>): Trit {
  const a = r[0], b = r[1], c = r[2];
  const idx = b >= a && b >= c ? 1 : a >= c ? 0 : 2;
  if (r[idx] === 0) return 0;
  return (idx === 0 ? -1 : idx === 1 ? 0 : 1) as Trit;
}

/**
 * OpField：一个算子的吸引子盆地场。
 * 布局：键区（一元 3 位 / 二元 9 位）+ r 区（3 位）。
 * 学习 = 算子真值表写成权重；计算 = 联想补全输出位（能量收敛）。
 */
export class OpField {
  readonly name: string;
  readonly unary: boolean;
  private field: TernaryField;
  private keyBits: number;

  constructor(name: string, unary = false) {
    this.name = name;
    this.unary = unary;
    this.keyBits = unary ? 3 : 9; // 组合键：一元 3 种输入，二元 9 种组合
    this.field = new TernaryField(this.keyBits + 3);
  }

  /** 组合键索引：一元 → 输入值；二元 → (a,b) 组合 */
  private keyIndex(inputs: Trit[]): number {
    if (this.unary) return triIdx(inputs[0]);
    return triIdx(inputs[0]) * 3 + triIdx(inputs[1]);
  }

  /** 组装模式：键 one-hot + r 区（抑制性三值） */
  private build(inputs: Trit[], r: Trit | null): Trit[] {
    const key = new Array(this.keyBits).fill(0) as Trit[];
    key[this.keyIndex(inputs)] = 1;
    if (r === null) return [...key, 0, 0, 0]; // r 区空着等联想补全（0=空）
    const ri = triIdx(r);
    // 抑制性编码：目标 +1，其余 -1（第三态：明确"不是"）
    return [...key, ri === 0 ? 1 : -1, ri === 1 ? 1 : -1, ri === 2 ? 1 : -1];
  }

  /** 学习一条 (输入 → 输出) 模式 */
  learn(inputs: Trit[], r: Trit): void {
    this.field.learn(this.build(inputs, r));
  }

  /** 键区索引（联想时固定：输入层只注入，不参与更新） */
  private fixedIndices(): number[] {
    return Array.from({ length: this.keyBits }, (_, i) => i);
  }

  /** 计算：注入键 → 场联想补全 r 区（能量收敛）→ 解码 */
  compute(inputs: Trit[]): Trit {
    const seed = this.build(inputs, null);
    const { result } = this.field.recall(seed, 200, { protectZero: true, fixed: this.fixedIndices() });
    return decodeR(result.slice(this.keyBits));
  }

  /** 带轨迹计算：返回联想过程（计算 = 能量收敛的证据） */
  computeTrace(inputs: Trit[]): {
    result: Trit;
    iters: number;
    converged: boolean;
    energies: number[];
  } {
    const seed = this.build(inputs, null);
    const { result, iters, converged, energies } = this.field.recall(seed, 200, {
      protectZero: true,
      trace: true,
      fixed: this.fixedIndices(),
    });
    return { result: decodeR(result.slice(this.keyBits)), iters, converged, energies: energies ?? [] };
  }

  /** 原始联想（供容错测试：注入任意带噪模式；键区仍固定） */
  recallRaw(pattern: Array<number | Trit>): { result: Trit[]; iters: number; converged: boolean } {
    return this.field.recall(pattern, 200, {
      protectZero: true,
      fixed: this.fixedIndices(),
    });
  }

  /** 记忆密度（非零权重比例；0=空 稀疏性度量） */
  memoryDensity(): number {
    const m = this.field.memory;
    let nz = 0, tot = 0;
    for (const row of m) for (const v of row) {
      tot++;
      if (v !== 0) nz++;
    }
    return nz / tot;
  }
}

/**
 * FieldALU：场式算子库（"程序即场"）。
 * 装多个算子场；compute 按 op 名路由到对应场（三向值驱动的空间路由）。
 * 切换算子 = 换路由目标，不重写任何"代码"。
 */
export class FieldALU {
  private ops: Map<string, OpField>;

  constructor(ops: { name: string; unary?: boolean }[]) {
    this.ops = new Map(ops.map((o) => [o.name, new OpField(o.name, o.unary ?? false)]));
  }

  /** 学习（程序生长：往场里写算子真值表） */
  learn(op: string, inputs: Trit[], r: Trit): void {
    this.ops.get(op)!.learn(inputs, r);
  }

  /** 计算（注入 → 路由到算子场 → 收敛 → 结果） */
  compute(op: string, inputs: Trit[]): Trit {
    return this.ops.get(op)!.compute(inputs);
  }

  get(op: string): OpField {
    return this.ops.get(op)!;
  }

  /** 已装算子（场）数量 */
  get opCount(): number {
    return this.ops.size;
  }
}

/**
 * FieldChain：场网（程序 = 场拓扑）。
 * 级联算子场：前场输出作为后场输入 → 表达式计算（无指令序列）。
 */
export class FieldChain {
  private alu: FieldALU;
  private stages: { op: string; argOffsets: number[] }[];

  constructor(alu: FieldALU) {
    this.alu = alu;
    this.stages = [];
  }

  /** 定义表达式：一个阶段 = 一个算子场，argOffsets 指定参数来自哪个中间结果 */
  addStage(op: string, argOffsets: number[]): FieldChain {
    this.stages.push({ op, argOffsets });
    return this;
  }

  /** 执行表达式：输入注入首阶段，结果逐级流动（每级由场收敛完成） */
  run(inputs: Trit[]): Trit[] {
    const values: Trit[] = [...inputs];
    for (const s of this.stages) {
      const args = s.argOffsets.map((off) => values[off]);
      const r = this.alu.compute(s.op, args);
      values.push(r);
    }
    return values;
  }
}

/* ================================================================
 * 场式计算规模化（第 92 场）：多 trit 字长 + 进位传播
 *
 * verify104 的场式 ALU 是单 trit 半加器（组合键 9 位）。规模化 = 多 trit
 * 字长加法需要进位传播——**场收敛轮作为时序**（ripple-carry，进位逐级
 * 流动），每个全加器是一个场，级联成字长加法器。
 *
 * 单 trit 全加器：sum = (a+b+cin) mod 3（平衡），carry = 进位（-1/0/+1）
 * ================================================================ */

/** 平衡三进制全加：a+b+cin → sum + carry */
export function tritAdd3(a: Trit, b: Trit, c: Trit): { sum: Trit; carry: Trit } {
  const s = a + b + c;
  if (s <= -3) return { sum: 0, carry: -1 };
  if (s === -2) return { sum: 1, carry: -1 };
  if (s === -1) return { sum: -1, carry: 0 };
  if (s === 0) return { sum: 0, carry: 0 };
  if (s === 1) return { sum: 1, carry: 0 };
  if (s === 2) return { sum: -1, carry: 1 };
  return { sum: 0, carry: 1 };
}

/**
 * 单 trit 全加器场：组合键 27 位（a,b,cin）+ 输出区 3 位。
 * 关键 debug（verify114 初版）：sum 区与 carry 区同场会互相建立 Hebbian
 * 关联 → 联想时输出区互相干扰。修正：**拆成两个独立场**（sum 场 + carry 场），
 * 每个场 27 条模式、输出区独立不交叉（verify103"算子隔离"同思想）。
 * 抑制性输出编码：目标位 +1，其余 -1（第三态=反证据，verify104 同款）。
 */
export class FieldFullAdder {
  private sumField: TernaryField;
  private carryField: TernaryField;
  private readonly keyBits = 27;

  constructor() {
    this.sumField = new TernaryField(this.keyBits + 3);
    this.carryField = new TernaryField(this.keyBits + 3);
    // 学习全部 27 种 (a,b,cin) 组合（sum 和 carry 分别进各自场）
    for (const a of [-1, 0, 1] as Trit[]) {
      for (const b of [-1, 0, 1] as Trit[]) {
        for (const c of [-1, 0, 1] as Trit[]) {
          const { sum, carry } = tritAdd3(a, b, c);
          const key = new Array(this.keyBits).fill(0) as number[];
          key[((a + 1) * 3 + (b + 1)) * 3 + (c + 1)] = 1;
          this.sumField.learn(this.buildOut(key, sum));
          this.carryField.learn(this.buildOut(key, carry));
        }
      }
    }
  }

  private buildOut(key: number[], v: Trit): number[] {
    // 无抑制位：只激活目标位（其余 0）。27 键大模式下抑制位间的关联
    // 会互相干扰（debug 实测 [1,1,-1]/[-1,0,0] 模糊），无抑制位更稀疏更干净。
    const r = key.concat([0, 0, 0]);
    r[this.keyBits + (v + 1)] = 1;
    return r;
  }

  private keyOf(a: Trit, b: Trit, c: Trit): number[] {
    const key = new Array(this.keyBits).fill(0) as number[];
    key[((a + 1) * 3 + (b + 1)) * 3 + (c + 1)] = 1;
    return key;
  }

  /** 计算：注入 (a,b,cin) 组合键 → sum 场 + carry 场分别联想（输出区 WTA 锐化） */
  compute(a: Trit, b: Trit, c: Trit): { sum: Trit; carry: Trit; iters: number } {
    const key = this.keyOf(a, b, c);
    const seed = key.concat([0, 0, 0]);
    const fixed = Array.from({ length: this.keyBits }, (_, i) => i);
    const rs = this.sumField.recall(seed, 200, { protectZero: true, fixed });
    const rc = this.carryField.recall(seed, 200, { protectZero: true, fixed });
    const decode = (r: Trit[]): Trit =>
      r[this.keyBits + 1] === 1 ? 0 : r[this.keyBits + 2] === 1 ? 1 : r[this.keyBits] === 1 ? -1 : 0;
    return { sum: decode(rs.result), carry: decode(rc.result), iters: rs.iters + rc.iters };
  }
}

/**
 * 多 trit 字长加法器（级联全加器场）。
 * 场式语义：每个全加器一次场收敛 = 一拍；进位逐级流动（ripple）——
 * **场收敛轮就是时钟**，进位传播就是时序。
 */
export class FieldMultiTritAdder {
  readonly width: number;
  private adders: FieldFullAdder[];

  constructor(width: number) {
    this.width = width;
    this.adders = Array.from({ length: width }, () => new FieldFullAdder());
  }

  /**
   * 多 trit 加法：a[0..width-1] + b[0..width-1]（低位在前）。
   * 返回 sum + 溢出进位 + 总收敛轮数（每级一轮，ripple 时序）。
   */
  add(a: Trit[], b: Trit[]): { sum: Trit[]; carryOut: Trit; rounds: number } {
    if (a.length !== this.width || b.length !== this.width) throw new Error("长度不匹配");
    let cin: Trit = 0;
    const sum: Trit[] = [];
    let rounds = 0;
    for (let i = 0; i < this.width; i++) {
      const r = this.adders[i].compute(a[i], b[i], cin);
      sum.push(r.sum);
      cin = r.carry;
      rounds += r.iters;
    }
    return { sum, carryOut: cin, rounds };
  }
}

/** 平衡三进制 trit 序列（低位在前）→ 十进制 */
export function tritsToDec(trits: Trit[]): number {
  let v = 0;
  for (let i = trits.length - 1; i >= 0; i--) v = v * 3 + trits[i];
  return v;
}
/** 十进制 → 平衡三进制 trit 序列（低位在前，定长 width，超范围抛错） */
export function decToTrits(v: number, width: number): Trit[] {
  const out: Trit[] = [];
  let x = v;
  for (let i = 0; i < width; i++) {
    const m = ((x % 3) + 3) % 3;
    out.push(m === 2 ? -1 : m as Trit);
    x = (x - (m === 2 ? -1 : m)) / 3;
  }
  if (x !== 0) throw new Error(`数值 ${v} 超出 ${width} trit 范围`);
  return out;
}
