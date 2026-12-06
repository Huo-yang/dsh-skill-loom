<h1 align="center">dsh-skill-loom</h1>

<p align="center">Build roles visually in DSH Web by arranging skills and their prerequisites</p>

<p align="center">Save related skills and their dependencies as ability families you can reuse across roles</p>

<p align="center">Bind a role to a session to apply its persona and keep the skill context focused on skills whose dependencies are available</p>

<p align="center"><a href="https://www.npmjs.com/package/@huo-yang/dsh-skill-loom"><img src="https://img.shields.io/npm/v/@huo-yang/dsh-skill-loom" alt="npm version"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a> <img src="https://img.shields.io/badge/Node.js-22%2B-brightgreen" alt="Node.js 22 or later"></p>

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

## Features

- **Role editing.** Drag to add or remove skills and dependencies. Search the library, hover to inspect skills, and undo or redo changes. Drafts survive a refresh and take effect when saved.
- **Ability families.** Save frequently used skills and their dependencies as reusable subgraphs.
- **Session binding.** Choose a role when starting a conversation to apply its persona and available skill catalog.
- **Dependency health.** Missing skills appear red. Skills that depend on them directly or indirectly appear gray.
- **Agent-assisted editing.** The built-in Skill Loom Assistant can create or update roles and ability families and open the result beside the conversation.

## Compatibility

| Item | Requirement or verified scope |
| --- | --- |
| Node.js | 22 or later |
| DSH interface | Web profile |
| Verified host | DSH Web 0.2.2-rc.5 on Windows |

## Install

```powershell
dsh plugin --profile web add @huo-yang/dsh-skill-loom
dsh web
```

Restart DSH Web if it is already running, then open Skill Loom from the left navigation or a conversation’s right sidebar. For local installation, use the packaged plugin `.tgz`, not GitHub’s automatic Source code archives. For a version published on npm, download it on a connected machine with `npm pack @huo-yang/dsh-skill-loom@<version>`, then pass the file path in place of the package name.

## Quick start

1. **Build a role.** Create a role and drag skills from the library onto its root. Drop a skill onto another skill to connect them. Drag an existing node to the canvas removal zone to remove it.
2. **Reuse an ability family.** An ability family stores related skills and their dependencies. Drop one onto the role root or another skill to add missing nodes and edges. Existing skills are shared. Canvas nodes stay the same size; pan to see parts of the graph outside the viewport.
3. **Save and bind.** Graph changes stay in a draft with undo and redo until you save. Choose a role next to the composer when starting a DSH conversation. Once it starts, use the session header to see the active role, switch it, or restore the default. Switching is unavailable while the session is running. The role description appears in the UI. The persona you set in the upper-right canvas controls is injected into bound sessions.
4. **Inspect health.** Hover over a skill in the library to see its description and source, even before selecting a role. An empty source is shown as “Unknown”. Dependencies and membership appear once the current role or ability-family draft has a graph and plan ready. Red indicates a missing skill. Gray indicates a skill directly or indirectly blocked by a missing dependency. When the right pane is already on Skills → All or Included, clicking a skill on the role canvas highlights its matching row and scrolls it into view if needed. It never changes tabs or clears the search.

### Safe skill retirement (Loom only)

Red marks a skill that cannot be resolved, not a retired skill. Restore a file removed accidentally; use retirement to clean up after intentional removal. The **Retire** entry is shown only when catalog discovery is complete, no same-name skill resolves, and all recorded file paths are verified missing. Available skills, files still on disk, pathless entries, and incomplete discovery are not eligible. When a cached local catalog entry points to a removed file, Loom refreshes discovery before deciding and preserves any live same-name candidate.

Every saved role or ability family reference (including presets, dependency edges and conflicts) blocks retirement. Clean and save those graph edits, then inspect again. Draft edits do not count. A recorded missing skill remains listed after its last reference is removed, until explicitly retired.

Retirement never deletes `SKILL.md`, uninstalls providers or changes DSH/other applications. It prevents Loom from saving references to that exact skill name. Restore from the list before referencing it again; restoration does not make a missing skill available. Names span all same-name providers/scopes and remain retired when files reappear. The two bundled management skills cannot be retired. Reading, inspection and cleanup proposals do not write files.

`skill_retirement` supports `help/list/inspect/propose/retire/restore`. Writes require authorization for the named skill, `confirm=true` and a fresh snapshot `revision`. During skill iteration, an agent can inspect the named old skill, preview and save authorized dependency edits, then re-inspect and retire it without a Web click. UI and tools share backend validation. Copying, applying families, import-like saves and undo/redo cannot reintroduce retired references; rejected history restoration does not consume the stack. Missing anchors and red/gray dependency diagnostics are preserved on save.

