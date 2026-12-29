import { useNavigate } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  Copy,
  Folder,
  FolderGit2,
  FolderOpen,
  GitBranch,
  MessageSquare,
  RefreshCw,
  Trash2
} from 'lucide-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { localStorageSettingsSlot } from '@cherrystudio/plugin-sdk/ui'
import {
  Badge,
  Button,
  EmptyState,
  HelpTooltip,
  SearchInput,
  Skeleton,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip
} from '@cherrystudio/ui'
import { usePreference } from '@data/hooks/usePreference'
import { loggerService } from '@logger'
import { ErrorBoundary } from '@renderer/components/ErrorBoundary'
import { PluginSchemaSettingsSection } from '@renderer/components/plugins/PluginSchemaSettingsSection'
import { SettingDivider, SettingGroup, SettingRow, SettingRowTitle } from '@renderer/components/SettingsPrimitives'
import { useTheme } from '@renderer/hooks/useTheme'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { settingsFlatDividerClassName } from '@renderer/pages/settings/settingsStyles'
import {
  uiPluginRegistry,
  usePluginNamespaceTranslation,
  useUiPluginRegistrySnapshot
} from '@renderer/services/plugins/uiPluginRegistry'
import { popup } from '@renderer/services/popup'
import { toast } from '@renderer/services/toast'
import { formatFileSize } from '@renderer/utils/file'
import { cn } from '@renderer/utils/style'
import type {
  LocalStorageEnvironmentsSnapshot,
  LocalStorageManagedEnvironment,
  LocalStorageOrphanDirectory,
  LocalStorageOverview
} from '@shared/types/localStorage'

import { DataSettingsSelect } from '../DataSettingsSelect'
import { dataSettingsFirstGroupClassName } from '../dataSettingsStyles'
import { formatBytes, shortenHome, handleOpenPath } from './storageDisplay'
import { type LocalStorageReleaseTarget } from './WorkspaceEnvironmentReleaseModal'
const logger = loggerService.withContext('LocalStorageSettings')
type EnvironmentFilter = 'all' | 'pending' | 'in_use' | 'orphan'
function PluginRiskBadge({
  pluginId,
  messageKey,
  params
}: {
  readonly pluginId: string
  readonly messageKey: string
  readonly params?: Readonly<Record<string, string | number>>
}) {
  const { t } = usePluginNamespaceTranslation(pluginId)
  return (
    <Badge
      variant="outline"
      className="border-warning-border bg-warning-subtle px-1.5 py-0 text-xs font-normal text-warning-subtle-foreground">
      {t(messageKey, params)}
    </Badge>
  )
}

function StatusBadge({ status }: { readonly status: LocalStorageManagedEnvironment['status'] }) {
  const { t } = useTranslation()
  switch (status) {
    case 'in_use':
      return (
        <Badge variant="secondary" className="px-1.5 py-0 text-xs font-normal text-foreground">
          {t('settings.data.local_storage.status.in_use')}
        </Badge>
      )
    case 'safe':
      return (
        <Badge
          variant="outline"
          className="border-success-border bg-success-subtle px-1.5 py-0 text-xs font-normal text-success-subtle-foreground">
          {t('settings.data.local_storage.status.safe')}
        </Badge>
      )
    case 'risky':
      return (
        <Badge
          variant="outline"
          className="gap-1 border-warning-border bg-warning-subtle px-1.5 py-0 text-xs font-normal text-warning-subtle-foreground">
          <AlertTriangle className="size-3" />
          {t('settings.data.local_storage.status.risky')}
        </Badge>
      )
    case 'missing':
      return (
        <Tooltip content={t('settings.data.local_storage.worktrees.missing_hint')} asChild>
          <Badge variant="outline" className="cursor-help px-1.5 py-0 text-xs font-normal text-muted-foreground">
            {t('settings.data.local_storage.status.missing')}
          </Badge>
        </Tooltip>
      )
    case 'inaccessible':
      return (
        <Badge
          variant="outline"
          className="border-warning-border bg-warning-subtle px-1.5 py-0 text-xs font-normal text-warning-subtle-foreground">
          {t('settings.data.local_storage.status.inaccessible')}
        </Badge>
      )
    case 'unavailable':
      return (
        <Badge variant="outline" className="px-1.5 py-0 text-xs font-normal text-muted-foreground">
          {t('settings.data.local_storage.status.unavailable')}
        </Badge>
      )
  }
}

