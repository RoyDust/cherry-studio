import type { UnattendedRelease } from '@cherrystudio/plugin-sdk/server/agent'
import { agentWorkspaceEnvironmentService } from '@data/services/AgentWorkspaceEnvironmentService'
import { loggerService } from '@logger'
import { isPastRetention, workspaceEnvironmentService } from '@main/ai/agents/WorkspaceEnvironmentService'
import { measurePaths } from '@main/services/cacheCleanup'
import type { LocalStorageCleanSafeResult } from '@shared/types/localStorage'
import { Mutex } from '@shared/utils/async'

import { inspectEnvironmentActivity, inspectEnvironmentPathStatus } from './environmentActivity'

const logger = loggerService.withContext('WorkspaceEnvironmentCleanupService')
const DAY_MS = 86400000
type Request =
  | { confirmed: ReadonlySet<string>; unattended?: never }
  | { confirmed?: never; unattended: UnattendedRelease }

export class WorkspaceEnvironmentCleanupService {
  private readonly mutex = new Mutex()

  cleanSafeEnvironments(environmentIds: readonly string[]): Promise<LocalStorageCleanSafeResult> {
    const confirmed = new Set(environmentIds)
    return this.mutex.runExclusive(() => this.run({ confirmed }))
  }

  sweepExpiredEnvironments(readDays: () => number, now = Date.now()): Promise<LocalStorageCleanSafeResult> {
    const days = readDays()
    const unattended = {
      cutoffMs: now - days * DAY_MS,
      isCurrent: () => [7, 14, 30, 90].includes(days) && readDays() === days
    }
    return this.mutex.runExclusive(() => this.run({ unattended }))
  }

  private async run({ confirmed, unattended }: Request): Promise<LocalStorageCleanSafeResult> {
    if (unattended && !unattended.isCurrent())
      return { releasedCount: 0, skippedCount: 0, failedCount: 0, freedBytes: 0 }
    const candidates = agentWorkspaceEnvironmentService.listUnreferenced(confirmed ? [...confirmed] : undefined)
    let releasedCount = 0
    let failedCount = 0
    let freedBytes = 0
    for (const env of candidates) {
      if (confirmed && !confirmed.has(env.id)) continue
      if (unattended && !unattended.isCurrent()) break
      if (unattended && !isPastRetention(env, unattended.cutoffMs)) continue
      try {
        if ((await inspectEnvironmentPathStatus(env.path)) !== 'exists') continue
        const inspection = await workspaceEnvironmentService.inspectRelease(
          env.id,
          undefined,
          unattended ? { unattended } : undefined
        )
        if (!inspection.available || inspection.inUse || inspection.risks.length) continue
        if (unattended && !unattended.isCurrent()) break
        const measure = await measurePaths([{ item: env.id, path: env.path }])
        if (unattended) {
          if (!unattended.isCurrent()) break
          if (measure.issues.length || (await inspectEnvironmentActivity(env.path, unattended.cutoffMs)) !== 'idle')
            continue
          if (!unattended.isCurrent()) break
        }
        const options = Object.fromEntries(inspection.options.map((option) => [option.id, option.defaultChecked]))
        await workspaceEnvironmentService.release(env.id, {
          keepFiles: false,
          force: false,
          options,
          ...(unattended ? { unattended } : {})
        })
        releasedCount++
        freedBytes += measure.bytes
      } catch (error) {
        if (unattended && !unattended.isCurrent()) break
        failedCount++
        logger.warn('Failed to clean workspace environment', { id: env.id, error })
      }
    }
    const skippedCount = (confirmed?.size ?? candidates.length) - releasedCount - failedCount
    return { releasedCount, failedCount, skippedCount, freedBytes }
  }
}
export const workspaceEnvironmentCleanupService = new WorkspaceEnvironmentCleanupService()
