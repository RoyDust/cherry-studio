import { useNavigate } from '@tanstack/react-router'
import { AlertTriangle, GitBranch, MessageSquare, Trash2 } from 'lucide-react'
import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { localStorageSettingsSlot } from '@cherrystudio/plugin-sdk/ui'
import { Badge, Button, ScrollArea, Tooltip } from '@cherrystudio/ui'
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
  LocalStorageManagedEnvironment,
  LocalStorageOrphanDirectory,
  LocalStorageOverview
} from '@shared/types/localStorage'

import { DataSettingsSelect } from '../DataSettingsSelect'
import { dataSettingsFirstGroupClassName } from '../dataSettingsStyles'
import { formatBytes, shortenHome } from './storageDisplay'
import {
  bySize,
  InventoryActions,
  InventoryHeader,
  InventoryList,
  type InventoryState,
  StoragePath,
  useInventory
} from './StorageInventory'
import { type LocalStorageReleaseTarget } from './WorkspaceEnvironmentReleaseModal'
const logger = loggerService.withContext('LocalStorageSettings')
const loadEnvironments = () => ipcApi.request('app.local_storage.list_environments')
function groupOf(env: LocalStorageManagedEnvironment | LocalStorageOrphanDirectory) {
  if (!('status' in env)) return 'orphan'
  return env.status === 'safe' || env.status === 'in_use' ? env.status : 'pending'
}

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
      return null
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
  state,
  onChange,
  overview,
  onBack,
  refreshAll,
  refreshTick,
  openReleaseModal,
  cleaningSafeRef
}: {
  state: InventoryState
  onChange: (state: InventoryState) => void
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
    if (saving || days === worktreeAutoReleaseDays) return
    setSaving(true)
    try {
      if (days > 0 && (!worktreeAutoReleaseDays || days < worktreeAutoReleaseDays)) {
        const approved = await popup.confirm({
          title: t('settings.data.local_storage.auto_release.label'),
          content: t('settings.data.local_storage.auto_release.confirm', { days }),
          okText: t('common.confirm'),
          cancelText: t('common.cancel'),
          okButtonProps: { danger: true }
        })
        if (!approved || !mountedRef.current) return
      }
      await setWorktreeAutoReleaseDays(days)
    } catch (error) {
      logger.warn('Could not save worktree retention', error as Error)
      toast.error(t('settings.data.local_storage.toast.action_failed'))
    } finally {
      setSaving(false)
    }
  }
  const { snapshot, loading: loadingEnvs, refresh } = useInventory(loadEnvironments, refreshTick)
  const mountedRef = useRef(true)
  const [cleaningSafe, setCleaningSafe] = useState(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const slotPluginIds = useMemo(
    () => new Set(settingsSlotEntries.map((entry) => entry.pluginId)),
    [settingsSlotEntries]
  )
  useIpcOn('plugin.storage_cleared', (event) => {
    if (event.scope !== 'data' || !slotPluginIds.has(event.pluginId)) return
    refreshAll()
  })

  const query = state.query.trim().toLowerCase()
  const items: (LocalStorageManagedEnvironment | LocalStorageOrphanDirectory)[] = [
    ...(snapshot?.environments ?? []),
    ...(snapshot?.orphanDirectories ?? [])
  ]
  const matches = items.filter((item) => {
    if (!query) return true
    const parts = [item.name, item.path]
    if ('status' in item)
      parts.push(
        item.workspaceName ?? '',
        item.workspacePath ?? '',
        item.label ?? '',
        ...item.boundSessions.map((s) => s.name)
      )
    return parts.join(' ').toLowerCase().includes(query)
  })
  const tabs = [
    { id: 'all', label: t('common.all') },
    { id: 'safe', label: t('settings.data.local_storage.status.safe') },
    { id: 'pending', label: t('settings.data.local_storage.filter.pending') },
    { id: 'in_use', label: t('settings.data.local_storage.filter.in_use') },
    { id: 'orphan', label: t('settings.data.local_storage.filter.orphan') }
  ].map((tab) => ({
    ...tab,
    count: tab.id === 'all' ? matches.length : matches.filter((item) => groupOf(item) === tab.id).length
  }))
  const visible = matches
    .filter((item) => state.filter === 'all' || groupOf(item) === state.filter)
    .sort(bySize(state.descending))
  const safe = visible.filter(
    (item): item is LocalStorageManagedEnvironment => 'status' in item && item.status === 'safe'
  )
  const unavailableText = t('settings.data.clear_cache.unavailable')
  const homePath = overview?.paths.homePath
  const worktreesRoot = snapshot?.environmentRoots ?? overview?.paths.environmentRoots
  const handleCleanSafe = async () => {
    if (cleaningSafeRef.current || loadingEnvs || safe.length === 0) return
    cleaningSafeRef.current = true
    try {
      const estimate = safe.every((item) => item.sizeBytes !== null && item.sizeCompleteness === 'complete')
        ? formatFileSize(safe.reduce((sum, item) => sum + (item.sizeBytes ?? 0), 0))
        : unavailableText
      const confirmed = await popup.confirm({
        title: t('settings.data.local_storage.action.clean_safe', { count: safe.length }),
        content: (
          <div className="space-y-3">
            <p className="font-medium">{t('settings.data.local_storage.estimated', { size: estimate })}</p>
            <ScrollArea className="max-h-[35vh]">
              <ul className="space-y-2">
                {safe.map((item) => (
                  <li key={item.id} className="flex items-baseline justify-between gap-3">
                    <div className="min-w-0 break-all">
                      {item.workspaceName && <span className="text-muted-foreground">{item.workspaceName} / </span>}
                      {item.label ?? item.name}
                      <div title={item.path} className="truncate text-xs text-muted-foreground">
                        {shortenHome(item.path, homePath)}
                      </div>
                    </div>
                    <span className="shrink-0 tabular-nums">
                      {formatBytes(item.sizeBytes, item.sizeCompleteness, unavailableText)}
                    </span>
                  </li>
                ))}
              </ul>
            </ScrollArea>
            <p className="text-destructive">{t('settings.data.local_storage.modal.ignored_warning')}</p>
          </div>
        ),
        okText: t('settings.data.local_storage.modal.confirm_delete'),
        cancelText: t('common.cancel'),
        okButtonProps: { danger: true }
      })
      if (!confirmed || !mountedRef.current) return
      setCleaningSafe(true)
      const result = await ipcApi.request('app.local_storage.clean_safe_environments', {
        environmentIds: safe.map((item) => item.id)
      })
      if (result.failedCount > 0 || result.skippedCount > 0) {
        toast.warning(
          t('settings.data.local_storage.toast.clean_safe_partial', {
            released: result.releasedCount,
            failed: result.failedCount,
            skipped: result.skippedCount,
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
    const sizeText = formatBytes(env.sizeBytes, env.sizeCompleteness, unavailableText)

    return (
      <div
        key={env.id}
        className="flex flex-col justify-between gap-2 py-1.5 @lg/settings:flex-row @lg/settings:items-center"
        data-testid={`local-storage-env-${env.id}`}>
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
            {env.workspaceName && (
              <span className="max-w-36 truncate text-xs text-muted-foreground" title={env.workspacePath ?? undefined}>
                {env.workspaceName} /
              </span>
            )}
            <span className="truncate text-sm font-medium text-foreground" title={env.label ?? env.name}>
              {env.label ?? env.name}
            </span>
            <StatusBadge status={env.status} />
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <StoragePath path={env.path} home={homePath} missing={env.pathStatus === 'missing'} />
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

        <InventoryActions size={sizeText} path={env.pathStatus === 'missing' ? undefined : env.path}>
          {env.status === 'in_use' ? (
            <Tooltip content={t('settings.data.local_storage.worktrees.in_use_tooltip')} asChild>
              <span className="text-xs text-muted-foreground">{t('settings.data.local_storage.status.in_use')}</span>
            </Tooltip>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              disabled={loadingEnvs || cleaningSafe}
              onClick={() =>
                openReleaseModal({ kind: env.status === 'missing' ? 'missing' : 'managed', environment: env })
              }>
              {env.status === 'missing'
                ? t('settings.data.local_storage.action.clean_record')
                : env.status === 'unavailable'
                  ? t('settings.data.local_storage.modal.confirm_keep')
                  : env.status === 'safe'
                    ? t('settings.data.local_storage.action.release')
                    : t('settings.data.local_storage.action.review')}
            </Button>
          )}
        </InventoryActions>
      </div>
    )
  }

  const renderOrphanRow = (dir: LocalStorageOrphanDirectory) => {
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
          <StoragePath path={dir.path} home={homePath} />
        </div>
        <InventoryActions size={sizeText} path={dir.path}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            disabled={loadingEnvs || cleaningSafe}
            onClick={() => openReleaseModal({ kind: 'orphan', directory: dir })}>
            {t('settings.data.local_storage.action.review')}
          </Button>
        </InventoryActions>
      </div>
    )
  }

  return (
    <>
      <InventoryHeader
        title={t('settings.data.local_storage.worktrees.title')}
        roots={worktreesRoot}
        home={homePath}
        onBack={onBack}
        refresh={refresh}
        loading={loadingEnvs}
      />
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
        <InventoryList
          {...{ state, onChange, refresh, tabs }}
          loaded={!!snapshot}
          loading={loadingEnvs}
          empty={!items.length ? t('settings.data.local_storage.worktrees.empty_all') : undefined}
          description={t('settings.data.local_storage.worktrees.intro')}
          matches={visible.length}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              disabled={loadingEnvs || cleaningSafe || !safe.length}
              loading={cleaningSafe}
              onClick={() => void handleCleanSafe()}>
              <Trash2 className="size-3.5" />
              {t('settings.data.local_storage.action.clean_safe', { count: safe.length })}
            </Button>
          }>
          {visible.map((item) => (
            <div key={'id' in item ? item.id : item.path}>
              {'status' in item ? renderManagedRow(item) : renderOrphanRow(item)}
              <SettingDivider className={settingsFlatDividerClassName} />
            </div>
          ))}
        </InventoryList>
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
