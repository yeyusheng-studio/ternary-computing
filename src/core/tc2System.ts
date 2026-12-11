/**
 * Tc2System —— TC-2 统一池计算机整机（verify147 的系统集成，模块化封装）
 *
 * 一次 buildTc2() = 一台冷态 TC-2：
 *   统一池 729 字 = BIOS + TC-FS 五文件（BOOT2/KERNEL/CHARGEN/CALC/README）
 *   + 字形 ROM（烧录 tc2GlyphRom）+ 显存 FB + 执行区 + 系统格。
 *   runAll() = 加电：BIOS 按 inode 找 BOOT2.TBC → 装配 KERNEL → 内核写开机文本
 *   → CHARGEN.TBC 渲染"三进制/计算机"上显存 → CALC.TBC 算出 5+3=8 → HALT。
 *
 * 布局（729 字统筹）：
 *   BIOS@0(24) TCB@25(9) 文件块 34..291 | 字形ROM@294(63) | 显存FB@360(162)
 *   执行区EXEC@524(100：内核码 524..585 + 数据段 586..603 + 系统格 614..621)
 *   超级块@625(3) 目录@629(30) TEXT@661(20) SCR@683 PARAMS@685 RESULTS@700
 */

import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { TernaryScheduler } from "./ternaryScheduler.js";
import { TernaryMachineVM } from "./ternaryMachineVM.js";
import { TcFs } from "./tcfs.js";
import { programToWords } from "./tritMachineCode.js";
import { assemble, M } from "./tc2asm.js";
import { toBalancedTernary, fromBalancedTernary } from "./ternary.js";
import { TC2_ROM_WORDS, TC2_CHARS } from "./tc2GlyphRom.js";

export const TC2_LAYOUT = {
  dirAt: 629, bootvec: 614, cursor: 615, scratch: 620,
  exec: 524, kernelData: 586,
  text: 661, scr: 683, params: 685, results: 700,
  glyph: 294, fb: 360, fb2: 441,
} as const;

function asm(lines: string[]) {
  const insts: string[] = [], labels: Record<string, number> = {};
  for (const raw of lines) {
    const l = raw.trim();
    if (!l) continue;
    const m = l.match(/^([A-Z][A-Z0-9]*):(.*)$/);
    if (m) { labels[m[1]] = insts.length; if (!m[2].trim()) continue; }
    insts.push((m ? m[2] : l).trim());
  }
  const resolved = insts.map((l, i) =>
    l.split(/[\s,]+/).filter(Boolean).map((t) => (t in labels ? String(labels[t] - i) : t)).join(" "));
  return { insts: resolved, labels, words: programToWords(resolved) };
}

const L = TC2_LAYOUT;

const BIOS = asm([
  `MOV R1, ${L.dirAt}`, "S1:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F1",
  "CMP R0, 1", "JZ R3, G1", "ADD R1, 5", "JMP S1",
  "G1:", "ADD R1, 3", "LOAD R0, [R1]", "JMPR R0", "F1:", "HALT",
]);
const BOOT2 = asm([
  `MOV R1, ${L.dirAt}`, "S2:", "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, F2",
  "CMP R0, 2", "JZ R3, G2", "ADD R1, 5", "JMP S2",
  "G2:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 1", "LOAD R0, [R1]", `STORE [${L.scratch + 1}], R0`,
  "MOV R0, 0", "CP:", "LOAD R1, [R2]", `STORE [${L.scratch}], R1`, `MOV R1, ${L.exec}`,
  "ADD R1, R0", `LOAD R3, [${L.scratch}]`, "STORE [R1], R3", "ADD R2, 1", "ADD R0, 1",
  `LOAD R3, [${L.scratch + 1}]`, "CMP R0, R3", "JN R3, CP", `MOV R0, ${L.exec}`, "JMPR R0", "F2:", "HALT",
]);
const K_TPL = (kl: number) => ([
  `MOV R0, ${kl}`, `STORE [${L.bootvec}], R0`,
  `MOV R0, ${L.dirAt}`, `STORE [${L.cursor}], R0`,
  `MOV R1, ${L.kernelData}`, `MOV R2, ${L.text}`,
  "WT:", "LOAD R0, [R1]", "STORE [R2], R0", "ADD R1, 1", "ADD R2, 1", `CMP R2, ${L.text + 18}`, "JN R3, WT",
  "KLOOP:", `LOAD R1, [${L.cursor}]`, "LOAD R0, [R1]", "CMP R0, 0", "JZ R3, KDONE",
  "CMP R0, 3", "JZ R3, RUNP", "CMP R0, 4", "JZ R3, RUNP", "JMP KSKIP",
  "RUNP:", "ADD R1, 3", "LOAD R2, [R1]", "ADD R1, 2", `STORE [${L.cursor}], R1`, "JMPR R2",
  "KSKIP:", `LOAD R1, [${L.cursor}]`, "ADD R1, 5", `STORE [${L.cursor}], R1`, "JMP KLOOP",
  "KDONE:", "HALT",
]);
const K1 = asm(K_TPL(0));
const KLADDR = L.exec + K1.labels.KLOOP * 2;
const KERNEL = asm(K_TPL(KLADDR));
const SPLASH = [1, 2, 3, 0, 0, 0, 0, 0, 0, 4, 5, 6, 0, 0, 0, 0, 0, 0];
const SPLASH_WORDS = SPLASH.map((n) => toBalancedTernary(n).padStart(9, "0"));
const CHARGEN = asm([
  "MOV R0, 0", "AK:", "MOV R1, 0", "AR:",
  `MOV R2, ${L.text}`, "ADD R2, R0", "LOAD R2, [R2]", "MUL R2, 9", `ADD R2, ${L.glyph}`, "ADD R2, R1",
  "LOAD R2, [R2]", `STORE [${L.scr}], R2`, "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", `ADD R2, ${L.fb}`,
  `LOAD R3, [${L.scr}]`, "STORE [R2], R3", "ADD R1, 1", "CMP R1, 9", "JN R3, AR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, AK",
  "MOV R0, 0", "BK:", "MOV R1, 0", "BR:",
  `MOV R2, ${L.text + 9}`, "ADD R2, R0", "LOAD R2, [R2]", "MUL R2, 9", `ADD R2, ${L.glyph}`, "ADD R2, R1",
  "LOAD R2, [R2]", `STORE [${L.scr}], R2`, "MOV R2, 9", "MUL R2, R1", "ADD R2, R0", `ADD R2, ${L.fb2}`,
  `LOAD R3, [${L.scr}]`, "STORE [R2], R3", "ADD R1, 1", "CMP R1, 9", "JN R3, BR",
  "ADD R0, 1", "CMP R0, 9", "JN R3, BK",
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
]);
const CALC = asm([
  `LOAD R0, [${L.params}]`, `LOAD R1, [${L.params + 1}]`, "ADD R0, R1", `STORE [${L.results}], R0`,
  `LOAD R0, [${L.bootvec}]`, "JMPR R0",
]);

