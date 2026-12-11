/**
 * TernaryMachineFast —— TC-2 虚拟机的**高速执行器**（语义与 TernaryMachineVM 等价）
 *
 * 为什么需要（第 124 场剖析）：
 *   原 VM 每步 ~5.1µs，拆解：
 *     · 池读写走 `read(indexToAddr(i))` —— indexToAddr 生成三进制串、read 再解析回来：
 *       1384 ns/次 × 2~3 次/步 = 约 4µs（占 65%+）
 *     · 每步 `wordsToInst` 拼字符串再 split/正则解析操作数：约 1.5µs
 *     · 寄存器存三进制字符串，每次算术都要字符串↔数值来回转
 *
 * 本执行器做三件事（**不改语义**）：
 *   1. **预解码**：加载时把双字指令解码成数字结构（op/ra/rb/寻址/立即数），执行时纯整数分派
 *   2. **索引直读写**：直接操作内存内部索引（`readAt`/`writeRawAt`，20ns vs 1384ns）
 *   3. **整数寄存器 + 字符串缓存**：R0-R3 存 Int32；写内存时经小型缓存复用三进制串
 *
 * 兼容性：`TernaryMachineVM` 保留为黄金参考；本类提供同形 `step()` / `stateSnap`，
 *         两者对同一程序、同一池必须逐格同结果（verify215 对拍）。
 *
 * 不支持：MLEARN/MRECALL（需三态场外设）——遇到直接报错，由调用方回退到原 VM。
 */

import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { MACH_INST_WORDS, wordsToInst } from "./tritMachineCode.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { normalize } from "./ternaryArith.js";

/* ---------- 操作码 ---------- */
const enum Op {
  LOAD, STORE, MOV, PUSH, POP, ADD, SUB, MUL, DIV, NEG,
  CMP, JMP, JZ, JN, JP, JMPR, CALL, RET, TESTE, HALT,
}

/* 操作数形态 */
const enum Src {
  NONE,          // 无操作数（HALT/RET）
  REG,           // 寄存器（MOV/ADD/CMP 的第二操作数等）
  IMM,           // 立即数
  MEM_DIRECT,    // [1234]
  MEM_INDIRECT,  // [R1]
  MEM_FAR,       // [R1 + 5]
}

interface DInst {
  op: Op;
  ra: number;        // 0-3 或 -1
  rb: number;        // 第二寄存器（SRC=REG 时）或基址寄存器（MEM_INDIRECT/FAR）
  src: Src;
  imm: number;       // 立即数 / 偏移
  addr: number;      // 直接地址（内部索引）
}

/** 解析一个操作数 token（一次性，加载期） */
function parseOperand(tok: string): { src: Src; rb: number; imm: number; addr: number } {
  const t = tok.trim();
  if (/^R[0-3]$/i.test(t)) return { src: Src.REG, rb: +t[1], imm: 0, addr: 0 };
  if (t.startsWith("[")) {
    const inner = t.replace(/[\[\]]/g, "").trim();
    const far = inner.match(/^R([0-3])\s*([+-]?.+)$/i);
    if (far) {
      const off = /^[-+]?\d+$/.test(far[2].trim()) ? parseInt(far[2], 10) : fromBalancedTernary(far[2].trim());
      return { src: Src.MEM_FAR, rb: +far[1], imm: off, addr: 0 };
    }
    if (/^R[0-3]$/i.test(inner)) return { src: Src.MEM_INDIRECT, rb: +inner[1], imm: 0, addr: 0 };
    const a = /^[-+]?\d+$/.test(inner) ? parseInt(inner, 10) : fromBalancedTernary(inner);
    return { src: Src.MEM_DIRECT, rb: -1, imm: 0, addr: a };
  }
  const v = /^[-+]?\d+$/.test(t) ? parseInt(t, 10) : fromBalancedTernary(normalize(t));
  return { src: Src.IMM, rb: -1, imm: v, addr: 0 };
}

const OP_BY_NAME: Record<string, Op> = {
  LOAD: Op.LOAD, STORE: Op.STORE, MOV: Op.MOV, PUSH: Op.PUSH, POP: Op.POP,
  ADD: Op.ADD, SUB: Op.SUB, MUL: Op.MUL, DIV: Op.DIV, NEG: Op.NEG,
  CMP: Op.CMP, JMP: Op.JMP, JZ: Op.JZ, JN: Op.JN, JP: Op.JP, JMPR: Op.JMPR,
  CALL: Op.CALL, RET: Op.RET, TESTE: Op.TESTE, HALT: Op.HALT,
};

