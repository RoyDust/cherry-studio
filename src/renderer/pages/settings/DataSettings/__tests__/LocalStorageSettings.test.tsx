import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type * as CherryStudioUiModule from '@cherrystudio/ui'
import { popup } from '@renderer/services/popup'
import { toast } from '@renderer/services/toast'
import { localStorageErrorCodes } from '@shared/ipc/errors/localStorage'
import { WorkspaceEnvironmentErrorCode } from '@shared/ipc/errors/workspaceEnvironment'

import type * as LegacyV1BrowserDataModule from '../legacyV1BrowserData'

const {
  requestMock,
  onMock,
  useIpcOnListeners,
  navigateMock,
  getExtensionsMock,
  usePreferenceMock,
  setPreferenceMock,
  clearPersistMock,
  inspectLegacyBrowserMock,
  translateMock
} = vi.hoisted(() => ({
  requestMock: vi.fn(),
  onMock: vi.fn<(event: string, cb: () => void) => () => void>(() => () => {}),
  useIpcOnListeners: new Map<string, Set<(payload: unknown) => void>>(),
  navigateMock: vi.fn(),
  getExtensionsMock: vi.fn(() => []),
  usePreferenceMock: vi.fn(),
  setPreferenceMock: vi.fn(),
  clearPersistMock: vi.fn(),
  inspectLegacyBrowserMock: vi.fn(),
  translateMock: (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: translateMock
  })
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateMock
}))

vi.mock('@renderer/ipc', async () => {
  const React = await import('react')
  return {
    ipcApi: {
      request: requestMock,
      on: onMock
    },
    useIpcOn: (event: string, handler: (payload: unknown) => void) => {
      const handlerRef = React.useRef(handler)
      handlerRef.current = handler
      React.useEffect(() => {
        const listener = (payload: unknown) => handlerRef.current(payload)
        let set = useIpcOnListeners.get(event)
        if (!set) {
          set = new Set()
          useIpcOnListeners.set(event, set)
        }
        set.add(listener)
        return () => {
          set?.delete(listener)
        }
      }, [event])
    }
  }
})

vi.mock('@data/hooks/usePreference', () => ({
  usePreference: usePreferenceMock
}))

vi.mock('@renderer/hooks/useTheme', () => ({
  useTheme: () => ({ theme: 'light' })
}))

vi.mock('@renderer/services/plugins/uiPluginRegistry', () => ({
  clearPluginUiCaches: clearPersistMock,
  uiPluginRegistry: {
    getExtensions: getExtensionsMock
  },
  useUiPluginRegistrySnapshot: () => ({ version: 1 }),
  usePluginNamespaceTranslation: () => ({
    t: (key: string, params?: Record<string, string | number>) => (params ? `${key}:${JSON.stringify(params)}` : key)
  })
}))

vi.mock('@cherrystudio/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof CherryStudioUiModule>()
  return {
    ...actual,
    EmptyState: ({ title, description }: { title?: string; description?: string }) => (
      <div>
        <div>{title}</div>
        <div>{description}</div>
      </div>
    ),
    SearchInput: ({
      value,
      onChange,
      placeholder,
      containerClassName
    }: {
      value?: string
      onChange?: React.ChangeEventHandler<HTMLInputElement>
      placeholder?: string
      containerClassName?: string
    }) => (
      <div className={containerClassName}>
        <input value={value} onChange={onChange} placeholder={placeholder} />
      </div>
    ),
    Skeleton: ({ className }: { className?: string }) => <div className={className} />
  }
})

vi.mock('../DataSettingsSelect', () => ({
  DataSettingsSelect: ({
    label,
    value,
    onChange,
    options
  }: {
    label: string
    value: number
    onChange: (value: number) => void
    options: Array<{ value: number; label: string }>
  }) => (
    <select aria-label={label} value={String(value)} onChange={(event) => onChange(Number(event.target.value))}>
      {options.map((option) => (
        <option key={option.value} value={String(option.value)}>
          {option.label}
        </option>
      ))}
    </select>
  )
}))

vi.mock('@renderer/components/SettingsPrimitives', () => ({
  SettingDivider: () => <hr />,
  SettingGroup: ({ children, id }: { children: React.ReactNode; id?: string }) => <section id={id}>{children}</section>,
  SettingRow: ({ children, id, onClick }: { children: React.ReactNode; id?: string; onClick?: () => void }) => (
    <div id={id} onClick={onClick}>
      {children}
    </div>
  ),
  SettingRowTitle: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SettingsPageHeader: ({ title, action }: { title: React.ReactNode; action?: React.ReactNode }) => (
    <>
      <h1>{title}</h1>
      {action}
    </>
  ),
  SettingTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>
}))

vi.mock('../legacyV1BrowserData', async (importOriginal) => {
  const actual = await importOriginal<typeof LegacyV1BrowserDataModule>()
  return {
    ...actual,
    inspectLegacyV1BrowserData: (...args: Parameters<typeof actual.inspectLegacyV1BrowserData>) =>
      inspectLegacyBrowserMock(...args)
  }
})

import LocalStorageSettings from '../LocalStorageSettings/LocalStorageSettings'

