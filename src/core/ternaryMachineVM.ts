/**
 * TernaryMachineVM —— 真冯诺依曼机器码执行器
 *
 * 待办（discussion-log 第 77/78 场）：程序驻留三态内存，VM 从内存取指执行。
 * 与 TernaryVM2 的本质区别：
 * - TernaryVM2：程序是 JS 数组（助记符文本），PC 是行号，从 JS 数组取指令
 * - TernaryMachineVM：程序是机器码字，驻留 flat store 区块，PC 是内存地址，
 *   **从三态内存读指令字 → 解码 → 执行**（真冯诺依曼闭环）
 *
 * 存储布局（无分区，0 隔离带划界）：
 *   [程序区块][0 隔离带][数据区块][0 隔离带][栈区...]
 * - 程序区块：机器码字序列（每指令 2 字）
 * - 数据区块：程序要读写的数据
 * - 栈：向负地址生长，0=哨兵
 *
 * 取指：PC（十进制地址）→ 读 2 字 → wordsToInst 解码 → 执行
 * 跳转：JMP/CALL 的操作数是行号偏移（相对本指令，×2 字），JZ/JN/JP 按 R3 标志
 * 内存指令：LOAD/STORE/TESTE 直接读写 flat store 底层
 */

import {
  add, subtract, multiply, divide, compare, sign, isZero, negate, normalize,
} from "./ternaryArith.js";
import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { TernaryFlatStore } from "./ternaryFlatStore.js";
import {
  MACH_WORD_TRITS, MACH_INST_WORDS,
  wordsToInst, MODE_IMM, MODE_MEM, MODE_REG_IND, MODE_OFFSET,
} from "./tritMachineCode.js";
import { TernaryMem } from "./ternaryMem.js";

export interface MachineVMState {
  regs: Record<string, string>;
  pc: number;       // 内存地址（十进制）
  running: boolean;
  lastOp: string;
  trace: string[];
  sp: number;       // 栈指针（十进制，向负生长）
}

/**
 * VM 记忆外设（MLEARN/MRECALL 指令的场接口）：
 * learn(寄存器平衡三进制串) 直接进场；recall 返回联想补全串。
 * TernaryLayeredModel（learnTrits/recallTrits 适配后）即此形状——场选路的外设语义。
 */
export interface VMMemoryPeripheral {
  learn(pattern: string): void;
  recall(pattern: string): { associated: string };
}

export class TernaryMachineVM {
  private state: MachineVMState;
  private fs: TernaryFlatStore;
  private mem: TernaryMem;
  private progStart: number;   // 程序区块起始地址（十进制）
  private progSize: number;    // 程序字数
  private dataStart: number;   // 数据区块起始地址（十进制）
  private model: VMMemoryPeripheral | null;
  private traceOn = true;      // 指令轨迹开关（长任务关掉可跳过每步字符串构建）

  constructor(opts: {
    fs: TernaryFlatStore;
    progStart: number;
    progSize: number;
    dataStart: number;
    initRegs?: Record<string, number | string>;
    model?: VMMemoryPeripheral | null;
  }) {
    this.fs = opts.fs;
    this.mem = opts.fs.raw;
    this.progStart = opts.progStart;
    this.progSize = opts.progSize;
    this.dataStart = opts.dataStart;
    this.model = opts.model ?? null;
    const regs: Record<string, string> = {};
    for (const r of ["R0", "R1", "R2", "R3"]) regs[r] = "0";
    for (const [k, v] of Object.entries(opts.initRegs ?? {})) {
      regs[k] = typeof v === "number" ? toBalancedTernary(v) : normalize(v as string);
    }
    // 栈底哨兵 = 最高内部索引（对应最高正地址），向下生长
    this.state = {
      regs, pc: opts.progStart, running: true, lastOp: "", trace: [],
      sp: this.mem.memWords - 1,
    };
  }

  get stateSnap(): MachineVMState {
    return { ...this.state, regs: { ...this.state.regs }, trace: [...this.state.trace] };
  }

  /**
   * 导出 CPU 上下文（中断保存原语）。
   * 语义：CPU 内部寄存器堆 + PC + SP 的完整快照——时间片到点/中断到来时，
   * 调度器把它写进池内 TCB（任务控制块），CPU 本身不记忆任何任务状态。
   */
  exportContext(): { regs: Record<string, string>; pc: number; sp: number; running: boolean } {
    return {
      regs: { ...this.state.regs },
      pc: this.state.pc,
      sp: this.state.sp,
      running: this.state.running,
    };
  }

  /** 导入 CPU 上下文（恢复执行原语）：从池内 TCB 装载上下文，精确续跑到被打断处 */
  importContext(ctx: { regs: Record<string, string>; pc: number; sp: number; running: boolean }): void {
    this.state.regs = { ...ctx.regs };
    this.state.pc = ctx.pc;
    this.state.sp = ctx.sp;
    this.state.running = ctx.running;
    this.state.trace = [];
  }