export interface Tc2System {
  pool: TernaryFlatStore;
  sched: TernaryScheduler;
  cold: TcFs;
  chars: string[];
  /** 加电：时间片轮转跑到 HALT */
  runAll(slice?: number): { rounds: number };
  readNum(index: number): number;
  taskState(name: string): string;
  taskSlices(name: string): number;
  tcbRead(name: string, slot: number): string;
}

/** 建一台冷态 TC-2（每次调用都是全新池） */
export function buildTc2(): Tc2System {
  const pool = new TernaryFlatStore(6);
  const sched = new TernaryScheduler(pool);
  const boot = sched.spawn("BOOT", BIOS.words);
  if (boot.progStart !== 0) throw new Error("BIOS 未落在地址 0（布局漂移）");
  const tcfs = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
  tcfs.format();
  const files: Array<[string, string, number]> = [
    ["BOOT2.TBC", BOOT2.words.join(""), 1],
    ["KERNEL.TBC", [...KERNEL.words, ...SPLASH_WORDS].join(""), 2],
    ["CHARGEN.TBC", CHARGEN.words.join(""), 3],
    ["CALC.TBC", CALC.words.join(""), 4],
    ["README", toBalancedTernary(42), 5],
  ];
  for (const [n, c, i] of files) tcfs.write(n, c, { inode: i });
  pool.allocRaw("GLYPH", TC2_ROM_WORDS, 1, L.glyph);
  pool.createContainer("FB", 162, 1, L.fb);
  pool.createContainer("EXEC", 100, 0, L.exec);
  pool.createContainer("TEXT", 20, 1, L.text);
  pool.createContainer("SCR", 1, 1, L.scr);
  pool.createContainer("PARAMS", 4, 1, L.params);
  pool.createContainer("RESULTS", 2, 1, L.results);
  pool.writeSlot("PARAMS", 0, toBalancedTernary(5));
  pool.writeSlot("PARAMS", 1, toBalancedTernary(3));
  const cold = new TcFs(pool, { superAt: 625, dirAt: L.dirAt, maxFiles: 6 });
  cold.attach();
  return {
    pool, sched, cold, chars: TC2_CHARS,
    runAll(slice = 400) { return sched.runUntilDone(slice); },
    readNum(i: number) {
      const v = pool.raw.read(pool.raw.indexToAddr(i));
      return v ? fromBalancedTernary(v) : 0;
    },
    taskState: (n) => sched.taskState(n),
    taskSlices: (n) => sched.taskSlices(n),
    tcbRead: (n, s) => sched.tcbRead(n, s),
  };
}

// ============================================================================
// 打字机整机（verify158/159 模块化封装）：PIO 注入 → READER op2 落盘 IN-LOG.DAT
// → CHARGEN 零拷贝直读文件块渲染 FB。一次 buildTypewriter() = 一台冷态打字机。
// ============================================================================

export const TW_LAYOUT = {
  op: 1000, inodeA: 1001, buf: 1002, count: 1003, offset: 1004, status: 1005,
  stashV: 1006, stashS: 1007, stashL: 1008, busy: 1009,
  fsvec: 1010, retcell: 1011, fsinit: 1012, curprog: 1013, kc: 1014, kres: 1015,
  rcb: 1017, ccb: 1026,               // READER / CHARGEN TCB（内核自建）
  vcell: 1035, dflag: 1036, dlog: 1037, inport: 1038, instat: 1039, scr: 1040,
  superAt: 2000, dirAt: 2004,
  glyph: 500, fb: 600,                // 字形 ROM 63 字 @500；显存 3 行 × 9 列 × 9 字 = 243 字 @600
} as const;
/** 多行字符屏：3 行 × 9 列 = 27 字格（池 3⁸=6561 字，显存占 243 字） */
export const TW_LINES = 3, TW_COLS = 9;
const TW_INODE_LOG = 6;
const TW_TOTAL = TW_LINES * TW_COLS;          // 27
const TW_LOG_LEN = TW_TOTAL + 1;              // 27 字形 + 终止符槽

