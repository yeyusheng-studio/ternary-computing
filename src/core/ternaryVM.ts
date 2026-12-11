/**
 * 真三进制虚拟机
 *
 * 与旧 VM（TernaryVM）的本质区别：
 * - 旧 VM：寄存器是 JS number，运算用 JS 算术，三进制只是显示格式（伪三进制）
 * - 新 VM：寄存器是平衡三进制字符串，运算用三进制算术引擎（真三进制）
 *
 * 指令集（ISA v1）：LOAD / MOV / ADD / SUB / MUL / DIV / CMP / JMP / JZ / JN / JP / HALT
 * 寄存器：R0~R3（三进制字符串），R3 同时作比较标志（-1/0/1）
 *
 * TC-1 内存扩展（ISA v1.1）：
 * - `LOAD Rd, [addr]`   读内存（addr = 立即平衡地址 如 [1T0]，或寄存器间接 [R1]）
 * - `STORE [addr], Rs`  写内存
 * - 内存用 TernaryMem：初始为「空」EMPTY（不是 0）；读空内存得 0
 *
 * TC-1 栈（ISA v1.2）——三进制自己的栈，不抄二进制的 SP+栈帧：
 * - `PUSH Rs` / `POP Rd`
 * - 栈向负地址生长：正地址 1..40 是数据区，负地址 -1..-40 是栈区，地址 0 是「镜子」
 * - 栈底 = 地址 0 的 0 哨兵（读空内存得 0 = 栈空）
 *
 * TC-1 调用（ISA v1.3）——三进制自己的调用约定：
 * - `CALL label`：返回地址（下一行行号）压栈，跳转
 * - `RET`：弹栈返回
 * - 约定：参数走 R0/R1，返回值走 R0；函数内自行 POP 清栈
 * - 无栈帧基址——扁平栈，靠"调用者压、被调者 RET 前弹干净"的简单约定
 *
 * TC-1 存在性检测（ISA v1.5）——0=空语义的直接读出：
 * - `TESTE Rd, [addr]`：addr 格已写 → Rd ← 1；空（EMPTY）→ Rd ← T
 * - 用处：三进制程序可以用"空"当终止符/哨兵，而 0 仍是合法值
 *   （二进制内存初始全 0，"未初始化"和"值 0"不可区分，做不到这点）
 *
 * TC-1 记忆外设（ISA v1.6）——三态场接 VM（模型层当外设）：
 * - `MLEARN R0`     把 R0 的三进制串学进三态场（记忆-推理一体的记忆端）
 * - `MRECALL R0, R1` 用 R0 联想，结果写回 R1（联想=注意力）
 * - 记忆 = 可选注入的 TernaryLayeredModel；未注入时这两条指令报错
 *   （三态场 = 外设，TC-1 程序能"背单词"：学完再联想）
 */

import {
  add, subtract, multiply, divide, compare, sign, isZero, negate, normalize,
} from "./ternaryArith.js";
import { fromBalancedTernary } from "./ternary.js";
import { TernaryMem } from "./ternaryMem.js";
import { TernaryLayeredModel } from "./ternaryModel.js";

export type RegisterName = "R0" | "R1" | "R2" | "R3";

export interface TernVMState {
  regs: Record<RegisterName, string>;
  pc: number;
  running: boolean;
  lastOp: string;
  trace: string[];
  maxTrace: number;
  /** 栈指针：十进制地址 -40..0。0 = 栈底（0 哨兵），PUSH 后向负方向生长 */
  sp: number;
}

export interface StepResult {
  pc: number;
  line: string;
  ok: boolean;
  msg?: string;
}

const ALL_REGS: RegisterName[] = ["R0", "R1", "R2", "R3"];

function parseReg(s: string): RegisterName {
  const r = s.replace(/,/g, "").trim().toUpperCase();
  if (!ALL_REGS.includes(r as RegisterName)) throw new Error(`未知寄存器: ${s}`);
  return r as RegisterName;
}

