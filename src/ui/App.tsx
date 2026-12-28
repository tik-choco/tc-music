import type { RoomConsumers } from '@tik-choco/mistai'
import type { VaultController } from '@tik-choco/mistvault'
import { useVault } from '@tik-choco/mistvault/preact'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { watchMusicModels } from '../ai/discovery'
import { downloadFile, mp3Filename } from '../audio/download'
import { MissingAudioError, renderMix } from '../audio/engine'
import { encodeInWorker } from '../audio/mp3-worker-client'
import { scheduleMix } from '../audio/schedule'
import { audioMime } from '../audio/sniff'
import { BACKUP_EXTENSION } from '../backup/file'
import { translator } from '../i18n'
import type { Locale } from '../i18n'
import type { IdentityState } from '../identity'
import { EditorLimit } from '../store/editor'
import type { EditorStore, Placement } from '../store/editor'
import { writePreference } from '../store/preferences'
import { endTime, MAX_IMPORT_BYTES, MAX_MIX_SECONDS, MAX_NAME_LENGTH, newTrack } from '../store/types'
import type { Asset, Project } from '../store/types'
import { AudioPanel } from './AudioPanel'
import type { RecordSetup } from './AudioPanel'
import { BackupDialog } from './BackupDialog'
import { dragClip } from './clip-edit'
import { GenerationPanel } from './GenerationPanel'
import { Icon, IconButton } from './Icon'
import { Library } from './Library'
import { ProjectDialog } from './ProjectDialog'
import { Settings } from './Settings'
import { Timeline } from './Timeline'
import type { DropPosition } from './Timeline'
import { Transport } from './Transport'
import { usePeaks } from './usePeaks'
import { useTransport } from './useTransport'

interface AppProps {
  editor: EditorStore
  vault: VaultController
  rooms: RoomConsumers
  discovery: ReturnType<typeof watchMusicModels>
  initialLocale: Locale
  identity: Promise<IdentityState>
  initialPendingCode: string | null
}

