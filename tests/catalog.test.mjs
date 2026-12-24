import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildCatalog, buildRetirementCatalog } from '../src/catalog.js'

const summary = name => ({ name, description: name.toUpperCase() })

/**
 * Fake `ctx.skills.list`: no scope -> global layer, scope -> that agent's extra
 * skills. Global wins on collisions by construction.
 */
function fakeList({ global = [], scopes = {}, failing = new Set() } = {}) {
  return async options => {
    if (options?.scope === undefined) return global.map(summary)
    const key = String(options.scope)
    if (failing.has(key)) throw new Error(`scope ${key} unavailable`)
    return (scopes[key] ?? []).map(summary)
  }
}

test('without scopes the view is the global layer', async () => {
  const view = await buildCatalog({ list: fakeList({ global: ['a', 'b'] }) })
  assert.deepEqual([...view.keys()].sort(), ['a', 'b'])
})

test('an agent scope adds preset-mounted skills', async () => {
  const view = await buildCatalog({
    list: fakeList({ global: ['a'], scopes: { agent1: ['dsh-doc'] } }),
    agent: 'agent1',
  })
  assert.deepEqual([...view.keys()].sort(), ['a', 'dsh-doc'])
})

test('every live agent scope is included when no agent is given', async () => {
  const view = await buildCatalog({
    list: fakeList({ global: ['a'], scopes: { agent1: ['x'], agent2: ['y'] } }),
    agents: ['agent1', 'agent2'],
  })
  assert.deepEqual([...view.keys()].sort(), ['a', 'x', 'y'])
})

test('the global layer wins a name collision', async () => {
  const list = async options => (options?.scope === undefined
    ? [{ name: 'a', description: 'real' }]
    : [{ name: 'a', description: 'shadow' }])
  const view = await buildCatalog({ list, agent: 'agent1' })
  assert.equal(view.get('a').description, 'real')
})

test('a failing scope is skipped instead of breaking the view', async () => {
  const errors = []
  const view = await buildCatalog({
    list: fakeList({ global: ['a'], scopes: { bad: [], good: ['b'] }, failing: new Set(['bad']) }),
    agents: ['bad', 'good'],
    onError: error => errors.push(error.message),
  })
  assert.deepEqual([...view.keys()].sort(), ['a', 'b'])
  assert.equal(errors.length, 1)
})

test('base options reach every lookup', async () => {
  const seen = []
  const list = async options => {
    seen.push(options)
    return []
  }
  await buildCatalog({ list, agent: 'agent1', base: { cwd: '/w' } })
  assert.deepEqual(seen, [{ cwd: '/w' }, { cwd: '/w', scope: 'agent1' }])
})

test('retirement retains opaque same-name candidates across scopes and sees unscoped project alternatives', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-catalog-copies-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'SKILL.md')
  const missing = { name: 'same', path: file, provider: 'filesystem' }
  const remote = { name: 'same', provider: 'remote', resourceBase: { kind: 'url', url: 'https://example.test/skill' } }
  const scoped = {}
  const lookup = args => buildRetirementCatalog({
    snapshot: async ({ scope, cwd }) => ({ complete: true, skills: scope ? [remote] : cwd ? [missing] : [] }),
    agents: [scoped], cwdOf: () => dir, ...args,
  })
  const without = await lookup()
  assert.equal(without.repo.get('same'), remote)
  assert.equal(without.uncertain.has('same'), true)
  await writeFile(file, 'Local alternative')
  const present = await lookup()
  assert.equal(present.repo.get('same'), missing)
  assert.equal(present.uncertain.has('same'), false)
})

test('retirement fails closed for a remaining stale winner, a shadow, or an unstatable file', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'loom-catalog-unknown-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const looping = join(dir, 'loop.md')
  try { await symlink(looping, looping) }
  catch (error) {
    // Windows may require Developer Mode to create symlinks.
    if (process.platform !== 'win32' || !['EPERM', 'EACCES'].includes(error.code)) throw error
    await mkdir(looping)
  }
  const stale = { name: 'stale', provider: 'filesystem', path: join(dir, 'absent.md') }
  const shadow = { name: 'shadow', provider: 'skill-loom', path: stale.path,
    invocation: { modelInvocable: false, userInvocable: false } }
  const unreadable = { name: 'unreadable', provider: 'filesystem', path: looping }
  let refreshes = 0
  const observed = await buildRetirementCatalog({
    snapshot: async () => ({ complete: true, skills: [stale, shadow, unreadable] }),
    cwdOf: () => undefined, invalidate: () => refreshes++,
  })
  assert.equal(refreshes, 1)
  assert.equal(observed.repo.size, 0)
  assert.deepEqual([...observed.uncertain].sort(), ['shadow', 'stale', 'unreadable'])
})

test('a repeated agent uses one workspace-aware lookup, with explicit cwd taking priority', async () => {
  const agent = {}
  const lookups = []
  const options = {
    agents: [agent], agent,
    cwdOf: () => '/workspace',
    list: async view => { lookups.push(view); return [] },
  }
  await buildCatalog(options)
  await buildCatalog({ ...options, base: { cwd: '/other' } })
  assert.deepEqual(lookups, [
    {}, { scope: agent, cwd: '/workspace' },
    { cwd: '/other' }, { scope: agent, cwd: '/other' },
  ])
})
