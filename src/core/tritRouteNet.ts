/**
 * TritRouteNet —— 三向值驱动路由网络（脱框实验）
 *
 * 待办（discussion-log 第 21 场遗留 + 第 79 场）：三进制原生逻辑架构。
 *
 * 核心命题（第 79 场）：
 *   冯诺依曼把"决策"变成【时间上的跳转序列】——PC 顺序取指 + 条件跳转 + 寄存器保存中间状态；
 *   三向值驱动把"决策"变成【空间上的路径选择】——三值信号天然携带三向路由信息，
 *   信号注入网络后沿"由值决定"的路径流到叶子即得结果：无 PC、无寄存器、无顺序状态。
 *
 * 为什么三进制可以：
 *   - 二进制判断只能两分（相等/不等）→ 必须标志位 + 比较链 + 条件跳转
 *   - 三进制 CMP 一次给三态（T/0/1）→ 信号本身决定走哪条路，路由是数据的一部分
 *   - 0=空：值为 0 的信号走 0 端口，也可作为"隔离带"（不接 = 无路）
 *
 * 组成：
 *   - Router：三向路由单元（1 个三值输入，3 个输出端口，按值路由）
 *   - Leaf：叶子（结果）
 *   - Net：网络（输入信号注入根 → 沿路由流到叶子）
 *
 * 对比指标（vs 冯诺依曼）：
 *   - 决策深度 = 信号流经的路由层数（对应冯诺依曼的"顺序执行步数"）
 *   - 单元数 = 空间规模（对应冯诺依曼的"指令条数"）
 *   三进制优势：一次决策消耗 1 个 trit，路由不需要"跳转指令"——决策即路径。
 */

export type Trit = -1 | 0 | 1;

/** 路由单元：输入三值 → 路由到对应输出端口 */
export interface Router {
  kind: "router";
  name: string;
  /** 三个输出端口：T(-1) / 0 / 1 */
  outs: [Port, Port, Port];
}

/** 叶子：终点结果 */
export interface Leaf {
  kind: "leaf";
  name: string;
  value: Trit;
}

export type Port = Router | Leaf | null; // null = 空（隔离带：该路无结果）

/** 网络：从入口信号开始，沿路由流到叶子 */
export class TritRouteNet {
  private root: Router;

  constructor(root: Router) {
    this.root = root;
  }

  /**
   * 注入三值信号流，返回 (结果, 流经路径)。
   * 决策树每层路由一个输入信号（第 i 层用 inputs[i]），
   * 单信号网络可传 1 个元素。信号用尽但未到叶子 → 视为空（0=隔离带）。
   */
  run(inputs: Trit[]): { value: Trit | null; path: string[] } {
    const path: string[] = [];
    let port: Port = this.root;
    let i = 0;
    while (port && port.kind === "router") {
      path.push(port.name);
      const sig = i < inputs.length ? inputs[i] : 0;
      i++;
      const idx = sig === -1 ? 0 : sig === 0 ? 1 : 2;
      port = port.outs[idx];
      if (port === null) {
        // 0=空 隔离带：该路无结果
        return { value: null, path };
      }
    }
    if (port && port.kind === "leaf") {
      path.push(port.name);
      return { value: port.value, path };
    }
    return { value: null, path }; // 空网络
  }
}

/** 构建一个路由器 */
export function router(name: string, outs: [Port, Port, Port]): Router {
  return { kind: "router", name, outs };
}
/** 构建叶子 */
export function leaf(name: string, value: Trit): Leaf {
  return { kind: "leaf", name, value };
}

/**
 * 从真值表构建决策树网络（三向值驱动的最简形态）。
 * 输入 n 个三值信号 a1..an，逐层路由，叶子 = 真值表结果。
 * 真值表：key = a1a2...an（T=0 0=1 1=2），value = 输出 trit。
 */
export function buildDecisionTree(
  arity: number,
  table: Map<string, Trit>,
): { net: TritRouteNet; depth: number; nodes: number } {
  const mk = (depth: number, prefix: string, namePrefix: string): Port => {
    if (depth === arity) {
      const key = prefix;
      const v = table.get(key);
      if (v === undefined) return null; // 0=空：无定义
      return leaf(`${namePrefix}=${key}`, v);
    }
    const char = "T01"[depth]; // 这一层路由的信号编号
    const outs: [Port, Port, Port] = [
      mk(depth + 1, prefix + "0", `${namePrefix}${char}`),
      mk(depth + 1, prefix + "1", `${namePrefix}${char}`),
      mk(depth + 1, prefix + "2", `${namePrefix}${char}`),
    ];
    return router(`${namePrefix}${char}`, outs);
  };
  const root = mk(0, "", "d") as Router;
  return { net: new TritRouteNet(root), depth: arity, nodes: countNodes(root) };
}

function countNodes(r: Router): number {
  let n = 1; // 本 router
  for (const o of r.outs) {
    if (o && o.kind === "router") n += countNodes(o);
    else if (o && o.kind === "leaf") n += 1;
  }
  return n;
}

/** 决策树真值表 key：信号序列 → key 字符串（T=-1→'0', 0→'1', 1→'2'） */
export function sigKey(signals: Trit[]): string {
  return signals.map((s) => (s === -1 ? "0" : s === 0 ? "1" : "2")).join("");
}

/**
 * 对比辅助：同一个三值函数，给出
 * - 三向值驱动：深度 / 单元数
 * - 冯诺依曼参考：用 CMP+JN/JP 的指令数估算（每层决策 = 1 CMP + 1 跳转）
 */
export function compareCosts(arity: number): {
  decisionTree: { depth: number; nodes: number };
  vonNeumannInsts: number;
} {
  // 三向值驱动：深度 = 输入数（每输入一次路由），单元数 = 完整 3 叉树（含叶子）
  const depth = arity;
  const nodes = (3 ** (arity + 1) - 1) / 2; // 满 3 叉树节点数
  // 冯诺依曼：每个信号比较 + 三向跳转 ≈ 2 指令/层 + 结果写入
  const vonNeumannInsts = arity * 2 + 1;
  return {
    decisionTree: { depth, nodes },
    vonNeumannInsts,
  };
}