/** 把机器码字序列预解码成数字指令（只做一次） */
export function predecode(words: string[]): DInst[] {
  const out: DInst[] = [];
  for (let i = 0; i + 1 < words.length; i += 2) {
    const line = wordsToInst(words[i], words[i + 1]);
    const tokens = line.replace(/,/g, " ").split(/\s+/).filter(Boolean);
    const name = tokens[0].toUpperCase();
    const op = OP_BY_NAME[name];
    if (op === undefined) throw new Error(`FastVM: 不支持的指令 "${name}"（可能需三态场外设，请用原 VM）`);
    const d: DInst = { op, ra: -1, rb: -1, src: Src.NONE, imm: 0, addr: 0 };
    switch (op) {
      case Op.HALT: case Op.RET: break;
      case Op.JMP: case Op.JZ: case Op.JN: case Op.JP: case Op.CALL: {
        const o = parseOperand(tokens[1]);
        d.src = Src.IMM; d.imm = o.imm;
        break;
      }
      case Op.JMPR: case Op.PUSH: case Op.POP: case Op.NEG: {
        d.ra = +tokens[1][1];
        break;
      }
      case Op.MOV: case Op.ADD: case Op.SUB: case Op.MUL: case Op.DIV: case Op.CMP: {
        d.ra = +tokens[1][1];
        const o = parseOperand(tokens[2]);
        d.src = o.src === Src.REG ? Src.REG : Src.IMM;
        d.rb = o.rb; d.imm = o.imm;
        break;
      }
      case Op.LOAD: case Op.TESTE: {
        d.ra = +tokens[1][1];
        const o = parseOperand(tokens[2]);
        d.src = o.src; d.rb = o.rb; d.imm = o.imm; d.addr = o.addr;
        break;
      }
      case Op.STORE: {
        const o = parseOperand(tokens[1]);
        d.src = o.src; d.rb = o.rb; d.imm = o.imm; d.addr = o.addr;
        d.ra = +tokens[2][1];
        break;
      }
    }
    out.push(d);
  }
  return out;
}

/** 数值 → 三进制串的缓存（写内存热路径） */
const CACHE_LO = -65536;
const CACHE_HI = 65535;
const STR_CACHE: (string | undefined)[] = new Array(CACHE_HI - CACHE_LO + 1);

function strOf(v: number): string {
  if (v >= CACHE_LO && v <= CACHE_HI) {
    const k = v - CACHE_LO;
    let s = STR_CACHE[k];
    if (s === undefined) { s = toBalancedTernary(v); STR_CACHE[k] = s; }
    return s;
  }
  return toBalancedTernary(v);
}

export interface FastVMState {
  running: boolean;
  lastOp: string;
  regs: { R0: number; R1: number; R2: number; R3: number };
  /** 指令号（非内部索引）——对外换算成内部索引以兼容 */
  pc: number;
  sp: number;
  steps: number;
}

export class TernaryMachineFast {
  private fs: TernaryFlatStore;
  private cells: (string | null)[];
  private insts: DInst[];
  private progStart: number;
  private progSize: number;
  private regs = new Int32Array(4);
  private ip = 0;                 // 指令号
  private sp: number;
  private running = true;
  private lastOp = "";
  private traceOn = false;
  steps = 0;
  /** 停机原因：halt=正常 HALT · oob=PC 越界 · error=运行错误 · null=仍在跑 */
  haltReason: "halt" | "oob" | "error" | null = null;
  /** 最近一次错误文本（haltReason=error 时有值） */
  lastErrorText: string | null = null;

  constructor(opts: {
    fs: TernaryFlatStore;
    progStart: number;
    progSize: number;
    dataStart: number;
    initRegs?: Record<string, number>;
  }) {
    this.fs = opts.fs;
    this.cells = (opts.fs.raw as unknown as { cells: (string | null)[] }).cells;
    const words: string[] = [];
    for (let i = 0; i < opts.progSize; i++)
      words.push(opts.fs.raw.readAt(opts.progStart + i) ?? "0");
    this.insts = predecode(words);
    this.progStart = opts.progStart;
    this.progSize = opts.progSize;
    this.sp = (opts.fs.raw as unknown as { memWords: number }).memWords - 1;
    if (opts.initRegs) for (const [k, v] of Object.entries(opts.initRegs)) {
      const i = +k[1];
      if (i >= 0 && i < 4) this.regs[i] = v;
    }
  }

  get stateSnap(): FastVMState {
    return {
      running: this.running, lastOp: this.lastOp,
      regs: { R0: this.regs[0], R1: this.regs[1], R2: this.regs[2], R3: this.regs[3] },
      pc: this.progStart + this.ip * MACH_INST_WORDS,
      sp: this.sp, steps: this.steps,
    };
  }

  setTrace(_on: boolean): void { /* 本执行器不建轨迹（长任务专用）；接口兼容 */ }
  clearTrace(): void { /* 无轨迹 */ }

  private readIdx(i: number): number {
    const s = this.cells[i];
    return s === null || s === undefined ? 0 : fromBalancedTernary(s);
  }
  private writeIdx(i: number, v: number): void {
    this.cells[i] = strOf(v);
  }
  private addrOf(d: DInst): number {
    switch (d.src) {
      case Src.MEM_DIRECT: return d.addr;
      case Src.MEM_INDIRECT: return this.regs[d.rb];
      case Src.MEM_FAR: return this.regs[d.rb] + d.imm;
      default: return 0;
    }
  }

