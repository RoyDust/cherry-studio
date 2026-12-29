import path from 'node:path'

import { application } from '@application'
import {
  agentWorkspaceEnvironmentService,
  containsResolvedPath,
  resolvePathVariantsSafe
} from '@data/services/AgentWorkspaceEnvironmentService'
import { loggerService } from '@logger'
import { cacheCleanupService, measurePaths } from '@main/services/cacheCleanup'
import type {
  LocalStorageCategoryUsage,
  LocalStorageCompleteness,
  LocalStorageOverview
} from '@shared/types/localStorage'

import { resolveStorageRoots } from './storageRoots'
const logger = loggerService.withContext('LocalStorageService')
function toCategoryUsage(
  key: LocalStorageCategoryUsage['key'],
  bytes: number,
  issueCount: number
): LocalStorageCategoryUsage {
  const partial = issueCount > 0
  return {
    key,
    bytes: partial && bytes === 0 ? null : bytes,
    completeness: partial ? 'partial' : 'complete'
  }
}

export class LocalStorageService {
  async inspectOverview(): Promise<LocalStorageOverview> {
    const appUserData = application.getPath('app.userdata')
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
    const activeEnvs = agentWorkspaceEnvironmentService.listActivePaths().map((path) => ({ path }))
    const defaultWorktreesRootVariantsList = defaultWorktreesRoots.map((root) => resolvePathVariantsSafe(root))

    const worktreeTargets = defaultWorktreesRoots.map((root, index) => ({
      item: `worktrees_root:${index}`,
      path: root
    }))
    for (const env of activeEnvs) {
      const envVariants = resolvePathVariantsSafe(env.path)
      const insideAnyDefaultRoot =
        envVariants.canonical &&
        defaultWorktreesRootVariantsList.some((rootVariants) => containsResolvedPath(rootVariants, envVariants))
      if (!insideAnyDefaultRoot) {
        worktreeTargets.push({ item: `worktree:${env.path}`, path: env.path })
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
      dependenciesMeasure,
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
      measurePaths([{ item: 'app_data', path: appDataDir, excludedPaths: storageExcludedPaths }]),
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
        },
        {
          item: 'runtime',
          path: runtimeDir,
          excludedPaths: new Set([path.resolve(runtimeModelsDir), path.resolve(traceDir), ...storageExcludedPaths])
        },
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
    const netAppDataBytes = Math.max(0, appDataMeasure.bytes - cacheInspection.appDataOverlapBytes)

    const categories: LocalStorageCategoryUsage[] = [
      toCategoryUsage('worktrees', worktreesMeasure.bytes, worktreesMeasure.issues.length),
      toCategoryUsage('repos', reposMeasure.bytes, reposMeasure.issues.length),
      toCategoryUsage('app_data', netAppDataBytes, appDataMeasure.issues.length),
      toCategoryUsage('local_models', localModelsMeasure.bytes, localModelsMeasure.issues.length),
      toCategoryUsage('dependencies', dependenciesMeasure.bytes, dependenciesMeasure.issues.length),
      toCategoryUsage('cache_logs', cacheBytes, cacheIssueCount)
    ]

    const totalBytes = categories.reduce((sum, category) => sum + (category.bytes ?? 0), 0)
    const completeness: LocalStorageCompleteness = categories.some((category) => category.completeness === 'partial')
      ? 'partial'
      : 'complete'

    return {
      disk,
      categories,
      totalBytes,
      completeness,
      paths: {
        appDataPath: appUserData,
        worktreesRoot: activeRoots.length === 1 ? activeRoots[0] : '',
        reposRoot: repositoryRoots.length === 1 ? repositoryRoots[0] : '',
        homePath
      },
      cacheGroups: cacheInspection.results
    }
  }
}
export const localStorageService = new LocalStorageService()
