/**
 * 三进制虚拟机 —— 一个极简的平衡三进制指令集解释器
 *
 * 设计理念：
 * - 寄存器用平衡三进制整数（JS number 承载，展示用三进制串）
 * - 指令集精简，教学演示用
 * - 支持：加载立即数 / 存取 / 算术 / 比较跳转 / 停止
 *
 * 指令格式（文本汇编）：
 *   LOAD R0, 10     ; R0 = 10（十进制立即数，内部转三进制）
 *   ADD  R0, R1     ; R0 = R0 + R1
 *   JMP  label
 */

import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";

export type RegisterName = "R0" | "R1" | "R2" | "R3";

export interface VMState {
  regs: Record<RegisterName, number>;
  pc: number;             // 程序计数器
  running: boolean;
  lastOp: string;
  trace: string[];        // 执行轨迹
  maxTrace: number;
}

export interface StepResult {
  pc: number;
  line: string;
  ok: boolean;
  msg?: string;
}

/** 将十进制寄存器值格式化为三进制串显示 */
export function regTernary(v: number): string {
  return toBalancedTernary(v);
}

const ALL_REGS: RegisterName[] = ["R0", "R1", "R2", "R3"];

function parseReg(s: string): RegisterName {
  const r = s.replace(/,/g, "").trim().toUpperCase();
  if (!ALL_REGS.includes(r as RegisterName)) throw new Error(`未知寄存器: ${s}`);
  return r as RegisterName;
}

function parseImm(s: string): number {
  const t = s.trim();
  // 支持十进制（含负号）与平衡三进制（含 T）
  if (/^[Tt01-]+$/.test(t) && !/^\d+$/.test(t) && !/^-\d+$/.test(t)) {
    return fromBalancedTernary(t);
  }
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error(`非法立即数: ${s}`);
  return Math.trunc(n);
}

export class TernaryVM {
  private state: VMState;

