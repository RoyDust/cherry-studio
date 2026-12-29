import fs from 'node:fs/promises'
import path from 'node:path'

import { PluginError, PluginErrorCode } from '@cherrystudio/plugin-sdk'
import type { ServerPluginContext } from '@cherrystudio/plugin-sdk/server'
import type { AgentManagedRepository, AgentRepositoryStorageProvider } from '@cherrystudio/plugin-sdk/server/agent'

import {
  acquireCloneLock,
  collectCloneDirKeys,
  getCloneLockPath,
  hasActiveCloneReservation,
  isCloneLockActive
} from './clone'
import type { Git } from './git'
import {
  isNodeError,
  resolveCanonicalSafe,
  resolvePathVariantsSafe,
  overlapsAny,
  hasGitMarker,
  pruneEmptyParents,
  assertRemovableManagedChild
} from './storagePaths'

const INSPECT_CONCURRENCY = 4

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const results: R[] = new Array(items.length)
  let nextIndex = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await worker(items[index])
    }
  })
  await Promise.all(runners)
  return results
}

async function scanClonedRepoDirs(reposRoot: string, logger: ServerPluginContext['logger']): Promise<string[]> {
  let rootStats
  try {
    rootStats = await fs.lstat(reposRoot)
  } catch (error) {
    if (isNodeError(error, 'ENOENT')) return []
    logger.warn('Failed to inspect repos root', { reposRoot, error })
    return []
  }
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) return []

  const repos: string[] = []
  const visited = new Set<string>()
  const stack: string[] = [reposRoot]

  // Walk without an artificial depth limit; stop immediately upon finding a `.git` repository root.
  while (stack.length > 0) {
    const dir = stack.pop()!
    const canonical = await resolveCanonicalSafe(dir)
    if (!canonical || visited.has(canonical)) continue
    visited.add(canonical)

    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch (error) {
      logger.warn('Failed to read repos directory', { dir, error })
      continue
    }
    for (const entry of entries) {
      if (entry.name === '.git') continue
      const fullPath = path.join(dir, entry.name)
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (
        entry.name === 'checkout' &&
        path.basename(dir).startsWith('.cherry-clone-') &&
        (await isCloneLockActive(getCloneLockPath(fullPath)))
      )
        continue
      if (await hasGitMarker(fullPath)) {
        repos.push(fullPath)
      } else {
        stack.push(fullPath)
      }
    }
  }
  return repos.sort((a, b) => a.localeCompare(b))
}

interface ParsedWorktreeBlock {
  readonly worktreePath: string
  readonly locked: boolean
}

function parseWorktreeListPorcelain(output: string): ParsedWorktreeBlock[] {
  const blocks: ParsedWorktreeBlock[] = []
  let currentPath: string | null = null
  let locked = false
  const flush = () => {
    if (currentPath) blocks.push({ worktreePath: currentPath, locked })
    currentPath = null
    locked = false
  }
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine.trim()) {
      flush()
      continue
    }
    if (rawLine.startsWith('worktree ')) {
      flush()
      currentPath = rawLine.slice('worktree '.length).trim()
    } else if (rawLine === 'locked' || rawLine.startsWith('locked ')) {
      locked = true
    }
  }
  flush()
  return blocks
}

async function pathExistsOrInaccessible(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath)
    return true
  } catch (error) {
    // Only ENOENT proves absence; permission/IO errors fail closed so retained checkouts stay protected.
    return !isNodeError(error, 'ENOENT')
  }
}

