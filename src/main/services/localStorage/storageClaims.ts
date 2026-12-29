import {
  agentWorkspaceEnvironmentService,
  containsResolvedPath,
  resolvePathVariantsSafe
} from '@data/services/AgentWorkspaceEnvironmentService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'

export function storageClaims() {
  const environments = agentWorkspaceEnvironmentService.listAllActiveWithDetails()
  return [
    ...agentWorkspaceService.listStorageClaims().map((ws) => ws.path),
    ...environments.flatMap((env) => (env.workspacePath ? [env.path, env.workspacePath] : [env.path]))
  ]
}

export function overlapsClaims(targetPath: string, claims: ReturnType<typeof resolvePathVariantsSafe>[]) {
  const target = resolvePathVariantsSafe(targetPath)
  return (
    !target.canonical ||
    claims.some(
      (claim) => !claim.canonical || containsResolvedPath(target, claim) || containsResolvedPath(claim, target)
    )
  )
}
