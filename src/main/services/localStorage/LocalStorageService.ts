import path from 'node:path'

import { application } from '@application'
import {
  agentWorkspaceEnvironmentService,
  type AgentWorkspaceEnvironmentDetail,
  containsResolvedPath,
  resolvePathVariantsSafe
} from '@data/services/AgentWorkspaceEnvironmentService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'
import { loggerService } from '@logger'
import { workspaceEnvironmentService } from '@main/ai/agents/WorkspaceEnvironmentService'
import { cacheCleanupService, measurePaths } from '@main/services/cacheCleanup'
import type {
  LocalStorageCategoryUsage,
  LocalStorageClonedRepo,
  LocalStorageCompleteness,
  LocalStorageEnvironmentsSnapshot,
  LocalStorageEnvironmentStatus,
  LocalStorageManagedEnvironment,
  LocalStorageOrphanDirectory,
  LocalStorageOverview
} from '@shared/types/localStorage'
import { Semaphore } from '@shared/utils/async'

import { inspectEnvironmentPathStatus } from './environmentActivity'
import { storageClaims, overlapsClaims } from './storageClaims'
import { resolveStorageRoots, storageOwner } from './storageRoots'

const logger = loggerService.withContext('LocalStorageService')

type ResolvedPathVariants = ReturnType<typeof resolvePathVariantsSafe>
const ENV_INSPECT_CONCURRENCY = 4
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const semaphore = new Semaphore(limit)
  return Promise.all(items.map((item) => semaphore.runExclusive(() => worker(item))))
}

function usage(bytes: number, issueCount: number): Omit<LocalStorageCategoryUsage, 'key'> {
  const partial = issueCount > 0
  return {
    bytes: partial && bytes === 0 ? null : bytes,
    completeness: partial ? 'partial' : 'complete'
  }
}

function sumUsage(...parts: Omit<LocalStorageCategoryUsage, 'key'>[]) {
  return usage(
    parts.reduce((total, part) => total + (part.bytes ?? 0), 0),
    parts.filter((part) => part.completeness === 'partial').length
  )
}