  constructor(program: string[], initRegs: Partial<Record<RegisterName, number>> = {}) {
    this.state = {
      regs: { R0: 0, R1: 0, R2: 0, R3: 0, ...initRegs },
      pc: 0,
      running: true,
      lastOp: "",
      trace: [],
      maxTrace: 500,
    };
    // 预解析标签与指令
    this.labels = new Map<string, number>();
    for (const line of program) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(";")) continue;   // 空行/注释跳过
      const m = trimmed.match(/^(\w+):\s*(.*)$/);
      if (m) {
        // 标签指向当前行（即下一条指令所在行）
        this.labels.set(m[1], this.lines.length);
        const rest = m[2].trim();
        if (rest) this.lines.push(rest);
      } else {
        this.lines.push(trimmed);
      }
    }
  }

  private labels = new Map<string, number>();
  private lines: string[] = [];

  get stateSnap(): VMState {
    return { ...this.state, regs: { ...this.state.regs }, trace: [...this.state.trace] };
  }

  /** 解析操作数：寄存器名→寄存器值；否则视为立即数 */
  private resolveOperand(tok: string | undefined): number {
    const s = (tok ?? "").replace(/,/g, "").trim();
    if (!s) throw new Error("缺少操作数");
    const up = s.toUpperCase();
    if (ALL_REGS.includes(up as RegisterName)) return this.state.regs[up as RegisterName];
    return parseImm(s);
  }

  /** 操作数显示名：寄存器原样，立即数转三进制 */
  private fmtOperand(tok: string | undefined): string {
    const s = (tok ?? "").replace(/,/g, "").trim();
    if (!s) return "?";
    const up = s.toUpperCase();
    if (ALL_REGS.includes(up as RegisterName)) return up;
    const v = parseImm(s);
    return `${s}(${toBalancedTernary(v)})`;
  }

  /** 执行单条指令，返回是否继续 */
  step(): StepResult {
    if (!this.state.running) {
      return { pc: this.state.pc, line: "", ok: false, msg: "已停止" };
    }
    if (this.state.pc >= this.lines.length) {
      this.state.running = false;
      this.state.lastOp = "HALT（程序结束）";
      return { pc: this.state.pc, line: "", ok: true, msg: "程序结束" };
    }

    const raw = this.lines[this.state.pc];
    const pc0 = this.state.pc;
    const tokens = raw.split(/\s+/);
    const op = tokens[0].toUpperCase();

    try {
      switch (op) {
        case "LOAD": {
          const reg = parseReg(tokens[1]);
          const val = parseImm(tokens.slice(2).join(""));
          this.state.regs[reg] = val;
          this.state.lastOp = `LOAD ${reg}, ${toBalancedTernary(val)} (${val})`;
          break;
        }
        case "ADD": {
          const r = parseReg(tokens[1]);
          const s = this.resolveOperand(tokens[2]);
          this.state.regs[r] = this.state.regs[r] + s;
          this.state.lastOp = `ADD ${r}, ${this.fmtOperand(tokens[2])}`;
          break;
        }
        case "SUB": {
          const r = parseReg(tokens[1]);
          const s = this.resolveOperand(tokens[2]);
          this.state.regs[r] = this.state.regs[r] - s;
          this.state.lastOp = `SUB ${r}, ${this.fmtOperand(tokens[2])}`;
          break;
        }
        case "MUL": {
          const r = parseReg(tokens[1]);
          const s = this.resolveOperand(tokens[2]);
          this.state.regs[r] = this.state.regs[r] * s;
          this.state.lastOp = `MUL ${r}, ${this.fmtOperand(tokens[2])}`;
          break;
        }
        case "MOV": {
          // MOV Rd, Rs → 寄存器拷贝（ISA v1）
          const r = parseReg(tokens[1]);
          const s = parseReg(tokens[2]);
          this.state.regs[r] = this.state.regs[s];
          this.state.lastOp = `MOV ${r}, ${s}`;
          break;
        }
        case "DIV": {
          const r = parseReg(tokens[1]);
          const s = this.resolveOperand(tokens[2]);
          if (s === 0) throw new Error("除数为零");
          this.state.regs[r] = Math.trunc(this.state.regs[r] / s);
          this.state.lastOp = `DIV ${r}, ${this.fmtOperand(tokens[2])}`;
          break;
        }
        case "STORE": {
          // STORE R0, addr → 简单内存映射：地址用 R1 或立即数
          const s = parseReg(tokens[1]);
          const addr = parseImm(tokens.slice(2).join(""));
          this.state.regs[`R${addr % 4}` as RegisterName] = this.state.regs[s];
          this.state.lastOp = `STORE ${s}, ${addr}`;
          break;
        }
        case "CMP": {
          // CMP R0, R1 → 结果存入 R3（1=大于, 0=等于, T=小于）
          const a = parseReg(tokens[1]);
          const b = parseReg(tokens[2]);
          const d = this.state.regs[a] - this.state.regs[b];
          this.state.regs.R3 = d > 0 ? 1 : d < 0 ? -1 : 0;
          this.state.lastOp = `CMP ${a}, ${b}`;
          break;
        }
        case "JMP": {
          const label = tokens[1];
          const target = this.labels.get(label);
          if (target === undefined) throw new Error(`未知标签: ${label}`);
          this.state.pc = target;
          this.state.lastOp = `JMP ${label}`;
          break;
        }
        case "JZ": {
          // JZ R0, label → 若 R0 == 0 跳转
          const reg = parseReg(tokens[1]);
          const label = tokens[2];
          const target = this.labels.get(label);
          if (target === undefined) throw new Error(`未知标签: ${label}`);
          if (this.state.regs[reg] === 0) {
            this.state.pc = target;
            this.state.lastOp = `JZ ${reg}, ${label}`;
            break;
          }
          this.state.lastOp = `JZ ${reg}, ${label}（不跳转）`;
          break;
        }
        case "JN": {
          // JN R0, label → 若 R0 < 0 跳转
          const reg = parseReg(tokens[1]);
          const label = tokens[2];
          const target = this.labels.get(label);
          if (target === undefined) throw new Error(`未知标签: ${label}`);
          if (this.state.regs[reg] < 0) {
            this.state.pc = target;
            this.state.lastOp = `JN ${reg}, ${label}`;
            break;
          }
          this.state.lastOp = `JN ${reg}, ${label}（不跳转）`;
          break;
        }
        case "JP": {
          // JP R0, label → 若 R0 > 0 跳转（三进制三向分支）
          const reg = parseReg(tokens[1]);
          const label = tokens[2];
          const target = this.labels.get(label);
          if (target === undefined) throw new Error(`未知标签: ${label}`);
          if (this.state.regs[reg] > 0) {
            this.state.pc = target;
            this.state.lastOp = `JP ${reg}, ${label}`;
            break;
          }
          this.state.lastOp = `JP ${reg}, ${label}（不跳转）`;
          break;
        }
        case "HALT":
          this.state.running = false;
          this.state.lastOp = "HALT";
          break;
        default:
          throw new Error(`未知指令: ${op}`);
      }

      this.state.trace.push(`[${pc0}] ${raw} → ${this.state.lastOp}`);
      if (this.state.trace.length > this.state.maxTrace) this.state.trace.shift();

      if (op === "JMP" || op === "JZ" || op === "JN" || op === "JP") {
        // 跳转类指令：若未发生跳转（pc 未变）则前进到下一条
        if (this.state.pc === pc0) this.state.pc++;
      } else {
        this.state.pc++;
      }

      return { pc: this.state.pc, line: raw, ok: true };
    } catch (e) {
      this.state.running = false;
      this.state.lastOp = `错误: ${(e as Error).message}`;
      return { pc: this.state.pc, line: raw, ok: false, msg: (e as Error).message };
    }
  }

  /** 运行到停止或到达最大步数 */
  run(maxSteps = 1000): { ok: boolean; msg: string } {
    let steps = 0;
    while (this.state.running && steps < maxSteps) {
      const r = this.step();
      if (!r.ok && r.msg !== "程序结束") return { ok: false, msg: r.msg ?? "出错" };
      steps++;
    }
    return { ok: !this.state.running, msg: this.state.running ? "超过最大步数" : "正常结束" };
  }
}