const TWSVC_TPL = (entryOff: number) => ([
  `LOAD R0, [${TW_LAYOUT.fsinit}]`, "CMP R0, 1", "JZ R3, SVC",
  `LOAD R0, [${TW_LAYOUT.curprog}]`, `ADD R0, ${entryOff}`, `STORE [${TW_LAYOUT.fsvec}], R0`,
  "MOV R0, 1", `STORE [${TW_LAYOUT.fsinit}], R0`,
  `LOAD R1, [${TW_LAYOUT.kres}]`, "JMPR R1",
  "SVC:",
  // 先扫描后写：stashS 必须经 FOUND 装载——先分派 WRITEOP 会把数据写进内核代码区
  `LOAD R1, [${TW_LAYOUT.inodeA}]`, `MOV R2, ${TW_LAYOUT.dirAt}`,
  "SSCAN:", "LOAD R0, [R2]", "CMP R0, 0", "JZ R3, NOTF", "CMP R0, R1", "JZ R3, FOUND",
  "ADD R2, 5", "JMP SSCAN",
  "FOUND:", "ADD R2, 3", `LOAD R3, [R2]`, `STORE [${TW_LAYOUT.stashS}], R3`,
  "ADD R2, 1", `LOAD R3, [R2]`, `STORE [${TW_LAYOUT.stashL}], R3`,
  "WRITEOP:", "MOV R0, 0",
  "WLOOP:", `LOAD R1, [${TW_LAYOUT.count}]`, "CMP R0, R1", "JN R3, WBODY", "JMP DONE",
  "WBODY:", `LOAD R2, [${TW_LAYOUT.buf}]`, "ADD R2, R0", `LOAD R2, [R2]`, `STORE [${TW_LAYOUT.stashV}], R2`,
  `LOAD R2, [${TW_LAYOUT.stashS}]`, `LOAD R3, [${TW_LAYOUT.offset}]`, "ADD R2, R3", "ADD R2, R0",
  `LOAD R3, [${TW_LAYOUT.stashV}]`, "STORE [R2], R3",
  "ADD R0, 1", "JMP WLOOP",
  "DONE:", "MOV R0, 1", `STORE [${TW_LAYOUT.status}], R0`,
  "MOV R0, 0", `STORE [${TW_LAYOUT.busy}], R0`, `LOAD R0, [${TW_LAYOUT.retcell}]`, "JMPR R0",
  "NOTF:", "MOV R0, 0", `STORE [${TW_LAYOUT.status}], R0`,
  "MOV R0, 0", `STORE [${TW_LAYOUT.busy}], R0`, `LOAD R0, [${TW_LAYOUT.retcell}]`, "JMPR R0",
]);
const TWSVC_CELLS = {
  op: TW_LAYOUT.op, inodeA: TW_LAYOUT.inodeA, buf: TW_LAYOUT.buf, count: TW_LAYOUT.count, offset: TW_LAYOUT.offset,
  status: TW_LAYOUT.status, stashV: TW_LAYOUT.stashV, stashS: TW_LAYOUT.stashS, stashL: TW_LAYOUT.stashL, busy: TW_LAYOUT.busy,
  fsvec: TW_LAYOUT.fsvec, retcell: TW_LAYOUT.retcell, fsinit: TW_LAYOUT.fsinit, curprog: TW_LAYOUT.curprog, kres: TW_LAYOUT.kres,
};

const TWRD_TPL = (contOff: number, loopOff: number) => ([
  "RLOOP:",
  `LOAD R1, [${TW_LAYOUT.instat}]`, "CMP R1, 1", "JZ R3, HAVE",
  ...M.yieldBack(TW_LAYOUT.curprog, TW_LAYOUT.kres, TW_LAYOUT.rcb, loopOff),
  "HAVE:",
  "MOV R1, 0", `STORE [${TW_LAYOUT.instat}], R1`,
  `LOAD R0, [${TW_LAYOUT.inport}]`, `STORE [${TW_LAYOUT.vcell}], R0`,
  ...M.acquire(TW_LAYOUT.busy),
  `LOAD R1, [${TW_LAYOUT.rcb + 7}]`, `STORE [${TW_LAYOUT.offset}], R1`,
  ...M.fsCall(TWSVC_CELLS, { op: 2, inode: TW_INODE_LOG, buf: TW_LAYOUT.vcell, count: 1, contOff }),
  "CONT:",
  ...M.release(TW_LAYOUT.busy),
  `LOAD R1, [${TW_LAYOUT.rcb + 7}]`, "ADD R1, 1", `STORE [${TW_LAYOUT.rcb + 7}], R1`,
  `LOAD R1, [${TW_LAYOUT.vcell}]`, "CMP R1, T", "JZ R3, FIN",
  ...M.yieldBack(TW_LAYOUT.curprog, TW_LAYOUT.kres, TW_LAYOUT.rcb, loopOff),
  "FIN:", ...M.workerExit(TW_LAYOUT.rcb, TW_LAYOUT.kres),
]);