async function collectLiveAdminWorktrees(
  commonDir: string,
  repoCanonical: string,
  liveWorktrees: Set<string>,
  logger: ServerPluginContext['logger']
): Promise<boolean> {
  const worktreesAdminDir = path.join(commonDir, 'worktrees')
  try {
    const entries = await fs.readdir(worktreesAdminDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
      const adminDir = path.join(worktreesAdminDir, entry.name)
      const locked = await pathExistsOrInaccessible(path.join(adminDir, 'locked'))
      if (locked) {
        liveWorktrees.add(`admin:${commonDir}:${entry.name}`)
        continue
      }
      try {
        const rawGitDir = (await fs.readFile(path.join(adminDir, 'gitdir'), 'utf8')).trim()
        if (!rawGitDir) continue
        const pointerFile = path.resolve(adminDir, rawGitDir)
        const checkoutDir = path.dirname(pointerFile)
        const canonicalCheckout = (await resolveCanonicalSafe(checkoutDir)) ?? checkoutDir
        if (canonicalCheckout !== repoCanonical && (await pathExistsOrInaccessible(checkoutDir))) {
          liveWorktrees.add(canonicalCheckout)
        }
      } catch (error) {
        if (!isNodeError(error, 'ENOENT')) return false
      }
    }
    return true
  } catch (error) {
    if (!isNodeError(error, 'ENOENT')) {
      logger.warn('Failed to read Git worktrees admin directory; treating repo as protected', {
        repoPath: commonDir,
        error
      })
      return false
    }
    return true
  }
}

async function collectSubmoduleGitDirs(modulesRoot: string): Promise<{ dirs: string[]; failed: boolean }> {
  const dirs: string[] = []
  const stack = [modulesRoot]
  let failed = false
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (!isNodeError(error, 'ENOENT')) failed = true
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      const childPath = path.join(dir, entry.name)
      if (await pathExistsOrInaccessible(path.join(childPath, 'HEAD'))) {
        dirs.push(childPath)
      }
      stack.push(childPath)
    }
  }
  return { dirs, failed }
}

async function inspectNestedRepoTree(
  repoPath: string
): Promise<{ repos: string[]; lockFiles: string[]; failed: boolean }> {
  const repos: string[] = []
  const lockFiles: string[] = []
  const visited = new Set<string>()
  const stack: string[] = []
  let failed = false

  const pushChildren = async (dir: string): Promise<void> => {
    const canonical = await resolveCanonicalSafe(dir)
    if (!canonical || visited.has(canonical)) return
    visited.add(canonical)

    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (!isNodeError(error, 'ENOENT')) failed = true
      return
    }
    for (const entry of entries) {
      if (entry.name === '.git') continue
      const childPath = path.join(dir, entry.name)
      if (entry.name.startsWith('.') && entry.name.endsWith('.cherry-clone.lock')) {
        lockFiles.push(childPath)
        continue
      }
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (await hasGitMarker(childPath)) {
        repos.push(childPath)
      }
      stack.push(childPath)
    }
  }

  await pushChildren(repoPath)
  while (stack.length > 0) {
    const nextDir = stack.pop()!
    await pushChildren(nextDir)
  }
  return { repos, lockFiles, failed }
}

/**
 * Counts live Git linked worktrees depending on `repoPath`, including checkouts
 * retained after `keepFiles` release or created manually via `git worktree add`.
 * Fails closed (`1`) if Git metadata cannot be inspected safely.
 */
export async function countLiveLinkedWorktrees(
  git: Git,
  repoPath: string,
  signal: AbortSignal,
  logger: ServerPluginContext['logger']
): Promise<number> {
  const repoCanonical = await resolveCanonicalSafe(repoPath)
  if (!repoCanonical) return 1

  const liveWorktrees = new Set<string>()

  let commonDir: string
  try {
    const rawCommonDir = (
      await git.run(['rev-parse', '--git-common-dir'], {
        cwd: repoPath,
        signal,
        timeoutMs: 15_000
      })
    ).trim()
    if (!rawCommonDir) return 1
    commonDir = path.resolve(repoPath, rawCommonDir)
  } catch (error) {
    logger.warn('Failed to resolve Git common directory for repo; treating as protected', { repoPath, error })
    return 1
  }
  const commonDirCanonical = (await resolveCanonicalSafe(commonDir)) ?? commonDir

  try {
    const porcelain = await git.run(['worktree', 'list', '--porcelain'], {
      cwd: repoPath,
      signal,
      timeoutMs: 15_000
    })
    for (const block of parseWorktreeListPorcelain(porcelain)) {
      const resolved = path.resolve(block.worktreePath)
      const canonical = (await resolveCanonicalSafe(resolved)) ?? resolved
      // Submodules report their backing `.git/modules/<name>` directory as the primary worktree entry.
      if (canonical === repoCanonical || canonical === commonDirCanonical) continue
      if (block.locked || (await pathExistsOrInaccessible(resolved))) {
        liveWorktrees.add(canonical)
      }
    }
  } catch (error) {
    logger.warn('Failed to inspect Git worktree dependencies for repo; treating as protected', { repoPath, error })
    return 1
  }

  if (!(await collectLiveAdminWorktrees(commonDir, repoCanonical, liveWorktrees, logger))) return 1

  // Deinitialized submodules keep their Git admin dir (including retained linked
  // worktrees) under `.git/modules`, so inspect those repositories too.
  const submodules = await collectSubmoduleGitDirs(path.join(commonDir, 'modules'))
  if (submodules.failed) {
    logger.warn('Failed to inspect Git submodule directories; treating repo as protected', { repoPath })
    return 1
  }
  for (const moduleDir of submodules.dirs) {
    if (!(await collectLiveAdminWorktrees(moduleDir, repoCanonical, liveWorktrees, logger))) return 1
  }

  return liveWorktrees.size
}

