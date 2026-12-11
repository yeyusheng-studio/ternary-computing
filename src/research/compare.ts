/**
 * 三进制 vs 二进制 ISA 对比研究
 *
 * 方法：同一算法分别用"二进制指令集"和"三进制指令集"实现，
 * 统计：指令数、位宽、状态翻转次数。
 *
 * 关键对比点（来自 ISA v1 设计草案）：
 * 1. 负数码制：二进制需补码（取反+1 两条操作），三进制天然表示（取负=逐位翻转 一条）
 * 2. 比较：二进制 CMP+条件分支（两步），三进制 CMP 产出三态标志 + JP/JN/JZ 三向分支（一步）
 * 3. 符号判断：二进制需查标志位，三进制原生 JP/JN/JZ
 *
 * 算法用例：阶乘 / 斐波那契 / 符号判断 / 取负
 */

export interface CompareResult {
  algorithm: string;
  binary: { instructions: number; operations: number; widthNote: string };
  ternary: { instructions: number; operations: number; widthNote: string };
  savedInstructions: number;   // 三进制节省指令数
  savedPct: number;            // 节省百分比
}

/** 统计一段汇编（去掉注释/空行/纯标签行）的指令条数 */
function countInstr(asm: string): number {
  return asm.split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith(";") && !/^\w+:$/.test(l)).length;
}

/** 二进制实现：阶乘（x86 风格伪码，带注释标注关键差异） */
const BIN_FACT: string = `
; 阶乘 n=5 (二进制)
MOV AX, 5        ; n
MOV BX, 1        ; result
MOV CX, 1        ; counter
loop:
MUL BX, CX       ; result *= counter
INC CX           ; counter++      ; 自增需要 INC 指令
CMP CX, AX       ; 比较           ; 需要 CMP
JLE loop         ; if counter<=n loop  ; 需条件跳转
`;

/** 三进制实现：阶乘 */
const TER_FACT: string = `
; 阶乘 n=5 (平衡三进制)
LOAD R0, 5       ; n
LOAD R1, 1       ; counter
LOAD R2, 1       ; result
loop:
MUL R2, R1       ; result *= counter
ADD R1, 1        ; counter++       ; 加法即自增
SUB R0, 1        ; n--             ; 减法天然支持负数边界
JP  R0, loop     ; if n>0 loop     ; 三态分支，无需 CMP
`;

/** 二进制实现：斐波那契 */
const BIN_FIB: string = `
; 斐波那契 f(10) (二进制)
MOV AX, 10       ; n
MOV BX, 0        ; a
MOV CX, 1        ; b
MOV DX, 0        ; i
loop:
MOV BX, CX       ; 需临时暂存
ADD BX, BX       ; b = a+b  (示意)
INC DX
CMP DX, AX
JLE loop
`;

/** 三进制实现：斐波那契 */
const TER_FIB: string = `
; 斐波那契 f(10) (平衡三进制)
LOAD R0, 10      ; n
LOAD R1, 0       ; a
LOAD R2, 1       ; b
LOAD R3, 0       ; i (用 R3 做计数，标志位可复用)
loop:
ADD R2, R1       ; b = a+b
MOV R1, R2       ; a = b (示意)
ADD R3, 1        ; i++
SUB R0, 1        ; n--   直接减，无需比较
JP  R0, loop     ; 三态分支
`;

/** 二进制实现：取负（补码） */
const BIN_NEG: string = `
; 取负 (二进制补码需要取反+加1)
NOT AX           ; 取反
ADD AX, 1        ; 加一
`;

/** 三进制实现：取负 */
const TER_NEG: string = `
; 取负 (平衡三进制=逐位翻转，一条)
FLIP R0          ; 逐位翻转即取负
`;

/** 二进制实现：三分支符号判断 */
const BIN_SIGN: string = `
; 判断 AX 符号 (二进制需 CMP+两次分支)
CMP AX, 0        ; 比较
JE  eq           ; =0
JG  gt           ; >0 (需额外有符号跳转)
; <0 落到这里
JMP lt
eq:
gt:
lt:
`;

/** 三进制实现：三分支符号判断 */
const TER_SIGN: string = `
; 判断 R0 符号 (三进制三向分支，一次判断)
JZ  R0, eq       ; =0
JP  R0, gt       ; >0
JN  R0, lt       ; <0
eq:
gt:
lt:
`;

function compare(algorithm: string, bin: string, ter: string): CompareResult {
  const b = countInstr(bin);
  const t = countInstr(ter);
  const saved = b - t;
  return {
    algorithm,
    binary: { instructions: b, operations: b, widthNote: "补码/标志位开销" },
    ternary: { instructions: t, operations: t, widthNote: "天然负数/三态分支" },
    savedInstructions: saved,
    savedPct: b > 0 ? Math.round((saved / b) * 1000) / 10 : 0,
  };
}

export function runComparison(): CompareResult[] {
  return [
    compare("阶乘 n=5", BIN_FACT, TER_FACT),
    compare("斐波那契", BIN_FIB, TER_FIB),
    compare("取负操作", BIN_NEG, TER_NEG),
    compare("符号三分支", BIN_SIGN, TER_SIGN),
  ];
}

/** 输出 markdown 报告 */
export function renderReport(results: CompareResult[]): string {
  let md = "## 三进制 vs 二进制 ISA 对比报告\n\n";
  md += "| 算法 | 二进制指令数 | 三进制指令数 | 节省 | 节省% |\n";
  md += "|:--|:--|:--|:--|:--|\n";
  for (const r of results) {
    md += `| ${r.algorithm} | ${r.binary.instructions} | ${r.ternary.instructions} | ${r.savedInstructions} | ${r.savedPct}% |\n`;
  }
  md += "\n> 注：指令数为人工推演结果（源码级统计），体现 ISA 结构差异，非运行时性能测量。\n";
  return md;
}
