import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PluginError, PluginErrorCode } from '@cherrystudio/plugin-sdk'
import type * as AgentWorkspaceEnvironmentServiceModule from '@data/services/AgentWorkspaceEnvironmentService'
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

vi.mock('@main/ai/agents/WorkspaceEnvironmentService', () => ({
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
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cherry-local-storage-'))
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
    expect(byKey.app_data).toBe(500) // 525 raw - 25 overlap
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
    cacheInspectWithOverlapMock.mockResolvedValueOnce({ results: cacheResults, appDataOverlapBytes: 0 })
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
})