// CHARGEN：三重循环渲染 3 行 × 9 列 = 27 字格。
// 寄存器纪律：R0=L(行) R1=k(列) 贯穿全程不碰；R2=值载、R3=地址；
// 行计数器 r 放 SCR 格（R2 若兼作计数与值载，ADD/CMP 会加到字形字上——v2 死循环教训）。
const TWCG_TPL = () => {
  const S0 = TW_LAYOUT.scr, S1 = TW_LAYOUT.scr + 1, S2 = TW_LAYOUT.scr + 2, S3 = TW_LAYOUT.scr + 3;
  return ([
    "CHLOOP:",
    "MOV R0, 0",                                   // L（行 0..2）
    "AL:", "MOV R1, 0",                            // k（列 0..8）
    "AC:",
    // S0=字形索引（dlog 格先取文件块起始值——直接 ADD 格地址会读到系统格！verify157 同款值/址教训）
    `MOV R3, 9`, "MUL R3, R0", "ADD R3, R1",
    `LOAD R2, [${TW_LAYOUT.dlog}]`, "ADD R3, R2",
    "LOAD R3, [R3]", `STORE [${S0}], R3`,
    `MOV R3, 81`, "MUL R3, R0", `ADD R3, ${TW_LAYOUT.fb}`, "ADD R3, R1",
    `STORE [${S1}], R3`,
    "MOV R3, 0", `STORE [${S2}], R3`,              // r = 0（行内行）
    "AR:",
    // 字形行字 → S3：GLYPH + idx*9 + r
    `LOAD R2, [${S2}]`,                            // R2 = r（值载，不毁计数器）
    `LOAD R3, [${S0}]`, "MUL R3, 9", `ADD R3, ${TW_LAYOUT.glyph}`, "ADD R3, R2",
    "LOAD R3, [R3]", `STORE [${S3}], R3`,
    // FB 地址 = fbBase + r*9 → R3；STORE [R3], R2（R2 载行字）
    "MOV R3, 9", "MUL R3, R2", `LOAD R2, [${S1}]`, "ADD R3, R2",
    `LOAD R2, [${S3}]`,
    "STORE [R3], R2",                              // FB[L*81 + r*9 + k] ← 行字
    // r++（SCR 计数器）
    `LOAD R3, [${S2}]`, "ADD R3, 1", `STORE [${S2}], R3`,
    "CMP R3, 9", "JN R3, AR",
    // k++
    "ADD R1, 1", "CMP R1, 9", "JN R3, AC",
    // L++
    "ADD R0, 1", `CMP R0, ${TW_LINES}`, "JN R3, AL",
    `LOAD R1, [${TW_LAYOUT.ccb + 7}]`, "ADD R1, 1", `STORE [${TW_LAYOUT.ccb + 7}], R1`,   // pass++
    `LOAD R1, [${TW_LAYOUT.dflag}]`, "CMP R1, 0", "JP R3, EXIT",
    ...M.yieldBack(TW_LAYOUT.curprog, TW_LAYOUT.kres, TW_LAYOUT.ccb, 0),
    "EXIT:", ...M.workerExit(TW_LAYOUT.ccb, TW_LAYOUT.kres),
  ]);
};

const TWK_TPL = () => ([
  "MOV R0, 1", `STORE [${TW_LAYOUT.kc}], R0`,
  "MOV R0, KRESOFF", `STORE [${TW_LAYOUT.kres}], R0`,
  "MOV R0, FSSVC", `STORE [${TW_LAYOUT.curprog}], R0`,
  "MOV R3, FSSVC", "JMPR R3",                    // FSSVC init（发布 FSVEC 后经 [KRES] 回）
  "KRES:",
  `LOAD R0, [${TW_LAYOUT.kc}]`, "CMP R0, 1", "JZ R3, K1", "JMP K2",
  "K1:", `LOAD R0, [${TW_LAYOUT.rcb}]`, "CMP R0, T", "JZ R3, RKILL", "JMP SWR",
  "RKILL:", "MOV R1, 1", `STORE [${TW_LAYOUT.dflag}], R1`,
  "K2:", `LOAD R0, [${TW_LAYOUT.ccb}]`, "CMP R0, T", "JZ R3, ALLDONE", "JMP SWC",
  "SWR:", "MOV R0, 2", `STORE [${TW_LAYOUT.kc}], R0`,
  "MOV R0, RSTART", `STORE [${TW_LAYOUT.curprog}], R0`,
  `LOAD R0, [${TW_LAYOUT.rcb + 1}]`, `LOAD R1, [${TW_LAYOUT.rcb + 2}]`, `LOAD R2, [${TW_LAYOUT.rcb + 3}]`,
  `LOAD R3, [${TW_LAYOUT.rcb + 5}]`, "JMPR R3",
  "SWC:", "MOV R0, 1", `STORE [${TW_LAYOUT.kc}], R0`,
  "MOV R0, CSTART", `STORE [${TW_LAYOUT.curprog}], R0`,
  `LOAD R0, [${TW_LAYOUT.ccb + 1}]`, `LOAD R1, [${TW_LAYOUT.ccb + 2}]`, `LOAD R2, [${TW_LAYOUT.ccb + 3}]`,
  `LOAD R3, [${TW_LAYOUT.ccb + 5}]`, "JMPR R3",
  "ALLDONE:", "HALT",
]);

export interface Tc2Typewriter {
  pool: TernaryFlatStore;
  sched: TernaryScheduler;
  cold: TcFs;
  chars: string[];
  /** 注入一个字形索引（0=空白，1..6=三进制计算机）；端口忙或满屏返回 false */
  send(idx: number): boolean;
  /** 发送终止符 T（要求已满 9 格——终止符落在第 10 槽，不进渲染） */
  end(): boolean;
  /** 已消费字形数（READER TCB 槽 7） */
  j(): number;
  /** 屏幕是否已满（j>=9） */
  isFull(): boolean;
  /** IN-LOG 文件内容（按值，0..8 格） */
  inlog(): number[];
  /** INSTAT 握手现值 */
  portStat(): string;
  readNum(index: number): number;
  taskState(name: string): string;
  isAllDone(): boolean;
}

