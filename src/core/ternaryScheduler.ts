/**
 * TernaryScheduler —— 统一三态存储池上的时间片轮转调度器
 *
 * 与 verify139（多任务交替）的本质区别：
 * - verify139：每任务独立内存 + 跑完到 HALT（协作式粗粒度，无真上下文切换）
 * - 本调度器：单 CPU（单 TernaryMachineVM）+ 单一统一池，
 *   任务在指令流**中间**被打断（时间片到点），上下文（R0-R3/PC/SP）保存进池内 TCB
 *
 * 三进制原生语义：
 * - TCB（任务控制块）本身是统一池里的三态字——上下文不是 JS 对象，是存储内容
 * - TCB 状态字：1=就绪/运行，T=完成（终态），0=空=未创建
 * - CPU 不记忆任何任务状态：每片开始 importContext(TCB→CPU)，片尾 exportContext(CPU→TCB)
 * - 掉电续跑：调度器/VM 是纯 JS 可丢弃物；只要池在，新调度器 attach 后从 TCB 恢复，
 *   任务从被打断的指令处精确续跑（存储=记忆，计算=无状态）
 *
 * TCB 布局（8 槽，每槽一个三态字）：
 *   [0] 状态   [1] R0  [2] R1  [3] R2  [4] R3  [5] PC  [6] SP  [7] 已用时间片数
 *
 * 已知边界：CALL/RET 共享栈顶（sp=末字向下生长）——多任务各用 CALL 时
 * 需在 spawn 时为每任务设独立栈底（TCB 已携带 SP，机制就位）。
 */

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { TernaryMachineVM, VMMemoryPeripheral, MachineVMState } from "./ternaryMachineVM.js";

/** 任务状态（TCB 槽 0）：1=就绪 T=完成 0=空（未创建） */
export const TASK_READY = "1";
export const TASK_DONE = "T";

export interface SchedTaskInfo {
  name: string;
  progRegion: string;   // 程序区块名（池内）
  tcbRegion: string;    // TCB 容器名（池内）
  progStart: number;    // 程序起始内部索引
  progWords: number;    // 程序字数
}

export interface SchedLogEntry {
  task: string;
  pc: number;
  line: string;
}

export interface RoundReport {
  ran: Array<{ name: string; steps: number }>;
  finished: string[];
}

const TCB_SLOTS = 8;

export class TernaryScheduler {
  private pool: TernaryFlatStore;
  private vm: TernaryMachineVM;
  private tasks = new Map<string, SchedTaskInfo>();
  private order: string[] = [];
  /** 指令级调度日志：谁在第几条指令执行了什么 */
  log: SchedLogEntry[] = [];

  constructor(pool: TernaryFlatStore, opts: { model?: VMMemoryPeripheral | null } = {}) {
    this.pool = pool;
    // 单 CPU：一个 VM 跑整个池；progSize=全池（多程序共址，无内存保护——CP/M 时代语义）
    this.vm = new TernaryMachineVM({
      fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0,
      model: opts.model ?? null,
    });
  }

  /** 生成任务：程序字入池 + 建池内 TCB（初始：就绪、寄存器清零、PC=程序入口） */
  spawn(name: string, programWords: string[]): SchedTaskInfo {
    if (this.tasks.has(name)) throw new Error(`任务 ${name} 已存在`);
    const prog = this.pool.allocRaw(`PROG_${name}`, programWords);
    this.pool.createContainer(`TCB_${name}`, TCB_SLOTS);
    const progStart = this.pool.raw.addrToIndex(prog.start);
    const info: SchedTaskInfo = {
      name,
      progRegion: `PROG_${name}`,
      tcbRegion: `TCB_${name}`,
      progStart,
      progWords: prog.size,
    };
    // 初始 TCB：状态=就绪，寄存器=0，PC=程序入口，SP=池顶（向下生长），切片数=0
    this.pool.writeSlot(info.tcbRegion, 0, TASK_READY);
    for (let i = 1; i <= 4; i++) this.pool.writeSlot(info.tcbRegion, i, "0");
    this.pool.writeSlot(info.tcbRegion, 5, toBalancedTernary(progStart));
    this.pool.writeSlot(info.tcbRegion, 6, toBalancedTernary(this.pool.raw.memWords - 1));
    this.pool.writeSlot(info.tcbRegion, 7, "0");
    this.tasks.set(name, info);
    this.order.push(name);
    return info;
  }

  /**
   * 断电重启后重新接管：池仍在（存储=持久），程序/TCB 已在池里。
   * 不初始化任何东西——上下文完全来自池内 TCB 现存内容。
   */
  attach(name: string): SchedTaskInfo {
    if (this.tasks.has(name)) throw new Error(`任务 ${name} 已接管`);
    const info: SchedTaskInfo = {
      name,
      progRegion: `PROG_${name}`,
      tcbRegion: `TCB_${name}`,
      progStart: this.pool.raw.addrToIndex(this.pool.describe(`PROG_${name}`).start),
      progWords: this.pool.describe(`PROG_${name}`).size,
    };
    this.tasks.set(name, info);
    this.order.push(name);
    return info;
  }

