# Agent Note: Local storage and managed workspace retention

Status: proposed

English | [中文](2026-12-29-local-storage.zh.md)

## Problem

A user who wants to recover disk space needs to distinguish disposable caches from working files. A custom worktree can live under a cache directory. A repository with no Cherry sessions can still hold the only copy of a commit. An old list of eligible directories cannot authorize deleting newly eligible ones.

## Current behavior and evidence

Before this change, four lifecycle paths requested reclamation after removing session links. Purging trash could remove a clean checkout without a storage confirmation. The database regression cases in `WorkspaceEnvironmentService.test.ts` exercise single and bulk purge, workspace removal and agent deletion. An old checkout can still have recent session activity.

## Bounded context and domain model

A session references an environment by ID. The environment points to its provisioner and directory. A storage provider advertises roots and describes resources for a plugin. A managed repository may back several checkouts. A repository or empty orphan has a provider identity and path, independent of the set of confirmed environment IDs.

## Ownership and boundaries

Main owns references, path reservations, measurement and authorization. The renderer presents a snapshot and submits the user's selection. The active provider interprets on-disk state. Only the Git plugin interprets branches, ignored files, clone staging and checkout relationships.

## Invariants

Removing the last reference starts a full retention interval. It never authorizes disk deletion. Manual release cannot expand the selection. Unattended release requires a current policy, explicit plugin support, known idle activity and no local work. Missing or conflicting ownership prevents removal.

## Lifecycle, failure, and recovery

Purging a session records activity and removes the link in the same database transaction. The directory remains visible in storage. If a new session claims it during inspection, the locked release check blocks deletion. The next inspection reflects the new reference. A changed retention policy stops pending work. Failed candidates remain available for review or a later eligible run.

## Falsifiable assumptions and revisit conditions

A provider must identify its own resources and be able to check them again before removal. If two providers can claim the same target, keep removal blocked until a stable identity resolves the ambiguity. A provider unable to establish local activity must stay out of automatic cleanup.

## Alternatives considered

- A global rescan at batch execution could silently expand the selection. Revalidate the displayed subset instead.
- Inferring unattended support from an empty risk list would let older plugins silently ignore the stricter mode. Skip them until they opt in.
- Scanning arbitrary custom roots for orphans could offer unrelated directories for removal. Limit discovery to the default managed root.

## Proposal

1. In Data Settings, show a storage overview and per-category cache actions. Resolve protected paths in main for inspection and again at cleanup. Skip an indivisible target on overlap and report incomplete cleanup. Invalidate the old size after a clear if refresh fails.
2. Load detailed inventories on demand. Keep [derived workspace](../../implemented/architecture/2026-12-03-plugin-derived-workspaces.md) identity, session references and reservations in the host. Let the Git plugin declare which settings appear here, discover repositories and checkouts, describe branches and interpret Git metadata. Keep existing setting keys.
3. Restrict batch release to the safe environment IDs in the displayed snapshot and recheck references and risks under reservation. Explain that [ordinary Git cleanup](../../implemented/feature/2026-12-03-git-github-plugins.md) can remove ignored files. Require explicit confirmation for unregistered directories and unused repositories. Protect linked checkouts and in-progress clones. Warn about local-only work before removing a clone.
4. Schedule retention through JobManager. Default to off, with 7, 14, 30 or 90 days available. Require explicit support from the active provisioner. Preserve ignored files and skip uncertain activity. Invalidate pending admissions on policy changes or shutdown and drain in-flight work. Show failed preference writes.
5. Register lifecycle (`AgentWorkspaceProvisioner`), workspace storage (`AgentWorkspaceStorageProvider`) and repository storage (`AgentRepositoryStorageProvider`) independently. Preserve the lifecycle protocol and existing disk paths. The host aggregates roots and usage by plugin and provider identity, displays provider descriptions and rejects missing or ambiguous ownership at removal. Git owns discovery, risk checks, linked worktrees, clone locking and physical removal.
6. Purging one or many sessions and deleting a workspace only detach references. Keep the environment record and directory after the last reference disappears. This supersedes immediate reclamation in the derived workspace design. Explicitly confirmed release remains available. Manual batches and scheduled jobs share candidate validation and use `WorkspaceEnvironmentService.release` for the final checks under lock. With automatic cleanup off there is no implicit release. With it on, retention and safety checks must both pass.

## Compatibility and migration

Existing environment IDs, paths, preference keys and provisioning calls remain valid. Storage discovery is optional. Plugins can add either storage capability independently. Existing directories stay in place. Users who previously relied on immediate reclamation can release selected environments manually or enable retention.

## Acceptance criteria

- AC1 — Clearing application cache preserves nested managed work and reports skipped targets. A failed refresh does not restore cleared sizes. (verification: unit, renderer)
- AC2 — Opening the overview defers detailed inventory. Users can inspect environments and repositories and edit plugin-declared settings with existing values. (verification: unit, renderer)
- AC3 — Batch release cannot add candidates beyond the displayed set. Manual removals respect live references, clone staging and linked worktrees, and disclose local file risks. (verification: unit, renderer)
- AC4 — Retention skips unsupported providers, ignored files and recent work. A policy change during the final scan prevents release. A failed save is visible. (verification: unit, renderer)
- AC5 — Workspace plugins can operate without repository support. All providers contribute roots. Registration order, stale or mismatched ownership cannot route a deletion to another provider. (verification: unit)
- AC6 — Single and bulk session purges and workspace deletion preserve the last detached worktree until explicit release or an eligible scheduled sweep. (verification: database, unit)

## Risks

Git and the host update independently. Missing capabilities reduce available operations. Filesystem scans cannot freeze external writers. The last policy check precedes destructive dispatch and cannot undo a command already running.