/** 建一台冷态打字机（verify158 整机；纯端口层，无 BIOS 自举链） */
export function buildTypewriter(): Tc2Typewriter {
  const K1 = assemble(TWK_TPL(), { RSTART: 0, KRESOFF: 0, FSSVC: 0, CSTART: 0 });
  const kernelLen = K1.words.length;
  const fssvcStart = kernelLen + 1 + 8 + 1;
  const S1 = assemble(TWSVC_TPL(0));
  const FSSVC = assemble(TWSVC_TPL(S1.labels.SVC * 2));
  const RD1 = assemble(TWRD_TPL(0, 0));
  const CG1 = assemble(TWCG_TPL());
  const readerStart = fssvcStart + S1.words.length + 1;
  const chargenStart = readerStart + RD1.words.length + 1;
  const KERNEL = assemble(TWK_TPL(), { RSTART: readerStart, KRESOFF: K1.labels.KRES * 2, FSSVC: fssvcStart, CSTART: chargenStart });
  const READER = assemble(TWRD_TPL(RD1.labels.CONT * 2, RD1.labels.RLOOP * 2));
  const CHARGEN = assemble(TWCG_TPL());

  const pool = new TernaryFlatStore(8);          // 3⁸ = 6561 字——扩池：多行显存装得下
  const sched = new TernaryScheduler(pool);
  const boot = sched.spawn("BOOT", KERNEL.words);
  if (boot.progStart !== 0) throw new Error("打字机内核未落在地址 0（布局漂移）");
  pool.createContainer("GLYPH", 63, 0, TW_LAYOUT.glyph);
  pool.createContainer("FB", TW_TOTAL * 9, 0, TW_LAYOUT.fb);      // 3 行 × 9 列 × 9 字 = 243 字
  pool.createContainer("SYS", 17, 0, 1000);
  pool.createContainer("TCB_RDR", 8, 0, TW_LAYOUT.rcb);
  pool.createContainer("TCB_CHG", 8, 0, TW_LAYOUT.ccb);
  pool.createContainer("PIO", 5, 0, TW_LAYOUT.vcell);        // vcell/dflag/dlog/inport/instat 1035..1039
  pool.createContainer("SCRATCH", 4, 0, TW_LAYOUT.scr);      // CHARGEN 暂存 1040..1043
  for (let i = 0; i < TC2_ROM_WORDS.length; i++) {
    pool.raw.writeRaw(pool.raw.indexToAddr(TW_LAYOUT.glyph + i), TC2_ROM_WORDS[i]);
  }
  const tcfs = new TcFs(pool, { superAt: TW_LAYOUT.superAt, dirAt: TW_LAYOUT.dirAt, maxFiles: 7 });
  tcfs.format();
  tcfs.write("FSSVC.TBC", FSSVC.words.join(""), { inode: 3 });
  tcfs.write("READER.TBC", READER.words.join(""), { inode: 4 });
  tcfs.write("CHARGEN.TBC", CHARGEN.words.join(""), { inode: 5 });
  tcfs.write("IN-LOG.DAT", Array.from({ length: TW_LOG_LEN }, () => "000000000").join(""), { inode: TW_INODE_LOG });
  const dlogStart = pool.raw.addrToIndex(pool.describe("FILE_IN-LOG.DAT").start);
  for (const [name, start] of [["TCB_RDR", readerStart], ["TCB_CHG", chargenStart]] as Array<[string, number]>) {
    pool.writeSlot(name, 0, "1");
    for (let s = 1; s <= 4; s++) pool.writeSlot(name, s, "0");
    pool.writeSlot(name, 5, toBalancedTernary(start));
    pool.writeSlot(name, 6, toBalancedTernary(pool.raw.memWords - 1));
    pool.writeSlot(name, 7, "0");
  }
  pool.raw.writeRaw(pool.raw.indexToAddr(TW_LAYOUT.dlog), toBalancedTernary(dlogStart));
  for (const c of [TW_LAYOUT.dflag, TW_LAYOUT.inport, TW_LAYOUT.instat]) {
    pool.raw.writeRaw(pool.raw.indexToAddr(c), "0");
  }
  const cold = new TcFs(pool, { superAt: TW_LAYOUT.superAt, dirAt: TW_LAYOUT.dirAt, maxFiles: 7 });
  cold.attach();

  const j = () => fromBalancedTernary(pool.readSlot("TCB_RDR", 7) ?? "0");
  const readNum = (i: number) => {
    const v = pool.raw.read(pool.raw.indexToAddr(i));
    return v ? fromBalancedTernary(v) : 0;
  };
  return {
    pool, sched, cold, chars: TC2_CHARS,
    send(idx: number): boolean {
      const stat = pool.raw.read(pool.raw.indexToAddr(TW_LAYOUT.instat));
      if (stat !== "0" && stat !== null) return false;      // 一级寄存器：未消费拒绝（不覆盖）
      if (j() >= TW_TOTAL) return false;                    // 满屏 27 格
      pool.raw.writeRaw(pool.raw.indexToAddr(TW_LAYOUT.inport), toBalancedTernary(idx));
      pool.raw.writeRaw(pool.raw.indexToAddr(TW_LAYOUT.instat), "1");
      return true;
    },
    end(): boolean {
      if (j() !== TW_TOTAL) return false;                   // 终止符须落第 28 槽
      pool.raw.writeRaw(pool.raw.indexToAddr(TW_LAYOUT.inport), "T");
      pool.raw.writeRaw(pool.raw.indexToAddr(TW_LAYOUT.instat), "1");
      return true;
    },
    j, isFull: () => j() >= TW_TOTAL,
    inlog(): number[] {
      const dlogStart = readNum(TW_LAYOUT.dlog);
      return Array.from({ length: TW_TOTAL }, (_, k) => readNum(dlogStart + k));
    },
    portStat: () => pool.raw.read(pool.raw.indexToAddr(TW_LAYOUT.instat)) ?? "0",
    readNum,
    taskState: (n) => sched.taskState(n),
    isAllDone: () => sched.isAllDone(),
  };
}

// ============================================================================
// 真栅格显示整机（ISA FAR 加宽寻址演示）：机器码把三态测试卡写进远栅格显存
// ============================================================================