  /**
   * 进程重启：TCB 恢复初始态（就绪、寄存器清零、PC=程序入口、切片数清零）。
   * 程序区块不动——同一段代码重新从头跑（OS 的 kill+restart 语义）。
   */
  reset(name: string): void {
    const info = this.tasks.get(name)!;
    this.tcbWrite(name, 0, TASK_READY);
    for (let i = 1; i <= 4; i++) this.tcbWrite(name, i, "0");
    this.tcbWrite(name, 5, toBalancedTernary(info.progStart));
    this.tcbWrite(name, 6, toBalancedTernary(this.pool.raw.memWords - 1));
    this.tcbWrite(name, 7, "0");
  }

  /** 读 TCB 槽（空槽按 "0"） */
  tcbRead(name: string, slot: number): string {
    return this.pool.readSlot(this.tasks.get(name)!.tcbRegion, slot) ?? "0";
  }
  tcbWrite(name: string, slot: number, v: string): void {
    this.pool.writeSlot(this.tasks.get(name)!.tcbRegion, slot, v);
  }

  taskState(name: string): string { return this.tcbRead(name, 0); }
  taskSlices(name: string): number { return fromBalancedTernary(this.tcbRead(name, 7)); }

  /** 从池内 TCB 装载上下文 → CPU */
  private loadContext(name: string): void {
    const R = {
      R0: this.tcbRead(name, 1), R1: this.tcbRead(name, 2),
      R2: this.tcbRead(name, 3), R3: this.tcbRead(name, 4),
    };
    this.vm.importContext({
      regs: R,
      pc: fromBalancedTernary(this.tcbRead(name, 5)),
      sp: fromBalancedTernary(this.tcbRead(name, 6)),
      running: this.taskState(name) === TASK_READY,
    });
  }

  /** CPU 上下文 → 写回池内 TCB（含状态字与切片计数） */
  private saveContext(name: string, slices: number): void {
    const ctx = this.vm.exportContext();
    this.tcbWrite(name, 1, ctx.regs.R0);
    this.tcbWrite(name, 2, ctx.regs.R1);
    this.tcbWrite(name, 3, ctx.regs.R2);
    this.tcbWrite(name, 4, ctx.regs.R3);
    this.tcbWrite(name, 5, toBalancedTernary(ctx.pc));
    this.tcbWrite(name, 6, toBalancedTernary(ctx.sp));
    this.tcbWrite(name, 7, toBalancedTernary(slices));
    this.tcbWrite(name, 0, ctx.running ? TASK_READY : TASK_DONE);
  }

  /**
   * 跑一轮时间片轮转：每个就绪任务恢复上下文→执行 ≤slice 条指令→保存上下文。
   * 任务在指令流中间被打断；HALT 的任务标记终态并从轮转中除名。
   */
  runRound(slice: number): RoundReport {
    const report: RoundReport = { ran: [], finished: [] };
    for (const name of this.order) {
      if (this.taskState(name) !== TASK_READY) continue;
      this.loadContext(name);          // TCB → CPU
      let steps = 0;
      while (steps < slice && this.vm.stateSnap.running) {
        const pc0 = this.vm.stateSnap.pc;
        const s = this.vm.step();
        if (!s.ok) throw new Error(`任务 ${name} 执行错误 @${pc0}: ${s.msg}`);
        steps++;
        this.log.push({ task: name, pc: pc0, line: s.line! });
      }
      this.saveContext(name, this.taskSlices(name) + 1);  // CPU → TCB
      report.ran.push({ name, steps });
      if (!this.vm.stateSnap.running) report.finished.push(name);
    }
    return report;
  }

  /** 反复轮转直到全部完成（防死循环 guard） */
  runUntilDone(slice: number, maxRounds = 1000): { rounds: number } {
    let rounds = 0;
    while (rounds < maxRounds) {
      const r = this.runRound(slice);
      rounds++;
      if (r.ran.length === 0) break; // 全部终态
    }
    if (this.order.some((n) => this.taskState(n) !== TASK_DONE)) {
      throw new Error(`轮转 ${maxRounds} 轮仍未全部完成`);
    }
    return { rounds };
  }

  /** CPU 现场观察（调试器用）：寄存器堆 + PC + SP + 最近指令 */
  cpuState(): MachineVMState {
    return this.vm.stateSnap;
  }

  isAllDone(): boolean {
    return this.order.every((n) => this.taskState(n) === TASK_DONE);
  }

  /** 读任务数据区一个字（十进制） */
  readNum(index: number): number {
    const v = this.pool.raw.read(this.pool.raw.indexToAddr(index));
    return v ? fromBalancedTernary(v) : 0;
  }

  get taskNames(): string[] { return [...this.order]; }
  get taskInfos(): SchedTaskInfo[] { return this.order.map((n) => this.tasks.get(n)!); }
}