const mockOverview = {
  disk: { freeBytes: 1024 * 1024 * 1024 },
  categories: [
    { key: 'worktrees' as const, bytes: 2048, completeness: 'complete' as const },
    { key: 'repos' as const, bytes: 4096, completeness: 'complete' as const },
    { key: 'app_data' as const, bytes: 1024, completeness: 'complete' as const },
    { key: 'local_models' as const, bytes: 384, completeness: 'complete' as const },
    { key: 'dependencies' as const, bytes: 128, completeness: 'complete' as const },
    { key: 'cache_logs' as const, bytes: 1892, completeness: 'complete' as const }
  ],
  breakdown: {
    files: { bytes: 300, completeness: 'complete' },
    database: { bytes: 700, completeness: 'complete' },
    other: { bytes: 24, completeness: 'complete' },
    toolchain: { bytes: 89, completeness: 'complete' },
    runtime: { bytes: 39, completeness: 'complete' },
    ovms: { bytes: 0, completeness: 'complete' }
  },
  totalBytes: 9572,
  completeness: 'complete' as const,
  paths: {
    appDataPath: '/Users/dev/appData',
    environmentRoots: ['/Users/dev/.cherrystudio/worktrees'],
    repositoryRoots: ['/Users/dev/.cherrystudio/repos'],
    homePath: '/Users/dev'
  },
  clonedRepos: [
    {
      pluginId: 'cherry.vcs',
      providerId: 'git-repositories',
      name: 'unused-repo',
      displayPath: 'github.com/org/unused-repo',
      path: '/Users/dev/.cherrystudio/repos/github.com/org/unused-repo',
      sizeBytes: 4096,
      sizeCompleteness: 'complete' as const,
      inUse: false,
      hasLocalWork: true,
      hasActiveCloneLock: false
    }
  ],
  cacheGroups: [
    {
      group: 'normal_cache' as const,
      size: { bytes: 1024, accuracy: 'estimated' as const, completeness: 'complete' as const }
    },
    {
      group: 'site_data' as const,
      size: { bytes: 512, accuracy: 'estimated' as const, completeness: 'complete' as const }
    },
    {
      group: 'orphaned_data' as const,
      size: { bytes: 0, accuracy: 'exact' as const, completeness: 'complete' as const }
    },
    {
      group: 'logs' as const,
      size: { bytes: 256, accuracy: 'exact' as const, completeness: 'complete' as const }
    },
    {
      group: 'legacy_v1' as const,
      size: { bytes: 100, accuracy: 'estimated' as const, completeness: 'complete' as const }
    }
  ]
}

const mockSnapshot = {
  environmentRoots: ['/Users/dev/.cherrystudio/worktrees'],
  environments: [
    {
      id: 'env-active',
      name: 'repo (feat/live)',
      label: 'feat/live',
      path: '/Users/dev/.cherrystudio/worktrees/repo/live',
      pluginId: 'cherry.vcs',
      workspaceName: 'cherry-studio',
      workspacePath: '/repo',
      pathStatus: 'exists' as const,
      sizeBytes: 1024,
      sizeCompleteness: 'complete' as const,
      claimedByWorkspace: false,
      boundSessions: [{ id: 's-1', name: 'Live session', trashed: false }],
      status: 'in_use' as const,
      risks: []
    },
    {
      id: 'env-safe',
      name: 'repo (feat/safe)',
      label: 'feat/safe',
      path: '/Users/dev/.cherrystudio/worktrees/repo/safe',
      pluginId: 'cherry.vcs',
      workspaceName: 'cherry-studio',
      workspacePath: '/repo',
      pathStatus: 'exists' as const,
      sizeBytes: 512,
      sizeCompleteness: 'complete' as const,
      claimedByWorkspace: false,
      boundSessions: [],
      status: 'safe' as const,
      risks: []
    },
    {
      id: 'env-risky',
      name: 'repo (feat/risky)',
      label: 'feat/risky',
      path: '/Users/dev/.cherrystudio/worktrees/repo/risky',
      pluginId: 'cherry.vcs',
      workspaceName: 'cherry-studio',
      workspacePath: '/repo',
      pathStatus: 'exists' as const,
      sizeBytes: 512,
      sizeCompleteness: 'complete' as const,
      claimedByWorkspace: false,
      boundSessions: [],
      status: 'risky' as const,
      risks: [{ messageKey: 'worktree.risk.uncommitted', params: { count: 3 } }]
    }
  ],
  orphanDirectories: [
    {
      pluginId: 'cherry.vcs',
      providerId: 'git-storage',
      name: 'orphan-dir',
      path: '/Users/dev/.cherrystudio/worktrees/orphan-dir',
      sizeBytes: 256,
      sizeCompleteness: 'complete' as const
    }
  ]
}

function emitUseIpcEvent(event: string, payload: unknown) {
  for (const listener of useIpcOnListeners.get(event) ?? []) {
    listener(payload)
  }
}

