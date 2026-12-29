import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PluginError, PluginErrorCode } from '@cherrystudio/plugin-sdk'
import type * as AgentWorkspaceEnvironmentServiceModule from '@data/services/AgentWorkspaceEnvironmentService'
import type * as ReleaseModule from '@main/ai/agents/WorkspaceEnvironmentService'
import type * as CacheCleanupModule from '@main/services/cacheCleanup'
import { localStorageErrorCodes } from '@shared/ipc/errors/localStorage'

import { storageRemovalService } from '../StorageRemovalService'

const {
  getPathMock,
  appGetMock,
  refreshHealthMock,
  cacheInspectWithOverlapMock,
  listAllActiveWithDetailsMock,
  listActivePathsMock,
  listUnreferencedMock,
  isClaimedByWorkspaceMock,
  isReleasingMock,
  listStorageClaimsMock,
  inspectReleaseMock,
  releaseMock,
  describeEnvironmentLabelMock,
  reserveEnvironmentPathMock,
  hasOverlappingReservationMock,
  getProviderEntriesMock,
  runPluginOperationMock,
  broadcastMock,
  providerGetRootsMock,
  providerScanOrphansMock,
  providerRemoveOrphanMock,
  providerListReposMock,
  providerRemoveRepoMock
} = vi.hoisted(() => ({
  getPathMock: vi.fn(),
  appGetMock: vi.fn(),
  refreshHealthMock: vi.fn(),
  cacheInspectWithOverlapMock: vi.fn(),
  listAllActiveWithDetailsMock: vi.fn(),
  listActivePathsMock: vi.fn(),
  listUnreferencedMock: vi.fn(),
  isClaimedByWorkspaceMock: vi.fn(),
  isReleasingMock: vi.fn(),
  listStorageClaimsMock: vi.fn(),
  inspectReleaseMock: vi.fn(),
  releaseMock: vi.fn(),
  describeEnvironmentLabelMock: vi.fn(),
  reserveEnvironmentPathMock: vi.fn(),
  hasOverlappingReservationMock: vi.fn(),
  getProviderEntriesMock: vi.fn(),
  runPluginOperationMock: vi.fn(),
  broadcastMock: vi.fn(),
  providerGetRootsMock: vi.fn(),
  providerScanOrphansMock: vi.fn(),
  providerRemoveOrphanMock: vi.fn(),
  providerListReposMock: vi.fn(),
  providerRemoveRepoMock: vi.fn()
}))

vi.mock('@application', () => ({
  application: {
    getPath: getPathMock,
    get: appGetMock
  }
}))

vi.mock('@main/services/cacheCleanup', async (importOriginal) => {
  const actual = await importOriginal<typeof CacheCleanupModule>()
  return {
    ...actual,
    cacheCleanupService: {
      inspectWithOverlap: cacheInspectWithOverlapMock
    }
  }
})

vi.mock('@data/services/AgentWorkspaceEnvironmentService', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentWorkspaceEnvironmentServiceModule>()
  return {
    ...actual,
    agentWorkspaceEnvironmentService: {
      listAllActiveWithDetails: listAllActiveWithDetailsMock,
      listActivePaths: listActivePathsMock,
      listUnreferenced: listUnreferencedMock,
      isClaimedByWorkspace: isClaimedByWorkspaceMock,
      isReleasing: isReleasingMock
    }
  }
})

vi.mock('@data/services/AgentWorkspaceService', () => ({
  agentWorkspaceService: {
    listStorageClaims: listStorageClaimsMock
  }
}))

vi.mock('@main/ai/agents/WorkspaceEnvironmentService', async (importOriginal) => ({
  isPastRetention: (await importOriginal<typeof ReleaseModule>()).isPastRetention,
  workspaceEnvironmentService: {
    inspectRelease: inspectReleaseMock,
    release: releaseMock,
    describeEnvironmentLabel: describeEnvironmentLabelMock
  }
}))

import { WorkspaceEnvironmentCleanupService } from '../WorkspaceEnvironmentCleanupService'
const cleanup = new WorkspaceEnvironmentCleanupService()
import { LocalStorageService } from '../LocalStorageService'

async function writeSizedFile(filePath: string, size: number) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, Buffer.alloc(size, 'a'))
}

