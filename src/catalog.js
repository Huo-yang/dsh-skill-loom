/**
 * The orchestration view of the skill repository.
 *
 * DSH layers skills: the global provider set plus, per agent, whatever that
 * agent's preset mounts. A role editor must see all of it — never just one
 * layer — or it will report a preset-mounted skill as missing and drop its
 * anchor on the next save.
 *
 * Two callers need this and they resolve the agent differently: the HTTP read
 * path has no agent at all, and the write path (an action dispatched from the
 * page) has none either, while the agent tool path does. The rule is therefore:
 * union the global layer with every live agent scope, and additionally the
 * caller's own scope when it has one.
 *
 * @module dsh-skill-loom/catalog
 */

import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

/**
 * Build the union view.
 * @param {object} deps - injected seams.
 * @param {(options: object) => Promise<Array<object>>} deps.list - `ctx.skills.list`.
 * @param {Iterable<object>} [deps.agents] - live agents whose scopes to include.
 * @param {object} [deps.agent] - the calling agent, if any.
 * @param {object} [deps.base] - extra lookup options, e.g. `{ cwd }`.
 * @param {(scope: object) => string | undefined} [deps.cwdOf] - workspace of each live agent.
 * @param {(name: string) => void} [deps.onError] - scope failure observer.
 * @returns {Promise<Map<string, object>>} skills by name; the global layer wins.
 */
export async function buildCatalog({ list, agents, agent, base = {}, cwdOf, onError }) {
  const byName = new Map((await list(base)).map(skill => [skill.name, skill]))

  const scopes = new Set(agents)
  if (agent !== undefined) scopes.add(agent)

  for (const scope of scopes) {
    let skills
    try {
      // DSH keys its snapshot cache by both scope and working directory.
      const cwd = base.cwd ?? cwdOf?.(scope)
      skills = await list(cwd === undefined ? { ...base, scope } : { ...base, cwd, scope })
    } catch (error) {
      // A shutting-down agent must not break the view.
      onError?.(error)
      continue
    }
    for (const skill of skills) {
      // Global wins: an agent-scoped shadow must not make a real skill look absent.
      if (!byName.has(skill.name)) byName.set(skill.name, skill)
    }
  }

  return byName
}

/** A missing path is positive evidence; unreadable paths are not. */
export async function skillFileStatus(path) {
  try { return (await stat(path)).isFile() ? 'file' : 'other' }
  catch (error) { return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'missing' : 'unknown' }
}

/**
 * DSH snapshots expose winners, including runtime shadows, and may be cached
 * even when complete. A missing winner can mask a live lower-ranked candidate.
 * Recollect all views once on stale-file evidence before accepting absence.
 */
export async function buildRetirementCatalog({ snapshot, agents, caller, cwdOf, invalidate }) {
  const options = [{}]
  const workspaces = new Set()
  let allViews = true
  const scopes = new Set(agents)
  if (caller !== undefined) scopes.add(caller)
  for (const scope of scopes) {
    try {
      const cwd = cwdOf(scope)
      if (cwd !== undefined && !workspaces.has(cwd)) {
        workspaces.add(cwd)
        // An agent's layered winner can mask a real project skill.
        options.push({ cwd })
      }
      options.push(cwd === undefined ? { scope } : { scope, cwd })
    } catch { allViews = false }
  }

  async function observe() {
    const repo = new Map(), uncertain = new Set(), files = new Map(), evidence = []
    let complete = allViews
    let stale = false
    for (const view of options) {
      let result
      try { result = await snapshot(view) }
      catch { complete = false; continue }
      if (result.complete !== true) complete = false
      // Bound filesystem concurrency while preserving scope and winner order.
      const batchSize = 16
      for (let offset = 0; offset < result.skills.length; offset += batchSize) {
        const batch = result.skills.slice(offset, offset + batchSize)
        const checked = await Promise.all(batch.map(async skill => {
          const shadow = skill.provider === 'skill-loom'
            && skill.invocation?.modelInvocable === false && skill.invocation?.userInvocable === false
          const absolute = typeof skill.path === 'string' && isAbsolute(skill.path)
          // Providers with their own skill body need no filesystem evidence.
          const fileBacked = absolute && (shadow || skill.provider === 'filesystem'
            || (skill.source !== 'runtime' && !['url', 'opaque'].includes(skill.resourceBase?.kind)))
          if (fileBacked && !files.has(skill.path)) files.set(skill.path, skillFileStatus(skill.path))
          const status = fileBacked ? await files.get(skill.path) : undefined
          return { skill, shadow, fileBacked, status }
        }))
        for (const { skill, shadow, fileBacked, status } of checked) {
          evidence.push([skill.name, skill])
          if (!shadow && (status === 'file' || (!fileBacked && skill.provider !== 'filesystem'))) {
            if (!repo.has(skill.name)) repo.set(skill.name, skill)
          } else {
            uncertain.add(skill.name)
            if (status === 'missing' && !shadow) stale = true
          }
        }
      }
    }
    return { repo, uncertain, complete, stale, evidence }
  }

  const first = await observe()
  if (!first.stale || !invalidate) return first
  invalidate()
  const refreshed = await observe()
  return { ...refreshed, evidence: [...first.evidence, ...refreshed.evidence] }
}
