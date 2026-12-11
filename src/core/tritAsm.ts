/**
 * TritAsm —— 三进制汇编器（TC-1 三进制一号机的工具层）
 *
 * 需求制造论的第 4 层：手写行号标签变烦 → 长出汇编器。
 * 不抄二进制的完整汇编器（段/重定位/复杂寻址），只做"用不动"的部分：
 *
 * - `.def NAME, value`   常量定义（十进制自动转平衡三进制，或三进制串，或引用已定义常量）
 * - `.label NAME`        声明一个行号符号（值 = 同名标签 `NAME:` 的 VM 行号）
 * - `.macro NAME, p1, p2` ... `.endm`  宏定义（模板里 $p1 替换实参）
 * - 宏调用：行首 NAME 加实参展开
 *
 * 两遍汇编：第一遍展开宏 + 收集标签，第二遍解析常量/行号 → 支持"先引用后定义"
 * （表驱动建表时引用后面的函数入口就是典型场景）。
 *
 * 输出：纯指令行（VM 直接可跑的），+ 错误报告 + 展开统计。
 * 三进制自己的味道：`.def` 的十进制值自动转平衡三进制（机器全程三进制）。
 */

/** 汇编结果 */
export interface AsmResult {
  lines: string[];
  ok: boolean;
  errors: string[];
  macrosExpanded: number;
  constantsDefined: number;
}

interface MacroDef {
  name: string;
  params: string[];
  body: string[];
}

