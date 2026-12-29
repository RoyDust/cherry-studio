import { application } from '@application'
import {
  agentWorkspaceEnvironmentService,
  containsResolvedPath,
  resolvePathVariantsSafe
} from '@data/services/AgentWorkspaceEnvironmentService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'

import { resolveStorageRoots } from '../localStorage/storageRoots'
import type { CleanupStepResult } from './shared'

function claimedPaths() {
  return [
    ...agentWorkspaceEnvironmentService.listActivePaths(),
    ...agentWorkspaceService.listStorageClaims().map((row) => row.path)
  ]
}
export async function protectedStoragePaths() {
  const roots = await resolveStorageRoots()
  if (!roots.complete) throw new Error('Cannot safely determine protected storage paths')
  return new Set([...roots.defaultWorktreesRoots, ...roots.activeRoots, ...roots.reposRoots, ...claimedPaths()])
}

// Keep the live claim check and acquisition synchronous. An earlier size scan cannot grant deletion permission.
export async function withCleanupReservation<T>(
  paths: readonly string[],
  run: () => Promise<T>,
  blocked: T
): Promise<T> {
  const release: Array<() => void> = []
  try {
    try {
      const protectedPaths = await protectedStoragePaths()
      for (const claim of claimedPaths()) protectedPaths.add(claim)
      const claims = [...protectedPaths].map(resolvePathVariantsSafe)
      const storage = application.get('AgentWorkspaceStorageService')
      for (const target of paths) {
        const candidate = resolvePathVariantsSafe(target)
        if (
          !candidate.canonical ||
          claims.some(
            (claim) =>
              !claim.canonical || containsResolvedPath(claim, candidate) || containsResolvedPath(candidate, claim)
          )
        )
          return blocked
        release.push(storage.reserveEnvironmentPath(target))
      }
    } catch {
      return blocked
    }
    return await run()
  } finally {
    for (const unlock of release) unlock()
  }
}

export function protectCleanup(target: string, run: () => Promise<CleanupStepResult>) {
  return withCleanupReservation<CleanupStepResult>([target], run, { state: 'skipped' })
}