/** 操作数解析：寄存器名→寄存器值；否则解析为立即数 */
function resolveOperand(tok: string | undefined, regs: Record<RegisterName, string>): string {
  const s = (tok ?? "").replace(/,/g, "").trim();
  if (!s) throw new Error("缺少操作数");
  const up = s.toUpperCase();
  if (ALL_REGS.includes(up as RegisterName)) return regs[up as RegisterName];
  // 立即数：若为纯十进制数字（含负号）→ 转平衡三进制；否则当三进制串
  if (/^-?\d+$/.test(up)) return toTern(parseInt(up, 10));
  return normalize(s);
}

export class TernaryVM2 {
  private state: TernVMState;
  private labels = new Map<string, number>();
  private lines: string[] = [];
  private mem: TernaryMem | null;
  private model: TernaryLayeredModel | null;

  constructor(
    program: string[],
    initRegs: Partial<Record<RegisterName, number | string>> = {},
    mem: TernaryMem | null = null,
    model: TernaryLayeredModel | null = null,
  ) {
    this.model = model;
    this.mem = mem;
    const regs = {} as Record<RegisterName, string>;
    for (const r of ALL_REGS) regs[r] = "0";
    for (const [k, v] of Object.entries(initRegs)) {
      regs[k as RegisterName] = typeof v === "number" ? toTern(v) : normalize(v as string);
    }
    this.state = {
      regs: regs,
      pc: 0,
      running: true,
      lastOp: "",
      trace: [],
      maxTrace: 500,
      sp: 0, // 栈底 = 地址 0（0 哨兵）
    };
    // 预解析标签
    for (const line of program) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(";")) continue;
      const m = trimmed.match(/^(\w+):\s*(.*)$/);
      if (m) {
        this.labels.set(m[1], this.lines.length);
        const rest = m[2].trim();
        if (rest) this.lines.push(rest);
      } else {
        this.lines.push(trimmed);
      }
    }
  }

  /** 解析内存地址操作数：`[1T0]` 立即平衡地址 / `[R1]` 寄存器间接 → 平衡三进制地址串 */
  private parseMemAddr(tok: string): string {
    const s = tok.replace(/,/g, "").trim().toUpperCase();
    const m = s.match(/^\[(.+)\]$/);
    if (!m) throw new Error(`非法内存地址: ${tok}`);
    const inner = m[1].trim();
    if (/^R[0-3]$/.test(inner)) return this.state.regs[inner as RegisterName];
    return inner;
  }

  get stateSnap(): TernVMState {
    return { ...this.state, regs: { ...this.state.regs }, trace: [...this.state.trace] };
  }

  /** 当前内存引用（无内存时为 null） */
  get memRef(): TernaryMem | null {
    return this.mem;
  }

  /** 当前模型引用（无模型时为 null） */
  get modelRef(): TernaryLayeredModel | null {
    return this.model;
  }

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
    const R = () => this.state.regs;

    try {
      switch (op) {
        case "LOAD": {
          const r = parseReg(tokens[1]);
          const tok2 = tokens[2];
          if (tok2 && tok2.includes("[")) {
            // TC-1 内存寻址：LOAD Rd, [addr]
            const addr = this.parseMemAddr(tok2);
            const val = this.mem ? this.mem.read(addr) : null;
            R()[r] = val ?? "0"; // 读空内存 = 0（三态"未知/空"落到 0）
            this.state.lastOp = `LOAD ${r}, [${addr}] → ${R()[r]}`;
          } else {
            R()[r] = resolveOperand(tok2, R());
            this.state.lastOp = `LOAD ${r}, ${R()[r]}`;
          }
          break;
        }
        case "STORE": {
          // TC-1 内存寻址：STORE [addr], Rs
          if (!this.mem) throw new Error("STORE 需要内存：构造 VM 时传入 TernaryMem");
          const addr = this.parseMemAddr(tokens[1]);
          const val = resolveOperand(tokens[2], R());
          this.mem.write(addr, val);
          this.state.lastOp = `STORE [${addr}] ← ${val}`;
          break;
        }
        case "MOV": {
          const r = parseReg(tokens[1]);
          R()[r] = resolveOperand(tokens[2], R());
          this.state.lastOp = `MOV ${r}, ${R()[r]}`;
          break;
        }
        case "ADD": {
          const r = parseReg(tokens[1]);
          R()[r] = add(R()[r], resolveOperand(tokens[2], R()));
          this.state.lastOp = `ADD ${r} = ${R()[r]}`;
          break;
        }
        case "SUB": {
          const r = parseReg(tokens[1]);
          R()[r] = subtract(R()[r], resolveOperand(tokens[2], R()));
          this.state.lastOp = `SUB ${r} = ${R()[r]}`;
          break;
        }
        case "MUL": {
          const r = parseReg(tokens[1]);
          R()[r] = multiply(R()[r], resolveOperand(tokens[2], R()));
          this.state.lastOp = `MUL ${r} = ${R()[r]}`;
          break;
        }
        case "DIV": {
          const r = parseReg(tokens[1]);
          const d = resolveOperand(tokens[2], R());
          if (isZero(d)) throw new Error("除数为零");
          R()[r] = divide(R()[r], d);
          this.state.lastOp = `DIV ${r} = ${R()[r]}`;
          break;
        }
        case "CMP": {
          const a = parseReg(tokens[1]);
          const b = resolveOperand(tokens[2], R());
          const c = compare(R()[a], b);
          R().R3 = c === 1 ? "1" : c === -1 ? "T" : "0";
          this.state.lastOp = `CMP ${a} vs ${b} → ${R().R3}`;
          break;
        }
        case "MLEARN": {
          // 把 R0 的三进制串学进三态场（记忆外设）
          if (!this.model) throw new Error("MLEARN 需要三态场模型：构造 VM 时注入");
          const r = parseReg(tokens[1]);
          this.model.learnTrits(R()[r]);
          this.state.lastOp = `MLEARN ${r}「${R()[r]}」→ 记忆 ${this.model.memorySize} 条`;
          break;
        }
        case "MRECALL": {
          // 用 R0 联想，结果写回 R1（联想=注意力）
          if (!this.model) throw new Error("MRECALL 需要三态场模型：构造 VM 时注入");
          const rIn = parseReg(tokens[1]);
          const rOut = parseReg(tokens[2]);
          const res = this.model.recallTrits(R()[rIn], { protectZero: true });
          R()[rOut] = res.associated;
          this.state.lastOp = `MRECALL ${rIn}「${R()[rIn]}」→ 「${R()[rOut]}」（${res.verdict}）`;
          break;
        }
        case "JMP": {
          const target = this.labels.get(tokens[1]);
          if (target === undefined) throw new Error(`未知标签: ${tokens[1]}`);
          this.state.pc = target;
          this.state.lastOp = `JMP ${tokens[1]}`;
          break;
        }
        case "JZ": {
          const r = parseReg(tokens[1]);
          const label = tokens[2];
          const target = this.labels.get(label);
          if (target === undefined) throw new Error(`未知标签: ${label}`);
          if (isZero(R()[r])) {
            this.state.pc = target;
            this.state.lastOp = `JZ ${r}, ${label}（跳转）`;
          } else {
            this.state.lastOp = `JZ ${r}, ${label}（不跳转）`;
          }
          break;
        }
        case "JN": {
          const r = parseReg(tokens[1]);
          const label = tokens[2];
          const target = this.labels.get(label);
          if (target === undefined) throw new Error(`未知标签: ${label}`);
          if (sign(R()[r]) < 0) {
            this.state.pc = target;
            this.state.lastOp = `JN ${r}, ${label}（跳转）`;
          } else {
            this.state.lastOp = `JN ${r}, ${label}（不跳转）`;
          }
          break;
        }
        case "JP": {
          const r = parseReg(tokens[1]);
          const label = tokens[2];
          const target = this.labels.get(label);
          if (target === undefined) throw new Error(`未知标签: ${label}`);
          if (sign(R()[r]) > 0) {
            this.state.pc = target;
            this.state.lastOp = `JP ${r}, ${label}（跳转）`;
          } else {
            this.state.lastOp = `JP ${r}, ${label}（不跳转）`;
          }
          break;
        }
        case "NEG": {
          const r = parseReg(tokens[1]);
          R()[r] = negate(R()[r]);
          this.state.lastOp = `NEG ${r} = ${R()[r]}`;
          break;
        }
        case "PUSH": {
          // 三进制栈：向负地址生长，栈底=地址0的0哨兵
          if (!this.mem) throw new Error("PUSH 需要内存：构造 VM 时传入 TernaryMem");
          const r = parseReg(tokens[1]);
          const sp = this.state.sp - 1;
          if (sp < -40) throw new Error("栈溢出：栈区最大 -1..-40（40 层）");
          this.state.sp = sp;
          this.mem.write(toTern(sp), R()[r]);
          this.state.lastOp = `PUSH ${r} → [${toTern(sp)}] = ${R()[r]}`;
          break;
        }
        case "POP": {
          if (!this.mem) throw new Error("POP 需要内存：构造 VM 时传入 TernaryMem");
          const r = parseReg(tokens[1]);
          const val = this.mem.read(toTern(this.state.sp)) ?? "0"; // 栈底哨兵读空得 0
          R()[r] = val;
          if (this.state.sp < 0) this.state.sp += 1; // 到栈底（地址0）不再上升
          this.state.lastOp = `POP ${r} ← ${val}`;
          break;
        }
        case "TESTE": {
          // 存在性检测：addr 格已写 → Rd=1；空 → Rd=T（0=空语义直接读出）
          if (!this.mem) throw new Error("TESTE 需要内存：构造 VM 时传入 TernaryMem");
          const r = parseReg(tokens[1]);
          const addr = this.parseMemAddr(tokens[2]);
          R()[r] = this.mem.isWritten(addr) ? "1" : "T";
          this.state.lastOp = `TESTE ${r}, [${addr}] → ${R()[r]}`;
          break;
        }
        case "JMPR": {
          // 寄存器间接跳转：查表跳转的落地指令（表驱动）
          const r = parseReg(tokens[1]);
          const target = fromBalancedTernary(R()[r]);
          if (!Number.isInteger(target) || target < 0 || target >= this.lines.length) {
            throw new Error(`非法跳转地址: ${R()[r]}（行号 ${target}）`);
          }
          this.state.pc = target;
          this.state.lastOp = `JMPR ${r} → 行 ${target}`;
          break;
        }
        case "CALL": {
          // 三进制调用：返回地址（下一行行号）压栈，跳转
          if (!this.mem) throw new Error("CALL 需要内存：构造 VM 时传入 TernaryMem");
          const target = this.labels.get(tokens[1]);
          if (target === undefined) throw new Error(`未知标签: ${tokens[1]}`);
          const retAddr = this.state.pc + 1;
          const sp = this.state.sp - 1;
          if (sp < -40) throw new Error("栈溢出：栈区最大 -1..-40（40 层）");
          this.state.sp = sp;
          this.mem.write(toTern(sp), toTern(retAddr));
          this.state.pc = target;
          this.state.lastOp = `CALL ${tokens[1]}（返回地址 ${retAddr} 入栈）`;
          break;
        }
        case "RET": {
          // 三进制返回：弹出返回地址跳回；栈空（0哨兵）= 无处可返，报错
          if (!this.mem) throw new Error("RET 需要内存：构造 VM 时传入 TernaryMem");
          if (this.state.sp === 0) throw new Error("RET 无返回地址（栈空，调用约定被破坏）");
          const retAddr = fromBalancedTernary(this.mem.read(toTern(this.state.sp)) ?? "0");
          if (!Number.isInteger(retAddr) || retAddr < 0 || retAddr >= this.lines.length) {
            throw new Error(`非法返回地址: ${this.mem.read(toTern(this.state.sp))}`);
          }
          this.state.sp += 1;
          this.state.pc = retAddr;
          this.state.lastOp = `RET → ${retAddr}`;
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

      if (op === "JMP" || op === "JZ" || op === "JN" || op === "JP" || op === "JMPR" || op === "CALL" || op === "RET") {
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

/** 十进制 → 平衡三进制字符串（仅初始化/展示用） */
export function toTern(n: number): string {
  if (n === 0) return "0";
  let x = Math.trunc(n);
  let digits = "";
  while (x !== 0) {
    let rem = x % 3;
    let q = Math.trunc(x / 3);
    if (rem === 2) { rem = -1; q += 1; }
    else if (rem === -2) { rem = 1; q -= 1; }
    digits = (rem === -1 ? "T" : rem === 1 ? "1" : "0") + digits;
    x = q;
  }
  return digits;
}