describe('LocalStorageService', () => {
  let rootDir: string
  let appUserData: string
  let appDataDir: string
  let worktreesRoot: string
  let reposRoot: string
  let ovmsDir: string
  let outsideDir: string
  let service: LocalStorageService

  beforeEach(async () => {
    vi.clearAllMocks()
    rootDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cherry-local-storage-')))
    appUserData = path.join(rootDir, 'userData')
    appDataDir = path.join(appUserData, 'Data')
    worktreesRoot = path.join(rootDir, 'cherry-home', 'worktrees')
    reposRoot = path.join(rootDir, 'cherry-home', 'repos')
    ovmsDir = path.join(rootDir, 'cherry-home', 'ovms')
    outsideDir = path.join(rootDir, 'outside')

    await Promise.all([
      fs.mkdir(appDataDir, { recursive: true }),
      fs.mkdir(worktreesRoot, { recursive: true }),
      fs.mkdir(reposRoot, { recursive: true }),
      fs.mkdir(outsideDir, { recursive: true })
    ])

    getPathMock.mockImplementation((key: string) => {
      switch (key) {
        case 'app.userdata':
          return appUserData
        case 'app.userdata.data':
          return appDataDir
        case 'feature.files.data':
          return path.join(appDataDir, 'Files')
        case 'app.database.file':
          return path.join(appDataDir, 'db.sqlite')
        case 'app.userdata.runtime':
          return path.join(appUserData, 'Runtime')
        case 'app.userdata.runtime.models':
          return path.join(appUserData, 'Runtime', 'models')
        case 'app.userdata.toolchain':
          return path.join(appUserData, 'Toolchain')
        case 'feature.trace':
          return path.join(appUserData, 'Runtime', 'trace')
        case 'feature.binary.data.cache':
          return path.join(appUserData, 'Toolchain', 'mise', 'cache')
        case 'feature.binary.data.npm_cache':
          return path.join(appUserData, 'Toolchain', 'mise', 'home', '.npm', '_cacache')
        case 'feature.binary.data.aube_metadata_cache':
          return path.join(appUserData, 'Toolchain', 'mise', 'xdg', 'cache', 'aube', 'packuments-full-v1')
        case 'sys.home':
          return rootDir
        case 'feature.plugins.user_assets.worktrees':
          return worktreesRoot
        case 'feature.plugins.user_assets.repos':
          return reposRoot
        case 'feature.ovms':
          return ovmsDir
        case 'feature.ovms.models':
          return path.join(ovmsDir, 'ovms', 'models')
        default:
          return path.join(rootDir, key)
      }
    })
    appGetMock.mockImplementation((name: string) => {
      if (name === 'StorageMonitorService') return { refreshHealth: refreshHealthMock }
      if (name === 'AgentWorkspaceStorageService') {
        return {
          reserveEnvironmentPath: reserveEnvironmentPathMock,
          hasOverlappingReservation: hasOverlappingReservationMock
        }
      }
      if (name === 'PluginRegistryService') {
        return {
          getProviderEntries: getProviderEntriesMock,
          runPluginOperation: runPluginOperationMock
        }
      }
      if (name === 'IpcApiService') {
        return { broadcast: broadcastMock }
      }
      throw new Error(`Unexpected service ${name}`)
    })
    getProviderEntriesMock.mockImplementation(({ id }: { id: string }) =>
      id === 'agent.workspace.storage'
        ? [
            {
              pluginId: 'test.storage',
              provider: {
                id: 'test-storage',
                getRoots: providerGetRootsMock,
                scanOrphanDirectories: providerScanOrphansMock,
                removeOrphanDirectory: providerRemoveOrphanMock
              }
            }
          ]
        : [
            {
              pluginId: 'test.storage',
              provider: {
                id: 'test-repos',
                getRoot: async () => reposRoot,
                listRepos: providerListReposMock,
                removeRepo: providerRemoveRepoMock
              }
            }
          ]
    )
    runPluginOperationMock.mockImplementation((_pluginId: string, fn: (ctx: unknown) => unknown) =>
      fn({ signal: new AbortController().signal })
    )
    providerGetRootsMock.mockResolvedValue({
      activeEnvironmentsRoot: worktreesRoot,
      defaultEnvironmentsRoot: worktreesRoot
    })
    providerScanOrphansMock.mockResolvedValue([])
    providerRemoveOrphanMock.mockResolvedValue(undefined)
    providerListReposMock.mockResolvedValue([])
    providerRemoveRepoMock.mockResolvedValue(undefined)
    describeEnvironmentLabelMock.mockResolvedValue(null)
    reserveEnvironmentPathMock.mockImplementation(() => vi.fn())
    hasOverlappingReservationMock.mockReturnValue(false)
    refreshHealthMock.mockResolvedValue({ level: 'ok', freeBytes: 5000, totalBytes: 10000, checkedAt: Date.now() })
    cacheInspectWithOverlapMock.mockResolvedValue({
      results: [
        { group: 'normal_cache', size: { bytes: 100, accuracy: 'estimated', completeness: 'complete' } },
        { group: 'site_data', size: { bytes: 0, accuracy: 'exact', completeness: 'complete' } },
        { group: 'logs', size: { bytes: 50, accuracy: 'exact', completeness: 'complete' } },
        { group: 'orphaned_data', size: { bytes: 25, accuracy: 'exact', completeness: 'complete' } },
        { group: 'legacy_v1', size: { bytes: 0, accuracy: 'estimated', completeness: 'complete' } }
      ],
      filesOverlapBytes: 25,
      appDataOverlapBytes: 25
    })
    listAllActiveWithDetailsMock.mockReturnValue([])
    listActivePathsMock.mockReturnValue([])
    listUnreferencedMock.mockReturnValue([])
    isClaimedByWorkspaceMock.mockReturnValue(false)
    isReleasingMock.mockReturnValue(false)
    listStorageClaimsMock.mockReturnValue([])
    inspectReleaseMock.mockResolvedValue({
      available: true,
      inUse: false,
      pluginId: 'test.storage',
      risks: [],
      options: []
    })
    releaseMock.mockResolvedValue(undefined)

    service = new LocalStorageService()
  })

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true })
  })

  it('computes disjoint categories and excludes worktree targets placed inside reposRoot', async () => {
    const nestedWorktree = path.join(reposRoot, 'nested-wt')
    const normalRepo = path.join(reposRoot, 'github.com', 'org', 'repo')
    await writeSizedFile(path.join(nestedWorktree, 'wt.bin'), 250)
    await writeSizedFile(path.join(normalRepo, 'file.txt'), 300)
    await writeSizedFile(path.join(appDataDir, 'db.sqlite'), 500)
    await writeSizedFile(path.join(appDataDir, 'Files', 'orphan.bin'), 25)
    await writeSizedFile(path.join(appDataDir, 'Files', 'kept.bin'), 65)
    await writeSizedFile(path.join(appDataDir, 'db.sqlite-wal'), 15)
    await writeSizedFile(path.join(appDataDir, 'other.bin'), 20)
    await writeSizedFile(path.join(appUserData, 'Runtime', 'models', 'model.bin'), 600)
    await writeSizedFile(path.join(appUserData, 'Runtime', 'trace', 'run.log'), 120)
    await writeSizedFile(path.join(appUserData, 'Runtime', 'misc', 'helper.bin'), 70)
    await writeSizedFile(path.join(appUserData, 'Toolchain', 'mise', 'bin'), 280)
    await writeSizedFile(path.join(appUserData, 'Toolchain', 'mise', 'cache', 'archive.tar'), 300)
    await writeSizedFile(path.join(ovmsDir, 'ovms', 'ovms.exe'), 90)
    await writeSizedFile(path.join(ovmsDir, 'ovms', 'models', 'm1', 'model.xml'), 110)

    listActivePathsMock.mockReturnValue([nestedWorktree])
    listAllActiveWithDetailsMock.mockReturnValue([
      {
        id: 'env-nested',
        name: 'nested',
        path: nestedWorktree,
        pluginId: 'test.storage',
        provisionerId: 'wt',
        workspacePath: normalRepo,
        boundSessions: []
      }
    ])
    providerListReposMock.mockResolvedValue([
      {
        name: 'repo',
        displayPath: 'github.com/org/repo',
        path: normalRepo,
        hasActiveCloneLock: false,
        inUse: false
      }
    ])

    const overview = await service.inspectOverview()
    const byKey = Object.fromEntries(overview.categories.map((c) => [c.key, c.bytes]))
    expect(byKey.worktrees).toBe(250)
    expect(byKey.repos).toBe(300) // excludes nestedWorktree placed inside reposRoot
    expect(byKey.app_data).toBe(600)
    expect(overview.breakdown).toMatchObject({
      database: { bytes: 515 },
      files: { bytes: 65 },
      other: { bytes: 20 },
      toolchain: { bytes: 280 },
      runtime: { bytes: 70 },
      ovms: { bytes: 90 }
    })
    expect(overview.paths.appDataPath).toBe(appDataDir)
    expect(byKey.local_models).toBe(710) // 600 + 110
    expect(byKey.dependencies).toBe(440) // 280 + 70 + 90
    expect(byKey.cache_logs).toBe(175)
    expect(providerListReposMock).not.toHaveBeenCalled()
    expect((await service.listRepos())[0]).toMatchObject({
      pluginId: 'test.storage',
      providerId: 'test-repos',
      sizeBytes: 300,
      inUse: true
    })
    expect(cacheInspectWithOverlapMock).toHaveBeenCalledWith(
      ['normal_cache', 'site_data', 'orphaned_data', 'logs', 'legacy_v1'],
      { excludedPaths: expect.any(Set) }
    )
  })

  it('rechecks owner identity and all path claims while reserving a directory', async () => {
    const target = path.join(worktreesRoot, 'orphan')
    await fs.mkdir(target, { recursive: true })
    const release = vi.fn()
    reserveEnvironmentPathMock.mockReturnValue(release)
    const remove = () => storageRemovalService.removeOrphanDirectory(target, 'test.storage', 'test-storage')
    await expect(storageRemovalService.removeOrphanDirectory(target, 'test.storage', 'stale')).rejects.toMatchObject({
      code: localStorageErrorCodes.UNSAFE_TARGET
    })
    listStorageClaimsMock.mockReturnValueOnce([{ path: target }])
    await expect(remove()).rejects.toMatchObject({ code: localStorageErrorCodes.TARGET_IN_USE })
    getProviderEntriesMock.mockReturnValueOnce(
      ['test-storage', 'other'].map((id) => ({
        pluginId: 'test.storage',
        provider: { id, getRoots: providerGetRootsMock }
      }))
    )
    await expect(remove()).rejects.toMatchObject({ code: localStorageErrorCodes.UNSAFE_TARGET })
    expect(providerRemoveOrphanMock).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledTimes(3)
    providerRemoveOrphanMock.mockRejectedValueOnce(new PluginError(PluginErrorCode.NOT_FOUND, 'missing'))
    await expect(remove()).rejects.toMatchObject({ code: localStorageErrorCodes.TARGET_NOT_FOUND })
    await remove()
    expect(broadcastMock).toHaveBeenCalledWith('app.local_storage.changed', { reason: 'orphan_removed' })
    expect(release).toHaveBeenCalledTimes(5)
  })

  it('blocks removal when another provider uses the target as its custom root', async () => {
    const target = path.join(worktreesRoot, 'orphan')
    await fs.mkdir(target, { recursive: true })
    getProviderEntriesMock.mockReturnValueOnce([
      {
        pluginId: 'test.storage',
        provider: {
          id: 'test-storage',
          getRoots: providerGetRootsMock,
          removeOrphanDirectory: providerRemoveOrphanMock
        }
      },
      {
        pluginId: 'other.storage',
        provider: {
          id: 'other',
          getRoots: async () => ({ defaultEnvironmentsRoot: outsideDir, activeEnvironmentsRoot: target })
        }
      }
    ])
    await expect(
      storageRemovalService.removeOrphanDirectory(target, 'test.storage', 'test-storage')
    ).rejects.toMatchObject({
      code: localStorageErrorCodes.UNSAFE_TARGET
    })
    expect(providerRemoveOrphanMock).not.toHaveBeenCalled()
  })

  it('rejects a reserved or stale directory before calling the plugin', async () => {
    const target = path.join(worktreesRoot, 'orphan')
    const remove = () => storageRemovalService.removeOrphanDirectory(target, 'test.storage', 'test-storage')
    reserveEnvironmentPathMock.mockImplementationOnce(() => {
      throw new Error('busy')
    })
    await expect(remove()).rejects.toMatchObject({ code: localStorageErrorCodes.TARGET_IN_USE })
    await expect(remove()).rejects.toMatchObject({ code: localStorageErrorCodes.TARGET_NOT_FOUND })
    await expect(
      storageRemovalService.removeOrphanDirectory(outsideDir, 'test.storage', 'test-storage')
    ).rejects.toMatchObject({ code: localStorageErrorCodes.UNSAFE_TARGET })
    expect(providerRemoveOrphanMock).not.toHaveBeenCalled()
  })

  it('aggregates multiple storage providers, routes removals to the owning provider, and marks EACCES environments inaccessible', async () => {
    const worktreesB = path.join(rootDir, 'provider-b', 'worktrees')
    const reposB = path.join(rootDir, 'provider-b', 'repos')
    const orphanB = path.join(worktreesB, 'orphan-b')
    const repoB = path.join(reposB, 'repo-b')
    const inaccessibleEnvPath = path.join(worktreesRoot, 'eacces-env')
    await Promise.all([
      fs.mkdir(orphanB, { recursive: true }),
      fs.mkdir(repoB, { recursive: true }),
      fs.mkdir(inaccessibleEnvPath, { recursive: true })
    ])
    await writeSizedFile(path.join(orphanB, 'data.bin'), 40)
    await writeSizedFile(path.join(repoB, 'code.bin'), 60)

    const removeOrphanBMock = vi.fn().mockResolvedValue(undefined)
    const removeRepoBMock = vi.fn().mockResolvedValue(undefined)
    getProviderEntriesMock.mockImplementation(({ id }: { id: string }) =>
      id === 'agent.workspace.storage'
        ? [
            {
              pluginId: 'plugin.a',
              provider: {
                id: 'storage-a',
                getRoots: providerGetRootsMock,
                scanOrphanDirectories: providerScanOrphansMock,
                removeOrphanDirectory: providerRemoveOrphanMock
              }
            },
            {
              pluginId: 'plugin.b',
              provider: {
                id: 'storage-b',
                getRoots: async () => ({ activeEnvironmentsRoot: worktreesB, defaultEnvironmentsRoot: worktreesB }),
                scanOrphanDirectories: async () => [orphanB],
                removeOrphanDirectory: removeOrphanBMock
              }
            }
          ]
        : [
            {
              pluginId: 'plugin.b',
              provider: {
                id: 'repo-b',
                getRoot: async () => reposB,
                listRepos: async () => [
                  {
                    name: 'repo-b',
                    displayPath: 'repo-b',
                    path: repoB,
                    hasActiveCloneLock: false,
                    inUse: false,
                    hasLocalWork: false
                  }
                ],
                removeRepo: removeRepoBMock
              }
            },
            {
              pluginId: 'plugin.a',
              provider: {
                id: 'repo-a',
                getRoot: async () => reposRoot,
                listRepos: providerListReposMock,
                removeRepo: providerRemoveRepoMock
              }
            }
          ]
    )
    listStorageClaimsMock.mockReturnValue([{ id: 'ws-1', path: path.join(outsideDir, 'project') }])
    listAllActiveWithDetailsMock.mockReturnValue([
      {
        id: 'env-eacces',
        name: 'eacces',
        path: inaccessibleEnvPath,
        pluginId: 'plugin.a',
        provisionerId: 'wt',
        workspaceId: 'ws-1',
        workspaceName: 'project',
        workspacePath: path.join(outsideDir, 'project'),
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        boundSessions: []
      }
    ])

    const originalLstat = fs.lstat.bind(fs)
    const lstatSpy = vi.spyOn(fs, 'lstat').mockImplementation(async (targetPath, ...rest) => {
      if (path.resolve(String(targetPath)) === path.resolve(inaccessibleEnvPath)) {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
      }
      return originalLstat(targetPath, ...rest)
    })

    try {
      const overview = await service.inspectOverview()
      const byKey = Object.fromEntries(overview.categories.map((c) => [c.key, c.bytes]))
      expect(byKey.worktrees).toBe(40)
      expect(byKey.repos).toBe(60)
      expect(await service.listRepos()).toEqual([expect.objectContaining({ pluginId: 'plugin.b', path: repoB })])

      const snapshot = await service.listEnvironments()
      expect(snapshot.environmentRoots).toEqual([worktreesRoot, worktreesB].sort())
      expect(snapshot.environments[0]).toMatchObject({
        id: 'env-eacces',
        status: 'inaccessible',
        claimedByWorkspace: false
      })
      expect(snapshot.orphanDirectories).toEqual([
        expect.objectContaining({ pluginId: 'plugin.b', path: orphanB, sizeBytes: 40 })
      ])

      await storageRemovalService.removeOrphanDirectory(orphanB, 'plugin.b', 'storage-b')
      expect(removeOrphanBMock).toHaveBeenCalledOnce()
      expect(providerRemoveOrphanMock).not.toHaveBeenCalled()

      await storageRemovalService.removeClonedRepo(repoB, 'plugin.b', 'repo-b')
      expect(removeRepoBMock).toHaveBeenCalledOnce()
      expect(providerRemoveRepoMock).not.toHaveBeenCalled()
    } finally {
      lstatSpy.mockRestore()
    }
  })

  it('denies cross-provider repository removal and releases its reservation on a dependency conflict', async () => {
    const target = path.join(reposRoot, 'repo')
    await fs.mkdir(target, { recursive: true })
    const remove = () => storageRemovalService.removeClonedRepo(target, 'test.storage', 'test-repos', true)
    await expect(storageRemovalService.removeClonedRepo(target, 'test.storage', 'test-storage')).rejects.toMatchObject({
      code: localStorageErrorCodes.UNSAFE_TARGET
    })
    await expect(
      storageRemovalService.removeOrphanDirectory(target, 'test.storage', 'test-repos')
    ).rejects.toMatchObject({ code: localStorageErrorCodes.UNSAFE_TARGET })
    listAllActiveWithDetailsMock.mockReturnValueOnce([{ path: outsideDir, workspacePath: target }])
    await expect(remove()).rejects.toMatchObject({ code: localStorageErrorCodes.TARGET_IN_USE })
    expect(providerRemoveRepoMock).not.toHaveBeenCalled()
    const unlock = vi.fn()
    reserveEnvironmentPathMock.mockReturnValueOnce(unlock)
    providerRemoveRepoMock.mockRejectedValueOnce(new PluginError(PluginErrorCode.CONFLICT, 'linked worktrees'))
    await expect(remove()).rejects.toMatchObject({ code: localStorageErrorCodes.TARGET_IN_USE })
    expect(unlock).toHaveBeenCalledOnce()
    expect(providerRemoveRepoMock).toHaveBeenCalledWith(
      expect.objectContaining({ path: target, confirmLocalWork: true }),
      expect.anything()
    )
    await expect(
      storageRemovalService.removeClonedRepo(path.join(target, 'gone'), 'test.storage', 'test-repos')
    ).rejects.toMatchObject({ code: localStorageErrorCodes.TARGET_NOT_FOUND })
  })

  it('omits reserved paths from orphan discovery and obtains environment labels via provisioner describeState', async () => {
    const envPath = path.join(worktreesRoot, 'env-wt')
    const orphanFree = path.join(worktreesRoot, 'orphan-free')
    const orphanReserved = path.join(worktreesRoot, 'orphan-reserved')
    await Promise.all([
      fs.mkdir(envPath, { recursive: true }),
      fs.mkdir(orphanFree, { recursive: true }),
      fs.mkdir(orphanReserved, { recursive: true })
    ])
    listAllActiveWithDetailsMock.mockReturnValue([
      {
        id: 'env-1',
        name: 'env',
        path: envPath,
        pluginId: 'test.storage',
        provisionerId: 'wt',
        workspaceId: 'ws-1',
        workspaceName: 'repo',
        workspacePath: reposRoot,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        boundSessions: []
      }
    ])
    describeEnvironmentLabelMock.mockResolvedValue('feat/from-plugin')
    providerScanOrphansMock.mockResolvedValue([orphanFree, orphanReserved])
    hasOverlappingReservationMock.mockImplementation((p: string) => p === orphanReserved)

    const snapshot = await service.listEnvironments()
    expect(snapshot.environments[0].label).toBe('feat/from-plugin')
    expect(snapshot.orphanDirectories.map((d) => d.path)).toEqual([orphanFree])
  })

  it('excludes custom worktrees placed inside app.userdata.data from app_data sizing', async () => {
    const customInAppData = path.join(appDataDir, 'custom-wt')
    await writeSizedFile(path.join(appDataDir, 'db.sqlite'), 500)
    await writeSizedFile(path.join(customInAppData, 'checkout.bin'), 200)
    cacheInspectWithOverlapMock.mockResolvedValueOnce({
      results: [
        { group: 'normal_cache', size: { bytes: 0, accuracy: 'estimated', completeness: 'complete' } },
        { group: 'site_data', size: { bytes: 0, accuracy: 'exact', completeness: 'complete' } },
        { group: 'logs', size: { bytes: 0, accuracy: 'exact', completeness: 'complete' } },
        { group: 'orphaned_data', size: { bytes: 0, accuracy: 'exact', completeness: 'complete' } },
        { group: 'legacy_v1', size: { bytes: 0, accuracy: 'estimated', completeness: 'complete' } }
      ],
      filesOverlapBytes: 0,
      appDataOverlapBytes: 0
    })
    listActivePathsMock.mockReturnValue([customInAppData])
    listAllActiveWithDetailsMock.mockReturnValue([
      {
        id: 'env-in-appdata',
        name: 'wt',
        path: customInAppData,
        pluginId: 'test.storage',
        provisionerId: 'wt',
        workspacePath: null,
        boundSessions: []
      }
    ])

    const overview = await service.inspectOverview()
    const byKey = Object.fromEntries(overview.categories.map((c) => [c.key, c.bytes]))
    expect(byKey.worktrees).toBe(200)
    expect(byKey.app_data).toBe(500)
  })

  it('cleanSafeEnvironments releases only existing unreferenced risk-free environments', async () => {
    const safePath = path.join(worktreesRoot, 'b', 'safe')
    const riskyPath = path.join(worktreesRoot, 'b', 'risky')
    const missingPath = path.join(worktreesRoot, 'b', 'missing')
    await writeSizedFile(path.join(safePath, 'f.bin'), 120)
    await writeSizedFile(path.join(riskyPath, 'f.bin'), 200)

    listUnreferencedMock.mockReturnValue([
      { id: 'env-safe', path: safePath },
      { id: 'env-risky', path: riskyPath },
      { id: 'env-missing', path: missingPath },
      { id: 'not-confirmed', path: safePath }
    ])
    inspectReleaseMock.mockImplementation((id: string) => {
      if (id === 'env-risky') {
        return Promise.resolve({
          available: true,
          inUse: false,
          pluginId: 'test.storage',
          risks: [{ messageKey: 'worktree.risk.unpushed', params: { count: 1 } }],
          options: []
        })
      }
      return Promise.resolve({
        available: true,
        inUse: false,
        pluginId: 'test.storage',
        risks: [],
        options: [{ id: 'deleteBranch', labelKey: 'worktree.release.delete_branch', defaultChecked: true }]
      })
    })

    const selection = ['env-safe', 'env-risky', 'env-missing', 'now-in-use']
    const result = await cleanup.cleanSafeEnvironments(selection)
    expect(listUnreferencedMock).toHaveBeenCalledWith(selection)
    expect(result).toEqual({ releasedCount: 1, skippedCount: 3, failedCount: 0, freedBytes: 120 })
    expect(releaseMock).toHaveBeenCalledTimes(1)
    expect(releaseMock).toHaveBeenCalledWith('env-safe', {
      keepFiles: false,
      force: false,
      options: { deleteBranch: true }
    })
  })

  it('excludes canonical worktree paths when app.userdata.data is symlink-aliased and forwards exclusions to cache inspection', async () => {
    const aliasUserData = path.join(outsideDir, 'alias-user-data')
    await fs.symlink(appUserData, aliasUserData)
    const customInCanonicalData = path.join(appDataDir, 'custom-wt')
    await writeSizedFile(path.join(appDataDir, 'db.sqlite'), 500)
    await writeSizedFile(path.join(customInCanonicalData, 'checkout.bin'), 200)

    const prevImpl = getPathMock.getMockImplementation()!
    getPathMock.mockImplementation((key: string) => {
      if (key === 'app.userdata.data') return path.join(aliasUserData, 'Data')
      return prevImpl(key)
    })

    const cacheResults = [
      {
        group: 'normal_cache' as const,
        size: { bytes: 0, accuracy: 'estimated' as const, completeness: 'complete' as const }
      },
      {
        group: 'site_data' as const,
        size: { bytes: 0, accuracy: 'exact' as const, completeness: 'complete' as const }
      },
      { group: 'logs' as const, size: { bytes: 0, accuracy: 'exact' as const, completeness: 'complete' as const } },
      {
        group: 'orphaned_data' as const,
        size: { bytes: 0, accuracy: 'exact' as const, completeness: 'complete' as const }
      },
      {
        group: 'legacy_v1' as const,
        size: { bytes: 0, accuracy: 'estimated' as const, completeness: 'complete' as const }
      }
    ]
    cacheInspectWithOverlapMock.mockResolvedValueOnce({
      results: cacheResults,
      filesOverlapBytes: 0,
      appDataOverlapBytes: 0
    })
    listActivePathsMock.mockReturnValue([customInCanonicalData])
    listAllActiveWithDetailsMock.mockReturnValue([
      {
        id: 'env-alias-appdata',
        name: 'wt',
        path: customInCanonicalData,
        pluginId: 'test.storage',
        provisionerId: 'wt',
        workspacePath: null,
        boundSessions: []
      }
    ])

    const overview = await service.inspectOverview()
    const byKey = Object.fromEntries(overview.categories.map((c) => [c.key, c.bytes]))
    expect(byKey.worktrees).toBe(200)
    expect(byKey.app_data).toBe(500)
    expect(overview.cacheGroups).toEqual(cacheResults)
    const callArgs = cacheInspectWithOverlapMock.mock.calls.at(-1)
    expect(callArgs?.[1]?.excludedPaths).toBeInstanceOf(Set)
    expect(callArgs?.[1]?.excludedPaths?.has(path.resolve(customInCanonicalData))).toBe(true)
  })
  it('skips unknown row activity and unsupported retention values without dispatching release', async () => {
    const file = path.join(worktreesRoot, 'tracked')
    await writeSizedFile(file, 12)
    const old = '2020-01-01T00:00:00.000Z'
    listUnreferencedMock.mockReturnValue([{ id: 'unknown', path: worktreesRoot, createdAt: old, updatedAt: 'unknown' }])
    expect((await cleanup.sweepExpiredEnvironments(() => 7)).skippedCount).toBe(1)
    expect((await cleanup.sweepExpiredEnvironments(() => 1)).skippedCount).toBe(0)
    expect(inspectReleaseMock).not.toHaveBeenCalled()
    expect(releaseMock).not.toHaveBeenCalled()
  })

  it('sweepExpiredEnvironments skips recently modified ignored files inside node_modules and cancels if policy turns off during sizing', async () => {
    const now = Date.UTC(2026, 11, 21, 0, 0, 0)
    const oldDate = new Date(now - 20 * 24 * 60 * 60 * 1000)
    const recentDate = new Date(now - 2 * 24 * 60 * 60 * 1000)
    const oldIso = oldDate.toISOString()

    // Case 1: recently modified file inside node_modules with old parent & root timestamps.
    const nmEnv = path.join(worktreesRoot, 'b', 'nm-env')
    const nmFile = path.join(nmEnv, 'node_modules', 'pkg', 'local.env')
    await writeSizedFile(nmFile, 32)
    await fs.utimes(nmFile, recentDate, recentDate)
    await fs.utimes(path.join(nmEnv, 'node_modules', 'pkg'), oldDate, oldDate)
    await fs.utimes(path.join(nmEnv, 'node_modules'), oldDate, oldDate)
    await fs.utimes(nmEnv, oldDate, oldDate)

    listUnreferencedMock.mockReturnValue([{ id: 'env-nm', path: nmEnv, createdAt: oldIso, updatedAt: oldIso }])
    const nmResult = await cleanup.sweepExpiredEnvironments(() => 14, now)
    expect(nmResult.releasedCount).toBe(0)
    expect(nmResult.skippedCount).toBe(1)
    expect(releaseMock).not.toHaveBeenCalled()

    // Case 2: policy switches to 0 during async measurePaths right before release admission.
    const safeEnv = path.join(worktreesRoot, 'b', 'safe-env')
    await writeSizedFile(path.join(safeEnv, 'file.bin'), 64)
    await fs.utimes(path.join(safeEnv, 'file.bin'), oldDate, oldDate)
    await fs.utimes(safeEnv, oldDate, oldDate)

    listUnreferencedMock.mockReturnValue([{ id: 'env-safe', path: safeEnv, createdAt: oldIso, updatedAt: oldIso }])
    let liveDays = 14
    const originalLstat = fs.lstat.bind(fs)
    let flipped = false
    const lstatSpy = vi.spyOn(fs, 'lstat').mockImplementation(async (...args) => {
      const result = await originalLstat(...args)
      // Flip policy to Off after inspectRelease starts final sizing (once inspectRelease has been called).
      if (!flipped && inspectReleaseMock.mock.calls.length > 0 && String(args[0]).endsWith('file.bin')) {
        flipped = true
        liveDays = 0
      }
      return result
    })
    try {
      const cancelResult = await cleanup.sweepExpiredEnvironments(() => liveDays, now)
      expect(cancelResult.releasedCount).toBe(0)
      expect(releaseMock).not.toHaveBeenCalled()
    } finally {
      lstatSpy.mockRestore()
    }
  })

  it('sweepExpiredEnvironments rechecks filesystem activity right before release admission', async () => {
    const now = Date.UTC(2026, 11, 21, 0, 0, 0)
    const oldDate = new Date(now - 20 * 24 * 60 * 60 * 1000)
    const recentDate = new Date(now - 2 * 24 * 60 * 60 * 1000)
    const oldIso = oldDate.toISOString()

    const envDir = path.join(worktreesRoot, 'b', 'edited-mid-sweep')
    const ignoredFile = path.join(envDir, '.env')
    await writeSizedFile(ignoredFile, 32)
    await fs.utimes(ignoredFile, oldDate, oldDate)
    await fs.utimes(envDir, oldDate, oldDate)

    listUnreferencedMock.mockReturnValue([{ id: 'env-edit', path: envDir, createdAt: oldIso, updatedAt: oldIso }])
    inspectReleaseMock.mockImplementationOnce(async () => {
      // Simulate an ignored file being edited while inspectRelease / sizing runs.
      await fs.utimes(ignoredFile, recentDate, recentDate)
      return { available: true, inUse: false, pluginId: 'test.storage', risks: [], options: [] }
    })

    const result = await cleanup.sweepExpiredEnvironments(() => 14, now)
    expect(result.releasedCount).toBe(0)
    expect(result.skippedCount).toBe(1)
    expect(releaseMock).not.toHaveBeenCalled()
  })

  it('sweepExpiredEnvironments rechecks filesystem activity after sizing', async () => {
    const now = Date.UTC(2026, 11, 21, 0, 0, 0)
    const oldDate = new Date(now - 20 * 24 * 60 * 60 * 1000)
    const recentDate = new Date(now - 2 * 24 * 60 * 60 * 1000)
    const oldIso = oldDate.toISOString()

    const envDir = path.join(worktreesRoot, 'b', 'edited-during-sizing')
    const trackedFile = path.join(envDir, 'tracked.txt')
    await writeSizedFile(trackedFile, 32)
    await fs.utimes(trackedFile, oldDate, oldDate)
    await fs.utimes(envDir, oldDate, oldDate)

    listUnreferencedMock.mockReturnValue([{ id: 'env-sizing', path: envDir, createdAt: oldIso, updatedAt: oldIso }])
    inspectReleaseMock.mockResolvedValueOnce({
      available: true,
      inUse: false,
      pluginId: 'test.storage',
      risks: [],
      options: []
    })

    const originalRealpath = fs.realpath.bind(fs)
    let touched = false
    const realpathSpy = vi.spyOn(fs, 'realpath').mockImplementation(async (targetPath, ...rest) => {
      const result = await originalRealpath(targetPath, ...rest)
      // Touch a tracked file after activity checks already ran, while sizing is in progress.
      if (!touched && path.resolve(String(targetPath)) === path.resolve(envDir)) {
        touched = true
        await fs.utimes(trackedFile, recentDate, recentDate)
      }
      return result
    })

    try {
      const result = await cleanup.sweepExpiredEnvironments(() => 14, now)
      expect(result.releasedCount).toBe(0)
      expect(result.skippedCount).toBe(1)
      expect(releaseMock).not.toHaveBeenCalled()
    } finally {
      realpathSpy.mockRestore()
    }
  })

  it('sweepExpiredEnvironments releases eligible expired environments and continues after errors', async () => {
    const now = Date.UTC(2026, 11, 21, 0, 0, 0)
    const oldDate = new Date(now - 20 * 24 * 60 * 60 * 1000)
    const recentDate = new Date(now - 2 * 24 * 60 * 60 * 1000)
    const oldIso = oldDate.toISOString()

    const expiredSafePath = path.join(worktreesRoot, 'b', 'expired-safe')
    const recentMtimePath = path.join(worktreesRoot, 'b', 'recent-mtime')
    const expiredRiskyPath = path.join(worktreesRoot, 'b', 'expired-risky')
    const expiredInUsePath = path.join(worktreesRoot, 'b', 'expired-in-use')
    const expiredUnavailablePath = path.join(worktreesRoot, 'b', 'expired-unavailable')
    const expiredFailPath = path.join(worktreesRoot, 'b', 'expired-fail')
    const realTargetPath = path.join(outsideDir, 'symlink-real')
    const symlinkPath = path.join(worktreesRoot, 'b', 'expired-symlink')
    const missingPath = path.join(worktreesRoot, 'b', 'expired-missing')

    await writeSizedFile(path.join(expiredSafePath, 'a.bin'), 120)
    await writeSizedFile(path.join(recentMtimePath, 'b.bin'), 80)
    await writeSizedFile(path.join(expiredRiskyPath, 'c.bin'), 90)
    await writeSizedFile(path.join(expiredInUsePath, 'd.bin'), 50)
    await writeSizedFile(path.join(expiredUnavailablePath, 'e.bin'), 60)
    await writeSizedFile(path.join(expiredFailPath, 'f.bin'), 70)
    await writeSizedFile(path.join(realTargetPath, 'g.bin'), 40)
    await fs.symlink(realTargetPath, symlinkPath)

    for (const [dir, file] of [
      [expiredSafePath, 'a.bin'],
      [expiredRiskyPath, 'c.bin'],
      [expiredInUsePath, 'd.bin'],
      [expiredUnavailablePath, 'e.bin'],
      [expiredFailPath, 'f.bin']
    ]) {
      await fs.utimes(path.join(dir, file), oldDate, oldDate)
      await fs.utimes(dir, oldDate, oldDate)
    }
    await fs.utimes(path.join(recentMtimePath, 'b.bin'), recentDate, recentDate)
    await fs.utimes(recentMtimePath, recentDate, recentDate)

    // Place the failing candidate before the eligible succeeding candidate to prove the loop does not break early.
    listUnreferencedMock.mockReturnValue([
      { id: 'env-fail', path: expiredFailPath, createdAt: oldIso, updatedAt: oldIso },
      { id: 'env-recent-mtime', path: recentMtimePath, createdAt: oldIso, updatedAt: oldIso },
      { id: 'env-missing', path: missingPath, createdAt: oldIso, updatedAt: oldIso },
      { id: 'env-risky', path: expiredRiskyPath, createdAt: oldIso, updatedAt: oldIso },
      { id: 'env-in-use', path: expiredInUsePath, createdAt: oldIso, updatedAt: oldIso },
      { id: 'env-unavailable', path: expiredUnavailablePath, createdAt: oldIso, updatedAt: oldIso },
      { id: 'env-symlink', path: symlinkPath, createdAt: oldIso, updatedAt: oldIso },
      { id: 'env-safe', path: expiredSafePath, createdAt: oldIso, updatedAt: oldIso }
    ])

    inspectReleaseMock.mockImplementation((id: string) => {
      if (id === 'env-risky') {
        return Promise.resolve({
          available: true,
          inUse: false,
          pluginId: 'test.storage',
          risks: [{ messageKey: 'worktree.risk.uncommitted', params: { count: 1 } }],
          options: []
        })
      }
      if (id === 'env-in-use') {
        return Promise.resolve({ available: true, inUse: true, pluginId: 'test.storage', risks: [], options: [] })
      }
      if (id === 'env-unavailable') {
        return Promise.resolve({ available: false, inUse: false, pluginId: 'test.storage', risks: [], options: [] })
      }
      return Promise.resolve({
        available: true,
        inUse: false,
        pluginId: 'test.storage',
        risks: [],
        options: [{ id: 'deleteBranch', labelKey: 'worktree.release.delete_branch', defaultChecked: true }]
      })
    })
    releaseMock.mockImplementation((id: string) => {
      if (id === 'env-fail') return Promise.reject(new Error('git remove failed'))
      return Promise.resolve(undefined)
    })

    const result = await cleanup.sweepExpiredEnvironments(() => 14, now)
    expect(result).toEqual({
      releasedCount: 1,
      skippedCount: 6,
      failedCount: 1,
      freedBytes: 120
    })
    expect(releaseMock).toHaveBeenCalledTimes(2)
    expect(releaseMock).toHaveBeenNthCalledWith(1, 'env-fail', {
      keepFiles: false,
      force: false,
      options: { deleteBranch: true },
      unattended: expect.objectContaining({ cutoffMs: expect.any(Number), isCurrent: expect.any(Function) })
    })
    expect(releaseMock).toHaveBeenNthCalledWith(2, 'env-safe', {
      keepFiles: false,
      force: false,
      options: { deleteBranch: true },
      unattended: expect.objectContaining({ cutoffMs: expect.any(Number), isCurrent: expect.any(Function) })
    })
  })

  it('catches an in-place edit to an already-visited file during the final activity scan', async () => {
    const now = Date.UTC(2026, 11, 21, 0, 0, 0)
    const oldDate = new Date(now - 20 * 24 * 60 * 60 * 1000)
    const recentDate = new Date(now - 2 * 24 * 60 * 60 * 1000)
    const oldIso = oldDate.toISOString()

    const envDir = path.join(worktreesRoot, 'b', 'edited-during-final-scan')
    const fileA = path.join(envDir, 'a.bin')
    const fileZ = path.join(envDir, 'z.bin')
    await writeSizedFile(fileA, 32)
    await writeSizedFile(fileZ, 32)
    await fs.utimes(fileA, oldDate, oldDate)
    await fs.utimes(fileZ, oldDate, oldDate)
    await fs.utimes(envDir, oldDate, oldDate)

    listUnreferencedMock.mockReturnValue([{ id: 'env-race', path: envDir, createdAt: oldIso, updatedAt: oldIso }])
    inspectReleaseMock.mockResolvedValueOnce({
      available: true,
      inUse: false,
      pluginId: 'test.storage',
      risks: [],
      options: []
    })

    const originalLstat = fs.lstat.bind(fs)
    let touched = false
    const visits = new Map<string, number>()
    const lstatSpy = vi.spyOn(fs, 'lstat').mockImplementation(async (targetPath, ...rest) => {
      const result = await originalLstat(targetPath, ...rest)
      const file = String(targetPath)
      if (file === fileA || file === fileZ) {
        visits.set(file, (visits.get(file) ?? 0) + 1)
        const other = file === fileA ? fileZ : fileA
        // Both files were sized and then visited by pass one. Change the sibling after its snapshot.
        if (!touched && visits.get(file) === 2 && visits.get(other) === 2) {
          touched = true
          await fs.utimes(other, recentDate, recentDate)
        }
      }
      return result
    })

    try {
      const result = await cleanup.sweepExpiredEnvironments(() => 14, now)
      expect(touched).toBe(true)
      expect(result.releasedCount).toBe(0)
      expect(result.skippedCount).toBe(1)
      expect(releaseMock).not.toHaveBeenCalled()
    } finally {
      lstatSpy.mockRestore()
    }
  })

  it.each([0, 90])(
    'does not release when the policy changes from 7 to %i during the last activity scan',
    async (days) => {
      const now = Date.now()
      const old = new Date(now - 20 * 86400000)
      const root = path.join(worktreesRoot, 'flip')
      const file = path.join(root, 'a')
      await writeSizedFile(file, 16)
      await fs.utimes(file, old, old)
      await fs.utimes(root, old, old)
      listUnreferencedMock.mockReturnValue([
        { id: 'flip', path: root, createdAt: old.toISOString(), updatedAt: old.toISOString() }
      ])
      const original = fs.lstat.bind(fs)
      let visits = 0
      let policy = 7
      const spy = vi.spyOn(fs, 'lstat').mockImplementation(async (target, ...rest) => {
        const stats = await original(target, ...rest)
        if (String(target) === file && ++visits === 3) policy = days
        return stats
      })
      try {
        const result = await cleanup.sweepExpiredEnvironments(() => policy, now)
        expect(policy).toBe(days)
        expect(result.releasedCount).toBe(0)
        expect(releaseMock).not.toHaveBeenCalled()
      } finally {
        spy.mockRestore()
      }
    }
  )
})