describe('LocalStorageSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useIpcOnListeners.clear()
    getExtensionsMock.mockReturnValue([])
    usePreferenceMock.mockReturnValue([0, setPreferenceMock])
    vi.stubGlobal('indexedDB', { databases: vi.fn().mockResolvedValue([]) })
    localStorage.clear()
    inspectLegacyBrowserMock.mockResolvedValue({
      bytes: 0,
      accuracy: 'estimated',
      completeness: 'complete'
    })
    requestMock.mockImplementation((route: string) => {
      if (route === 'app.local_storage.list_repos') return Promise.resolve(mockOverview.clonedRepos)
      if (route === 'app.local_storage.inspect_overview') return Promise.resolve(mockOverview)
      if (route === 'app.local_storage.list_environments') return Promise.resolve(mockSnapshot)
      if (route === 'app.local_storage.clean_safe_environments') {
        return Promise.resolve({ releasedCount: 1, skippedCount: 0, failedCount: 0, freedBytes: 512 })
      }
      if (route === 'agent.workspace.environment.inspect_release') {
        return Promise.resolve({
          available: true,
          inUse: false,
          pluginId: 'cherry.vcs',
          risks: [{ messageKey: 'worktree.risk.uncommitted', params: { count: 3 } }],
          options: [{ id: 'deleteBranch', labelKey: 'worktree.release.delete_branch', defaultChecked: false }]
        })
      }
      return Promise.resolve(undefined)
    })
  })

  it('renders single-source overview without app.cache_cleanup.inspect, navigates to worktrees, filters with real ToggleGroup, and focuses active bound sessions via IPC', async () => {
    render(<LocalStorageSettings />)
    await waitFor(() => expect(screen.getByText('settings.data.local_storage.overview.worktrees')).toBeInTheDocument())
    await waitFor(() => {
      const normalRow = screen.getByTestId('local-storage-cache-normal_cache')
      expect(within(normalRow).queryByText('settings.data.clear_cache.calculating')).not.toBeInTheDocument()
    })
    expect(requestMock).not.toHaveBeenCalledWith('app.local_storage.list_environments')
    expect(requestMock).not.toHaveBeenCalledWith('app.local_storage.list_repos')
    const repoSection = document.getElementById('setting-data-local-storage-repos')!
    fireEvent.click(within(repoSection).getByText('settings.data.local_storage.action.manage'))
    await screen.findByText('github.com/org/unused-repo')
    expect(screen.getByText('settings.data.local_storage.repos.local_work')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'settings.data.local_storage.action.review' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'common.back' }))
    expect(requestMock).not.toHaveBeenCalledWith('app.local_storage.list_environments')
    // Single-source overview.cacheGroups eliminates the 5x duplicate app.cache_cleanup.inspect requests.
    expect(requestMock).not.toHaveBeenCalledWith('app.cache_cleanup.inspect', expect.anything())

    fireEvent.click(screen.getByText('settings.data.local_storage.overview.worktrees'))
    await waitFor(() => expect(screen.getByText('feat/live')).toBeInTheDocument())

    // Clicking an active bound session chip delegates to navigation.focus_or_open_conversation instead of hijacking Settings router.
    fireEvent.click(screen.getByRole('button', { name: 'Live session' }))
    expect(requestMock).toHaveBeenCalledWith('navigation.focus_or_open_conversation', {
      target: { conversationType: 'agent', conversationId: 's-1' },
      title: 'Live session'
    })
    expect(navigateMock).not.toHaveBeenCalledWith(expect.objectContaining({ to: '/app/agents' }))

    const activeRow = screen.getByTestId('local-storage-env-env-active')
    expect(within(activeRow).queryByRole('button', { name: 'settings.data.local_storage.action.release' })).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: /settings\.data\.local_storage\.filter\.orphan/ }))
    expect(screen.queryByText('feat/live')).not.toBeInTheDocument()
    expect(screen.getByText('orphan-dir')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'common.back' }))
    await waitFor(() =>
      expect(screen.getByText('settings.data.clear_cache.options.normal_cache.title')).toBeInTheDocument()
    )
  })

  it('confirms only displayed safe IDs and defers environment refresh until the detail view opens', async () => {
    render(<LocalStorageSettings />)
    await waitFor(() => expect(requestMock).toHaveBeenCalledWith('app.local_storage.inspect_overview'))
    await waitFor(() => {
      const refreshBtn = screen.getByRole('button', { name: 'settings.data.local_storage.overview.refresh_aria' })
      expect(refreshBtn).toBeEnabled()
    })

    const overviewBefore = requestMock.mock.calls.filter(([r]) => r === 'app.local_storage.inspect_overview').length
    const envsBefore = requestMock.mock.calls.filter(([r]) => r === 'app.local_storage.list_environments').length

    fireEvent.click(screen.getByRole('button', { name: 'settings.data.local_storage.overview.refresh_aria' }))
    await waitFor(() => {
      expect(requestMock.mock.calls.filter(([r]) => r === 'app.local_storage.inspect_overview').length).toBe(
        overviewBefore + 1
      )
      expect(requestMock.mock.calls.filter(([r]) => r === 'app.local_storage.list_environments').length).toBe(
        envsBefore
      )
    })

    fireEvent.click(screen.getByText('settings.data.local_storage.overview.worktrees'))
    await waitFor(() => expect(screen.getByText('feat/safe')).toBeInTheDocument())
    const search = screen.getByPlaceholderText('settings.data.local_storage.search_placeholder')
    fireEvent.change(search, { target: { value: 'feat/live' } })
    expect(screen.getByRole('button', { name: /settings\.data\.local_storage\.action\.clean_safe/ })).toBeDisabled()
    fireEvent.change(search, { target: { value: 'feat/safe' } })
    const confirm = vi.spyOn(popup, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const button = screen.getByRole('button', { name: /settings\.data\.local_storage\.action\.clean_safe/ })
    fireEvent.click(button)
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ okButtonProps: { danger: true } }))
    )
    const preview = render(<>{confirm.mock.calls[0][0].content}</>)
    expect(within(preview.container).getByText(/feat\/safe/)).toBeInTheDocument()
    expect(within(preview.container).queryByText(/feat\/risky/)).toBeNull()
    expect(within(preview.container).getByText(/estimated.*512 B/)).toBeInTheDocument()
    preview.unmount()
    expect(requestMock).not.toHaveBeenCalledWith('app.local_storage.clean_safe_environments', expect.anything())
    await waitFor(() => expect(button).toBeEnabled())
    fireEvent.click(button)
    await waitFor(() =>
      expect(requestMock).toHaveBeenCalledWith('app.local_storage.clean_safe_environments', {
        environmentIds: ['env-safe']
      })
    )
    confirm.mockRestore()
  })

  it('discards stale inspect_release responses when switching targets and handles WORKSPACE_ENVIRONMENT_IN_USE / PROVISIONER_NOT_FOUND', async () => {
    let resolveSafeInspect!: (value: unknown) => void
    let resolveRiskyInspect!: (value: unknown) => void
    const previousImpl = requestMock.getMockImplementation()!
    requestMock.mockImplementation((route: string, input?: { environmentId?: string }) => {
      if (route === 'agent.workspace.environment.inspect_release') {
        if (input?.environmentId === 'env-safe') {
          return new Promise((resolve) => {
            resolveSafeInspect = resolve
          })
        }
        return new Promise((resolve) => {
          resolveRiskyInspect = resolve
        })
      }
      return previousImpl(route, input)
    })

    render(<LocalStorageSettings view="worktrees" />)
    await waitFor(() => expect(screen.getByText('feat/safe')).toBeInTheDocument())

    const safeRow = screen.getByTestId('local-storage-env-env-safe')
    fireEvent.click(within(safeRow).getByRole('button', { name: 'settings.data.local_storage.action.release' }))
    await waitFor(() => expect(screen.getByText('settings.data.local_storage.modal.inspecting')).toBeInTheDocument())

    // Switch target to env-risky before env-safe's slower inspect_release resolves.
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }))
    const riskyRow = screen.getByTestId('local-storage-env-env-risky')
    fireEvent.click(within(riskyRow).getByRole('button', { name: 'settings.data.local_storage.action.review' }))

    resolveRiskyInspect({
      available: true,
      inUse: false,
      pluginId: 'cherry.vcs',
      risks: [{ messageKey: 'worktree.risk.uncommitted', params: { count: 3 } }],
      options: [{ id: 'deleteBranch', labelKey: 'worktree.release.delete_branch', defaultChecked: false }]
    })
    await waitFor(() => expect(screen.getByText('settings.data.local_storage.modal.risks_heading')).toBeInTheDocument())

    // Late response from env-safe must not overwrite env-risky's inspection risks.
    resolveSafeInspect({
      available: true,
      inUse: false,
      pluginId: 'cherry.vcs',
      risks: [],
      options: [{ id: 'deleteBranch', labelKey: 'worktree.release.delete_branch', defaultChecked: true }]
    })
    await Promise.resolve()
    expect(screen.getByText('settings.data.local_storage.modal.risks_heading')).toBeInTheDocument()

    // First confirm attempt hits WORKSPACE_ENVIRONMENT_IN_USE -> warns and refreshes inspection.
    const warningSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '')
    try {
      requestMock.mockImplementation((route: string, input?: unknown) => {
        if (route === 'agent.workspace.environment.release') {
          return Promise.reject(Object.assign(new Error('in use'), { code: WorkspaceEnvironmentErrorCode.IN_USE }))
        }
        if (route === 'agent.workspace.environment.inspect_release') {
          return Promise.resolve({
            available: true,
            inUse: false,
            pluginId: 'cherry.vcs',
            risks: [{ messageKey: 'worktree.risk.uncommitted', params: { count: 3 } }],
            options: [{ id: 'deleteBranch', labelKey: 'worktree.release.delete_branch', defaultChecked: false }]
          })
        }
        return previousImpl(route, input)
      })

      expect(
        await screen.findByRole('button', { name: 'settings.data.local_storage.modal.confirm_keep' })
      ).toBeEnabled()
      const deleteOption = within(screen.getByRole('dialog')).getAllByRole('radio')[0]
      expect(deleteOption).not.toBeChecked()
      fireEvent.click(deleteOption)
      fireEvent.click(screen.getByRole('button', { name: 'settings.data.local_storage.modal.confirm_force_delete' }))
      await waitFor(() => expect(warningSpy).toHaveBeenCalledWith('settings.data.local_storage.toast.target_in_use'))

      // Next confirm attempt hits PROVISIONER_NOT_FOUND -> degrades to plugin_unavailable keepFiles mode.
      requestMock.mockImplementation((route: string, input?: unknown) => {
        if (route === 'agent.workspace.environment.release') {
          return Promise.reject(
            Object.assign(new Error('missing plugin'), { code: WorkspaceEnvironmentErrorCode.PROVISIONER_NOT_FOUND })
          )
        }
        if (route === 'agent.workspace.environment.inspect_release') {
          return Promise.resolve({
            available: false,
            inUse: false,
            pluginId: 'cherry.vcs',
            risks: [],
            options: []
          })
        }
        return previousImpl(route, input)
      })

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'settings.data.local_storage.modal.confirm_keep' })).toBeEnabled()
      )
      fireEvent.click(within(screen.getByRole('dialog')).getAllByRole('radio')[0])
      fireEvent.click(screen.getByRole('button', { name: 'settings.data.local_storage.modal.confirm_force_delete' }))
      await waitFor(() =>
        expect(screen.getByText('settings.data.local_storage.modal.plugin_unavailable')).toBeInTheDocument()
      )
      expect(screen.getByRole('button', { name: 'settings.data.local_storage.modal.confirm_keep' })).toBeEnabled()
    } finally {
      warningSpy.mockRestore()
    }
  })

  it('auto-closes modal and refreshes list when orphan removal returns TARGET_NOT_FOUND', async () => {
    const warningSpy = vi.spyOn(toast, 'warning').mockImplementation(() => '')
    const previousImpl = requestMock.getMockImplementation()!
    requestMock.mockImplementation((route: string, input?: unknown) => {
      if (route === 'app.local_storage.remove_orphan_directory') {
        return Promise.reject(
          Object.assign(new Error('deleted externally'), { code: localStorageErrorCodes.TARGET_NOT_FOUND })
        )
      }
      return previousImpl(route, input)
    })

    try {
      render(<LocalStorageSettings view="worktrees" />)
      const orphanRow = await waitFor(() => screen.getByTestId('local-storage-orphan-orphan-dir'))
      fireEvent.click(within(orphanRow).getByRole('button', { name: 'settings.data.local_storage.action.review' }))

      await waitFor(() =>
        expect(screen.getByText('settings.data.local_storage.modal.orphan_title')).toBeInTheDocument()
      )
      fireEvent.click(screen.getByRole('button', { name: 'settings.data.local_storage.modal.confirm_orphan' }))

      await waitFor(() =>
        expect(requestMock).toHaveBeenCalledWith('app.local_storage.remove_orphan_directory', {
          path: '/Users/dev/.cherrystudio/worktrees/orphan-dir',
          pluginId: 'cherry.vcs',
          providerId: 'git-storage'
        })
      )
      await waitFor(() => expect(warningSpy).toHaveBeenCalledWith('settings.data.local_storage.toast.target_not_found'))
      await waitFor(() =>
        expect(screen.queryByText('settings.data.local_storage.modal.orphan_title')).not.toBeInTheDocument()
      )
    } finally {
      warningSpy.mockRestore()
    }
  })

  it('renders plugin settings contributed through localStorageSettingsSlot and refreshes on real useIpcOn plugin.storage_cleared', async () => {
    getExtensionsMock.mockReturnValue([
      {
        pluginId: 'cherry.vcs',
        contribution: {
          id: 'worktree-settings',
          titleKey: 'settings.section.worktree',
          schema: [
            {
              key: 'worktree.rootDir',
              type: 'string',
              inputKind: 'directory',
              labelKey: 'settings.worktree.root_dir.label',
              defaultValue: ''
            }
          ]
        }
      }
    ] as never)
    requestMock.mockImplementation((route: string) => {
      if (route === 'app.local_storage.list_repos') return Promise.resolve(mockOverview.clonedRepos)
      if (route === 'app.local_storage.inspect_overview') return Promise.resolve(mockOverview)
      if (route === 'app.local_storage.list_environments') return Promise.resolve(mockSnapshot)
      if (route === 'plugin.settings.get') return Promise.resolve({ generation: 1, values: {} })
      return Promise.resolve(undefined)
    })

    render(<LocalStorageSettings view="worktrees" />)
    await waitFor(() => expect(screen.getByText('settings.section.worktree')).toBeInTheDocument())
    expect(screen.getByText('settings.worktree.root_dir.label')).toBeInTheDocument()

    const overviewCallsBefore = requestMock.mock.calls.filter(
      ([r]) => r === 'app.local_storage.inspect_overview'
    ).length

    act(() => {
      emitUseIpcEvent('plugin.storage_cleared', { pluginId: 'cherry.vcs', scope: 'data', generation: 2 })
    })

    await waitFor(() => {
      expect(requestMock.mock.calls.filter(([r]) => r === 'app.local_storage.inspect_overview').length).toBeGreaterThan(
        overviewCallsBefore
      )
    })
  })

  it('shows the components of app storage and returns without a duplicate inspection', async () => {
    render(<LocalStorageSettings />)
    await screen.findByText('9.3 KB')
    fireEvent.click(screen.getByText('settings.data.local_storage.overview.app_data'))
    expect(await screen.findByText('700 B')).toBeVisible()
    expect(screen.getByText('300 B')).toBeVisible()
    expect(screen.getByText('24 B')).toBeVisible()
    fireEvent.click(screen.getByText('~/appData'))
    expect(requestMock).toHaveBeenCalledWith('system.shell.open_path', '/Users/dev/appData')
    fireEvent.click(screen.getByRole('button', { name: 'common.back' }))
    expect(screen.getByText('settings.data.local_storage.overview.worktrees')).toBeVisible()
    expect(requestMock.mock.calls.filter(([r]) => r === 'app.local_storage.inspect_overview')).toHaveLength(1)
  })

  it('keeps site sessions until the user confirms clearing that group', async () => {
    const confirm = vi.spyOn(popup, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    try {
      render(<LocalStorageSettings />)
      const row = await screen.findByTestId('local-storage-cache-site_data')
      const clear = within(row).getByRole('button', { name: 'common.clear' })
      await waitFor(() => expect(clear).toBeEnabled())
      fireEvent.click(clear)
      await waitFor(() =>
        expect(confirm).toHaveBeenCalledWith(
          expect.objectContaining({
            content: 'settings.data.clear_cache.options.site_data.description'
          })
        )
      )
      expect(requestMock).not.toHaveBeenCalledWith('app.cache_cleanup.run', expect.anything())
      requestMock.mockResolvedValueOnce({ results: [{ group: 'site_data', status: 'cleared' }] })
      fireEvent.click(clear)
      await waitFor(() => expect(requestMock).toHaveBeenCalledWith('app.cache_cleanup.run', { groups: ['site_data'] }))
    } finally {
      confirm.mockRestore()
    }
  })

  it.each([
    ['skipped', 'warning'],
    ['not_found', 'info']
  ] as const)('reports %s without claiming anything was removed', async (status, kind) => {
    const message = vi.spyOn(toast, kind).mockImplementation(() => '')
    try {
      render(<LocalStorageSettings />)
      const row = await screen.findByTestId('local-storage-cache-normal_cache')
      const clear = within(row).getByRole('button', { name: 'common.clear' })
      await waitFor(() => expect(clear).toBeEnabled())
      requestMock.mockResolvedValueOnce({ results: [{ group: 'normal_cache', status }] })
      fireEvent.click(clear)
      await waitFor(() =>
        expect(message).toHaveBeenCalledWith(
          translateMock('settings.data.clear_cache.' + status, {
            name: 'settings.data.clear_cache.options.normal_cache.title'
          })
        )
      )
    } finally {
      message.mockRestore()
    }
  })

  it('leaves the cleared size unavailable if the refresh rejects', async () => {
    render(<LocalStorageSettings />)
    const row = await screen.findByTestId('local-storage-cache-normal_cache')
    await waitFor(() => expect(row.textContent).toContain('1.0 KB'))
    requestMock
      .mockResolvedValueOnce({ results: [{ group: 'normal_cache', status: 'cleared' }] })
      .mockRejectedValueOnce(new Error('refresh failed'))
    fireEvent.click(within(row).getByRole('button', { name: 'common.clear' }))
    await waitFor(() => expect(row.textContent).toContain('settings.data.clear_cache.unavailable'))
    expect(row.textContent).not.toContain('1.0 KB')
    expect(within(row).getByRole('button', { name: 'common.clear' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    await waitFor(() => expect(row).toHaveTextContent('1.0 KB'))
    expect(within(row).getByRole('button', { name: 'common.clear' })).toBeEnabled()
  })
  it('invalidates cleared cache row bytes while post-clear inspect_overview is still pending and guards legacy_v1 retry marker failures', async () => {
    const failureSpy = vi.spyOn(toast, 'error').mockImplementation(() => '')
    const confirmSpy = vi.spyOn(popup, 'confirm').mockResolvedValueOnce(true)

    try {
      render(<LocalStorageSettings />)
      const normalRow = await waitFor(() => {
        const el = screen.getByTestId('local-storage-cache-normal_cache')
        expect(within(el).queryByText('settings.data.clear_cache.calculating')).not.toBeInTheDocument()
        return el
      })
      expect(normalRow.textContent).toContain('1.0 KB')
      const orphanedRow = screen.getByTestId('local-storage-cache-orphaned_data')
      expect(within(orphanedRow).getByRole('button', { name: 'common.clear' })).toBeDisabled()

      let resolvePostClearOverview!: (value: typeof mockOverview) => void
      const previousImpl = requestMock.getMockImplementation()!
      requestMock.mockImplementation((route: string, input?: { groups?: string[] }) => {
        if (route === 'app.cache_cleanup.run') {
          return Promise.resolve({ results: [{ group: 'normal_cache', status: 'cleared' }] })
        }
        if (route === 'app.local_storage.inspect_overview') {
          return new Promise((resolve) => {
            resolvePostClearOverview = resolve
          })
        }
        return previousImpl(route, input)
      })

      fireEvent.click(within(normalRow).getByRole('button', { name: 'common.clear' }))
      await waitFor(() =>
        expect(requestMock).toHaveBeenCalledWith('app.cache_cleanup.run', { groups: ['normal_cache'] })
      )
      // While refreshOverview() is still in flight after cleanup resolves, stale 1.0 KB bytes must NOT flash back.
      await waitFor(() => expect(resolvePostClearOverview).toBeDefined())
      expect(within(normalRow).getByText('settings.data.clear_cache.calculating')).toBeInTheDocument()
      expect(normalRow.textContent).not.toContain('1.0 KB')
      expect(within(normalRow).getByRole('button', { name: 'common.clear' })).toBeDisabled()

      resolvePostClearOverview({
        ...mockOverview,
        cacheGroups: mockOverview.cacheGroups.map((g) =>
          g.group === 'normal_cache'
            ? { ...g, size: { bytes: 0, accuracy: 'estimated' as const, completeness: 'complete' as const } }
            : g
        )
      })
      await waitFor(() =>
        expect(within(normalRow).queryByText('settings.data.clear_cache.calculating')).not.toBeInTheDocument()
      )
      expect(normalRow.textContent).toContain('0 B')

      requestMock.mockImplementation(previousImpl)
      requestMock.mockClear()
      const legacyRow = await waitFor(() => {
        const el = screen.getByTestId('local-storage-cache-legacy_v1')
        expect(within(el).getByRole('button', { name: 'common.clear' })).toBeEnabled()
        return el
      })
      vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new DOMException('quota exceeded', 'QuotaExceededError')
      })

      fireEvent.click(within(legacyRow).getByRole('button', { name: 'common.clear' }))
      await waitFor(() =>
        expect(confirmSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'settings.data.clear_cache.legacy_delete_warning.title',
            okText: 'settings.data.clear_cache.legacy_delete_warning.confirm'
          })
        )
      )
      await waitFor(() => expect(failureSpy).toHaveBeenCalledWith('settings.data.clear_cache.error'))
      expect(requestMock).not.toHaveBeenCalledWith('app.cache_cleanup.run', expect.anything())
    } finally {
      failureSpy.mockRestore()
      confirmSpy.mockRestore()
    }
  })

  it('re-enables cache Clear buttons when cleanup resolves after switching to worktrees subview and back', async () => {
    let finishCleanup!: (value: { results: Array<{ group: string; status: string }> }) => void
    const previousImpl = requestMock.getMockImplementation()!
    requestMock.mockImplementation((route: string, input?: { groups?: string[] }) => {
      if (route === 'app.cache_cleanup.run') {
        return new Promise((resolve) => {
          finishCleanup = resolve
        })
      }
      return previousImpl(route, input)
    })

    render(<LocalStorageSettings />)
    const normalRow = await waitFor(() => {
      const el = screen.getByTestId('local-storage-cache-normal_cache')
      expect(within(el).getByRole('button', { name: 'common.clear' })).toBeEnabled()
      return el
    })

    fireEvent.click(within(normalRow).getByRole('button', { name: 'common.clear' }))
    await waitFor(() => expect(within(normalRow).getByRole('button', { name: 'common.clear' })).toBeDisabled())

    fireEvent.click(screen.getByText('settings.data.local_storage.overview.worktrees'))
    await waitFor(() => expect(screen.getByText('feat/live')).toBeInTheDocument())

    finishCleanup({ results: [{ group: 'normal_cache', status: 'cleared' }] })
    await waitFor(() => expect(requestMock).toHaveBeenCalledWith('app.local_storage.inspect_overview'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    fireEvent.click(screen.getByRole('button', { name: 'common.back' }))
    await waitFor(() => {
      const row = screen.getByTestId('local-storage-cache-normal_cache')
      expect(within(row).getByRole('button', { name: 'common.clear' })).toBeEnabled()
    })
  })

  it('refreshes storage snapshot on app.local_storage.changed for detached releases', async () => {
    const listeners = new Map<string, () => void>()
    onMock.mockImplementation((event: string, cb: () => void) => {
      listeners.set(event, cb)
      return () => {
        listeners.delete(event)
      }
    })

    render(<LocalStorageSettings />)
    await waitFor(() => expect(requestMock).toHaveBeenCalledWith('app.local_storage.inspect_overview'))
    const callsBefore = requestMock.mock.calls.filter(
      ([route]) => route === 'app.local_storage.inspect_overview'
    ).length

    listeners.get('app.local_storage.changed')?.()
    await waitFor(() => {
      const callsAfter = requestMock.mock.calls.filter(
        ([route]) => route === 'app.local_storage.inspect_overview'
      ).length
      expect(callsAfter).toBe(callsBefore + 1)
    })
  })

  it('keeps missing-environment record cleanup strictly record-only even if inspect_release reports available', async () => {
    const missingEnv = {
      ...mockSnapshot.environments[1],
      id: 'env-missing',
      name: 'missing',
      label: 'feat/missing',
      pathStatus: 'missing' as const,
      status: 'missing' as const
    }
    const previousImpl = requestMock.getMockImplementation()!
    requestMock.mockImplementation((route: string, input?: unknown) => {
      if (route === 'app.local_storage.list_environments') {
        return Promise.resolve({ ...mockSnapshot, environments: [missingEnv], orphanDirectories: [] })
      }
      return previousImpl(route, input)
    })

    render(<LocalStorageSettings view="worktrees" />)
    const missingRow = await waitFor(() => screen.getByTestId('local-storage-env-env-missing'))
    fireEvent.click(within(missingRow).getByRole('button', { name: 'settings.data.local_storage.action.clean_record' }))

    await waitFor(() => expect(screen.getByText('settings.data.local_storage.modal.missing_title')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'settings.data.local_storage.modal.confirm_missing' }))

    await waitFor(() =>
      expect(requestMock).toHaveBeenCalledWith('agent.workspace.environment.release', {
        environmentId: 'env-missing',
        keepFiles: true,
        force: false,
        options: {}
      })
    )
    expect(requestMock).not.toHaveBeenCalledWith('agent.workspace.environment.inspect_release', expect.anything())
  })

  it('keeps legacy_v1 in loading state with fallback total until browser scan finishes, merges bytes, and preserves partial status on browser scan failure', async () => {
    const legacyValue = 'legacy'
    localStorage.setItem('persist:cherry-studio', legacyValue)
    const browserBytes = new TextEncoder().encode('persist:cherry-studio').byteLength + legacyValue.length

    let resolveBrowserScan!: (value: {
      bytes: number | null
      accuracy: 'estimated' | 'unavailable'
      completeness: 'complete' | 'partial'
    }) => void
    inspectLegacyBrowserMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveBrowserScan = resolve
        })
    )

    render(<LocalStorageSettings />)
    await waitFor(() => {
      const normalRow = screen.getByTestId('local-storage-cache-normal_cache')
      expect(within(normalRow).queryByText('settings.data.clear_cache.calculating')).not.toBeInTheDocument()
    })

    // Main overview already resolved with legacy_v1 = 100 B, but browser scan is still pending:
    // legacy_v1 row MUST stay in loading state (never prematurely showing 100 B or 0 B) and fallback total is kept.
    const legacyRow = screen.getByTestId('local-storage-cache-legacy_v1')
    expect(within(legacyRow).getByText('settings.data.clear_cache.calculating')).toBeInTheDocument()
    expect(within(legacyRow).getByRole('button', { name: 'common.clear' })).toBeDisabled()
    const overviewSection = document.getElementById('setting-data-local-storage-overview')!
    // mockOverview.totalBytes is 9572 B = 9.3 KB.
    expect(overviewSection.textContent).toContain('9.3 KB')

    resolveBrowserScan({
      bytes: browserBytes,
      accuracy: 'estimated',
      completeness: 'complete'
    })

    await waitFor(() => {
      expect(within(legacyRow).queryByText('settings.data.clear_cache.calculating')).not.toBeInTheDocument()
    })
    expect(legacyRow.textContent).toContain(`${100 + browserBytes} B`)

    // Simulate browser scan failure on manual refresh -> preserves partial status.
    inspectLegacyBrowserMock.mockRejectedValueOnce(new Error('IndexedDB corrupted'))
    fireEvent.click(screen.getByRole('button', { name: 'settings.data.local_storage.overview.refresh_aria' }))

    await waitFor(() => {
      expect(legacyRow.textContent).toContain('settings.data.clear_cache.total_partial')
      expect(screen.queryByText(/settings.data.local_storage.estimated/)).not.toBeInTheDocument()
    })
  })
  it('requires approval before an immediate sweep and allows disabling without a prompt', async () => {
    const confirm = vi.spyOn(popup, 'confirm').mockResolvedValue(false)
    try {
      usePreferenceMock.mockReturnValue([30, setPreferenceMock])
      render(<LocalStorageSettings view="worktrees" />)
      const select = await screen.findByLabelText('settings.data.local_storage.auto_release.label')
      fireEvent.change(select, { target: { value: '7' } })
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(select).toHaveValue('30'))
      expect(setPreferenceMock).not.toHaveBeenCalled()
      fireEvent.change(select, { target: { value: '0' } })
      await waitFor(() => expect(setPreferenceMock).toHaveBeenCalledWith(0))
      expect(confirm).toHaveBeenCalledTimes(1)
    } finally {
      confirm.mockRestore()
    }
  })

  it('separates batch candidates from risks and preserves search when returning', async () => {
    render(<LocalStorageSettings view="worktrees" />)
    await screen.findByText('feat/live')
    fireEvent.click(screen.getByRole('radio', { name: /local_storage.status.safe/ }))
    expect(screen.getByText('feat/safe')).toBeInTheDocument()
    expect(screen.queryByText('feat/risky')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText('settings.data.local_storage.search_placeholder'), {
      target: { value: 'sidebar' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'common.back' }))
    fireEvent.click(screen.getByText('settings.data.local_storage.overview.worktrees'))
    expect(await screen.findByDisplayValue('sidebar')).toBeInTheDocument()
  })

  it('renders auto-release retention select and updates preference value', async () => {
    render(<LocalStorageSettings view="worktrees" />)
    await waitFor(() =>
      expect(screen.getByLabelText('settings.data.local_storage.auto_release.label')).toBeInTheDocument()
    )

    const select = screen.getByLabelText('settings.data.local_storage.auto_release.label')
    expect(select).toHaveValue('0')
    expect(screen.getByRole('option', { name: 'settings.data.local_storage.auto_release.off' })).toBeInTheDocument()

    const confirm = vi.spyOn(popup, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    try {
      fireEvent.change(select, { target: { value: '14' } })
      await waitFor(() => expect(confirm).toHaveBeenCalledOnce())
      expect(setPreferenceMock).not.toHaveBeenCalled()
      fireEvent.change(select, { target: { value: '14' } })
      await waitFor(() => expect(setPreferenceMock).toHaveBeenCalledWith(14))
    } finally {
      confirm.mockRestore()
    }
  })

  it('reports rejected retention writes and keeps the last saved value', async () => {
    setPreferenceMock.mockRejectedValueOnce(new Error('write failed'))
    const approval = vi.spyOn(popup, 'confirm').mockResolvedValue(true)
    const failure = vi.spyOn(toast, 'error').mockImplementation(() => '')
    try {
      render(<LocalStorageSettings view="worktrees" />)
      const select = await screen.findByLabelText('settings.data.local_storage.auto_release.label')
      fireEvent.change(select, { target: { value: '7' } })
      await waitFor(() => expect(failure).toHaveBeenCalledWith('settings.data.local_storage.toast.action_failed'))
      expect(select).toHaveValue('0')
    } finally {
      approval.mockRestore()
      failure.mockRestore()
    }
  })
})
