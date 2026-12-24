import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Each five-skill workflow has a shared prerequisite and a join.
const domains = [
  ['orders', '订单履约', 'order_id', 'delivery_hours', '小时', 48, '核对下单与签收时区，排除已取消订单'],
  ['invoice', '发票匹配', 'invoice_id', 'amount_delta', '元', 5, '统一含税口径，红字发票按原票号冲销'],
  ['stock', '库存盘点', 'sku', 'stock_gap', '件', 10, '按库位核对实盘和账面数量，剔除在途调拨'],
  ['support', '工单响应', 'ticket_id', 'wait_minutes', '分钟', 30, '按工作时段累计等待时间，合并重复催办'],
  ['reports', '报表核对', 'report_id', 'row_gap', '行', 2, '对齐两份报表的截止时间，跳过表头和小计'],
  ['quality', '质检抽样', 'batch_id', 'defect_rate', '%', 3, '按不合格数除以样本量计算百分比，样本量为零时单列'],
  ['expense', '差旅报销', 'claim_id', 'daily_cost', '元', 400, '按出差自然日分摊费用，币种按入账日汇率换算'],
  ['logistics', '运输时效', 'shipment_id', 'transit_days', '天', 4, '使用揽收和签收扫描时间，单列退回件'],
  ['service', '服务延迟', 'service_id', 'p95_ms', '毫秒', 300, '按服务和时间窗计算请求耗时的第 95 百分位'],
  ['budget', '预算复核', 'project_id', 'overrun_pct', '%', 8, '统一预算周期，零预算项目单列，按百分数记录超支比例'],
]
const steps = [
  ['collect', '采集', '读取来源表，记录工作表名和原始行号。保留原始值，列出缺少的必填字段。'],
  ['normalize', '标准化', '去除标识符两端空格并保留前导零。把带单位的值转成数值，转换失败的行送人工复核。'],
  ['deduplicate', '去重', '按主键分组，比较来源时间戳。保留最新的有效记录，同一时间数值冲突时保留两条证据。'],
  ['audit', '异常审阅', '合并标准化结果和去重记录。按阈值判定异常，计算超出量并附上来源行号。'],
  ['summarize', '汇总', '按状态统计总数和占比，列出超出量最大的三条记录。核对分组总数与输入总数。'],
]
const dependencies = [[], [0], [0], [1, 2], [3]]
const sizes = [100, 500, 1000, 5000]
export const count = Number(process.argv[2] ?? 1000)
assert(sizes.includes(count), 'Choose 100, 500, 1000 or 5000 skills')
export const home = join(resolve(process.env.LOOM_BENCH_ROOT ?? fileURLToPath(new URL('../.local/loom-bench/', import.meta.url))), 'web-' + count)
const pad = value => String(value).padStart(3, '0')

function skillAt(index) {
  const [slug, topic, key, metric, unit, base, rule] = domains[Math.floor(index / steps.length) % domains.length]
  const team = Math.floor(index / (domains.length * steps.length)) + 1
  const stage = index % steps.length
  const [action, label, instructions] = steps[stage]
  const name = `bench-${slug}-${action}-${pad(team)}`
  const threshold = base + team % 7
  const description = `为业务组 ${pad(team)} 执行${topic}${label}。按 ${key} 关联记录，检查 ${metric}（${unit}），阈值为 ${threshold}${unit}。${rule}。`
  const cases = [2, 5, 8, 18, 45][stage]
  const lines = [
    '---', 'name: ' + name, 'description: ' + JSON.stringify(description), '---', '',
    '# ' + topic + ' · ' + label, '', description, '',
    '## 输入与口径', '',
    `使用 UTF-8 CSV。必填列为 ${key}、${metric}、observed_at。时间戳使用 ISO 8601 格式。保留来源文件名和行号。`,
    rule + '。', '', '## 操作', '', instructions,
    `判断规则为 ${metric} > ${threshold}。等于阈值属于正常。空值与负值归入待复核，禁止自动填零。`,
    '仅使用所给样本，在独立结果表中记录判断依据和原始数据。', '',
    '## 样例和预期结果', '', `| ${key} | ${metric} | observed_at | 状态 | 超出量（${unit}） |`,
    '| --- | ---: | --- | --- | ---: |',
  ]
  for (let row = 0; row < cases; row++) {
    const value = row === 0 ? threshold : row === 1 ? threshold + 1 : row % 7 === 0 ? null : (index * 17 + row * 5) % (2 * threshold + 1)
    const status = value === null ? '待复核' : value > threshold ? '超限' : '正常'
    const excess = value === null ? '—' : Math.max(0, value - threshold)
    lines.push(`| ${slug}-${pad(team)}-${pad(row)} | ${value ?? ''} | 2026-03-${String(1 + row % 28).padStart(2, '0')}T08:00:00Z | ${status} | ${excess} |`)
  }
  lines.push('', '## 交付检查', '', '输出处理后的明细表、异常清单和统计摘要。确认每条输入都有去向，抽查边界值和异常值，无法判定时记录原因。', '')
  return { name, text: lines.join('\n') }
}

async function writeFixture(file, text) {
  try { await writeFile(file, text, { flag: 'wx' }) }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    assert.equal(await readFile(file, 'utf8'), text, 'Fixture was edited, choose a fresh LOOM_BENCH_ROOT: ' + file)
  }
}

export async function generate() {
  const skills = Array.from({ length: count }, (_, index) => skillAt(index))
  for (let start = 0; start < count; start += 24) {
    await Promise.all(skills.slice(start, start + 24).map(async ({ name, text }) => {
      const directory = join(home, 'skills', name)
      await mkdir(directory, { recursive: true })
      await writeFixture(join(directory, 'SKILL.md'), text)
    }))
  }
  const rolesDir = join(home, 'roles')
  await mkdir(join(rolesDir, 'families'), { recursive: true })
  const graphs = []
  for (const [number, name, size] of [[1, 'A · 日常审阅', 20], [2, 'B · 跨部门复核', 100], [3, 'C · 缺失依赖', 10], [4, '订单履约流程', 5]]) {
    const members = skills.slice(0, size).map(skill => skill.name)
    if (number === 3) members[0] = 'bench-missing-input'
    const edges = members.flatMap((from, index) => dependencies[index % steps.length].map(target => ({
      from, to: members[index - index % steps.length + target],
    })))
    const id = 'bdee0000-0000-4000-8000-' + String(number).padStart(12, '0')
    const graph = { id, name, schema: 1, revision: 1, members, edges, conflicts: [], description: `性能测试 · ${size} 个节点` }
    const dir = number === 4 ? join(rolesDir, 'families') : rolesDir
    await writeFixture(join(dir, id + '.json'), JSON.stringify(graph, null, 2) + '\n')
    graphs.push(graph)
  }
  return { skills, graphs }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { skills } = await generate()
  console.log({ home, count, bytes: skills.reduce((sum, skill) => sum + Buffer.byteLength(skill.text), 0) })
}