export const RASTER_LAYOUT = {
  code: 1024,            // 测试卡 blit 程序区
  fb: 265000,            // 栅格显存基址（远：265000..279579，远超 9-trit 直接寻址）
} as const;
export const RASTER_W = 486, RASTER_H = 270;      // trit-像素；×4 上采样 ≈ 1920×1080
const RASTER_COLS = RASTER_W / 9;                 // 54 字/行（每字 = 9 三态像素）
const RASTER_CELLS = RASTER_COLS * RASTER_H;      // 14580
const RASTER_BASE = RASTER_LAYOUT.fb + 5000;      // R2 基址 = 270000 → FAR 偏移 c-5000 ∈ [-5000, 9579] ⊂ ±9841 窗口
const G = 9841, R = -9841;                        // "111111111" / "TTTTTTTTT" 的字值

export interface Tc2Raster {
  pool: TernaryFlatStore;
  width: number; height: number;
  fbBase: number;
  /** 跑测试卡 blit（机器码经 FAR 写远显存），返回时间片轮数 */
  run(): number;
  /** 读栅格一个字（9 trit = 9 像素）；row=字行 0..269，col=字列 0..53 */
  readWord(row: number, col: number): string;
}

/** 测试卡：上下绿框、左右红边条、三色横带（绿/红/暗） */
function rasterCellValue(row: number, col: number): number {
  if (row < 9 || row >= RASTER_H - 9) return G;                 // 上下边框
  if (col === 0 || col === RASTER_COLS - 1) return R;           // 左右边条
  if (row < 93) return G;                                       // 中带 1
  if (row < 177) return R;                                      // 中带 2
  return 0;                                                     // 中带 3
}

/** 建一台真栅格显示整机（池 3¹²=531441 字；机器码 14,580 条 FAR 写远显存） */
export function buildRaster(): Tc2Raster {
  const pool = new TernaryFlatStore(12);
  // 基址算术合成：R2 = 9000 × 30 = 270000 —— 宽值不能走 9-trit 立即数（解码截断），必须算术合成
  const lines: string[] = ["MOV R2, 9000", "MUL R2, 30"];
  for (let row = 0; row < RASTER_H; row++) {
    for (let col = 0; col < RASTER_COLS; col++) {
      const off = row * RASTER_COLS + col - 5000;
      lines.push(`MOV R3, ${rasterCellValue(row, col)}`);
      lines.push(`STORE [R2${off < 0 ? "" : "+"}${off}], R3`);   // FAR：基址 + 偏移
    }
  }
  lines.push("HALT");
  const words = programToWords(lines);
  const sched = new TernaryScheduler(pool);
  sched.spawn("RASTER", words);
  return {
    pool, width: RASTER_W, height: RASTER_H, fbBase: RASTER_LAYOUT.fb,
    run() {
      const r = sched.runUntilDone(400);
      return r.rounds;
    },
    readWord(row, col) {
      const v = pool.raw.read(pool.raw.indexToAddr(RASTER_LAYOUT.fb + row * RASTER_COLS + col));
      return v ?? "0";
    },
  };
}

// ============================================================================
// 机器码弹球动画（动态栅格）：位置/反弹全由机器算，FAR 基址+字面偏移画球
// ============================================================================

export const RAS_ANIM = {
  fb: 265000,                 // 与测试卡同栅格基址（独立池）
  fbaseCell: 3000,            // 宿主注入宽基址值（= 栅格基址 265000）
  b1: { r: 3010, c: 3011, dr: 3012, dc: 3013 },   // 红球状态格
  b2: { r: 3020, c: 3021, dr: 3022, dc: 3023 },   // 绿球状态格
  frameCell: 3030,            // 帧完成握手：机器画完双球置 1，面板据此采样（防闪烁）
} as const;
const RED = -9841, GREEN = 9841;   // "TTTTTTTTT" / "111111111"

/** 球块模板：清当前位置 9 行 → 位移+边界反弹（位置反射）→ 画新位置 9 行。
 *  9 行 = 9 个 FAR STORE [R3+o]（o=0,54..432 字面偏移）——基址 R3 宽值（含 fbBase+row*54+col）由机器算。 */
function ballBlock(p: string, st: { r: number; c: number; dr: number; dc: number }, color: string): string[] {
  const OFFS = ["0", "54", "108", "162", "216", "270", "324", "378", "432"];
  const stores = OFFS.map((o) => `STORE [R3+${o}], R0`);
  return [
    // —— 清当前位置 ——
    `LOAD R1, [${st.r}]`, "MUL R1, 54", `LOAD R2, [${st.c}]`,
    "LOAD R3, [3000]", "ADD R3, R1", "ADD R3, R2",
    "MOV R0, 0", ...stores,
    // —— 行位移 + 反弹（球占 9 行，r∈[0,261]；越界反射：r<0→-r，r>261→522-r）——
    `LOAD R0, [${st.r}]`, `LOAD R1, [${st.dr}]`, "ADD R0, R1", `STORE [${st.r}], R0`,
    "LOAD R1, 0", "CMP R0, R1", `JN R3, ${p}_FDRL`,
    "LOAD R1, 261", "CMP R0, R1", `JP R3, ${p}_FDRH`,
    `JMP ${p}_CDR`,
    `${p}_FDRL:`, "NEG R0", `STORE [${st.r}], R0`, `LOAD R1, [${st.dr}]`, "NEG R1", `STORE [${st.dr}], R1`, `JMP ${p}_CDR`,
    `${p}_FDRH:`, "MOV R1, 522", "SUB R1, R0", `STORE [${st.r}], R1`, `LOAD R1, [${st.dr}]`, "NEG R1", `STORE [${st.dr}], R1`,
    `${p}_CDR:`,
    // —— 列位移 + 反弹（球 1 字格宽，c∈[0,53]；越界反射：c<0→-c，c>53→106-c）——
    `LOAD R0, [${st.c}]`, `LOAD R1, [${st.dc}]`, "ADD R0, R1", `STORE [${st.c}], R0`,
    "LOAD R1, 0", "CMP R0, R1", `JN R3, ${p}_FDCL`,
    "LOAD R1, 53", "CMP R0, R1", `JP R3, ${p}_FDCH`,
    `JMP ${p}_CDC`,
    `${p}_FDCL:`, "NEG R0", `STORE [${st.c}], R0`, `LOAD R1, [${st.dc}]`, "NEG R1", `STORE [${st.dc}], R1`, `JMP ${p}_CDC`,
    `${p}_FDCH:`, "MOV R1, 106", "SUB R1, R0", `STORE [${st.c}], R1`, `LOAD R1, [${st.dc}]`, "NEG R1", `STORE [${st.dc}], R1`,
    `${p}_CDC:`,
    // —— 画新位置 ——
    `LOAD R1, [${st.r}]`, "MUL R1, 54", `LOAD R2, [${st.c}]`,
    "LOAD R3, [3000]", "ADD R3, R1", "ADD R3, R2",
    `MOV R0, ${color}`, ...stores,
  ];
}

