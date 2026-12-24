import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir, rename, unlink, writeFile, rmdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

// Isolated experiment only. Never let mutation probes touch the live Web fixture.
process.env.LOOM_BENCH_ROOT = fileURLToPath(new URL('../.local/loom-watch/', import.meta.url))
const { count, generate, home } = await import('./bench-fixtures.mjs')
const mode = process.argv[3] ?? 'default'
assert(['default', 'off', 'poll', 'native', 'incremental'].includes(mode))
const cli = process.env.DSH_CLI_ROOT ?? (process.env.APPDATA && join(process.env.APPDATA, 'npm/node_modules/@deepseek-ai/dsh'))
assert(cli, 'Set DSH_CLI_ROOT to the installed @deepseek-ai/dsh directory')
const require = createRequire(resolve(cli, 'package.json'))
const { Context } = require('@deepseek-ai/cordis')
const { SkillRegistry } = require('@deepseek-ai/dsh-skill')
const { FileSystemSkillProvider } = require('@deepseek-ai/dsh-skill-filesystem')
await generate()
const root = join(home, 'skills')
const ctx = new Context()
const fiber = ctx.plugin(SkillRegistry)
await fiber.await()
let scans = 0
let invalidations = 0
let listener, timer, provider
const dirty = new Set()
let index, singleReads = 0

// One fixed fixture root only. Unknown paths, missing files and bursts fall back
// to full discovery. Keep only summaries, never retain the loaded body.
async function list(options) {
  if (mode === 'incremental') {
    const path = dirty.size === 1 ? dirty.values().next().value : null
    dirty.clear()
    const candidate = index?.get(path)
    if (candidate) {
      singleReads++
      const loaded = await provider.get(candidate, options)
      if (loaded) {
        const { content, ...summary } = loaded
        index.set(path, { ...summary, rank: candidate.rank, locator: candidate.locator })
        return [...index.values()]
      }
    }
  }
  scans++
  const entries = await provider.list(options)
  if (mode === 'incremental') {
    index = Array.isArray(entries) ? new Map(entries.map(item => [item.locator.path, item])) : undefined
  }
  return entries
}
const stop = ctx.skills.registerProvider(control => {
  provider = new FileSystemSkillProvider(ctx, control, {
    includeDefaultRoots: false, customSkillDirs: [root],
    watch: mode === 'default' || mode === 'poll', watchUsePolling: mode === 'poll',
  })
  if (mode === 'native' || mode === 'incremental') {
    // Prototype limited to an existing, local, non-symlinked directory on Windows.
    listener = watch(root, { recursive: true }, (event, filename) => {
      const parts = filename?.split(/[\\/]/)
      if (filename && !(parts.length === 1 && (event === 'rename' || /\.md$/i.test(filename))) &&
          !(parts.length === 2 && /^skill\.md$/i.test(parts[1]))) return
      if (mode === 'incremental') dirty.add(filename ? join(root, filename) : null)
      clearTimeout(timer)
      timer = setTimeout(control.invalidate, 200)
    })
  }
  return {
    name: provider.name,
    list,
    get: (candidate, options) => provider.get(candidate, options),
  }
})
const unsubscribe = ctx.on('skills/change', () => { invalidations++ })
const result = { count, mode }
const resources = () => {
  const types = process.getActiveResourcesInfo()
  return {
    events: types.filter(type => type === 'FSEventWrap').length,
    polls: types.filter(type => type === 'StatWatcher').length,
    rssMiB: Math.round(process.memoryUsage.rss() / 1048576),
  }
}
async function timedSnapshot(options) {
  const start = performance.now()
  const snapshot = await ctx.skills.snapshot(options)
  assert(snapshot.complete)
  return { ms: Math.round(performance.now() - start), skills: snapshot.skills }
}
const name = 'bench-probe-' + randomUUID()
const dir = join(root, name)
const file = join(dir, 'SKILL.md')
const temp = join(dir, 'staging.tmp')
const body = version => `---\nname: ${name}\ndescription: Version ${version}\n---\nRead the sample and return revision ${version}.\n`
async function change(label, operation, version) {
  const start = performance.now()
  const initial = invalidations, before = scans
  await operation()
  const deadline = start + (mode === 'off' ? 700 : 5000)
  while (initial === invalidations && performance.now() < deadline) await wait(20)
  const detectedMs = initial === invalidations ? null : Math.round(performance.now() - start)
  // Allow separate directory and file events to settle before timing a rebuild.
  if (detectedMs !== null) await wait(400)
  const snapshot = await timedSnapshot()
  const found = snapshot.skills.find(entry => entry.name === name)
  const current = version === null ? !found : found?.description === 'Version ' + version
  const notifications = invalidations - initial
  if (!current && mode === 'off') {
    // Re-prime the baseline between independent no-watcher mutation tests.
    provider.observeHostMutation(file)
    const forced = await timedSnapshot()
    assert.equal(forced.skills.find(entry => entry.name === name)?.description,
      version === null ? undefined : 'Version ' + version)
  }
  if (mode !== 'off') {
    assert(current, label + ' stale summary')
    if (found) assert.equal((await ctx.skills.get(name)).content, 'Read the sample and return revision ' + version + '.')
  }
  result[label] = { detectedMs, refreshMs: snapshot.ms, current, fullScans: scans - before, invalidations: notifications }
}
try {
  const first = await timedSnapshot()
  assert.equal(first.skills.length, count)
  result.coldMs = first.ms
  result.warmMs = (await timedSnapshot()).ms
  result.resources = resources()
  const idle = process.cpuUsage()
  await wait(3000)
  const cpu = process.cpuUsage(idle)
  result.idleCpuMs3s = Math.round((cpu.user + cpu.system) / 1000)
  result.initialScans = scans
  if (process.argv.includes('--cache')) {
    const a = {}, b = {}
    const cwd = home
    const views = [{ scope: a, cwd }, { scope: a, cwd }, { scope: a }, { scope: b, cwd }]
    result.views = []
    for (const view of views) {
      const before = scans
      const { ms } = await timedSnapshot(view)
      result.views.push({ ms, scans: scans - before })
    }
    const before = scans
    await Promise.all([timedSnapshot({ cwd }), timedSnapshot({ cwd })])
    result.concurrentColdScans = scans - before
  }
  await change('add', async () => {
    await mkdir(dir)
    await writeFile(file, body(1), { flag: 'wx' })
  }, 1)
  await change('edit', () => writeFile(file, body(2)), 2)
  await change('replace', async () => {
    await writeFile(temp, body(3), { flag: 'wx' })
    await rename(temp, file)
  }, 3)
  await change('remove', () => unlink(file), null)
  result.scans = scans
  result.singleReads = singleReads
  console.log(JSON.stringify(result))
} finally {
  clearTimeout(timer)
  listener?.close()
  unsubscribe()
  await stop()
  await provider.dispose()
  await fiber.dispose()
  for (const path of [file, temp]) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error })
  await rmdir(dir).catch(error => { if (error.code !== 'ENOENT') throw error })
}
