import { useEffect, useRef, useState } from 'preact/hooks'
import { backupFilename, downloadFile } from '../audio/download'
import { BackupError, usedAssets } from '../backup/file'
import type { Translate } from '../i18n'
import { EditorLimit } from '../store/editor'
import type { EditorStore } from '../store/editor'
import type { Asset } from '../store/types'
import { formatBytes } from './format'
import { Icon } from './Icon'

const failures = { format: 'backupFormat', version: 'backupVersion', damaged: 'backupDamaged' } as const

function totalSize(assets: readonly Asset[], available: ReadonlySet<string>): string {
  return formatBytes(assets.reduce((sum, asset) => available.has(asset.id) ? sum + asset.size : sum, 0))
}

export function BackupDialog({ editor, view, t, onClose }: {
  editor: EditorStore; view: ReturnType<EditorStore['getView']>; t: Translate; onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const footer = useRef<HTMLDivElement>(null)
  const job = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)
  const { project, projects, assets, available } = view

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => {
      job.current?.abort()
      dialog?.close()
    }
  }, [])

  // On small screens the result is below the visible part of the dialog.
  useEffect(() => { if (note) footer.current?.scrollIntoView({ block: 'nearest' }) }, [note])

  async function run(
    start: string, work: (signal: AbortSignal) => Promise<{ text: string; error: boolean }>, failure: (error: unknown) => string,
  ) {
    if (job.current) return
    const controller = new AbortController()
    job.current = controller
    setBusy(true)
    setNote({ text: start, error: false })
    try {
      setNote(await work(controller.signal))
    } catch (error) {
      setNote(controller.signal.aborted ? { text: t('backupCancelled'), error: false } : { text: failure(error), error: true })
    } finally {
      job.current = null
      setBusy(false)
    }
  }

  function save(id: string | undefined, name: string) {
    void run(t('backupSaving'), async signal => {
      const { blob, missing } = await editor.backup(id, signal)
      signal.throwIfAborted()
      const filename = backupFilename(name)
      downloadFile(blob, filename)
      return {
        text: [t('backupSaved', { name: filename }), missing.length ? t('backupMissing', { names: missing.join(', ') }) : '']
          .filter(Boolean).join('\n'),
        error: missing.length > 0,
      }
    }, () => t('backupFailed'))
  }

  function restore(file: File) {
    void run(t('backupRestoring'), async signal => {
      const suffix = (copy: number) => t('backupCopy') + (copy > 1 ? ` ${copy}` : '')
      const { added, unchanged, missing } = await editor.restore(file, suffix, signal)
      const names = (items: typeof added) => items.map(item => item.name).join(', ')
      return {
        text: [
          added.length ? t('backupRestored', { names: names(added) }) : '',
          unchanged.length ? t('backupUnchanged', { names: names(unchanged) }) : '',
          !added.length && !unchanged.length ? t('backupEmpty') : '',
          missing ? t('backupRestoreMissing', { count: missing }) : '',
        ].filter(Boolean).join('\n'),
        error: missing > 0,
      }
    }, error => t(error instanceof BackupError ? failures[error.reason] :
      error instanceof EditorLimit ? 'backupLimit' : 'backupRestoreFailed'))
  }

  return <dialog class="project-dialog backup-dialog" ref={ref} aria-labelledby="backup-title" data-testid="backup-dialog"
    onCancel={event => {
      // Choosing no file also fires a cancel event, which bubbles from the input.
      if (event.target !== event.currentTarget) return
      event.preventDefault()
      onClose()
    }}>
    <div class="backup-body">
      <h2 id="backup-title">{t('backup')}</h2>
      <p class="hint">{t('backupGuide')}</p>
      <section aria-labelledby="backup-save-title">
        <h3 id="backup-save-title">{t('backupSave')}</h3>
        <button type="button" class="primary" data-testid="backup-project" disabled={busy || !project}
          onClick={() => { if (project) save(project.id, project.name) }}><Icon name="download" />
          {t('backupProject', { size: totalSize(project ? usedAssets([project], assets) : [], available) })}</button>
        <button type="button" data-testid="backup-all" disabled={busy || (!projects.length && !assets.length)}
          onClick={() => save(undefined, t('backupAllName'))}><Icon name="download" />
          {t('backupAll', { size: totalSize(assets, available) })}</button>
        <p class="hint">{t('backupContents')}</p>
      </section>
      <section aria-labelledby="backup-restore-title">
        <h3 id="backup-restore-title">{t('backupRestore')}</h3>
        <label class="file-picker" aria-disabled={busy || undefined}><Icon name="file" />{t('backupChoose')}
          <input type="file" data-testid="backup-file" disabled={busy} onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) restore(file)
          }} /></label>
        <p class="hint">{t('backupRestoreGuide')}</p>
      </section>
      <div class="backup-footer" ref={footer}>
        <p class={`operation-status ${note?.error ? 'error-text' : ''}`} role="status" data-testid="backup-status">{note?.text}</p>
        <div class="toolbar">
          <button type="button" data-testid="backup-close" onClick={() => busy ? job.current?.abort() : onClose()}>
            {t(busy ? 'cancel' : 'close')}</button>
        </div>
      </div>
    </div>
  </dialog>
}
