/**
 * 极简 .xlsx 读取器：只为在页面上看表。
 *
 * 和 docx.ts 一样零依赖：自己读 ZIP 中央目录，解 workbook.xml / worksheet / sharedStrings，
 * 把单元格还原成二维字符串。样式、公式、图表、合并单元格、日期格式一律不处理，
 * 数字按原始值显示（Excel 的日期序列号会显示成 45xxx，看日期请「打开文件」）。
 */
import { readZipEntry } from './docx.js'

export interface XlsxSheet {
  name: string
  rows: string[][]
  /** 是否因为超过行/列上限被截断。 */
  truncated: boolean
  totalRows: number
}

export interface XlsxOptions {
  maxRows?: number
  maxCols?: number
  maxSheets?: number
}

const DEFAULT_OPTIONS: Required<XlsxOptions> = { maxRows: 300, maxCols: 40, maxSheets: 6 }

export function xlsxToSheets(buffer: Buffer, options: XlsxOptions = {}): XlsxSheet[] {
  const limits = { ...DEFAULT_OPTIONS, ...options }
  const shared = readSharedStrings(buffer)
  const dateStyles = readDateStyles(buffer)
  const sheets = readSheetOrder(buffer)
  const out: XlsxSheet[] = []
  for (const sheet of sheets.slice(0, limits.maxSheets)) {
    const xml = readZipEntry(buffer, sheet.path)
    if (!xml) continue
    const parsed = parseSheet(xml.toString('utf8'), shared, limits, dateStyles)
    out.push({ name: sheet.name, ...parsed })
  }
  return out
}

/**
 * 哪些单元格样式属于日期。Excel 的日期本质是「序列号 + 日期格式」，
 * 不认格式就会把 2026-12-02 显示成 46358。这里只做最常见的判断。
 */
function readDateStyles(buffer: Buffer): Set<number> {
  const out = new Set<number>()
  const styles = readZipEntry(buffer, 'xl/styles.xml')?.toString('utf8')
  if (!styles) return out
  const custom = new Map<number, string>()
  for (const fmt of styles.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number.parseInt(/\bnumFmtId="(\d+)"/.exec(fmt[0])?.[1] ?? '', 10)
    const code = decodeXml(/\bformatCode="([^"]*)"/.exec(fmt[0])?.[1] ?? '')
    if (Number.isFinite(id)) custom.set(id, code)
  }
  const builtinDate = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? ''
  let index = 0
  for (const xf of cellXfs.matchAll(/<xf\b[^>]*>/g)) {
    const numFmtId = Number.parseInt(/\bnumFmtId="(\d+)"/.exec(xf[0])?.[1] ?? '0', 10)
    const code = custom.get(numFmtId) ?? ''
    const looksDate = builtinDate.has(numFmtId) || /[ymd]/i.test(code.replace(/\[[^\]]*\]/g, ''))
    if (looksDate) out.add(index)
    index += 1
  }
  return out
}

