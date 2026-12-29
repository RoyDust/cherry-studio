import path from 'node:path'

import { application } from '@application'
import {
  agentWorkspaceStorageProviderToken,
  agentRepositoryStorageProviderToken
} from '@cherrystudio/plugin-sdk/server/agent'
import { containsResolvedPath, resolvePathVariantsSafe } from '@data/services/AgentWorkspaceEnvironmentService'
import { loggerService } from '@logger'

const logger = loggerService.withContext('StorageRoots')

function absolute(root: string) {
  if (!path.isAbsolute(root) || path.resolve(root) === path.parse(root).root)
    throw new Error('Expected an absolute storage directory')
  return path.resolve(root)
}

function distinct(paths: string[]) {
  return [...new Set(paths)].sort()
}

export async function resolveStorageRoots() {
  const registry = application.get('PluginRegistryService')
  const environments = registry.getProviderEntries(agentWorkspaceStorageProviderToken)
  const repositories = registry.getProviderEntries(agentRepositoryStorageProviderToken)
  const [envResults, repoResults] = await Promise.all([
    Promise.allSettled(
      environments.map(async ({ pluginId, provider }) => {
        const roots = await registry.runPluginOperation(pluginId, (ctx) => provider.getRoots(ctx))
        return {
          kind: 'workspace' as const,
          pluginId,
          provider,
          root: absolute(roots.defaultEnvironmentsRoot),
          active: absolute(roots.activeEnvironmentsRoot)
        }
      })
    ),
    Promise.allSettled(
      repositories.map(async ({ pluginId, provider }) => {
        const root = await registry.runPluginOperation(pluginId, (ctx) => provider.getRoot(ctx))
        return { kind: 'repository' as const, pluginId, provider, root: absolute(root) }
      })
    )
  ])
  const errors = [...envResults, ...repoResults].filter((x) => x.status === 'rejected')
  for (const failure of errors) logger.warn('Storage provider root unavailable', { error: failure.reason })
  const workspaces = envResults.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
  const repos = repoResults.flatMap((x) => (x.status === 'fulfilled' ? [x.value] : []))
  // Preserve old locations for accounting and cache protection, never as authority for deletion.
  const defaultWorktreesRoots = distinct([
    application.getPath('feature.plugins.user_assets.worktrees'),
    ...workspaces.map((x) => x.root)
  ])
  const reposRoots = distinct([application.getPath('feature.plugins.user_assets.repos'), ...repos.map((x) => x.root)])
  return {
    workspaces,
    repos,
    complete: errors.length === 0,
    defaultWorktreesRoots,
    reposRoots,
    activeRoots: workspaces.length ? distinct(workspaces.map((x) => x.active)) : defaultWorktreesRoots,
    repositoryRoots: repos.length ? distinct(repos.map((x) => x.root)) : reposRoots
  }
}

type StorageRoots = Awaited<ReturnType<typeof resolveStorageRoots>>

/** The directory must belong to exactly one live provider across both domains. */
export function storageOwner(roots: StorageRoots, targetPath: string) {
  if (!roots.complete || !path.isAbsolute(targetPath)) return
  const target = resolvePathVariantsSafe(targetPath)
  if (!target.canonical) return
  const entries = [...roots.workspaces, ...roots.repos]
  const owners = entries.filter((entry) => {
    const root = resolvePathVariantsSafe(entry.root)
    return root.canonical && containsResolvedPath(root, target) && !containsResolvedPath(target, root)
  })
  if (owners.length !== 1) return
  const [owner] = owners
  if (entries.some((entry) => entry !== owner && containsResolvedPath(target, resolvePathVariantsSafe(entry.root))))
    return
  // A custom root can veto removal even though it never authorizes orphan discovery.
  for (const entry of roots.workspaces) {
    const active = resolvePathVariantsSafe(entry.active)
    if (containsResolvedPath(target, active) || (entry !== owner && containsResolvedPath(active, target))) return
  }
  return owner
}
