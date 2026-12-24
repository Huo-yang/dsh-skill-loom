import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { count, generate, home } from './bench-fixtures.mjs'
import { buildRetirementCatalog } from '../src/catalog.js'
import { createResource } from '../src/http.js'
import { createRetirement } from '../src/retirement.js'
import { installRole } from '../src/runtime.js'
import { RoleStore } from '../src/store.js'

// Use the CLI's own versions of Cordis and the DSH skill packages.
const cli = process.env.DSH_CLI_ROOT ?? (process.env.APPDATA && join(process.env.APPDATA, 'npm/node_modules/@deepseek-ai/dsh'))
assert(cli, 'Set DSH_CLI_ROOT to the installed @deepseek-ai/dsh package directory')
const require = createRequire(resolve(cli, 'package.json'))
const { Context } = require('@deepseek-ai/cordis')
const { createScope } = require('@deepseek-ai/dsh-scope')
const { SkillRegistry } = require('@deepseek-ai/dsh-skill')
const { FileSystemSkillProvider } = require('@deepseek-ai/dsh-skill-filesystem')
const fixtures = await generate()
const ctx = new Context()
const fiber = ctx.plugin(SkillRegistry)
await fiber.await()
const stop = ctx.skills.registerProvider(control => new FileSystemSkillProvider(ctx, control, {
  includeDefaultRoots: false, customSkillDirs: [join(home, 'skills')], watch: false,
}))
const measurements = {}
const mib = bytes => Number((bytes / 1024 / 1024).toFixed(2))
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
async function measure(label, run, samples = 1) {
  const times = [], cpuTimes = []
  const initial = process.memoryUsage()
  let result
  for (let i = 0; i < samples; i++) {
    const cpu = process.cpuUsage()
    const start = performance.now()
    result = await run()
    times.push(performance.now() - start)
    const usage = process.cpuUsage(cpu)
    cpuTimes.push((usage.user + usage.system) / 1000)
  }
  const current = process.memoryUsage()
  measurements[label] = {
    samples,
    wallMedianMs: Number(median(times).toFixed(2)),
    cpuMedianMs: Number(median(cpuTimes).toFixed(2)),
    cpuTotalMs: Number(cpuTimes.reduce((sum, time) => sum + time, 0).toFixed(2)),
    heapDeltaMiB: mib(current.heapUsed - initial.heapUsed),
    rssMiB: mib(current.rss),
  }
  return result
}

try {
  const snapshot = await measure('discovery', () => ctx.skills.snapshot())
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.skills.length, count)
  const byName = new Map(snapshot.skills.map(skill => [skill.name, skill]))
  const directory = join(home, 'roles')
  const store = new RoleStore(directory)
  const retirement = createRetirement({
    directory, stores: [{ kind: 'role', store }, { kind: 'family', store: new RoleStore(join(directory, 'families')) }],
    catalog: () => buildRetirementCatalog({ snapshot: options => ctx.skills.snapshot(options), agents: [] }),
  })
  const handler = createResource({
    store, retirement,
    catalog: async () => new Map((await ctx.skills.list()).map(skill => [skill.name, skill])),
    sessions: { list: async () => [], getRole: async () => undefined },
  })
  async function get(path) {
    const response = await handler(new Request('http://localhost/skill-loom/' + path))
    assert.equal(response.status, 200)
    return response.json()
  }
  const [picker, binding] = await measure('picker', () => Promise.all([
    get('roles?view=picker'), get('sessions?session=bench'),
  ]), 7)
  assert.equal(picker.roles.length, 3)
  assert.equal(binding.roleId, null)
  assert.equal(picker.skills, undefined)
  const editor = await measure('editor', () => get('roles?view=editor'), 7)
  assert.equal(editor.skills.filter(skill => skill.availability === 'available').length, count)
  const healthy = await get('roles/' + fixtures.graphs[0].id)
  assert.equal(healthy.plan.runtime.length, 20)
  const broken = await get('roles/' + fixtures.graphs[2].id)
  assert.deepEqual(broken.plan.red, ['bench-missing-input'])
  assert.equal(broken.plan.gray.length, 4)
  assert.equal(broken.plan.runtime.length, 5)

  const agent = {}
  const scope = createScope(ctx, agent)
  let invalidations = 0
  const unsubscribe = ctx.on('skills/change', () => { invalidations++ })
  const target = fixtures.skills.at(-1).name
  const options = { scope: agent }
  const generation = await measure('installRole', () => installRole({
    role: healthy.role, skills: scope.ctx.get('skills'), repo: byName, scopedProvider: true, strict: true,
  }))
  try {
    assert.equal(invalidations, 1)
    assert.equal(generation.shadowed.length, count - healthy.plan.runtime.length)
    const active = await ctx.skills.list(options)
    assert.deepEqual(active.filter(skill => skill.invocation.modelInvocable).map(skill => skill.name).sort(),
      [...healthy.plan.runtime].sort())
    const hidden = await ctx.skills.get(target, options)
    assert.equal(hidden.provider, 'skill-loom')
    assert.equal(hidden.invocation.modelInvocable, false)
    assert.equal(hidden.invocation.userInvocable, false)
    assert.equal((await ctx.skills.get(target)).invocation.modelInvocable, true)
    assert((await ctx.skills.get(healthy.plan.runtime[0], options)).content.length > 0)
  } finally {
    generation.dispose()
    unsubscribe()
  }
  assert.equal(invalidations, 2)
  assert((await ctx.skills.get(target, options)).content.length > 0)
  const blocked = installRole({
    role: broken.role, skills: scope.ctx.get('skills'), repo: byName, scopedProvider: true, strict: true,
  })
  try {
    assert.deepEqual([...blocked.runtime].sort(), [...broken.plan.runtime].sort())
    const visible = await ctx.skills.list(options)
    assert.deepEqual(visible.filter(skill => skill.invocation.modelInvocable).map(skill => skill.name).sort(),
      [...broken.plan.runtime].sort())
    for (const { name } of broken.plan.gray) {
      const hidden = await ctx.skills.get(name, options)
      assert.equal(hidden.invocation.modelInvocable, false)
      assert.equal(hidden.invocation.userInvocable, false)
    }
  } finally {
    blocked.dispose()
    await scope.dispose()
  }

  // Keep the old serial body-read workload as a baseline and validate every file.
  const exposed = new Set(healthy.plan.runtime)
  let bytes = 0
  async function verifyBody({ name, text }) {
    const skill = await ctx.skills.get(name)
    assert.equal(skill.description, byName.get(name).description)
    assert.equal(skill.content, text.slice(text.indexOf('\n---\n') + 5).trim(), name)
    bytes += Buffer.byteLength(skill.content)
  }
  await measure('legacyExcludedBodyReads', async () => {
    for (const fixture of fixtures.skills) if (!exposed.has(fixture.name)) await verifyBody(fixture)
  })
  for (const fixture of fixtures.skills) if (exposed.has(fixture.name)) await verifyBody(fixture)
  console.log(JSON.stringify({ count, bodyBytes: bytes, excluded: count - exposed.size, processPeakRssMiB: process.resourceUsage().maxRSS / 1024, measurements }))
} finally {
  await stop()
  await fiber.dispose()
}
