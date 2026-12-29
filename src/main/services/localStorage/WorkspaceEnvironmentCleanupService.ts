import { agentWorkspaceEnvironmentService } from '@data/services/AgentWorkspaceEnvironmentService'
import { loggerService } from '@logger'
import { workspaceEnvironmentService } from '@main/ai/agents/WorkspaceEnvironmentService'
import { measurePaths } from '@main/services/cacheCleanup'
import type { LocalStorageCleanSafeResult } from '@shared/types/localStorage'
import { Mutex } from '@shared/utils/async'

import { inspectEnvironmentPathStatus } from './environmentActivity'

const logger = loggerService.withContext('WorkspaceEnvironmentCleanupService')

export class WorkspaceEnvironmentCleanupService {
  private readonly mutex = new Mutex()

  cleanSafeEnvironments(environmentIds: readonly string[]): Promise<LocalStorageCleanSafeResult> {
    const confirmed = new Set(environmentIds)
    return this.mutex.runExclusive(() => this.run(confirmed))
  }

  private async run(confirmed: ReadonlySet<string>): Promise<LocalStorageCleanSafeResult> {
    const candidates = agentWorkspaceEnvironmentService.listUnreferenced([...confirmed])
    let releasedCount = 0
    let failedCount = 0
    let freedBytes = 0
    for (const env of candidates) {
      if (!confirmed.has(env.id)) continue
      try {
        if ((await inspectEnvironmentPathStatus(env.path)) !== 'exists') continue
        const inspection = await workspaceEnvironmentService.inspectRelease(env.id)
        if (!inspection.available || inspection.inUse || inspection.risks.length) continue
        const measure = await measurePaths([{ item: env.id, path: env.path }])
        const options = Object.fromEntries(inspection.options.map((option) => [option.id, option.defaultChecked]))
        await workspaceEnvironmentService.release(env.id, { keepFiles: false, force: false, options })
        releasedCount++
        freedBytes += measure.bytes
      } catch (error) {
        failedCount++
        logger.warn('Failed to clean workspace environment', { id: env.id, error })
      }
    }
    return { releasedCount, failedCount, skippedCount: confirmed.size - releasedCount - failedCount, freedBytes }
  }
}

export const workspaceEnvironmentCleanupService = new WorkspaceEnvironmentCleanupService()
