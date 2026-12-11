/**
 * TritProgramStore —— TC-1 程序存储（文本序列化/反序列化）
 *
 * 需求制造论："写好的程序存下来复用" → 长出程序存储。
 * 该用二进制的地方就用（第 12 场变通哲学）：程序就是文本，
 * 保存为纯文本 .tn 文件 + localStorage，不搞特殊编码。
 *
 * 格式（.tn）：
 * ```
 * # TC-1 Ternary Program
 * @name 找最大值
 * <代码行...>
 * @mem            ← 可选：内存快照（程序数据一起存）
 * 1T0=101
 * T=5
 * ```
 */

export interface ProgramFile {
  name: string;
  code: string;
  /** 内存快照：addr → value（平衡三进制） */
  mem?: Record<string, string>;
}

const HEADER = "# TC-1 Ternary Program";

/** 把代码 + 可选内存快照序列化成 .tn 文本 */
export function serializeProgram(name: string, code: string, mem?: Record<string, string>): string {
  const lines: string[] = [HEADER, `@name ${name.trim() || "未命名程序"}`];
  // 代码块：直接原文
  lines.push("", code.trimEnd());
  if (mem && Object.keys(mem).length > 0) {
    lines.push("", "@mem");
    for (const [addr, val] of Object.entries(mem)) {
      lines.push(`${addr}=${val}`);
    }
  }
  return lines.join("\n");
}

/** 解析 .tn 文本 → ProgramFile；格式错误抛错 */
export function parseProgram(text: string): ProgramFile {
  const lines = text.split(/\r?\n/);
  if (!lines[0]?.trim().startsWith("#")) {
    // 宽松：没有头也尝试解析，只要里面有 @name 或代码
  }
  let name = "未命名程序";
  let code: string[] = [];
  let mem: Record<string, string> | undefined;
  let inMem = false;
  let seenCode = false;

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.startsWith("#")) continue;
    const mName = line.match(/^@name\s+(.+)$/);
    if (mName) { name = mName[1].trim(); continue; }
    if (line.trim() === "@mem") { inMem = true; continue; }
    if (inMem) {
      const m = line.match(/^([01Tt]+)\s*=\s*(.+)$/);
      if (m) {
        if (!mem) mem = {};
        mem[m[1].toUpperCase()] = m[2].trim().toUpperCase();
        continue;
      }
      // 非 addr=val 行且非空 → 视为代码恢复
      if (line.trim() !== "") { inMem = false; code.push(line); seenCode = true; }
      continue;
    }
    code.push(line);
    if (line.trim() && !line.trim().startsWith(";")) seenCode = true;
  }

  if (!seenCode) throw new Error("文件里没有程序代码");
  // 剔除开头/末尾的分隔空行（@name 与代码之间、代码与 @mem 之间）
  while (code.length > 0 && code[0].trim() === "") code.shift();
  while (code.length > 0 && code[code.length - 1].trim() === "") code.pop();
  return { name, code: code.join("\n"), mem };
}

/** localStorage 键前缀 */
const LS_KEY = "tc1-programs";

/** 保存程序到 localStorage */
export function saveToLocal(name: string, code: string, mem?: Record<string, string>): void {
  try {
    const all = loadAll();
    all[name] = serializeProgram(name, code, mem);
    localStorage.setItem(LS_KEY, JSON.stringify(all));
  } catch (e) {
    throw new Error(`保存失败：${(e as Error).message}`);
  }
}

/** 从 localStorage 读全部程序 */
export function loadAll(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** 从 localStorage 读一个程序 */
export function loadFromLocal(name: string): ProgramFile | null {
  const all = loadAll();
  const text = all[name];
  if (!text) return null;
  try { return parseProgram(text); } catch { return null; }
}

/** 删除一个程序 */
export function removeFromLocal(name: string): void {
  const all = loadAll();
  delete all[name];
  localStorage.setItem(LS_KEY, JSON.stringify(all));
}