export class LocalStorageService {
  async inspectOverview(): Promise<LocalStorageOverview> {
    const filesName = path.basename(application.getPath('feature.files.data'))
    const db = path.basename(application.getPath('app.database.file'))
    const dbFiles = new Set([db, db + '-wal', db + '-shm', db + '-journal'])
    const files = { bytes: 0, issues: 0 }
    const database = { bytes: 0, issues: 0 }
    const appDataDir = application.getPath('app.userdata.data')
    const runtimeDir = application.getPath('app.userdata.runtime')
    const runtimeModelsDir = application.getPath('app.userdata.runtime.models')
    const toolchainDir = application.getPath('app.userdata.toolchain')
    const traceDir = application.getPath('feature.trace')
    const miseCacheDir = application.getPath('feature.binary.data.cache')
    const npmCacheDir = application.getPath('feature.binary.data.npm_cache')
    const aubeCacheDir = application.getPath('feature.binary.data.aube_metadata_cache')
    const homePath = application.getPath('sys.home')
    const ovmsDir = application.getPath('feature.ovms')
    const ovmsModelsDir = application.getPath('feature.ovms.models')
    const { defaultWorktreesRoots, activeRoots, reposRoots, repositoryRoots } = await resolveStorageRoots()
    const activePaths = agentWorkspaceEnvironmentService.listActivePaths()
    const defaultWorktreesRootVariantsList = defaultWorktreesRoots.map((root) => resolvePathVariantsSafe(root))

    const worktreeTargets = defaultWorktreesRoots.map((root, index) => ({
      item: `worktrees_root:${index}`,
      path: root
    }))
    for (const envPath of activePaths) {
      const envVariants = resolvePathVariantsSafe(envPath)
      const insideAnyDefaultRoot =
        envVariants.canonical &&
        defaultWorktreesRootVariantsList.some((rootVariants) => containsResolvedPath(rootVariants, envVariants))
      if (!insideAnyDefaultRoot) {
        worktreeTargets.push({ item: `worktree:${envPath}`, path: envPath })
      }
    }

    // Exclude active/default worktree destinations from all other categories so custom roots are never double-counted.
    const worktreeExcludedPaths = new Set(worktreeTargets.map((target) => path.resolve(target.path)))

    const storageExcludedPaths = new Set([...worktreeExcludedPaths, ...reposRoots])
    const diskPromise = application
      .get('StorageMonitorService')
      .refreshHealth()
      .then((health) => ({
        freeBytes: health.checkedAt > 0 ? health.freeBytes : null
      }))
      .catch((error: unknown) => {
        logger.warn('Failed to refresh disk space health', { error })
        return { freeBytes: null }
      })

    const [
      disk,
      worktreesMeasure,
      reposMeasure,
      appDataMeasure,
      localModelsMeasure,
      toolchain,
      runtime,
      ovms,
      cacheInspection
    ] = await Promise.all([
      diskPromise,
      measurePaths(worktreeTargets),
      measurePaths(
        reposRoots.map((root, index) => ({
          item: `repos_root:${index}`,
          path: root,
          excludedPaths: worktreeExcludedPaths
        }))
      ),
      measurePaths([
        {
          item: 'app_data',
          path: appDataDir,
          excludedPaths: storageExcludedPaths,
          // Classify immediate children during the existing walk, including SQLite sidecars.
          onEntry(name, size) {
            const part = name === filesName ? files : dbFiles.has(name) ? database : undefined
            if (part) {
              part.bytes += size.bytes
              part.issues += size.issues.length
            }
          }
        }
      ]),
      measurePaths([
        { item: 'runtime_models', path: runtimeModelsDir, excludedPaths: storageExcludedPaths },
        { item: 'ovms_models', path: ovmsModelsDir, excludedPaths: storageExcludedPaths }
      ]),
      measurePaths([
        {
          item: 'toolchain',
          path: toolchainDir,
          excludedPaths: new Set([
            path.resolve(miseCacheDir),
            path.resolve(npmCacheDir),
            path.resolve(aubeCacheDir),
            ...storageExcludedPaths
          ])
        }
      ]),
      measurePaths([
        {
          item: 'runtime',
          path: runtimeDir,
          excludedPaths: new Set([path.resolve(runtimeModelsDir), path.resolve(traceDir), ...storageExcludedPaths])
        }
      ]),
      measurePaths([
        {
          item: 'ovms_tools',
          path: ovmsDir,
          excludedPaths: new Set([path.resolve(ovmsModelsDir), ...storageExcludedPaths])
        }
      ]),
      cacheCleanupService.inspectWithOverlap(['normal_cache', 'site_data', 'orphaned_data', 'logs', 'legacy_v1'], {
        excludedPaths: storageExcludedPaths
      })
    ])

    let cacheBytes = 0
    let cacheIssueCount = 0
    for (const entry of cacheInspection.results) {
      if (entry.size.bytes === null || entry.size.completeness === 'partial') cacheIssueCount += 1
      if (entry.size.bytes !== null) cacheBytes += entry.size.bytes
    }
    const otherBytes = appDataMeasure.bytes - database.bytes - files.bytes
    const otherOverlap = cacheInspection.appDataOverlapBytes - cacheInspection.filesOverlapBytes
    const breakdown = {
      database: usage(database.bytes, database.issues),
      files: usage(Math.max(0, files.bytes - cacheInspection.filesOverlapBytes), files.issues),
      other: usage(
        Math.max(0, otherBytes - otherOverlap),
        appDataMeasure.issues.length - database.issues - files.issues
      ),
      toolchain: usage(toolchain.bytes, toolchain.issues.length),
      runtime: usage(runtime.bytes, runtime.issues.length),
      ovms: usage(ovms.bytes, ovms.issues.length)
    }

    const categories: LocalStorageCategoryUsage[] = [
      { key: 'worktrees', ...usage(worktreesMeasure.bytes, worktreesMeasure.issues.length) },
      { key: 'repos', ...usage(reposMeasure.bytes, reposMeasure.issues.length) },
      { key: 'app_data', ...sumUsage(breakdown.database, breakdown.files, breakdown.other) },
      { key: 'local_models', ...usage(localModelsMeasure.bytes, localModelsMeasure.issues.length) },
      { key: 'dependencies', ...sumUsage(breakdown.toolchain, breakdown.runtime, breakdown.ovms) },
      { key: 'cache_logs', ...usage(cacheBytes, cacheIssueCount) }
    ]

    const totalBytes = categories.reduce((sum, category) => sum + (category.bytes ?? 0), 0)
    const completeness: LocalStorageCompleteness = categories.some((category) => category.completeness === 'partial')
      ? 'partial'
      : 'complete'

    return {
      disk,
      categories,
      breakdown,
      totalBytes,
      completeness,
      paths: {
        appDataPath: appDataDir,
        environmentRoots: activeRoots,
        repositoryRoots,
        homePath
      },
      cacheGroups: cacheInspection.results
    }
  }

