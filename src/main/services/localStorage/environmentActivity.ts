import fs from 'node:fs/promises'
import path from 'node:path'

import { isNodeError } from '@main/services/cacheCleanup'

export async function inspectEnvironmentPathStatus(targetPath: string): Promise<'exists' | 'missing' | 'inaccessible'> {
  try {
    const stats = await fs.lstat(targetPath)
    if (stats.isSymbolicLink() || !stats.isDirectory()) return 'inaccessible'
    return 'exists'
  } catch (error) {
    return isNodeError(error, 'ENOENT') ? 'missing' : 'inaccessible'
  }
}

export async function inspectEnvironmentActivity(
  rootPath: string,
  cutoffMs: number
): Promise<'idle' | 'recent' | 'uncertain'> {
  const stack: string[] = [rootPath]
  const snapshot: Array<{ entryPath: string; mtimeMs: number; ctimeMs: number; size: number }> = []
  while (stack.length > 0) {
    const current = stack.pop()!
    let stats
    try {
      stats = await fs.lstat(current)
    } catch {
      return 'uncertain'
    }
    if (!Number.isFinite(stats.mtimeMs) || !Number.isFinite(stats.ctimeMs)) return 'uncertain'
    if (stats.mtimeMs > cutoffMs) return 'recent'
    snapshot.push({ entryPath: current, mtimeMs: stats.mtimeMs, ctimeMs: stats.ctimeMs, size: stats.size })
    if (stats.isSymbolicLink() || !stats.isDirectory()) continue
    let entries
    try {
      entries = await fs.readdir(current)
    } catch {
      return 'uncertain'
    }
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      stack.push(path.join(current, entries[i]))
    }
  }
  // Re-verify every visited entry so in-place edits performed during pass 1 are caught before release admission.
  for (const entry of snapshot) {
    let stats
    try {
      stats = await fs.lstat(entry.entryPath)
    } catch {
      return 'uncertain'
    }
    if (
      stats.mtimeMs > cutoffMs ||
      stats.mtimeMs !== entry.mtimeMs ||
      stats.ctimeMs !== entry.ctimeMs ||
      stats.size !== entry.size
    ) {
      return 'recent'
    }
  }
  return 'idle'
}