export function App({ editor, vault, rooms, discovery, initialLocale, identity, initialPendingCode }: AppProps) {
  const [locale, setLocale] = useState(initialLocale)
  const t = translator(locale)
  const [view, setView] = useState(editor.getView)
  const [models, setModels] = useState(discovery.getView)
  const [person, setPerson] = useState<IdentityState>({ status: 'loading' })
  const [settings, setSettings] = useState(Boolean(initialPendingCode))
  const [pendingCode, setPendingCode] = useState(initialPendingCode)
  const [projectDialog, setProjectDialog] = useState<'new' | 'rename' | null>(null)
  const [backup, setBackup] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [snap, setSnap] = useState(true)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)
  const [exporting, setExporting] = useState(false)
  const [exportProgress, setExportProgress] = useState<number | undefined>()
  const exportJob = useRef<AbortController | null>(null)
  const vaultView = useVault(vault)
  const settingsButton = useRef<HTMLButtonElement>(null)
  const project = view.project
  const assets = useMemo(() => new Map(view.assets.map(asset => [asset.id, asset])), [view.assets])
  const peaks = usePeaks(editor.audio, project?.clips, view.available)
  const available = useMemo(() => new Set([...view.available].filter(id => peaks.get(id) !== null)), [view.available, peaks])
  const schedule = useMemo(() => project ? scheduleMix(project) : [], [project])
  const duration = project ? endTime(project.clips) : 0
  const missingIds = useMemo(() => [...new Set(project?.clips.filter(clip => !available.has(clip.assetId))
    .map(clip => clip.assetId))], [project, available])
  const canPlay = schedule.some(event => available.has(event.assetId)) && duration <= MAX_MIX_SECONDS + 1e-8
  const canExport = canPlay && !missingIds.length
  const reason = missingIds.length ? t('missingExport', { names: names(missingIds) }) :
    !project?.clips.length ? t('emptyMix') : duration > MAX_MIX_SECONDS + 1e-8 ? t('mixLength') :
      !schedule.length ? t('silentMix') : ''

  const player = useTransport(project, editor.audio,
    ids => show(t('missingPlayback', { names: names(ids) }), true),
    error => show(t(error instanceof RangeError ? 'mixLength' : 'audioError'), true))

  useEffect(() => editor.subscribe(setView), [editor])
  useEffect(() => discovery.subscribe(setModels), [discovery])
  useEffect(() => { void identity.then(setPerson) }, [identity])
  useEffect(() => { document.documentElement.lang = locale }, [locale])
  useEffect(() => {
    setSelected(null)
  }, [project?.id])
  useEffect(() => {
    const abort = () => exportJob.current?.abort()
    window.addEventListener('pagehide', abort)
    return () => { abort(); window.removeEventListener('pagehide', abort) }
  }, [])

  const closeSettings = useCallback(() => {
    setSettings(false)
    requestAnimationFrame(() => settingsButton.current?.focus())
  }, [])

  const closeBackup = useCallback(() => {
    setBackup(false)
    // Opened from Settings, the button that had focus is gone.
    requestAnimationFrame(() => { if (document.activeElement === document.body) settingsButton.current?.focus() })
  }, [])

  function names(ids: string[]): string {
    return ids.map(id => assets.get(id)?.name ?? t('unknownAudio', { id: id.slice(2, 10) })).join(', ')
  }

  function show(text: string, error = false) {
    setNote({ text, error })
  }

  function report(error: unknown) {
    show(t(error instanceof EditorLimit ? error.reason === 'length' ? 'mixLength' : 'countLimit' : 'saveError'), true)
  }

  function edit(update: (project: Project) => Project) {
    if (!project) return
    try {
      editor.edit(project.id, update)
    } catch (error) {
      report(error)
    }
  }

  function place(asset: Asset, placement?: Placement, trackName?: string): string | undefined {
    if (!placement || !editor.getView().projects.some(item => item.id === placement.projectId)) return t('availableOnly')
    const start = placement.start ?? endTime(editor.getView().projects.find(item => item.id === placement.projectId)?.clips ?? [])
    try {
      editor.placeAsset(asset, placement, trackName)
      if (asset.duration > MAX_MIX_SECONDS - start + 1e-8) return t('truncated')
    } catch (error) {
      return t(error instanceof EditorLimit ? error.reason === 'length' ? 'mixLength' : 'countLimit' : 'saveError')
    }
  }

  function saveGenerated() {
    const at = player.now()
    const placement = project ? { projectId: project.id, start: at } : undefined
    return async ({ bytes, mime, prompt, model }: {
      bytes: Uint8Array<ArrayBuffer>; mime: string; prompt: string; model: string
    }, signal: AbortSignal) => {
      const name = prompt.split(/\r?\n/)[0].slice(0, 66).trim() || t('generatedAudio')
      const asset = await editor.addAsset(bytes, { name, mime, prompt, model, kind: 'generated' }, signal)
      return place(asset, placement)
    }
  }

  function recordSetup(along: boolean): RecordSetup {
    const projectId = project?.id
    const initialPosition = player.now()
    if (along && canPlay) {
      try { void player.unlock().catch(() => {}) } catch { /* Playback reports unsupported audio. */ }
    }
    const sameProject = () => projectId === editor.getView().project?.id
    const getPosition = () => sameProject() ? player.now() : initialPosition
    let playingAlong = false
    return {
      getPosition,
      startPlayback(at) {
        if (!sameProject()) return
        if (along && canPlay && at < duration) {
          player.start(at)
          playingAlong = true
        } else {
          player.pause()
        }
      },
      stopPlayback() { if (playingAlong && sameProject()) player.pause() },
      async save(blob, position) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        const name = t('recordedAudio') + ' ' + new Intl.DateTimeFormat(locale, {
          hour: '2-digit', minute: '2-digit', second: '2-digit',
        }).format(new Date())
        const asset = await editor.addAsset(bytes, { name, kind: 'recording', mime: audioMime(bytes, blob.type) })
        const details = place(asset, projectId ? { projectId, start: position, emptyTrack: true } : undefined, name)
        show([t('recorded'), details].filter(Boolean).join(' '))
      },
    }
  }

  async function importFiles(files: File[], position?: DropPosition) {
    const projectId = editor.getView().project?.id
    const warnings: string[] = []
    let imported = 0
    let at = position?.start
    for (const file of files) {
      if (file.name.toLowerCase().endsWith(BACKUP_EXTENSION)) {
        warnings.push(t('backupDropped', { name: file.name }))
        continue
      }
      if (file.size > MAX_IMPORT_BYTES) {
        warnings.push(t('importLarge', { name: file.name }))
        continue
      }
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const asset = await editor.addAsset(bytes, {
          kind: 'file', name: file.name.slice(0, MAX_NAME_LENGTH) || t('addFiles'), mime: audioMime(bytes, file.type),
        })
        const details = place(asset, projectId ? { projectId, start: at, trackId: position?.trackId } : undefined)
        if (details && !warnings.includes(details)) warnings.push(details)
        if (at !== undefined && position?.trackId) at += asset.duration
        imported++
      } catch (error) {
        warnings.push(t(error instanceof EditorLimit ? 'countLimit' :
          error instanceof DOMException && error.name === 'QuotaExceededError' ? 'saveError' : 'importInvalid', { name: file.name }))
      }
    }
    show([imported ? t('imported', { count: imported }) : '', ...warnings].filter(Boolean).join(' '), warnings.length > 0)
  }

  async function removeAudio(asset: Asset) {
    const count = view.projects.filter(project => project.clips.some(clip => clip.assetId === asset.id)).length
    if (!window.confirm(t(count ? 'confirmAudioUsed' : 'confirmAudio', { count, name: asset.name }))) return
    try {
      await editor.removeAsset(asset.id)
    } catch (error) {
      report(error)
    }
  }

  async function removeProject() {
    if (!project || !window.confirm(t('confirmProject', { name: project.name }))) return
    try {
      await editor.removeProject(project.id)
      if (!editor.getView().project) editor.create(t('untitled'))
    } catch (error) {
      report(error)
    }
  }

  async function exportMix() {
    if (!project || exportJob.current || !canExport) return
    const job = new AbortController()
    exportJob.current = job
    setExporting(true)
    setExportProgress(undefined)
    show(t('mixdown'))
    try {
      const channels = await renderMix(project, editor.audio, job.signal)
      show(t('encoding'))
      const mp3 = await encodeInWorker(channels, job.signal, setExportProgress)
      job.signal.throwIfAborted()
      downloadFile(mp3, mp3Filename(project.name))
      show(t('exportDone'))
    } catch (error) {
      if (job.signal.aborted) show(t('exportCancelled'))
      else if (error instanceof MissingAudioError) show(t('missingExport', { names: names(error.assetIds) }), true)
      else show(t(error instanceof RangeError ? 'mixLength' : 'exportFailed'), true)
    } finally {
      exportJob.current = null
      setExporting(false)
    }
  }

  const browserHandlers = useRef({ importFiles, keyboard })
  browserHandlers.current = { importFiles, keyboard }
  useEffect(() => {
    const dragover = (event: DragEvent) => {
      event.preventDefault()
      if (event.dataTransfer?.types.includes('Files')) event.dataTransfer.dropEffect = 'copy'
    }
    const dropped = (event: DragEvent) => {
      event.preventDefault()
      const files = Array.from(event.dataTransfer?.files ?? [])
      if (files.length) void browserHandlers.current.importFiles(files)
    }
    const keys = (event: KeyboardEvent) => browserHandlers.current.keyboard(event)
    window.addEventListener('dragover', dragover)
    window.addEventListener('drop', dropped)
    window.addEventListener('keydown', keys)
    return () => {
      window.removeEventListener('dragover', dragover)
      window.removeEventListener('drop', dropped)
      window.removeEventListener('keydown', keys)
    }
  }, [])

  function keyboard(event: KeyboardEvent) {
    if (settings || projectDialog || backup || event.defaultPrevented || event.isComposing) return
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      if (event.key.toLowerCase() === 'z' || event.key.toLowerCase() === 'y') {
        event.preventDefault()
        editor.undo(event.shiftKey || event.key.toLowerCase() === 'y')
      }
      return
    }
    if (event.code === 'Space' && !target?.closest('button, a, [role="button"]')) {
      event.preventDefault()
      if (!event.repeat && (canPlay || player.playing)) player.toggle()
      return
    }
    if (!selected || !project) return
    const clip = project.clips.find(clip => clip.id === selected)
    if (!clip) return
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      edit(current => ({ ...current, clips: current.clips.filter(clip => clip.id !== selected) }))
      setSelected(null)
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const amount = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : snap ? 0.25 : 0.05)
      const next = dragClip(clip, 'move', amount, assets.get(clip.assetId)?.duration ?? clip.duration, snap, clip.trackId)
      edit(current => ({ ...current, clips: current.clips.map(clip => clip.id === selected ? next : clip) }))
    }
  }

  const vaultLabel = vaultView.mode === 'off' || !vaultView.appEnabled ? 'vaultOff' :
    vaultView.status === 'error' || vaultView.status === 'noProvider' ? 'vaultError' :
      ['saved', 'restored', 'upToDate'].includes(vaultView.status) ? 'vaultSaved' : 'vaultOn'

  return <>
    <div class="app-shell" inert={settings || undefined}>
      <header class="app-header">
        <div class="header-inner">
          <h1 class="wordmark"><span class="wordmark-icon"><Icon name="wave" /></span>TC Music</h1>
          <div class="project-picker">
            <select aria-label={t('project')} value={project?.id ?? ''}
              onChange={event => editor.switchTo(event.currentTarget.value)}>
              {!project && <option value="">{t('noProject')}</option>}
              {view.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <IconButton icon="plus" label={t('createProject')} onClick={() => setProjectDialog('new')} />
            <IconButton icon="edit" label={t('renameProject')} disabled={!project} onClick={() => setProjectDialog('rename')} />
            <IconButton icon="trash" label={t('deleteProject')} disabled={!project} onClick={() => { void removeProject() }} />
            <IconButton icon="archive" label={t('backupOpen')} onClick={() => setBackup(true)} />
          </div>
          <div class="header-status">
            <span class={view.save === 'error' ? 'error-text' : ''}>
              <span class="status-dot" data-phase={view.save} />
              {t(view.save === 'error' ? 'saveError' : view.save)}</span>
            <span class={vaultLabel === 'vaultError' ? 'error-text' : ''}>{t(vaultLabel)}</span>
          </div>
          <button type="button" class="settings-button" data-testid="settings" ref={settingsButton}
            onClick={() => setSettings(true)}><Icon name="settings" />{t('settings')}</button>
        </div>
      </header>
      <main class="workspace">
        <GenerationPanel t={t} rooms={rooms} discovery={models} enabled={Boolean(project)}
          onSave={saveGenerated} onSettings={() => setSettings(true)} onRetry={discovery.retry} />
        <AudioPanel t={t} onFiles={files => { void importFiles(files) }} capture={recordSetup} onNote={show} />
        <Library t={t} assets={view.assets} available={available} hasProject={Boolean(project)}
          onPlace={asset => show(place(asset, project ? { projectId: project.id, start: player.now() } : undefined) ?? t('placement'))}
          onDelete={asset => { void removeAudio(asset) }} />
        {project ? <Timeline key={project.id} t={t} project={project} assets={assets} peaks={peaks} available={available}
          playhead={player.playhead} selected={selected} snap={snap} canUndo={view.canUndo} canRedo={view.canRedo}
          onEdit={edit} onSelect={setSelected} onSeek={player.seek} onSnap={setSnap} onUndo={redo => editor.undo(redo)}
          onTrack={() => edit(current => ({
            ...current, tracks: [...current.tracks, newTrack(`${t('track')} ${current.tracks.length + 1}`)],
          }))}
          onFiles={(files, position) => { void importFiles(files, position) }} /> :
          <button type="button" onClick={() => setProjectDialog('new')}>{t('createProject')}</button>}
        <Transport t={t} playing={player.playing} playhead={player.playhead} end={duration}
          canPlay={canPlay} canExport={canExport} exporting={exporting} reason={reason}
          onPlay={player.toggle} onStop={() => player.seek(0)} onExport={() => { void exportMix() }}
          onCancel={() => exportJob.current?.abort()} />
        <div class={`operation-status workspace-status ${note?.error ? 'error-text' : ''}`} aria-live="polite">
          {note?.text}
          {exporting && <progress max={1} value={exportProgress} aria-label={note?.text ?? t('encoding')} />}
        </div>
      </main>
    </div>
    {settings && <Settings needsModel={!models.models.length} vault={vault} identity={person} locale={locale} t={t} pendingCode={pendingCode}
      onPendingHandled={() => setPendingCode(null)} onLocale={value => {
        writePreference('locale', value)
        setLocale(value)
      }} onBackup={() => { setSettings(false); setBackup(true) }} onClose={closeSettings} />}
    {backup && <BackupDialog t={t} editor={editor} view={view} onClose={closeBackup} />}
    {projectDialog && <ProjectDialog t={t} mode={projectDialog} projectName={project?.name}
      onClose={() => setProjectDialog(null)} onSave={name => {
        try {
          if (projectDialog === 'new') editor.create(name)
          else edit(current => ({ ...current, name }))
          setProjectDialog(null)
        } catch (error) {
          report(error)
          setProjectDialog(null)
        }
      }} />}
  </>
}