/** Auto-release windows for idle, clean managed worktrees, in days (0 = off). */
export const WORKTREE_AUTO_RELEASE_DAYS = [0, 7, 14, 30, 90] as const

export function ManagedWorktrees({
  overview,
  onBack,
  refreshAll,
  refreshTick,
  openReleaseModal,
  cleaningSafeRef
}: {
  overview: LocalStorageOverview | null
  onBack: () => void
  refreshAll: () => void
  refreshTick: number
  openReleaseModal: (target: LocalStorageReleaseTarget) => void
  cleaningSafeRef: React.RefObject<boolean>
}) {
  const { t } = useTranslation()
  const { theme } = useTheme()
  const navigate = useNavigate()
  const pluginSnapshot = useUiPluginRegistrySnapshot(uiPluginRegistry)
  const settingsSlotEntries = useMemo(() => {
    pluginSnapshot.version
    return uiPluginRegistry.getExtensions(localStorageSettingsSlot)
  }, [pluginSnapshot.version])

  const [worktreeAutoReleaseDays, setWorktreeAutoReleaseDays] = usePreference(
    'data.local_storage.worktree_auto_release_days'
  )
  const [saving, setSaving] = useState(false)
  const saveRetention = async (days: number) => {
    if (saving) return
    setSaving(true)
    try {
      await setWorktreeAutoReleaseDays(days)
    } catch (error) {
      logger.warn('Could not save worktree retention', error as Error)
      toast.error(t('settings.data.local_storage.toast.action_failed'))
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }
  const [snapshot, setSnapshot] = useState<LocalStorageEnvironmentsSnapshot | null>(null)
  const [loadingEnvs, setLoadingEnvs] = useState(true)
  const [filter, setFilter] = useState<EnvironmentFilter>('all')
  const [search, setSearch] = useState('')
  const mountedRef = useRef(true)
  const envsReqIdRef = useRef(0)
  const [cleaningSafe, setCleaningSafe] = useState(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const refreshEnvironments = useCallback(async () => {
    const requestId = ++envsReqIdRef.current
    setLoadingEnvs(true)
    try {
      const next = await ipcApi.request('app.local_storage.list_environments')
      if (!mountedRef.current || requestId !== envsReqIdRef.current) return
      setSnapshot(next)
    } catch (error) {
      if (!mountedRef.current || requestId !== envsReqIdRef.current) return
      setSnapshot(null)
      logger.warn('Failed to list managed workspace environments', error as Error)
      toast.error(t('settings.data.local_storage.toast.load_failed'))
    } finally {
      if (mountedRef.current && requestId === envsReqIdRef.current) {
        setLoadingEnvs(false)
      }
    }
  }, [t])

  useEffect(() => {
    void refreshEnvironments()
  }, [refreshEnvironments, refreshTick])
  const slotPluginIds = useMemo(
    () => new Set(settingsSlotEntries.map((entry) => entry.pluginId)),
    [settingsSlotEntries]
  )
  useIpcOn('plugin.storage_cleared', (event) => {
    if (event.scope !== 'data' || !slotPluginIds.has(event.pluginId)) return
    refreshAll()
  })

  const handleCopyPath = async (targetPath: string) => {
    try {
      await navigator.clipboard?.writeText(targetPath)
      toast.success(t('settings.data.local_storage.toast.path_copied'))
    } catch {
      toast.error(t('settings.data.local_storage.toast.action_failed'))
    }
  }

  const environments = useMemo(() => snapshot?.environments ?? [], [snapshot])
  const orphanDirectories = useMemo(() => snapshot?.orphanDirectories ?? [], [snapshot])

  const counts = useMemo(() => {
    let pending = 0
    let inUse = 0

    for (const env of environments) {
      if (env.status === 'in_use') inUse += 1
      else pending += 1
    }
    return {
      all: environments.length + orphanDirectories.length,
      pending,
      inUse,
      orphan: orphanDirectories.length
    }
  }, [environments, orphanDirectories])

  const normalizedQuery = search.trim().toLowerCase()

  const filteredEnvs = useMemo(() => {
    return environments.filter((env) => {
      if (filter === 'in_use' && env.status !== 'in_use') return false
      if (filter === 'pending' && env.status === 'in_use') return false
      if (filter === 'orphan') return false
      if (!normalizedQuery) return true
      const haystack = [
        env.workspaceName ?? '',
        env.workspacePath ?? '',
        env.label ?? '',
        env.name,
        env.path,
        ...env.boundSessions.map((session) => session.name)
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(normalizedQuery)
    })
  }, [environments, filter, normalizedQuery])

  const filteredOrphans = useMemo(() => {
    if (filter === 'in_use' || filter === 'pending') return []
    if (!normalizedQuery) return orphanDirectories
    return orphanDirectories.filter((dir) => `${dir.name} ${dir.path}`.toLowerCase().includes(normalizedQuery))
  }, [orphanDirectories, filter, normalizedQuery])

  const groupedEnvs = useMemo(() => {
    const groups = new Map<string, LocalStorageManagedEnvironment[]>()
    for (const env of filteredEnvs) {
      const label =
        env.workspaceName ||
        (env.workspacePath ? env.workspacePath.split(/[/\\]/).filter(Boolean).pop() : undefined) ||
        t('settings.data.local_storage.worktrees.unknown_workspace')
      const list = groups.get(label) ?? []
      list.push(env)
      groups.set(label, list)
    }
    return [...groups.entries()]
  }, [filteredEnvs, t])

  const unavailableText = t('settings.data.clear_cache.unavailable')
  const homePath = overview?.paths.homePath
  const worktreesRoot =
    (snapshot?.environmentRoots.length === 1 ? snapshot.environmentRoots[0] : overview?.paths.worktreesRoot) ?? ''

  const filterTabs: Array<{ id: EnvironmentFilter; label: string; count: number }> = [
    { id: 'all', label: t('common.all'), count: counts.all },
    { id: 'pending', label: t('settings.data.local_storage.filter.pending'), count: counts.pending },
    { id: 'in_use', label: t('settings.data.local_storage.filter.in_use'), count: counts.inUse },
    { id: 'orphan', label: t('settings.data.local_storage.filter.orphan'), count: counts.orphan }
  ]

  const safeIds = filteredEnvs.filter((env) => env.status === 'safe').map((env) => env.id)
  const handleCleanSafe = async () => {
    if (cleaningSafeRef.current || loadingEnvs || safeIds.length === 0) return
    cleaningSafeRef.current = true
    setCleaningSafe(true)
    try {
      const confirmed = await popup.confirm({
        title: t('settings.data.local_storage.action.clean_safe', { count: safeIds.length }),
        content: t('settings.data.local_storage.modal.ignored_warning'),
        okText: t('settings.data.local_storage.modal.confirm_delete'),
        cancelText: t('common.cancel'),
        okButtonProps: { danger: true }
      })
      if (!confirmed || !mountedRef.current) return
      const result = await ipcApi.request('app.local_storage.clean_safe_environments', { environmentIds: safeIds })
      if (result.failedCount > 0) {
        toast.warning(
          t('settings.data.local_storage.toast.clean_safe_partial', {
            released: result.releasedCount,
            failed: result.failedCount,
            size: formatFileSize(result.freedBytes)
          })
        )
      } else {
        toast.success(
          t('settings.data.local_storage.toast.clean_safe_success', {
            count: result.releasedCount,
            size: formatFileSize(result.freedBytes)
          })
        )
      }
    } catch (error) {
      logger.error('Failed to clean safe workspace environments', error as Error)
      toast.error(t('settings.data.local_storage.toast.action_failed'))
    } finally {
      cleaningSafeRef.current = false
      setCleaningSafe(false)
      if (mountedRef.current) {
        refreshAll()
      }
    }
  }

  const renderManagedRow = (env: LocalStorageManagedEnvironment) => {
    const displayPath = shortenHome(env.path, homePath)
    const sizeText = formatBytes(env.sizeBytes, env.sizeCompleteness, unavailableText)

    return (
      <div
        key={env.id}
        className="flex flex-col justify-between gap-2 py-1.5 @lg/settings:flex-row @lg/settings:items-center"
        data-testid={`local-storage-env-${env.id}`}>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate font-mono text-[13px] font-medium text-foreground">{env.label ?? env.name}</span>
            <StatusBadge status={env.status} />
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {env.pathStatus !== 'missing' ? (
              <button
                type="button"
                className="min-w-0 max-w-full cursor-pointer truncate rounded-sm font-mono text-xs text-muted-foreground hover:text-foreground"
                title={env.path}
                onClick={() => handleOpenPath(env.path)}>
                {displayPath}
              </button>
            ) : (
              <span className="min-w-0 max-w-full truncate font-mono text-xs text-muted-foreground" title={env.path}>
                {displayPath}
              </span>
            )}

            {env.boundSessions.map((session) => (
              <button
                key={session.id}
                type="button"
                onClick={() => {
                  if (session.trashed) {
                    void navigate({ to: '/settings/archive' })
                  } else {
                    void ipcApi.request('navigation.focus_or_open_conversation', {
                      target: { conversationType: 'agent', conversationId: session.id },
                      title: session.name
                    })
                  }
                }}
                className="inline-flex max-w-48 items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-xs text-link hover:bg-muted hover:underline">
                <MessageSquare className="size-3 shrink-0" />
                <span className="truncate">{session.name}</span>
                {session.trashed && (
                  <span className="shrink-0 text-muted-foreground">
                    ({t('settings.data.local_storage.worktrees.trashed_session')})
                  </span>
                )}
              </button>
            ))}

            {env.claimedByWorkspace && env.boundSessions.length === 0 && (
              <span className="text-xs text-muted-foreground">
                {t('settings.data.local_storage.worktrees.claimed_by_workspace')}
              </span>
            )}
          </div>

          {env.risks.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {env.risks.map((risk, index) => (
                <PluginRiskBadge
                  key={`${risk.messageKey}-${index}`}
                  pluginId={env.pluginId}
                  messageKey={risk.messageKey}
                  params={risk.params}
                />
              ))}
            </div>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5 @lg/settings:ml-0">
          <span className="mr-1 min-w-16 text-right text-xs tabular-nums text-muted-foreground">{sizeText}</span>
          {env.pathStatus !== 'missing' && (
            <Tooltip content={t('common.open')} asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-8 text-muted-foreground hover:text-foreground"
                aria-label={t('common.open')}
                onClick={() => handleOpenPath(env.path)}>
                <FolderOpen className="size-4" />
              </Button>
            </Tooltip>
          )}
          {env.status === 'in_use' ? (
            <Tooltip content={t('settings.data.local_storage.worktrees.in_use_tooltip')} asChild>
              <span className="inline-flex">
                <Button type="button" variant="outline" size="sm" className="h-8" disabled>
                  {t('settings.data.local_storage.action.release')}
                </Button>
              </span>
            </Tooltip>
          ) : env.status === 'missing' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              onClick={() => openReleaseModal({ kind: 'missing', environment: env })}>
              {t('settings.data.local_storage.action.clean_record')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                'h-8',
                env.status === 'risky' && 'hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive'
              )}
              onClick={() => openReleaseModal({ kind: 'managed', environment: env })}>
              {t('settings.data.local_storage.action.release')}
            </Button>
          )}
        </div>
      </div>
    )
  }

  const renderOrphanRow = (dir: LocalStorageOrphanDirectory) => {
    const displayPath = shortenHome(dir.path, homePath)
    const sizeText = formatBytes(dir.sizeBytes, dir.sizeCompleteness, unavailableText)

    return (
      <div
        key={dir.path}
        className="flex flex-col justify-between gap-2 py-1.5 @lg/settings:flex-row @lg/settings:items-center"
        data-testid={`local-storage-orphan-${dir.name}`}>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate font-mono text-[13px] font-medium text-foreground">{dir.name}</span>
            <Tooltip content={t('settings.data.local_storage.worktrees.orphan_hint')} asChild>
              <Badge variant="outline" className="cursor-help px-1.5 py-0 text-xs font-normal text-muted-foreground">
                {t('settings.data.local_storage.status.orphan')}
              </Badge>
            </Tooltip>
          </div>
          <button
            type="button"
            className="min-w-0 max-w-full cursor-pointer truncate rounded-sm font-mono text-xs text-muted-foreground hover:text-foreground"
            title={dir.path}
            onClick={() => handleOpenPath(dir.path)}>
            {displayPath}
          </button>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 @lg/settings:ml-0">
          <span className="mr-1 min-w-16 text-right text-xs tabular-nums text-muted-foreground">{sizeText}</span>
          <Tooltip content={t('common.open')} asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-8 text-muted-foreground hover:text-foreground"
              aria-label={t('common.open')}
              onClick={() => handleOpenPath(dir.path)}>
              <FolderOpen className="size-4" />
            </Button>
          </Tooltip>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
            onClick={() => openReleaseModal({ kind: 'orphan', directory: dir })}>
            {t('common.delete')}
          </Button>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="mb-5 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 @2xl/settings:mb-6">
        <div className="flex min-w-0 items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="-ml-1.5 size-8 shrink-0 text-muted-foreground hover:text-foreground"
            aria-label={t('common.back')}
            title={t('common.back')}
            onClick={() => onBack()}>
            <ArrowLeft className="size-4" />
          </Button>
          <h1 className="truncate text-xl leading-7 font-semibold tracking-tight text-foreground">
            {t('settings.data.local_storage.worktrees.title')}
          </h1>
          <HelpTooltip content={t('settings.data.local_storage.help')} />
          <Tooltip content={t('settings.data.local_storage.action.refresh')} asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="size-7 text-muted-foreground hover:text-foreground"
              aria-label={t('settings.data.local_storage.worktrees.refresh_aria')}
              onClick={() => void refreshEnvironments()}
              disabled={loadingEnvs}>
              <RefreshCw className={cn('size-3.5', loadingEnvs && 'animate-spin')} />
            </Button>
          </Tooltip>
        </div>

        {worktreesRoot && (
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              className="min-w-0 cursor-pointer truncate rounded-sm font-mono text-xs text-muted-foreground hover:text-foreground"
              title={worktreesRoot}
              onClick={() => handleOpenPath(worktreesRoot)}>
              {shortenHome(worktreesRoot, homePath)}
            </button>
            <Tooltip content={t('settings.data.local_storage.action.copy_path')} asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-7 text-muted-foreground hover:text-foreground"
                aria-label={t('settings.data.local_storage.action.copy_path')}
                onClick={() => void handleCopyPath(worktreesRoot)}>
                <Copy className="size-3.5" />
              </Button>
            </Tooltip>
          </div>
        )}
      </div>

      <SettingGroup
        id="setting-data-local-storage-worktrees"
        theme={theme}
        variant="plain"
        className={cn(dataSettingsFirstGroupClassName, 'scroll-mt-6')}>
        <SettingDivider className={settingsFlatDividerClassName} />

        <SettingRow id="setting-data-local-storage-auto-release" className="scroll-mt-6">
          <div className="min-w-0 flex-1 space-y-0.5 pr-4">
            <SettingRowTitle>{t('settings.data.local_storage.auto_release.label')}</SettingRowTitle>
            <p className="text-xs leading-5 text-muted-foreground">
              {t('settings.data.local_storage.auto_release.description')}
            </p>
          </div>
          <DataSettingsSelect
            label={t('settings.data.local_storage.auto_release.label')}
            value={worktreeAutoReleaseDays}
            disabled={saving}
            onChange={(value) => void saveRetention(value)}
            options={WORKTREE_AUTO_RELEASE_DAYS.map((days) => ({
              value: days,
              label:
                days === 0
                  ? t('settings.data.local_storage.auto_release.off')
                  : t('settings.data.local_storage.auto_release.days', { days })
            }))}
          />
        </SettingRow>
        <SettingDivider className={settingsFlatDividerClassName} />
        {/* Single Toolbar Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 py-1">
          <ToggleGroup
            type="single"
            size="sm"
            className="min-w-0 shrink-0"
            aria-label={t('settings.data.local_storage.filter.label')}
            value={filter}
            onValueChange={(value) => {
              if (value) setFilter(value as EnvironmentFilter)
            }}>
            {filterTabs.map((tab) => (
              <ToggleGroupItem key={tab.id} value={tab.id} className="h-8 gap-1.5 whitespace-nowrap px-2.5 text-xs">
                <span>{tab.label}</span>
                <span className="tabular-nums text-muted-foreground">{tab.count}</span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <SearchInput
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch('')}
              clearLabel={t('common.clear')}
              placeholder={t('settings.data.local_storage.search_placeholder')}
              containerClassName="h-8 w-44 @xl/settings:w-48"
              className="text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 shrink-0 whitespace-nowrap"
              disabled={loadingEnvs || cleaningSafe || safeIds.length === 0}
              loading={cleaningSafe}
              onClick={() => void handleCleanSafe()}>
              <Trash2 className="size-3.5" />
              {t('settings.data.local_storage.action.clean_safe', { count: safeIds.length })}
            </Button>
          </div>
        </div>
        <SettingDivider className={settingsFlatDividerClassName} />

        {loadingEnvs && !snapshot ? (
          <div className="space-y-3 py-4">
            {[0, 1, 2].map((index) => (
              <div key={index} className="flex items-center justify-between gap-4 py-1.5">
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-56 rounded" />
                  <Skeleton className="h-3 w-80 max-w-full rounded" />
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Skeleton className="h-4 w-14 rounded" />
                  <Skeleton className="h-8 w-16 rounded-md" />
                </div>
              </div>
            ))}
          </div>
        ) : groupedEnvs.length === 0 && filteredOrphans.length === 0 ? (
          <EmptyState
            compact
            title={t('settings.data.local_storage.worktrees.empty_title')}
            description={
              counts.all === 0
                ? t('settings.data.local_storage.worktrees.empty_all')
                : t('settings.data.local_storage.worktrees.empty_filtered')
            }
          />
        ) : (
          <div className="pt-2">
            {groupedEnvs.map(([groupLabel, items]) => {
              const groupBytes = items.reduce((sum, env) => sum + (env.sizeBytes ?? 0), 0)
              return (
                <div key={groupLabel} className="mt-5 first:mt-1.5">
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate text-xs font-medium text-foreground">{groupLabel}</span>
                      <span className="rounded bg-muted/70 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                        {items.length}
                      </span>
                    </div>
                    <span className="text-xs tabular-nums text-muted-foreground">{formatFileSize(groupBytes)}</span>
                  </div>
                  <SettingDivider className="my-1.5 bg-border/60" />
                  {items.map((env) => (
                    <div key={env.id}>
                      {renderManagedRow(env)}
                      <SettingDivider className="my-1.5 bg-border/60" />
                    </div>
                  ))}
                </div>
              )
            })}

            {filteredOrphans.length > 0 && (
              <div className="mt-5 first:mt-1.5">
                <div className="flex items-center justify-between gap-2 pb-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate text-xs font-medium text-foreground">
                      {t('settings.data.local_storage.worktrees.orphan_group')}
                    </span>
                    <span className="rounded bg-muted/70 px-1.5 py-0.5 text-xs tabular-nums text-muted-foreground">
                      {filteredOrphans.length}
                    </span>
                  </div>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {formatFileSize(filteredOrphans.reduce((sum, dir) => sum + (dir.sizeBytes ?? 0), 0))}
                  </span>
                </div>
                <SettingDivider className="my-1.5 bg-border/60" />
                {filteredOrphans.map((dir) => (
                  <div key={dir.path}>
                    {renderOrphanRow(dir)}
                    <SettingDivider className="my-1.5 bg-border/60" />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </SettingGroup>

      {settingsSlotEntries.map((entry, index) => (
        <ErrorBoundary key={`${entry.pluginId}:${entry.contribution.id}`}>
          {entry.contribution.schema.length > 0 && (
            <PluginSchemaSettingsSection
              id={index === 0 ? 'setting-data-local-storage-worktree-settings' : undefined}
              pluginId={entry.pluginId}
              titleKey={entry.contribution.titleKey}
              schema={entry.contribution.schema}
              onSettingSaved={() => refreshAll()}
              onStorageCleared={() => refreshAll()}
            />
          )}
        </ErrorBoundary>
      ))}
    </>
  )
}
