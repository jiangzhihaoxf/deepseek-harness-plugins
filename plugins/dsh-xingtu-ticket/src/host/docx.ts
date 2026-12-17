/**
 * 极简 .docx 解析器：只为了在页面上把 Word 正文读出来。
 *
 * 不引第三方库（插件要零依赖打包）：自己读 ZIP 中央目录取出 word/document.xml，
 * 再用正则把段落 / 标题 / 列表 / 表格拆成结构化块。样式只保留加粗、斜体、标题级别，
 * 图片、批注、页眉页脚统统不处理——那些让用户「打开文件」看。
 */
import { inflateRawSync } from 'node:zlib'

export interface DocRun {
  text: string
  bold?: boolean
  italic?: boolean
}

export type DocBlock =
  | { type: 'h'; level: 1 | 2 | 3; runs: DocRun[] }
  | { type: 'p'; runs: DocRun[] }
  | { type: 'li'; runs: DocRun[]; ordered: boolean }
  | { type: 'table'; rows: string[][] }

/** 读 ZIP 中央目录，返回指定文件解压后的内容（只支持 store / deflate 两种压缩方式）。 */
export function readZipEntry(buffer: Buffer, wanted: string): Buffer | null {
  const eocd = findEocd(buffer)
  if (eocd < 0) return null
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    if (name === wanted) {
      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) return null
      const localNameLength = buffer.readUInt16LE(localOffset + 26)
      const localExtraLength = buffer.readUInt16LE(localOffset + 28)
      const start = localOffset + 30 + localNameLength + localExtraLength
      const raw = buffer.subarray(start, start + compressedSize)
      if (method === 0) return raw
      if (method === 8) {
        try {
          return inflateRawSync(raw)
        } catch {
          return null
        }
      }
      return null
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  return null
}

function findEocd(buffer: Buffer): number {
  const min = Math.max(0, buffer.length - 66_000)
  for (let index = buffer.length - 22; index >= min; index -= 1) {
    if (buffer.readUInt32LE(index) === 0x06054b50) return index
  }
  return -1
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

/** 解析 w:p / w:tbl 序列，产出结构化块；标题靠 pStyle 判断，列表靠 numPr 判断。 */
export function docxToBlocks(buffer: Buffer): DocBlock[] {
  const xml = readZipEntry(buffer, 'word/document.xml')
  if (!xml) throw new Error('不是有效的 .docx（没找到 word/document.xml）')
  const body = xml.toString('utf8')
  const blocks: DocBlock[] = []
  const token = /<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*\/>|<w:p\b[\s\S]*?<\/w:p>/g
  let match: RegExpExecArray | null
  while ((match = token.exec(body)) !== null) {
    const chunk = match[0]
    if (chunk.startsWith('<w:tbl>')) {
      const table = parseTable(chunk)
      if (table) blocks.push(table)
      continue
    }
    const block = parseParagraph(chunk)
    if (block) blocks.push(block)
    if (blocks.length >= 600) break
  }
  return blocks
}

function parseTable(xml: string): DocBlock | null {
  const rows: string[][] = []
  const rowRe = /<w:tr\b[\s\S]*?<\/w:tr>/g
  let row: RegExpExecArray | null
  while ((row = rowRe.exec(xml)) !== null) {
    const cells: string[] = []
    const cellRe = /<w:tc\b[\s\S]*?<\/w:tc>/g
    let cell: RegExpExecArray | null
    while ((cell = cellRe.exec(row[0])) !== null) {
      const text = [...cell[0].matchAll(/<w:p\b[\s\S]*?<\/w:p>|<w:p\b[^>]*\/>/g)]
        .map(item => runsOf(item[0]).map(run => run.text).join(''))
        .join(' ')
        .trim()
      cells.push(text)
    }
    if (cells.length) rows.push(cells)
  }
  return rows.length ? { type: 'table', rows: rows.slice(0, 80) } : null
}

function runsOf(xml: string): DocRun[] {
  const runs: DocRun[] = []
  const runRe = /<w:r\b[\s\S]*?<\/w:r>/g
  let match: RegExpExecArray | null
  while ((match = runRe.exec(xml)) !== null) {
    const chunk = match[0]
    const bold = /<w:b(?:\s+w:val="(?:1|true|on)")?\s*\/?>/.test(chunk) && !/<w:b\s+w:val="(?:0|false|off)"/.test(chunk)
    const italic = /<w:i(?:\s+w:val="(?:1|true|on)")?\s*\/?>/.test(chunk) && !/<w:i\s+w:val="(?:0|false|off)"/.test(chunk)
    let text = ''
    const textRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>/g
    let piece: RegExpExecArray | null
    while ((piece = textRe.exec(chunk)) !== null) {
      if (piece[1] !== undefined) text += decodeXml(piece[1])
      else if (piece[0].startsWith('<w:tab')) text += '    '
      else text += '\n'
    }
    if (!text) continue
    const last = runs[runs.length - 1]
    if (last && Boolean(last.bold) === bold && Boolean(last.italic) === italic) last.text += text
    else runs.push({ text, ...(bold ? { bold } : {}), ...(italic ? { italic } : {}) })
  }
  return runs
}

function parseParagraph(xml: string): DocBlock | null {
  const runs = runsOf(xml)
  const text = runs.map(run => run.text).join('')
  if (!text.trim()) return null
  const style = /<w:pStyle\s+w:val="([^"]+)"/.exec(xml)?.[1] ?? ''
  const heading = /^(?:Heading|heading|标题)\s*([1-9])$/.exec(style)
  if (heading) {
    const level = Math.min(3, Math.max(1, Number(heading[1]))) as 1 | 2 | 3
    return { type: 'h', level, runs }
  }
  if (/^Title$/i.test(style)) return { type: 'h', level: 1, runs }
  if (/<w:numPr>/.test(xml)) {
    const ordered = /<w:numFmt\s+w:val="(?:decimal|lowerLetter|upperLetter|lowerRoman|upperRoman)"/.test(xml)
    return { type: 'li', runs, ordered }
  }
  return { type: 'p', runs }
}