/**
 * 把「公司项目 → 本机目录」的映射写进真实插件存储。
 *
 * 与 map-projects.mjs 的区别：这里直接改 profile 的 storage 文件
 * （%USERPROFILE%\.dsh\storages\xingtu_ticket.json），因此运行中的插件能立刻读到。
 * 写之前会自动备份。
 *
 * 用法：node scripts/apply-mapping.mjs [--dry-run]
 */
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

const PROJECT_MAP = {
  '2038790338092982273': { scene: '福州电子缴费-缴费平台', cwd: '福州电子缴费平台/缴费平台' },
  '1524686689941221476': { scene: '福州地铁专区', cwd: '福州电子缴费平台/地铁专区' },
  '1524686689941221465': { scene: '福建广电缴费', cwd: '广电缴费平台' },
  '1524686689941221449': { scene: '昆明城市大脑', cwd: '昆明城市大脑' },
  '1524686689941221429': { scene: '莆田缴费二期', cwd: '优惠券平台/莆田套票' },
  '1524686689941221428': { scene: '莆田惠民宝', cwd: '优惠券平台/莆田套票' },
  '1524686689941221413': { scene: '莆田惠民宝二期', cwd: '优惠券平台/莆田套票' },
  '2039927295189917697': { scene: '泉城通', cwd: '城市码平台/山东分平台' },
  '2039625922221121537': { scene: '济宁码三期', cwd: '城市码平台/山东分平台' },
  '1524686689941221408': { scene: '泰安鲁通码', cwd: '城市码平台/山东分平台' },
  '1524686689941221403': { scene: '山东居民码二期', cwd: '城市码平台/山东分平台' },
  '2088076257XT-EXAMPLE-ID': { scene: '加油支付即开票', cwd: '加油站缴费系统' },
}

const WORKSPACE = 'C:/jiangzhh/boss/workbuddy'
const DRY = process.argv.includes('--dry-run')
const file = path.join(os.homedir(), '.dsh', 'storages', 'xingtu_ticket.json')

const raw = await readFile(file, 'utf8')
const data = JSON.parse(raw)
const now = new Date().toISOString()

// ---- 场景 ----
const scenes = data.tables.scenes ?? {}
const byName = new Map(Object.entries(scenes).map(([id, s]) => [s.name, id]))
const sceneIdOf = {}

console.log(`工作空间：${WORKSPACE}\n`)
let missing = 0
for (const [projectId, spec] of Object.entries(PROJECT_MAP)) {
  const cwd = `${WORKSPACE}/${spec.cwd}`
  const ok = existsSync(cwd)
  if (!ok) missing++
  console.log(`${ok ? 'OK  ' : 'MISS'} ${spec.scene.padEnd(20)} ${cwd}`)
  const existing = byName.get(spec.scene)
  const sceneId = existing ?? `scene_${randomUUID().slice(0, 8)}`
  sceneIdOf[projectId] = sceneId
  if (!DRY) {
    const prev = scenes[sceneId]
    scenes[sceneId] = {
      sceneId,
      name: spec.scene,
      workspaceId: '',
      cwd,
      defaultPreset: prev?.defaultPreset ?? '',
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    }
  }
}

// ---- 规则（project 级）----
const rules = {}
if (!DRY) {
  let position = 0
  for (const [projectId, sceneId] of Object.entries(sceneIdOf)) {
    const ruleId = `rule_${randomUUID().slice(0, 8)}`
    rules[ruleId] = { ruleId, kind: 'project', match: projectId, sceneId, position: position++ }
  }
}

if (DRY) {
  console.log(`\n--dry-run：将写入 ${Object.keys(PROJECT_MAP).length} 个场景与规则；目录缺失 ${missing} 个`)
  process.exit(missing ? 1 : 0)
}

const backup = `${file}.bak-${Date.now()}`
await copyFile(file, backup)
data.tables.scenes = scenes
data.tables.rules = rules
await writeFile(file, JSON.stringify(data, null, 2), 'utf8')
console.log(`\n已写入 ${Object.keys(scenes).length} 个场景、${Object.keys(rules).length} 条规则`)
console.log('备份：', backup)
process.exit(missing ? 1 : 0)