export interface Tc2RasterAnim {
  pool: TernaryFlatStore;
  width: number; height: number;
  fbBase: number;
  /** 跑 n 片（每片 400 条，≈3-4 帧），常驻不终止 */
  runRounds(n: number): void;
  /** 跑恰好 n 条指令（单次派发，切片粒度） */
  runInst(n: number): void;
  /** 1 指令粒度步进到最近帧完成（FRAME_DONE==1，双球必已画）——面板据此采样防闪烁 */
  runUntilFrame(): void;
  /** 帧完成标志（机器画完双球后置 1） */
  frameDone(): boolean;
  readWord(row: number, col: number): string;
  /** 读球位置（调试/测试） */
  ballPos(which: "b1" | "b2"): { r: number; c: number; dr: number; dc: number };
}

/** 建一台机器码弹球动画整机（池 3¹²；双球在远栅格上反弹，位置/反弹全机器算） */
export function buildRasterAnim(): Tc2RasterAnim {
  const pool = new TernaryFlatStore(12);
  const program = [
    "TOP:",
    "MOV R0, 0", `STORE [${RAS_ANIM.frameCell}], R0`,   // 帧开始：FRAME_DONE=0
    ...ballBlock("B1", RAS_ANIM.b1, "RED"),
    ...ballBlock("B2", RAS_ANIM.b2, "GREEN"),
    "MOV R0, 1", `STORE [${RAS_ANIM.frameCell}], R0`,   // 帧完成：FRAME_DONE=1（双球必在屏上）
    "JMP TOP",
  ];
  const words = assemble(program, { RED, GREEN }).words;
  // 常驻动画用裸 VM 直步进（无调度器上下文 I/O，30fps 关键）——trace 守卫定期清零
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
  for (let i = 0; i < words.length; i++) pool.raw.writeRaw(pool.raw.indexToAddr(i), words[i]);
  let traceBudget = 400;
  const stepN = (n: number) => {
    for (let i = 0; i < n && vm.stateSnap.running; i++) {
      const r = vm.step();
      if (!r.ok) throw new Error(r.msg);
      if (--traceBudget <= 0) { vm.clearTrace(); traceBudget = 400; }
    }
  };
  // 宿主注入宽基址（= 栅格基址本身；球偏移仅 0..432，无需测试卡的 +5000 窗口折衷）
  pool.raw.writeRaw(pool.raw.indexToAddr(RAS_ANIM.fbaseCell), toBalancedTernary(RAS_ANIM.fb));
  const init = { b1: { r: 30, c: 20, dr: 1, dc: 1 }, b2: { r: 200, c: 30, dr: -1, dc: 1 } };
  for (const [k, st] of Object.entries(init) as Array<[string, { r: number; c: number; dr: number; dc: number }]>) {
    const cell = RAS_ANIM[k as "b1" | "b2"];
    pool.raw.writeRaw(pool.raw.indexToAddr(cell.r), toBalancedTernary(st.r));
    pool.raw.writeRaw(pool.raw.indexToAddr(cell.c), toBalancedTernary(st.c));
    pool.raw.writeRaw(pool.raw.indexToAddr(cell.dr), toBalancedTernary(st.dr));
    pool.raw.writeRaw(pool.raw.indexToAddr(cell.dc), toBalancedTernary(st.dc));
  }
  const pos = (which: "b1" | "b2") => {
    const cell = RAS_ANIM[which];
    const rd = (i: number) => { const v = pool.raw.read(pool.raw.indexToAddr(i)); return v ? fromBalancedTernary(v) : 0; };
    return { r: rd(cell.r), c: rd(cell.c), dr: rd(cell.dr), dc: rd(cell.dc) };
  };
  const frameDone = () => {
    const v = pool.raw.read(pool.raw.indexToAddr(RAS_ANIM.frameCell));
    return v !== null && fromBalancedTernary(v) === 1;
  };
  return {
    pool, width: RASTER_W, height: RASTER_H, fbBase: RAS_ANIM.fb,
    runRounds(n) { stepN(n * 400); },
    runInst(n) { stepN(n); },
    runUntilFrame() {
      let g = 0;
      while (!frameDone() && g++ < 1000) stepN(1);
    },
    frameDone,
    readWord(row, col) {
      const v = pool.raw.read(pool.raw.indexToAddr(RAS_ANIM.fb + row * RASTER_COLS + col));
      return v ?? "0";
    },
    ballPos: pos,
  };
}