/** Excel 序列号 → `YYYY-MM-DD`（带小数则补时分）。 */
function serialToDate(value: number): string {
  if (!Number.isFinite(value) || value <= 0 || value > 2_958_465) return ''
  const ms = Math.round((value - 25_569) * 86_400_000)
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
  const fraction = value - Math.floor(value)
  if (fraction < 0.000001) return day
  return `${day} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

function readSharedStrings(buffer: Buffer): string[] {
  const xml = readZipEntry(buffer, 'xl/sharedStrings.xml')
  if (!xml) return []
  const text = xml.toString('utf8')
  const out: string[] = []
  for (const item of text.matchAll(/<si\b[\s\S]*?<\/si>|<si\b[^>]*\/>/g)) {
    const chunk = item[0]
    const pieces = [...chunk.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(match => decodeXml(match[1]))
    out.push(pieces.join(''))
  }
  return out
}

/** 从 workbook.xml + rels 求出「工作表名 → 内部路径」的对应关系，保持 Excel 里的顺序。 */
function readSheetOrder(buffer: Buffer): Array<{ name: string; path: string }> {
  const workbook = readZipEntry(buffer, 'xl/workbook.xml')?.toString('utf8') ?? ''
  const rels = readZipEntry(buffer, 'xl/_rels/workbook.xml.rels')?.toString('utf8') ?? ''
  const targets = new Map<string, string>()
  for (const rel of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /\bId="([^"]+)"/.exec(rel[0])?.[1] ?? ''
    const target = /\bTarget="([^"]+)"/.exec(rel[0])?.[1] ?? ''
    if (id && target) targets.set(id, target)
  }
  const out: Array<{ name: string; path: string }> = []
  for (const sheet of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = decodeXml(/\bname="([^"]*)"/.exec(sheet[0])?.[1] ?? '')
    const rid = /\br:id="([^"]+)"/.exec(sheet[0])?.[1] ?? ''
    const target = targets.get(rid) ?? ''
    if (!target) continue
    out.push({ name: name || `Sheet${out.length + 1}`, path: normalizePath(target) })
  }
  if (out.length) return out
  // workbook 结构异常时退回按文件名扫描，至少能看第一张表。
  return [{ name: 'Sheet1', path: 'xl/worksheets/sheet1.xml' }]
}

function normalizePath(target: string): string {
  const clean = target.replace(/^\/+/, '')
  return clean.startsWith('xl/') ? clean : `xl/${clean}`
}

function parseSheet(xml: string, shared: string[], limits: Required<XlsxOptions>, dateStyles: Set<number>): Omit<XlsxSheet, 'name'> {
  const rows: string[][] = []
  let totalRows = 0
  let truncated = false
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    totalRows += 1
    if (rows.length >= limits.maxRows) {
      truncated = true
      continue
    }
    const cells: string[] = []
    for (const cellMatch of rowMatch[1]?.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g) ?? []) {
      const attrs = cellMatch[1] ?? cellMatch[3] ?? ''
      const body = cellMatch[2] ?? ''
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1] ?? ''
      const column = ref ? columnIndex(ref) : cells.length
      if (column >= limits.maxCols) {
        truncated = true
        continue
      }
      const value = cellValue(attrs, body, shared, dateStyles)
      while (cells.length < column) cells.push('')
      cells[column] = value
    }
    while (cells.length && cells[cells.length - 1] === '') cells.pop()
    rows.push(cells)
  }
  // 去掉尾部整行的空行，避免表格底部一大片空白。
  while (rows.length && rows[rows.length - 1].every(cell => !cell)) rows.pop()
  return { rows, truncated, totalRows: Math.max(totalRows, rows.length) }
}

function cellValue(attrs: string, body: string, shared: string[], dateStyles: Set<number>): string {
  const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? ''
  if (type === 'inlineStr') {
    return [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(match => decodeXml(match[1])).join('')
  }
  const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1]
  if (raw === undefined) return ''
  if (type === 's') {
    const index = Number.parseInt(raw, 10)
    return Number.isFinite(index) ? (shared[index] ?? '') : ''
  }
  if (type === 'b') return raw === '1' ? '是' : '否'
  // 日期列：按样式识别后把序列号换成人能读的日期。
  const styleIndex = Number.parseInt(/\bs="(\d+)"/.exec(attrs)?.[1] ?? '', 10)
  if (Number.isFinite(styleIndex) && dateStyles.has(styleIndex)) {
    const asDate = serialToDate(Number.parseFloat(raw))
    if (asDate) return asDate
  }
  // 浮点噪声：99.90000000000001 这种显示出来太丑，按 12 位有效数字收敛一下。
  const numeric = Number(raw)
  if (Number.isFinite(numeric) && /^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(raw.trim())) {
    return String(Number(numeric.toPrecision(12)))
  }
  return decodeXml(raw)
}

function columnIndex(letters: string): number {
  let index = 0
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64)
  return Math.max(0, index - 1)
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXml(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (all, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) {
      const code = Number.parseInt(name.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : all
    }
    if (name.startsWith('#')) {
      const code = Number.parseInt(name.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : all
    }
    return ENTITIES[name] ?? all
  })
}