`skill-retirement.json` in the roles directory stores flags and minimal known-skill metadata, never skill bodies. Read-only observations stay in memory. Successful explicit graph saves/deletions and retirement/restoration persist known names so they remain actionable after reference cleanup and catalog disappearance. Read-only observations of subsequently vanished, never-saved names are not guaranteed across restart; arbitrary unseen names cannot be enrolled.

All Loom graph writes and retirement share a directory lock and recheck the saved snapshot. Busy locks, corrupt/unreadable graphs or retirement state fail closed. Crash-left `.skill-loom-write-lock` directories are not stolen automatically; first verify that no writer is active before manual handling. No automatic data repair is performed. External JSON edits or older processes ignoring this lock are outside the concurrency guarantee. Graph and metadata files are not one atomic transaction. Each graph write first records `.skill-loom-pending-write.json`. An interrupted or partial write retains this marker and blocks graph reads, further writes and retirement checks; cleanup is never confirmed from incomplete state. Reconcile the recorded previous graph, intended metadata and actual files before manual handling; never just delete the marker or blindly retry. An ordinary failure clears the marker only when graph bytes are confirmed unchanged.

Pending-write recovery is an explicit offline operator procedure, not an automatic tool action: stop all writers, back up the marker and actual files, verify the target paths, restore the exact `previousGraph` and `previousMetadata` bytes, verify them, and move the marker to the backup only after reconciliation. Keep attempted-write backups. After restart the old references block retirement again; review and save cleanup before explicitly retiring. See [the recovery procedure](docs/ARCHITECTURE.md).

### Let DSH edit the graph

Create a role, drop the built-in orchestration family onto its root and save. Start a conversation with that role, then describe the role or family you want DSH to build.

> Create a role for reviewing project documentation. Check its skill prerequisites, save the result, and open Skill Loom in this conversation’s right sidebar so I can review it.

DSH uses `role_graph` for roles, `role_family` to create, update and reuse families, and `role_review` to open the saved graph in the current Web conversation. An open editor preserves your unsaved draft.

Role creation through `role_graph` and the Web API accepts an optional `description`, with the same whitespace normalization and 160-character limit as editing. Omission does not generate a summary. Lists, details and reloads preserve it.

The `role_family` tool supports explicit template deletion. First list/show the exact ID, revision and name; explain the template-only scope and obtain user confirmation. Then call `role_family({action:"delete",family:"<exact-id>",revision:1,confirm:true})` using the current positive integer revision the user reviewed. Display names, missing confirmation and invalid/stale revisions are rejected. Show the latest record after a conflict; never silently retry. Built-in presets cannot be deleted. Skill files and graphs already applied to roles remain unchanged, and those role references still block skill retirement.

## How DSH manages skills

Skill Loom builds on DSH's skill system rather than replacing its loader. DSH **discovers skills, resolves names by scope, shows a session catalog, and loads full instructions on demand**.

1. **Discovery.** The filesystem provider locates the project from the session's working directory and recognizes `<skill-name>/SKILL.md` and `<skill-name>.md`. Within a scope, the default filesystem precedence is project `.dsh/skills`, project `.agents/skills`, custom directories, the user's DSH skills directory, the user's Agents skills directory, then a bundled directory if configured. Plugins can also register non-filesystem providers.
2. **Resolution.** The `ctx.skills` registry combines host-wide skills with those on the current agent's scope chain. For a duplicate name, the nearest scope wins. Provider ranking only breaks ties within a scope, so a skill shown in the editor may not resolve in every session.
3. **Invocation.** When DSH's `skill` tool is available, the model sees the names and short descriptions of skills it can invoke, then uses the tool to load full instructions by name. A separate invocation setting controls whether the user can run a skill with `/skill-name`.

**What Loom changes.** When you bind a role, Loom checks its dependencies against the skills the target agent can resolve. Members with complete dependencies keep their original definitions. Loom shadows other discovered skills by name in that agent's scope, with both model and user invocation disabled. Unbinding removes the overrides. Loom does not rewrite skill files or change DSH's file, command, or network permissions.

For the version verified by this project, see the [DSH 0.2.2-rc.5 skill subsystem reference](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/subsystems/skills.md#provider-registry).

## Scope

Binding controls the skill catalog and named skill loading for that conversation. Healthy skills can be loaded on demand. Missing, blocked and excluded skills are omitted and cannot be loaded by the skill tool. If the agent has permission to read a skill file, it can still read that file with a file tool. DSH controls file, command and network permissions.

Roles, families and bindings live under `roles` in the DSH data directory. Unsaved graph drafts stay in the current browser.

## Development

```powershell
npm run check
npm pack --dry-run
```

[Contribution guide](CONTRIBUTING.md) · [Architecture](docs/ARCHITECTURE.md) · [Changelog](CHANGELOG.md)

## Uninstall

```powershell
dsh plugin --profile web remove @huo-yang/dsh-skill-loom
```

Restart DSH Web to apply the change. Uninstalling preserves roles, ability families, and binding records in the data directory.

## License

Released under the [MIT license](LICENSE).