  async listRepos(): Promise<LocalStorageClonedRepo[]> {
    const roots = await resolveStorageRoots()
    const registry = application.get('PluginRegistryService')
    const batches = await Promise.all(
      roots.repos.map(async (entry) => {
        try {
          const repos = await registry.runPluginOperation(entry.pluginId, (ctx) => entry.provider.listRepos(ctx))
          return repos
            .filter((repo) => storageOwner(roots, repo.path) === entry)
            .map((repo) => ({ ...repo, pluginId: entry.pluginId, providerId: entry.provider.id }))
        } catch (error) {
          logger.warn('Could not inspect managed repositories', { pluginId: entry.pluginId, error })
          return []
        }
      })
    )
    const claims = storageClaims().map(resolvePathVariantsSafe)
    const storage = application.get('AgentWorkspaceStorageService')
    return mapWithConcurrency(
      batches.flat().sort((a, b) => a.path.localeCompare(b.path)),
      ENV_INSPECT_CONCURRENCY,
      async (repo) => {
        const measure = await measurePaths([{ item: repo.path, path: repo.path }])
        return {
          ...repo,
          sizeBytes: measure.issues.length && !measure.bytes ? null : measure.bytes,
          sizeCompleteness: measure.issues.length ? ('partial' as const) : ('complete' as const),
          inUse: repo.inUse || overlapsClaims(repo.path, claims) || storage.hasOverlappingReservation(repo.path)
        }
      }
    )
  }

  async listEnvironments(): Promise<LocalStorageEnvironmentsSnapshot> {
    const roots = await resolveStorageRoots()
    const details = agentWorkspaceEnvironmentService.listAllActiveWithDetails()
    const workspaces = agentWorkspaceService.listStorageClaims()
    const workspaceVariants = workspaces.map((ws) => resolvePathVariantsSafe(ws.path))

    const environments = await mapWithConcurrency(details, ENV_INSPECT_CONCURRENCY, (env) =>
      this.inspectSingleEnvironment(env, workspaceVariants)
    )

    const excludedPaths = [...details.map((env) => env.path), ...workspaces.map((ws) => ws.path)]
    const registry = application.get('PluginRegistryService')
    const storageService = application.get('AgentWorkspaceStorageService')

    const orphanBatches = await Promise.all(
      roots.workspaces.map((entry) =>
        registry
          .runPluginOperation(entry.pluginId, (ctx) => entry.provider.scanOrphanDirectories({ excludedPaths }, ctx))
          .then((orphanPaths) =>
            orphanPaths
              .filter((p) => storageOwner(roots, p) === entry)
              .map((orphanPath) => ({ pluginId: entry.pluginId, providerId: entry.provider.id, orphanPath }))
          )
          .catch((error: unknown) => {
            logger.warn('Failed to scan orphan directories via plugin provider', {
              pluginId: entry.pluginId,
              error
            })
            return []
          })
      )
    )
    const orphanEntries = orphanBatches
      .flat()
      .filter(({ orphanPath }) => !storageService.hasOverlappingReservation(orphanPath))
      .sort((a, b) => a.orphanPath.localeCompare(b.orphanPath))
    const orphanDirectories: LocalStorageOrphanDirectory[] = await mapWithConcurrency(
      orphanEntries,
      ENV_INSPECT_CONCURRENCY,
      async ({ orphanPath, pluginId, providerId }) => {
        const measure = await measurePaths([{ item: `orphan:${orphanPath}`, path: orphanPath }])
        const sizeCompleteness: LocalStorageCompleteness = measure.issues.length > 0 ? 'partial' : 'complete'
        return {
          pluginId,
          providerId,
          name: path.basename(orphanPath),
          path: orphanPath,
          sizeBytes: sizeCompleteness === 'partial' && measure.bytes === 0 ? null : measure.bytes,
          sizeCompleteness
        }
      }
    )

    return {
      environmentRoots: roots.activeRoots,
      environments,
      orphanDirectories
    }
  }