/** 十进制 → 平衡三进制字符串 */
function toTern(n: number): string {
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

/** 是否平衡三进制串（只含 0/1/T） */
function isBalancedTernary(s: string): boolean {
  return /^[01T]+$/i.test(s);
}

/**
 * 把常量值解析成 VM 可识别的字面量：
 * - 十进制数字 → 返回十进制串（VM resolveOperand 会转成平衡三进制）
 * - 平衡三进制串（含 T）→ 原样（VM normalize 识别为三进制）
 * - 引用已定义常量 → 其值
 * - 其他 → 抛错
 *
 * 为什么十进制不在这里转三进制：纯 0/1 的三进制串（如行号 12 → "110"）
 * 会被 VM 的立即数解析误判成"十进制 110"。统一交给 VM 解析，消除歧义。
 */
function resolveConstValue(raw: string, constants: Map<string, string>): string {
  const s = raw.trim().replace(/,/g, "");
  if (/^-?\d+$/.test(s)) return parseInt(s, 10).toString();
  if (isBalancedTernary(s)) return s.toUpperCase();
  if (constants.has(s.toUpperCase())) return constants.get(s.toUpperCase())!;
  throw new Error(`常量值非法: "${raw}"（须为十进制数字、平衡三进制串或已定义常量）`);
}

export function assemble(src: string): AsmResult {
  const lines = src.split(/\r?\n/);
  const errors: string[] = [];
  const macros = new Map<string, MacroDef>();
  const constDefs = new Map<string, string>();
  const labelDecls = new Set<string>();
  let macrosExpanded = 0;

  // ---- Pass 1：宏展开成物理行 + 收集声明 ----
  const phys: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line || line.startsWith(";")) {
      phys.push(rawLine);
      i++;
      continue;
    }

    const mDef = line.match(/^\.def\s+(\w+)\s*,\s*(.+)$/i);
    if (mDef) { constDefs.set(mDef[1].toUpperCase(), mDef[2]); i++; continue; }

    const mLbl = line.match(/^\.label\s+(\w+)$/i);
    if (mLbl) { labelDecls.add(mLbl[1].toUpperCase()); i++; continue; }

    const mMacro = line.match(/^\.macro\s+(\w+)\s*(?:,\s*([\w$]+))*/i);
    if (mMacro) {
      const name = mMacro[1].toUpperCase();
      const rest = line.replace(/^\.macro\s+\w+/i, "").trim();
      const params = rest.split(",").map((p) => p.trim()).filter((p) => p.length > 0);
      const body: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const bl = lines[i].trim();
        if (bl.startsWith(".endm")) { closed = true; i++; break; }
        if (bl.startsWith(".macro")) { errors.push(`第 ${i + 1} 行：宏嵌套不支持`); break; }
        body.push(lines[i]);
        i++;
      }
      if (!closed) errors.push(`宏 ${name} 未闭合（缺少 .endm）`);
      macros.set(name, { name, params, body });
      continue;
    }

    // 宏调用：行首 token 是已定义宏名 → 展开（实参常量替换留到 Pass 2 统一做）
    const firstTok = line.split(/\s+/)[0].toUpperCase();
    const macro = macros.get(firstTok);
    if (macro) {
      const rest = line.replace(new RegExp(`^\\s*${macro.name}\\b`, "i"), "").trim();
      const args = rest.split(",").map((a) => a.trim()).filter((a) => a.length > 0);
      if (args.length !== macro.params.length) {
        errors.push(`第 ${i + 1} 行：宏 ${macro.name} 需要 ${macro.params.length} 个参数，给了 ${args.length} 个`);
        i++;
        continue;
      }
      const paramMap = new Map<string, string>();
      macro.params.forEach((p, idx) => paramMap.set(p.toUpperCase(), args[idx]));
      for (const tpl of macro.body) {
        let exp = tpl;
        for (const [p, v] of paramMap) {
          exp = exp.replace(new RegExp(`\\$${p}\\b`, "gi"), v);
        }
        phys.push(exp);
      }
      macrosExpanded++;
      i++;
      continue;
    }

    phys.push(rawLine);
    i++;
  }

  // ---- Pass 2a：计算标签行号（基于物理行，按 VM 接受的行计数） ----
  const labels = new Map<string, number>();
  let vn = 0;
  for (const row of phys) {
    const t = row.trim();
    if (!t || t.startsWith(";")) continue;
    const lm = t.match(/^(\w+):\s*(.*)$/);
    if (lm) {
      labels.set(lm[1].toUpperCase(), vn);
      if (lm[2].trim()) vn++; // 标签后跟指令 → 占一行
    } else {
      vn++;
    }
  }

  // ---- Pass 2b：解析常量（.def 引用已定义常量；.label 取同名标签行号） ----
  const constants = new Map<string, string>();
  for (const [name, raw] of constDefs) {
    if (macros.has(name)) { errors.push(`常量 ${name} 与宏重名`); continue; }
    try { constants.set(name, resolveConstValue(raw, constants)); }
    catch (e) { errors.push(`常量 ${name}：${(e as Error).message}`); }
  }
  for (const name of labelDecls) {
    if (macros.has(name) || constants.has(name)) { errors.push(`标签 ${name} 与常量/宏重名`); continue; }
    if (labels.has(name)) constants.set(name, String(labels.get(name)!)); // 十进制行号，VM 自行转三进制
    else errors.push(`.label ${name} 未找到同名标签 ${name}:`);
  }

  // ---- Pass 2c：输出（跳过伪指令，常量替换） ----
  const out: string[] = [];
  for (const row of phys) {
    const t = row.trim();
    if (!t || t.startsWith(";")) { out.push(row); continue; }
    if (t.startsWith(".def") || t.startsWith(".label") || t.startsWith(".macro") || t.startsWith(".endm")) continue;

    const labelMatch = t.match(/^(\w+):\s*(.*)$/);
    const bodyPart = labelMatch ? labelMatch[2] : t;
    const labelPart = labelMatch ? row.slice(0, row.length - bodyPart.length) : "";
    if (labelMatch && !bodyPart) { out.push(row); continue; } // 纯标签行留给 VM

    const replaced = bodyPart.split(/\s+/).map((tok) => {
      const bare = tok.replace(/,/g, "");
      const up = bare.toUpperCase();
      if (constants.has(up)) return tok.includes(",") ? constants.get(up)! + "," : constants.get(up)!;
      const m = up.match(/^\[(.+)\]$/);
      if (m && constants.has(m[1])) return "[" + constants.get(m[1]) + "]" + (tok.includes(",") ? "," : "");
      return tok;
    }).join(" ");
    out.push(labelPart + replaced);
  }

  return {
    lines: out,
    ok: errors.length === 0,
    errors,
    macrosExpanded,
    constantsDefined: constants.size,
  };
}
