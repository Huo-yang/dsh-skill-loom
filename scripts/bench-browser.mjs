import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { count, home } from './bench-fixtures.mjs'

// Install playwright-core under .local/loom-bench to keep it out of the plugin.
const require = createRequire(join(home, 'package.json'))
const { chromium } = require('playwright-core')
const rate = Number(process.argv[3] ?? 4)
assert(Number.isFinite(rate) && rate >= 1)
const log = await readFile(join(home, 'server.log'), 'utf8')
const url = log.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0]
assert(url, 'Start the isolated Web profile and capture its startup URL in server.log')
const browser = await chromium.launch({ channel: process.env.LOOM_BROWSER ?? 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate })
  await page.addInitScript(() => {
    window.loomTasks = []
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.loomTasks.push(entry.duration)
    }).observe({ type: 'longtask' })
  })
  const errors = []
  page.on('pageerror', error => errors.push(error.name))
  const requests = []
  page.on('request', request => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/skill-loom/')) requests.push(path)
  })
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(row => [row.name, row.value]))
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  async function measure(action, run) {
    await frame()
    await page.evaluate(() => { window.loomTasks.length = 0 })
    console.log(JSON.stringify({ starting: action }))
    const before = await metrics()
    const start = performance.now()
    requests.length = 0
    await run()
    await frame()
    const elapsed = performance.now() - start
    const after = await metrics()
    const tasks = await page.evaluate(() => window.loomTasks.slice())
    console.log(JSON.stringify({
      count, rate, action, elapsedMs: Math.round(elapsed),
      mainThreadMs: Math.round(1000 * (after.TaskDuration - before.TaskDuration)),
      longTasks: tasks.length, longestMs: Math.max(0, ...tasks),
      blockingMs: Math.round(tasks.reduce((sum, duration) => sum + Math.max(0, duration - 50), 0)),
      heapMiB: Math.round(after.JSHeapUsedSize / 1048576),
      cards: await page.locator('[data-skill-name]').count(),
      nodes: await page.locator('*').count(), requests: requests.length,
    }))
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const button = name => page.getByRole('button', { name, exact: true }).first()
  const picker = page.locator('.loom-session-role .loom-option').first()
  await picker.waitFor()
  const welcome = button('继续')
  const close = button('关闭')
  await welcome.or(close).first().waitFor({ timeout: 10000 }).catch(error => {
    if (error.name !== 'TimeoutError') throw error
  })
  if (await welcome.isVisible()) {
    await welcome.click()
    await close.waitFor()
  }
  if (await close.isVisible()) await close.click()
  page.setDefaultTimeout(30000)
  const role = page.locator('.loom-session-role-menu').getByText('A · 日常审阅', { exact: true })
  await measure('openPicker', async () => {
    await picker.click()
    await role.waitFor()
  })
  await page.keyboard.press('Escape')
  const list = page.locator('[aria-label="技能列表"][role="region"]')
  await measure('openEditor', async () => {
    await button('技能编排').click()
    await list.locator('[data-skill-name]').first().waitFor()
    await page.locator('.loom-option-label').filter({ hasText: 'A · 日常审阅' }).first().waitFor()
  })
  const cards = list.locator('[data-skill-name]')
  assert(await cards.count() < 60, 'Too many mounted cards')
  assert(await list.evaluate(element => element.scrollHeight) >= 40 * count, 'Incomplete skill list')
  const search = page.locator('input[type="search"]').first()
  await measure('filterAndRestore', async () => {
    await search.fill('bench-orders-collect-001')
    await list.locator('[data-skill-name="bench-orders-collect-001"]').waitFor()
    assert.equal(await cards.count(), 1)
    await search.fill('')
    await list.locator('[data-skill-name]').nth(5).waitFor()
  })
  await measure('scroll', async () => {
    await list.evaluate(async element => {
      for (let i = 0; i < 30; i++) {
        element.scrollTop = (element.scrollHeight - element.clientHeight) * i / 29
        await new Promise(resolve => requestAnimationFrame(resolve))
      }
    })
  })
  // An offscreen skill must still be locatable from the graph after scrolling.
  const target = 'bench-orders-collect-001'
  const row = list.locator('[data-skill-name="' + target + '"]')
  const node = page.locator('[data-loom-drop-node="' + target + '"]')
  assert.equal(await row.count(), 0)
  await node.click()
  await row.waitFor()
  assert.equal(await row.getAttribute('data-selected'), 'true')
  assert(await row.evaluate(element => {
    const bounds = element.getBoundingClientRect()
    const parent = element.closest('[role="region"]').getBoundingClientRect()
    return bounds.top >= parent.top - 1 && bounds.bottom <= parent.bottom + 1
  }))
  await row.focus()
  await page.keyboard.press('Tab')
  assert(await list.evaluate(element => element.contains(document.activeElement)))
  const box = await row.boundingBox()
  assert(box)
  await measure('dragAcrossScroll', async () => {
    await page.mouse.move(box.x + 15, box.y + 15)
    await page.mouse.down()
    await page.mouse.move(box.x + 100, box.y + 15, { steps: 10 })
    const ghost = page.locator('.loom-drag-card')
    await ghost.waitFor()
    await list.evaluate(element => { element.scrollTop = 0 })
    await frame()
    await page.mouse.move(box.x + 140, box.y + 15)
    assert(await ghost.isVisible())
    await page.mouse.up()
    await ghost.waitFor({ state: 'detached' })
  })
  await page.mouse.move(0, 0)
  await measure('idle5s', () => page.waitForTimeout(5000))
  await measure('newChatToPicker', async () => {
    await button('新建会话').click()
    await picker.waitFor()
    await picker.click()
    await role.waitFor()
  })
  const menu = page.locator('.loom-session-role-menu')
  const selected = picker.locator('.loom-option-label')
  async function chooseRole(label, action) {
    const [response] = await Promise.all([
      page.waitForResponse(reply => reply.request().method() === 'POST'
        && new URL(reply.url()).pathname === '/skill-loom/sessions/' + action, { timeout: 15000 }),
      menu.getByText(label, { exact: true }).click(),
    ])
    assert.equal(response.status(), 200)
    await selected.filter({ hasText: label }).waitFor()
  }
  if (await menu.locator('button[title="默认角色"]').getAttribute('aria-pressed') === 'false') {
    await chooseRole('默认角色', 'unbind')
    await picker.click()
  }
  await measure('bindRole', () => chooseRole('A · 日常审阅', 'bind'))
  await measure('switchRole', async () => {
    await picker.click()
    await chooseRole('C · 缺失依赖', 'bind')
  })
  await measure('unbindRole', async () => {
    await picker.click()
    await chooseRole('默认角色', 'unbind')
  })
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
