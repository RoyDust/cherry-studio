import { ChevronDown, ChevronUp, FolderOpen, Trash2 } from 'lucide-react'
import type React from 'react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge, Button, Skeleton, Tooltip } from '@cherrystudio/ui'
import { SettingDivider, SettingRow, SettingRowTitle } from '@renderer/components/SettingsPrimitives'
import { ipcApi } from '@renderer/ipc'
import { cn } from '@renderer/utils/style'
import type { LocalStorageOverview } from '@shared/types/localStorage'
import type { LocalStorageClonedRepo } from '@shared/types/localStorage'

import { formatBytes, shortenHome, handleOpenPath } from './storageDisplay'
import { type LocalStorageReleaseTarget } from './WorkspaceEnvironmentReleaseModal'
export function ClonedRepositories({
  color,
  overview,
  expanded: reposExpanded,
  onToggle,
  metric,
  rowClass,
  actionsClass,
  onHover,
  refreshTick,
  openReleaseModal
}: {
  color: string
  overview: LocalStorageOverview | null
  expanded: boolean
  onToggle: () => void
  metric: React.ReactNode
  rowClass: string
  actionsClass: string
  onHover: (key: 'repos' | null) => void
  refreshTick: number
  openReleaseModal: (target: LocalStorageReleaseTarget) => void
}) {
  const { t } = useTranslation()
  const [repos, setRepos] = useState<LocalStorageClonedRepo[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    setRepos(null)
    setFailed(false)
    if (reposExpanded)
      void ipcApi.request('app.local_storage.list_repos').then(
        (result) => {
          if (current) setRepos(result)
        },
        () => {
          if (current) setFailed(true)
        }
      )
    return () => {
      current = false
    }
  }, [reposExpanded, refreshTick])
  const unavailableText = t('settings.data.clear_cache.unavailable')
  const homePath = overview?.paths.homePath
  return (
    <div
      id="setting-data-local-storage-repos"
      className="scroll-mt-6"
      onMouseEnter={() => onHover('repos')}
      onMouseLeave={() => onHover(null)}>
      <SettingRow className={rowClass}>
        <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <SettingRowTitle className="shrink-0 gap-2">
            <span className={cn('size-2 shrink-0 rounded-full', color)} />
            <span>{t('settings.data.local_storage.repos.title')}</span>
          </SettingRowTitle>
          {repos && (
            <span className="truncate text-xs tabular-nums text-muted-foreground">
              {t('settings.data.local_storage.overview.repo_count', { count: repos.length })}
            </span>
          )}
          {overview?.paths.reposRoot && (
            <span
              className="hidden truncate font-mono text-xs text-muted-foreground @xl/settings:inline"
              title={overview.paths.reposRoot}>
              {shortenHome(overview.paths.reposRoot, homePath)}
            </span>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          {metric}
          <div className={actionsClass}>
            <Tooltip content={t('common.open')} asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-8 text-muted-foreground hover:text-foreground"
                aria-label={t('common.open')}
                disabled={!overview?.paths.reposRoot}
                onClick={() => handleOpenPath(overview?.paths.reposRoot)}>
                <FolderOpen className="size-4" />
              </Button>
            </Tooltip>
            <Button type="button" variant="outline" size="sm" className="h-8 gap-1" onClick={() => onToggle()}>
              <span>
                {t(
                  reposExpanded
                    ? 'settings.data.local_storage.action.collapse'
                    : 'settings.data.local_storage.action.manage'
                )}
              </span>
              {reposExpanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </Button>
          </div>
        </div>
      </SettingRow>

      {reposExpanded && (
        <div className="my-2 rounded-lg border border-border-subtle bg-muted/25 px-3.5 py-1">
          {failed ? (
            <p>{t('settings.data.local_storage.toast.load_failed')}</p>
          ) : !repos ? (
            <Skeleton className="h-8" />
          ) : repos.length === 0 ? (
            <div className="py-3 text-center text-xs text-muted-foreground">
              {t('settings.data.local_storage.repos.empty')}
            </div>
          ) : (
            repos.map((repo, index) => (
              <div key={repo.path}>
                <div className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-foreground">{repo.displayPath}</span>
                      {repo.inUse ? (
                        <Badge variant="secondary" className="px-1.5 py-0 text-xs font-normal">
                          {repo.hasActiveCloneLock
                            ? t('settings.data.local_storage.repos.cloning')
                            : t('settings.data.local_storage.repos.in_use')}
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="border-success-border bg-success-subtle px-1.5 py-0 text-xs font-normal text-success-subtle-foreground">
                          {t('settings.data.local_storage.repos.unused')}
                        </Badge>
                      )}
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground" title={repo.path}>
                      {shortenHome(repo.path, homePath)}
                    </div>
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <span className="mr-1.5 text-xs tabular-nums text-muted-foreground">
                      {formatBytes(repo.sizeBytes, repo.sizeCompleteness, unavailableText)}
                    </span>
                    <Tooltip content={t('common.open')} asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-8 text-muted-foreground hover:text-foreground"
                        aria-label={t('common.open')}
                        onClick={() => handleOpenPath(repo.path)}>
                        <FolderOpen className="size-4" />
                      </Button>
                    </Tooltip>
                    <Tooltip content={t('settings.data.local_storage.action.remove')} asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="size-8 text-muted-foreground hover:text-destructive focus-visible:text-destructive"
                        aria-label={t('settings.data.local_storage.action.remove')}
                        disabled={repo.inUse}
                        onClick={() => openReleaseModal({ kind: 'repo', repo })}>
                        <Trash2 className="size-4" />
                      </Button>
                    </Tooltip>
                  </div>
                </div>
                {index < repos.length - 1 && <SettingDivider className="my-1 bg-border/60" />}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