// ============================================================================
// 真 1080p 子像素显示（组合创新）：每像素 3 trit 子像素（R/G/B 各 3 态=27 基色）
// × 通道级三态抖动（感知数千色阶）+ 池 3¹³（装 691,200 格子像素显存）
// ============================================================================

export const RASTER1080 = {
  fb: 800000,             // 子像素显存基址（远）
  cells: 691200,          // 1920×1080 × 3 trit 子像素 ÷ 9 trit/格 = 6,220,800 trit ÷ 9
} as const;
export const R1080_W = 1920, R1080_H = 1080;
export const R1080_CELLS = RASTER1080.cells;

export interface Tc2Raster1080 {
  pool: TernaryFlatStore;
  width: number; height: number;
  fbBase: number;
  /** 机器码画 RGB 子像素条纹测试卡（每格同值 "100010001"，紧密循环写满 1080p），返回指令数 */
  run(): number;
  /** 读第 p 格（9 trit = 3 像素的子像素） */
  readCell(p: number): string;
}

/**
 * 建真 1080p 子像素显示整机：
 *  - 池 3¹³ = 1,594,323 格（子像素显存占 43%）
 *  - 机器码：R2 地址自增紧密循环，把 "100010001"(=6643) 写满 691,200 格——
 *    每格 3 像素的子像素 R/G/B 依次点亮 → 全屏 RGB 垂直条纹（LCD 子像素测试经典图案）
 *  - 宽地址算术合成（800000=8000×100；691200=6912×100），加宽寻址驱动真 1080p 显存
 */
export function buildRaster1080(): Tc2Raster1080 {
  const pool = new TernaryFlatStore(13);
  const program = [
    "MOV R0, 6643",                          // 值 "100010001"（R0 持值——CMP 只碰 R3，R0 安全）
    "MOV R1, 8000", "MUL R1, 100",           // R1 = 800,000 = 显存基址（算术合成宽地址）
    "MOV R2, 6912", "MUL R2, 100", "ADD R2, R1",  // R2 = 800000+691200 = 终点地址
    "STORE [R1], R0",                        // 写一格
    "ADD R1, 1", "CMP R1, R2", "JN R3, -3",  // 地址自增，未到终点回跳（STORE 在回跳目标 -3 处）
    "HALT",
  ];
  const words = programToWords(program);
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
  for (let i = 0; i < words.length; i++) pool.raw.writeRaw(pool.raw.indexToAddr(i), words[i]);
  return {
    pool, width: R1080_W, height: R1080_H, fbBase: RASTER1080.fb,
    run() {
      let g = 0;
      while (vm.stateSnap.running && g++ < 20000000) {
        const r = vm.step();
        if (!r.ok) throw new Error(`1080p 测试卡 @${g}: ${r.msg}`);
        if (g % 400 === 0) vm.clearTrace();   // 长跑防 trace 500 条守卫误杀
      }
      return g;
    },
    readCell(p: number) {
      const v = pool.raw.read(pool.raw.indexToAddr(RASTER1080.fb + p));
      return v ?? "000000000";
    },
  };
}

// ============================================================================
// 真 1080p RGB27（每像素 9 trit = 3 通道 × 27 级 = 27³≈2 万色）
// 3 态/通道子像素被证不够（27 色，平坦区只能错色或网点）——27 级/通道误差极小，抖动几乎无感
// ============================================================================

export const RASTER1080RGB = {
  fb: 2500000,          // 207 万格 RGB27 显存基址（远）
  cells: 2073600,       // 1920×1080 × 1 格/像素（每像素 9 trit RGB27）
} as const;
export const R1080RGB_W = 1920, R1080RGB_H = 1080;

export interface Tc2Raster1080RGB {
  pool: TernaryFlatStore;
  width: number; height: number;
  fbBase: number;
  /** 机器码写前 N 格标记（证明加宽寻址到真 1080p RGB27 显存），返回指令数 */
  run(): number;
  /** 读第 p 格（9 trit = 一个 RGB27 像素） */
  readCell(p: number): string;
}

/** 建真 1080p RGB27 显示整机：池 3¹⁴=4,782,969 格；显存 207 万格占 43% */
export function buildRaster1080rgb(): Tc2Raster1080RGB {
  const pool = new TernaryFlatStore(14);
  // 机器码标记：写前 4096 格 "111000000"(=9477)——证明加宽寻址机器写到真 1080p RGB27 显存
  const program = [
    "MOV R0, 9477",                            // "111000000"（R/G 满、B 暗 的 RGB27 字）
    "MOV R1, 2500", "MUL R1, 1000",            // R1 = 2,500,000 = 显存基址（算术合成宽地址）
    "MOV R2, 4096", "ADD R2, R1",              // R2 = 终点地址（基址 + 4096）
    "STORE [R1], R0",
    "ADD R1, 1", "CMP R1, R2", "JN R3, -3",
    "HALT",
  ];
  const words = programToWords(program);
  const vm = new TernaryMachineVM({ fs: pool, progStart: 0, progSize: pool.raw.memWords, dataStart: 0 });
  for (let i = 0; i < words.length; i++) pool.raw.writeRaw(pool.raw.indexToAddr(i), words[i]);
  return {
    pool, width: R1080RGB_W, height: R1080RGB_H, fbBase: RASTER1080RGB.fb,
    run() {
      let g = 0;
      while (vm.stateSnap.running && g++ < 500000) {
        const r = vm.step();
        if (!r.ok) throw new Error(`1080p RGB27 标记 @${g}: ${r.msg}`);
        if (g % 400 === 0) vm.clearTrace();
      }
      return g;
    },
    readCell(p: number) {
      const v = pool.raw.read(pool.raw.indexToAddr(RASTER1080RGB.fb + p));
      return v ?? "000000000";
    },
  };
}