  private async inspectSingleEnvironment(
    env: AgentWorkspaceEnvironmentDetail,
    workspaceVariants: readonly ResolvedPathVariants[]
  ): Promise<LocalStorageManagedEnvironment> {
    const pathStatus = await inspectEnvironmentPathStatus(env.path)
    let sizeBytes: number | null = pathStatus === 'missing' ? 0 : null
    let sizeCompleteness: LocalStorageCompleteness = pathStatus === 'inaccessible' ? 'partial' : 'complete'

    if (pathStatus === 'exists') {
      const measure = await measurePaths([{ item: env.id, path: env.path }])
      sizeCompleteness = measure.issues.length > 0 ? 'partial' : 'complete'
      sizeBytes = sizeCompleteness === 'partial' && measure.bytes === 0 ? null : measure.bytes
    }

    const label = await workspaceEnvironmentService
      .describeEnvironmentLabel(env.id, env.pluginId, env.provisionerId)
      .catch(() => null)

    let claimedByWorkspace = false
    if (pathStatus !== 'inaccessible' && workspaceVariants.length > 0) {
      const envVariants = resolvePathVariantsSafe(env.path)
      claimedByWorkspace =
        !envVariants.canonical || workspaceVariants.some((ws) => containsResolvedPath(envVariants, ws))
    }
    const inUse =
      env.boundSessions.length > 0 || claimedByWorkspace || agentWorkspaceEnvironmentService.isReleasing(env.id)

    let releaseAvailable = false
    let risks: LocalStorageManagedEnvironment['risks'] = []

    if (!inUse && pathStatus === 'exists') {
      try {
        const inspection = await workspaceEnvironmentService.inspectRelease(env.id)
        releaseAvailable = inspection.available
        risks = inspection.risks
      } catch (error) {
        logger.warn(`Failed to inspect release status for environment ${env.id}`, { error })
        releaseAvailable = false
      }
    }

    let status: LocalStorageEnvironmentStatus
    if (inUse) status = 'in_use'
    else if (pathStatus === 'missing') status = 'missing'
    else if (pathStatus === 'inaccessible') status = 'inaccessible'
    else if (!releaseAvailable) status = 'unavailable'
    else if (risks.length > 0) status = 'risky'
    else status = 'safe'

    return {
      id: env.id,
      name: env.name,
      label,
      path: env.path,
      pluginId: env.pluginId,
      workspaceName: env.workspaceName,
      workspacePath: env.workspacePath,
      pathStatus,
      sizeBytes,
      sizeCompleteness,
      claimedByWorkspace,
      boundSessions: env.boundSessions,
      status,
      risks
    }
  }
}
export const localStorageService = new LocalStorageService()