  /** 执行一步 */
  step(): { ok: boolean; msg?: string } {
    if (!this.running) return { ok: false, msg: "已停止" };
    if (this.ip < 0 || this.ip >= this.insts.length) {
      this.running = false;
      this.haltReason = "oob";
      return { ok: false, msg: `PC 越界: ${this.progStart + this.ip * MACH_INST_WORDS}` };
    }
    const d = this.insts[this.ip];
    const R = this.regs;
    try {
      switch (d.op) {
        case Op.LOAD: {
          R[d.ra] = d.src === Src.MEM_INDIRECT || d.src === Src.MEM_DIRECT || d.src === Src.MEM_FAR
            ? this.readIdx(this.addrOf(d))
            : d.imm;
          this.ip++;
          break;
        }
        case Op.STORE: {
          this.writeIdx(this.addrOf(d), R[d.ra]);
          this.ip++;
          break;
        }
        case Op.MOV: {
          R[d.ra] = d.src === Src.REG ? R[d.rb] : d.imm;
          this.ip++;
          break;
        }
        case Op.PUSH: {
          this.sp -= 1;
          if (this.sp < 0) throw new Error("栈溢出（内存耗尽）");
          this.writeIdx(this.sp, R[d.ra]);
          this.ip++;
          break;
        }
        case Op.POP: {
          if (this.sp >= (this.fs.raw as unknown as { memWords: number }).memWords - 1) throw new Error("栈空 POP");
          R[d.ra] = this.readIdx(this.sp);
          this.sp += 1;
          this.ip++;
          break;
        }
        case Op.ADD: case Op.SUB: case Op.MUL: case Op.DIV: {
          const b = d.src === Src.REG ? R[d.rb] : d.imm;
          const a = R[d.ra];
          if (d.op === Op.DIV && b === 0) throw new Error("除数为零");
          R[d.ra] = d.op === Op.ADD ? (a + b) | 0
            : d.op === Op.SUB ? (a - b) | 0
              : d.op === Op.MUL ? Math.imul(a, b)
                : (a / b) | 0;
          this.ip++;
          break;
        }
        case Op.NEG: {
          R[d.ra] = -R[d.ra];
          this.ip++;
          break;
        }
        case Op.CMP: {
          const b = d.src === Src.REG ? R[d.rb] : d.imm;
          const a = R[d.ra];
          R[3] = a > b ? 1 : a < b ? -1 : 0;
          this.ip++;
          break;
        }
        case Op.JMP: this.ip += d.imm; break;
        case Op.CALL: {
          this.sp -= 1;
          if (this.sp < 0) throw new Error("栈溢出（CALL）");
          this.writeIdx(this.sp, this.progStart + (this.ip + 1) * MACH_INST_WORDS);
          this.ip += d.imm;
          break;
        }
        case Op.JZ: this.ip += R[3] === 0 ? d.imm : 1; break;
        case Op.JN: this.ip += R[3] < 0 ? d.imm : 1; break;
        case Op.JP: this.ip += R[3] > 0 ? d.imm : 1; break;
        case Op.JMPR: {
          const target = R[d.ra];
          this.ip = Math.floor((target - this.progStart) / MACH_INST_WORDS);
          break;
        }
        case Op.RET: {
          if (this.sp >= (this.fs.raw as unknown as { memWords: number }).memWords - 1) throw new Error("栈空 RET");
          const ret = this.readIdx(this.sp);
          this.sp += 1;
          this.ip = Math.floor((ret - this.progStart) / MACH_INST_WORDS);
          break;
        }
        case Op.TESTE: {
          const a = this.addrOf(d);
          const s = this.cells[a];
          R[d.ra] = (s === null || s === undefined) ? -1 : 1;   // 空 → T(-1)，已写 → 1
          this.ip++;
          break;
        }
        case Op.HALT: this.running = false; this.haltReason = "halt"; break;
      }
    } catch (e) {
      this.running = false;
      this.haltReason = "error";
      this.lastErrorText = (e as Error).message;
      return { ok: false, msg: this.lastErrorText };
    }
    this.steps++;
    return { ok: true };
  }

  /** 跑一段步数（面板分块用；返回后可用 stateSnap 判断是否停机） */
  runChunk(chunk: number): { done: boolean; steps: number } {
    const target = this.steps + chunk;
    let guard = 0;
    while (this.running && this.steps < target && guard++ < chunk + 8) this.step();
    return { done: !this.running, steps: this.steps };
  }

  /** 跑到底（带步数上限保护） */
  run(maxSteps = 10_000_000): number {
    while (this.running && this.steps < maxSteps) this.step();
    return this.steps;
  }
}