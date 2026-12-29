import fs from 'node:fs/promises'
import path from 'node:path'

import { application } from '@application'
import { PluginError, PluginErrorCode } from '@cherrystudio/plugin-sdk'
import { resolvePathVariantsSafe } from '@data/services/AgentWorkspaceEnvironmentService'
import { isNodeError } from '@main/services/cacheCleanup'
import { canonicalizePathForContainment, isSameOrInside } from '@main/utils/file'
import { IpcError } from '@shared/ipc/errors/IpcError'
import { localStorageErrorCodes } from '@shared/ipc/errors/localStorage'

import { storageClaims, overlapsClaims } from './storageClaims'
import { resolveStorageRoots, storageOwner } from './storageRoots'
function mapPluginStorageError(error: unknown): never {
  if (error instanceof PluginError) {
    if (error.code === PluginErrorCode.NOT_FOUND) {
      throw new IpcError(localStorageErrorCodes.TARGET_NOT_FOUND, error.message)
    }
    if (error.code === PluginErrorCode.CONFLICT) {
      throw new IpcError(localStorageErrorCodes.TARGET_IN_USE, error.message)
    }
    if (error.code === PluginErrorCode.INVALID_ARGUMENT) {
      throw new IpcError(localStorageErrorCodes.UNSAFE_TARGET, error.message)
    }
  }
  throw error
}

async function pathContainsActiveUserData(targetPath: string): Promise<boolean> {
  const activeUserData = application.getPath('app.userdata')
  if (isSameOrInside(activeUserData, targetPath)) return true
  const [realTarget, realUserData] = await Promise.all([
    canonicalizePathForContainment(targetPath, { allowMissing: true }),
    canonicalizePathForContainment(activeUserData, { allowMissing: true })
  ])
  if (!realTarget || !realUserData) return true
  return isSameOrInside(realUserData, realTarget)
}

type Owner = NonNullable<ReturnType<typeof storageOwner>>

class StorageRemovalService {
  async removeOrphanDirectory(targetPath: string, pluginId: string, providerId: string) {
    await this.withReservation(targetPath, pluginId, providerId, (entry, protectedPaths) => {
      if (entry.kind !== 'workspace')
        throw new IpcError(localStorageErrorCodes.UNSAFE_TARGET, 'Not an environment directory')
      return application
        .get('PluginRegistryService')
        .runPluginOperation(entry.pluginId, (ctx) =>
          entry.provider.removeOrphanDirectory({ path: targetPath, protectedPaths }, ctx)
        )
    })
    application.get('IpcApiService').broadcast('app.local_storage.changed', { reason: 'orphan_removed' })
  }

  async removeClonedRepo(targetPath: string, pluginId: string, providerId: string, confirmLocalWork = false) {
    await this.withReservation(targetPath, pluginId, providerId, (entry, protectedPaths) => {
      if (entry.kind !== 'repository')
        throw new IpcError(localStorageErrorCodes.UNSAFE_TARGET, 'Not a managed repository')
      return application
        .get('PluginRegistryService')
        .runPluginOperation(entry.pluginId, (ctx) =>
          entry.provider.removeRepo({ path: targetPath, protectedPaths, confirmLocalWork }, ctx)
        )
    })
    application.get('IpcApiService').broadcast('app.local_storage.changed', { reason: 'repo_removed' })
  }

  private async withReservation(
    targetPath: string,
    pluginId: string,
    providerId: string,
    remove: (entry: Owner, protectedPaths: string[]) => Promise<void>
  ) {
    if (!path.isAbsolute(targetPath) || (await pathContainsActiveUserData(targetPath))) {
      throw new IpcError(localStorageErrorCodes.UNSAFE_TARGET, 'Invalid managed storage path')
    }
    let release: () => void
    try {
      release = application.get('AgentWorkspaceStorageService').reserveEnvironmentPath(path.resolve(targetPath))
    } catch {
      throw new IpcError(localStorageErrorCodes.TARGET_IN_USE, 'Directory is reserved')
    }
    try {
      const roots = await resolveStorageRoots()
      const entry = storageOwner(roots, targetPath)
      if (!entry || entry.pluginId !== pluginId || entry.provider.id !== providerId) {
        throw new IpcError(localStorageErrorCodes.UNSAFE_TARGET, 'Storage ownership changed or is ambiguous')
      }
      const stats = await fs.lstat(targetPath).catch((error: unknown) => {
        if (isNodeError(error, 'ENOENT'))
          throw new IpcError(localStorageErrorCodes.TARGET_NOT_FOUND, 'Directory no longer exists')
        throw new IpcError(localStorageErrorCodes.UNSAFE_TARGET, 'Directory cannot be inspected')
      })
      if (stats.isSymbolicLink() || !stats.isDirectory())
        throw new IpcError(localStorageErrorCodes.UNSAFE_TARGET, 'Invalid directory')
      const claims = storageClaims()
      if (overlapsClaims(targetPath, claims.map(resolvePathVariantsSafe))) {
        throw new IpcError(localStorageErrorCodes.TARGET_IN_USE, 'Directory is referenced')
      }
      await remove(entry, claims)
    } catch (error) {
      mapPluginStorageError(error)
    } finally {
      release()
    }
  }
}

export const storageRemovalService = new StorageRemovalService()