  /** 取指：从内存读 PC（内部索引）处的 2 个机器码字 */
  private fetchWords(): string[] {
    const w1 = this.mem.read(this.mem.indexToAddr(this.state.pc)) as string;
    const w2 = this.mem.read(this.mem.indexToAddr(this.state.pc + 1)) as string;
    return [w1, w2];
  }

  /**
   * 读内存。addr 约定 = 内部索引（0..MEM_WORDS-1），与 flat store 分配位置一致。
   * 机器码操作数 [N] = 内部索引 N。
   */
  private readMem(index: number): string {
    return this.mem.read(this.mem.indexToAddr(index)) as string;
  }
  private writeMem(index: number, val: string): void {
    this.mem.write(this.mem.indexToAddr(index), val);
  }
  /** 把平衡三进制地址串（如 "110"）转内部索引 */
  private addrToIndex(addr: string): number {
    return this.mem.addrToIndex(addr);
  }

  /** 执行一步（取指→解码→执行），返回是否继续 */
  step(): { ok: boolean; msg?: string; line?: string } {
    if (!this.state.running) return { ok: false, msg: "已停止" };
    // 程序边界保护
    if (this.state.pc < this.progStart || this.state.pc >= this.progStart + this.progSize) {
      this.state.running = false;
      return { ok: false, msg: `PC 越界: ${this.state.pc}` };
    }
    const [w1, w2] = this.fetchWords();
    let line: string;
    try {
      line = wordsToInst(w1, w2);
    } catch (e) {
      this.state.running = false;
      return { ok: false, msg: `取指解码失败 @${this.state.pc}: ${(e as Error).message}` };
    }
    const pc0 = this.state.pc;
    const R = this.state.regs;
    const tokens = line.replace(/,/g, " ").split(/\s+/);
    const op = tokens[0].toUpperCase();
    /** 解析数字操作数：十进制数字字符串 或 平衡三进制串 → number */
    const parseNum = (s: string): number => {
      const t = s.replace(/[\[\]]/g, "").trim();
      if (/^[-+]?\d+$/.test(t)) return parseInt(t, 10);
      return fromBalancedTernary(t);
    };
    /** 解析值操作数：寄存器 → 值；十进制数字 → 平衡三进制；否则 normalize */
    const resolveVal = (s: string): string => {
      const t = s.trim();
      const up = t.toUpperCase();
      if (/^R[0-3]$/.test(up)) return R[up];
      if (/^[-+]?\d+$/.test(t)) return toBalancedTernary(parseInt(t, 10));
      return normalize(t);
    };
    /**
     * 解析内存地址操作数：[num] → 直接寻址（9 trit）；[Rx] → 寄存器间接（任意宽）；
     * [Rx + off] → FAR 基址+偏移（有效地址 = R[Rx] + off，8086 分段式加宽寻址）
     */
    const resolveAddr = (tok: string): number => {
      const inner = tok.replace(/[\[\]]/g, "").trim();
      const far = inner.match(/^R([0-3])\s*([+-]?.+)$/i);
      if (far) return fromBalancedTernary(R[`R${far[1]}`.toUpperCase()]) + parseNum(far[2]);
      if (/^R[0-3]$/i.test(inner)) return fromBalancedTernary(R[inner.toUpperCase()]);
      return parseNum(inner);
    };

    try {
      switch (op) {
        case "LOAD": {
          const r = tokens[1];
          const tok2 = tokens[2];
          if (tok2 && tok2.includes("[")) {
            const addr = resolveAddr(tok2);
            R[r] = this.readMem(addr) || "0";
            this.state.lastOp = `LOAD ${r}, [${tok2}] → ${R[r]}`;
          } else {
            R[r] = resolveVal(tok2);
            this.state.lastOp = `LOAD ${r}, ${R[r]}`;
          }
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "STORE": {
          const a = tokens[1];
          const r = tokens[2];
          const addr = resolveAddr(a);
          this.writeMem(addr, R[r]);
          this.state.lastOp = `STORE [${addr}] ← ${R[r]}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "MOV": {
          const r = tokens[1];
          R[r] = resolveVal(tokens[2]);
          this.state.lastOp = `MOV ${r}, ${R[r]}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "PUSH": {
          const r = tokens[1];
          this.state.sp -= 1;
          if (this.state.sp < 0) throw new Error("栈溢出（内存耗尽）");
          this.writeMem(this.state.sp, R[r]);
          this.state.lastOp = `PUSH ${r} = ${R[r]} @sp=${this.state.sp}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "POP": {
          const r = tokens[1];
          if (this.state.sp >= this.mem.memWords - 1) throw new Error("栈空 POP");
          R[r] = this.readMem(this.state.sp);
          this.state.sp += 1;
          this.state.lastOp = `POP ${r} = ${R[r]} @sp=${this.state.sp}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "ADD": case "SUB": case "MUL": case "DIV": {
          const r = tokens[1];
          const b = resolveVal(tokens[2]);
          if (op === "DIV" && isZero(b)) throw new Error("除数为零");
          const fn = { ADD: add, SUB: subtract, MUL: multiply, DIV: divide }[op]!;
          R[r] = fn(R[r], b);
          this.state.lastOp = `${op} ${r} = ${R[r]}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "NEG": {
          const r = tokens[1];
          R[r] = negate(R[r]);
          this.state.lastOp = `NEG ${r} = ${R[r]}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "CMP": {
          const a = tokens[1];
          const bv = resolveVal(tokens[2]);
          const c = compare(R[a], bv);
          R.R3 = c > 0 ? "1" : c < 0 ? "T" : "0";
          this.state.lastOp = `CMP → R3=${R.R3}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "JMP": case "CALL": {
          const off = parseNum(tokens[1]);
          const target = this.state.pc + off * MACH_INST_WORDS;
          if (op === "CALL") {
            // 返回地址 = 下一条指令地址（内部索引）压栈
            const retAddr = this.state.pc + MACH_INST_WORDS;
            this.state.sp -= 1;
            if (this.state.sp < 0) throw new Error("栈溢出（CALL）");
            this.writeMem(this.state.sp, toBalancedTernary(retAddr));
          }
          this.state.pc = target;
          this.state.lastOp = `${op} → ${target}`;
          break;
        }
        case "JZ": case "JN": case "JP": {
          const cond = this.state.regs.R3;
          const take = op === "JZ" ? cond === "0" : op === "JN" ? cond === "T" : cond === "1";
          const off = parseNum(tokens[tokens.length - 1]);
          this.state.pc += take ? off * MACH_INST_WORDS : MACH_INST_WORDS;
          this.state.lastOp = `${op} ${take ? "taken" : "fallthrough"}`;
          break;
        }
        case "JMPR": {
          const r = tokens[1];
          this.state.pc = fromBalancedTernary(R[r]);
          this.state.lastOp = `JMPR ${r} → ${this.state.pc}`;
          break;
        }
        case "RET": {
          const sp = this.state.sp;
          if (sp >= this.mem.memWords - 1) throw new Error("栈空 RET");
          const retAddr = fromBalancedTernary(this.readMem(sp));
          this.state.sp = sp + 1;
          this.state.pc = retAddr;
          this.state.lastOp = `RET → ${retAddr}`;
          break;
        }
        case "TESTE": {
          const r = tokens[1];
          const addr = resolveAddr(tokens[2]);
          R[r] = this.isEmpty(addr) ? "T" : "1";   // 空（未写）→ T；已写（含 0 值）→ 1
          this.state.lastOp = `TESTE [${addr}] → ${R[r]}`;
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "MLEARN": case "MRECALL": {
          if (!this.model) throw new Error(`${op} 需要三态场模型`);
          const r1 = tokens[1];
          if (op === "MLEARN") {
            this.model.learn(R[r1]);
            this.state.lastOp = `MLEARN ${r1} ← ${R[r1]}`;
          } else {
            const r2 = tokens[2];
            const res = this.model.recall(R[r1]);
            R[r2] = res.associated.replace(/ /g, "");
            this.state.lastOp = `MRECALL ${r1} → ${r2}=${R[r2]}`;
          }
          this.state.pc += MACH_INST_WORDS;
          break;
        }
        case "HALT": {
          this.state.running = false;
          this.state.lastOp = "HALT";
          break;
        }
        default: {
          this.state.running = false;
          return { ok: false, msg: `未知指令: ${op}` };
        }
      }
    } catch (e) {
      this.state.running = false;
      return { ok: false, msg: `@${pc0} ${line}: ${(e as Error).message}` };
    }
    if (this.traceOn) this.state.trace.push(`${pc0}: ${line}`);
    if (this.traceOn && this.state.trace.length > 500) {
      this.state.running = false;
      return { ok: false, msg: "执行步数超限（可能死循环）" };
    }
    return { ok: true, line };
  }

  /** 关闭指令轨迹（长任务提速：跳过每步的 trace 字符串构建，~2-4×） */
  setTrace(on: boolean): void {
    this.traceOn = on;
    if (!on) this.state.trace = [];
  }

  /** 清空指令轨迹——常驻程序（动画/守护进程）防 trace 500 条守卫误杀 */
  clearTrace(): void {
    this.state.trace = [];
  }

  /** 跑到底 */
  run(): { ok: boolean; msg?: string } {
    let guard = 0;
    while (this.state.running && guard++ < 10000) {
      const s = this.step();
      if (!s.ok) return { ok: false, msg: s.msg };
    }
    if (this.state.running) return { ok: false, msg: "执行步数超限" };
    return { ok: true, msg: this.state.lastOp };
  }

  private isEmpty(addr: number): boolean {
    return !this.isWritten(addr);
  }
  /** 检测地址是否已写（读空内存返回 0 但不等于"已写 0"，用 flat store 语义近似：内存无写标志，测试用 TESTE 辅助） */
  private isWritten(addr: number): boolean {
    // TernaryMem.write 存 "0" 也是有效写入（EMPTY=null）；isWritten 在存储层区分"写 0"与"未写"
    return this.mem.isWritten(this.mem.indexToAddr(addr));
  }
}