export function createRepositoryStorageProvider({
  git,
  reposRoot,
  activeCloneDirs,
  logger
}: {
  readonly git: Git
  readonly reposRoot: string
  readonly activeCloneDirs: Set<string>
  readonly logger: ServerPluginContext['logger']
}): AgentRepositoryStorageProvider {
  const isRepoLockActive = async (
    repoPath: string,
    opts?: { ignoreActiveKeys?: ReadonlySet<string>; ignoreSelfFileLock?: boolean }
  ): Promise<boolean> => {
    if (await hasActiveCloneReservation(repoPath, activeCloneDirs, opts?.ignoreActiveKeys)) return true
    if (opts?.ignoreSelfFileLock) return false
    return isCloneLockActive(getCloneLockPath(repoPath))
  }

  async function hasUnpublishedWork(cwd: string, signal: AbortSignal): Promise<boolean> {
    const opts = { cwd, signal, timeoutMs: 15000 }
    const changes = await git.run(['status', '--porcelain=v1', '--untracked-files=normal', '--ignored=matching'], opts)
    if (changes.trim()) return true
    const local = await git.run(['rev-list', '--max-count=1', '--all', '--not', '--remotes'], opts)
    return Boolean(local.trim())
  }

  const inspectRepoTreeProtection = async (
    repoPath: string,
    signal: AbortSignal,
    opts?: { ignoreActiveKeys?: ReadonlySet<string>; ignoreSelfFileLock?: boolean }
  ): Promise<{
    hasLocalWork: boolean
    inspectionFailed: boolean
    hasActiveCloneLock: boolean
    linkedWorktreeCount: number
  }> => {
    const [selfLock, selfLinked, nested] = await Promise.all([
      isRepoLockActive(repoPath, opts),
      countLiveLinkedWorktrees(git, repoPath, signal, logger),
      inspectNestedRepoTree(repoPath)
    ])
    let hasActiveCloneLock = selfLock
    let linkedWorktreeCount = selfLinked + (nested.failed ? 1 : 0)
    if (!hasActiveCloneLock && nested.lockFiles.length > 0) {
      const lockStates = await Promise.all(nested.lockFiles.map((lockPath) => isCloneLockActive(lockPath)))
      if (lockStates.some(Boolean)) hasActiveCloneLock = true
    }
    if (nested.repos.length > 0) {
      const nestedChecks = await Promise.all(
        nested.repos.map(async (nestedRepo) => ({
          lockActive: await isRepoLockActive(nestedRepo, { ignoreActiveKeys: opts?.ignoreActiveKeys }),
          linkedCount: await countLiveLinkedWorktrees(git, nestedRepo, signal, logger)
        }))
      )
      for (const check of nestedChecks) {
        if (check.lockActive) hasActiveCloneLock = true
        linkedWorktreeCount += check.linkedCount
      }
    }
    let hasLocalWork = false
    let inspectionFailed = false
    if (!hasActiveCloneLock && linkedWorktreeCount === 0) {
      try {
        if (!(await fs.lstat(path.join(repoPath, '.git'))).isDirectory()) inspectionFailed = true
        else
          for (const directory of [repoPath, ...nested.repos]) {
            if (await hasUnpublishedWork(directory, signal)) {
              hasLocalWork = true
              break
            }
          }
      } catch (error) {
        logger.warn('Could not establish repository status', { repoPath, error })
        inspectionFailed = true
      }
    }
    return { hasLocalWork, inspectionFailed, hasActiveCloneLock, linkedWorktreeCount }
  }

  return {
    id: 'git-repositories',
    async getRoot() {
      return reposRoot
    },
    async listRepos({ signal }) {
      const repoDirs = await scanClonedRepoDirs(reposRoot, logger)
      return mapWithConcurrency(repoDirs, INSPECT_CONCURRENCY, async (repoPath): Promise<AgentManagedRepository> => {
        const protection = await inspectRepoTreeProtection(repoPath, signal)
        const { hasActiveCloneLock, linkedWorktreeCount } = protection
        return {
          name: path.basename(repoPath),
          displayPath: path.relative(reposRoot, repoPath).replace(/\\/g, '/'),
          path: repoPath,
          hasActiveCloneLock,
          hasLocalWork: protection.hasLocalWork,
          inUse: protection.inspectionFailed || linkedWorktreeCount > 0 || hasActiveCloneLock
        }
      })
    },
    async removeRepo({ path: targetPath, protectedPaths, confirmLocalWork }, { signal }) {
      const safeTarget = await assertRemovableManagedChild(reposRoot, targetPath, 'repos')
      if (!(await hasGitMarker(safeTarget))) {
        throw new PluginError(PluginErrorCode.INVALID_ARGUMENT, 'Target directory is not a Git repository')
      }
      const targetVariants = await resolvePathVariantsSafe(safeTarget)
      if (!targetVariants.canonical) {
        throw new PluginError(PluginErrorCode.INVALID_ARGUMENT, 'Cannot safely canonicalize target repository path')
      }
      if (await hasActiveCloneReservation(safeTarget, activeCloneDirs)) {
        throw new PluginError(PluginErrorCode.CONFLICT, 'Repository is currently being cloned')
      }
      const ownKeys = new Set(await collectCloneDirKeys(safeTarget))
      for (const key of ownKeys) {
        activeCloneDirs.add(key)
      }
      let releaseLock: (() => Promise<void>) | null = null
      try {
        releaseLock = await acquireCloneLock(getCloneLockPath(safeTarget), safeTarget)
        const protectedVariants = await Promise.all(protectedPaths.map((p) => resolvePathVariantsSafe(p)))
        if (overlapsAny(targetVariants, protectedVariants)) {
          throw new PluginError(
            PluginErrorCode.CONFLICT,
            'Refusing to remove a repository referenced by a workspace or active environment'
          )
        }
        // Verify live Git dependencies while holding both reservation and clone lock against concurrent preflight/clone.
        const protection = await inspectRepoTreeProtection(safeTarget, signal, {
          ignoreActiveKeys: ownKeys,
          ignoreSelfFileLock: true
        })
        if (protection.hasActiveCloneLock) {
          throw new PluginError(PluginErrorCode.CONFLICT, 'Repository or nested clone is currently being cloned')
        }
        if (protection.linkedWorktreeCount > 0) {
          throw new PluginError(
            PluginErrorCode.CONFLICT,
            'Refusing to remove a repository with live linked Git worktrees'
          )
        }
        if (protection.inspectionFailed || (protection.hasLocalWork && !confirmLocalWork)) {
          throw new PluginError(PluginErrorCode.CONFLICT, 'Refresh and confirm local repository work before removal')
        }
        await fs.rm(safeTarget, { recursive: true, force: false })
        await releaseLock().catch(() => undefined)
        releaseLock = null
        await pruneEmptyParents(path.dirname(safeTarget), reposRoot)
        logger.info('Removed unused cloned repository', { path: safeTarget })
      } finally {
        if (releaseLock) {
          await releaseLock().catch(() => undefined)
        }
        for (const key of ownKeys) {
          activeCloneDirs.delete(key)
        }
      }
    }
  }
}
