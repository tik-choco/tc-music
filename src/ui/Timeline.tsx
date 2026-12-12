import type { JSX } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { endTime, MAX_MIX_SECONDS, MAX_NAME_LENGTH } from '../store/types'
import type { Asset, Clip, Project, Track } from '../store/types'
import type { Translate } from '../i18n'
import { CommitField } from './CommitField'
import { dragClip, splitClip } from './clip-edit'
import type { ClipGesture } from './clip-edit'
import { clamp, formatTime } from './format'
import { Icon, IconButton } from './Icon'
import { Waveform } from './Waveform'

const ZOOMS = [6, 12, 24, 48, 72, 96, 144]
type Pointer = JSX.TargetedPointerEvent<HTMLElement>
interface Gesture {
  pointer: number
  origin: number
  original: Clip
  preview: Clip
  mode: ClipGesture
  moved: boolean
}
export interface DropPosition { trackId?: string; start: number }

interface TimelineProps {
  project: Project
  assets: ReadonlyMap<string, Asset>
  available: ReadonlySet<string>
  peaks: ReadonlyMap<string, Float32Array | null>
  playhead: number
  selected: string | null
  snap: boolean
  canUndo: boolean
  canRedo: boolean
  t: Translate
  onEdit: (update: (project: Project) => Project) => void
  onSelect: (id: string | null) => void
  onSeek: (at: number) => void
  onSnap: (value: boolean) => void
  onUndo: (redo: boolean) => void
  onTrack: () => void
  onFiles: (files: File[], position: DropPosition) => void
}

export function Timeline({
  project, assets, available, peaks, playhead, selected, snap, canUndo, canRedo, t,
  onEdit, onSelect, onSeek, onSnap, onUndo, onTrack, onFiles,
}: TimelineProps) {
  const [zoom, setZoom] = useState(3)
  const [minWidth, setMinWidth] = useState(0)
  const [preview, setPreview] = useState<Clip | null>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const ruler = useRef<HTMLDivElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const pixels = ZOOMS[zoom]
  const duration = endTime(project.clips)
  const width = Math.max(minWidth, Math.max(24, Math.min(MAX_MIX_SECONDS, Math.max(duration, playhead) + 12)) * pixels)
  useEffect(() => {
    const scroller = viewport.current
    if (!scroller) return
    const measure = () => {
      const frozen = parseFloat(getComputedStyle(scroller).getPropertyValue('--track-width')) || 0
      setMinWidth(Math.max(0, scroller.clientWidth - frozen))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [])
  const labelStep = pixels >= 72 ? 1 : pixels >= 24 ? 2 : pixels >= 12 ? 5 : 10
  const ticks = useMemo(() => Array.from({ length: Math.ceil(width / pixels / labelStep) + 1 },
    (_, index) => index * labelStep).filter(at => at <= MAX_MIX_SECONDS && at * pixels <= width - 28), [width, pixels, labelStep])
  const clip = project.clips.find(item => item.id === selected)
  const parts = clip && playhead - clip.start >= 0.01 && clip.start + clip.duration - playhead >= 0.01
  const clipsByTrack = useMemo(() => {
    const rows = new Map<string, Clip[]>()
    for (const item of project.clips) {
      const row = rows.get(item.trackId) ?? []
      row.push(item)
      rows.set(item.trackId, row)
    }
    return rows
  }, [project.clips])

  function changeClip(next: Clip) {
    onEdit(current => ({ ...current, clips: current.clips.map(item => item.id === next.id ? next : item) }))
  }

  function changeTrack(id: string, patch: Partial<Track>) {
    onEdit(current => ({
      ...current, tracks: current.tracks.map(item => item.id === id ? { ...item, ...patch } : item),
    }))
  }

  function deleteClip() {
    onEdit(current => ({ ...current, clips: current.clips.filter(clip => clip.id !== selected) }))
    onSelect(null)
  }

  function split() {
    if (!clip) return
    const result = splitClip(clip, playhead)
    if (!result) return
    onEdit(current => ({ ...current, clips: current.clips.flatMap(item => item.id === clip.id ? result : [item]) }))
    onSelect(result[1].id)
  }

  function duplicate() {
    if (!clip || clip.start + clip.duration * 2 > MAX_MIX_SECONDS + 1e-8) return
    const copy = { ...clip, id: crypto.randomUUID(), start: clip.start + clip.duration }
    onEdit(current => ({ ...current, clips: [...current.clips, copy] }))
    onSelect(copy.id)
  }

  function position(clientX: number, bounds: DOMRect, snapped: boolean) {
    const time = (clientX - bounds.left) / pixels
    return clamp(snapped ? Math.round(time * 4) / 4 : time, 0, MAX_MIX_SECONDS)
  }

  function startGesture(event: Pointer, clip: Clip, mode: ClipGesture) {
    if (!event.isPrimary || event.button !== 0) return
    const bounds = ruler.current?.getBoundingClientRect()
    if (!bounds) return
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    onSelect(clip.id)
    gesture.current = {
      pointer: event.pointerId, original: clip, preview: clip, mode,
      origin: event.clientX - bounds.left, moved: false,
    }
  }

  function moveGesture(event: Pointer) {
    const drag = gesture.current
    const scroller = viewport.current
    if (!drag || drag.pointer !== event.pointerId || !scroller) return
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-track-id]')
    const trackId = target?.dataset.trackId || drag.preview.trackId
    const edge = scroller.getBoundingClientRect()
    if (event.type === 'pointermove') {
      const frozen = parseFloat(getComputedStyle(scroller).getPropertyValue('--track-width')) || 0
      if (event.clientX >= edge.right - 24) scroller.scrollLeft += 14
      else if (event.clientX <= edge.left + frozen + 24) scroller.scrollLeft -= 14
    }
    const bounds = ruler.current?.getBoundingClientRect()
    if (!bounds) return
    const delta = (event.clientX - bounds.left - drag.origin) / pixels
    if (!drag.moved && Math.abs(delta) * pixels < 3 && trackId === drag.original.trackId) return
    drag.moved = true
    drag.preview = dragClip(drag.original, drag.mode, delta,
      assets.get(drag.original.assetId)?.duration ?? drag.original.offset + drag.original.duration,
      snap && !event.altKey, trackId)
    setPreview(drag.preview)
  }

  function finishGesture(event: Pointer, commit: boolean) {
    const drag = gesture.current
    if (!drag || drag.pointer !== event.pointerId) return
    if (commit) moveGesture(event)
    gesture.current = null
    setPreview(null)
    if (commit && drag.moved) changeClip(drag.preview)
  }

  function drop(event: JSX.TargetedDragEvent<HTMLDivElement>, trackId?: string) {
    event.preventDefault()
    event.stopPropagation()
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (!files.length) return
    const lane = event.target instanceof Element ? event.target.closest<HTMLElement>('.lane') : null
    const hit = lane ?? document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.lane')
    const bounds = hit?.getBoundingClientRect() ?? ruler.current?.getBoundingClientRect()
    onFiles(files, {
      trackId: trackId ?? hit?.dataset.trackId,
      start: bounds ? position(event.clientX, bounds, snap) : playhead,
    })
  }

  function drawClip(item: Clip, ghost = false) {
    const asset = assets.get(item.assetId)
    const name = asset?.name ?? t('unknownAudio', { id: item.assetId.slice(2, 10) })
    const missing = !available.has(item.assetId) || peaks.get(item.assetId) === null
    const label = `${name} · ${formatTime(item.start, true)}${missing ? ' · ' + t('missingAudio') : ''}`
    const events = ghost ? {} : {
      onPointerMove: moveGesture,
      onPointerUp: (event: Pointer) => finishGesture(event, true),
      onPointerCancel: (event: Pointer) => finishGesture(event, false),
      onLostPointerCapture: (event: Pointer) => finishGesture(event, false),
    }
    return <div key={item.id + (ghost ? '-preview' : '')}
      class={`clip ${item.id === selected ? 'selected' : ''} ${missing ? 'missing' : ''} ${ghost ? 'ghost' : ''} ${!ghost && preview?.id === item.id ? 'drag-origin' : ''}`}
      data-testid={ghost ? undefined : 'clip'} role={ghost ? undefined : 'group'} aria-label={ghost ? undefined : label}
      aria-hidden={ghost ? 'true' : undefined} tabIndex={ghost ? undefined : 0}
      style={{ left: item.start * pixels, width: Math.max(5, item.duration * pixels) }}
      title={ghost ? undefined : label} onFocus={ghost ? undefined : () => onSelect(item.id)}
      onPointerDown={ghost ? undefined : event => startGesture(event, item, 'move')}
      {...events}>
      <div class="clip-caption"><span>{name}</span>{missing && <small>{t('missingAudio')}</small>}</div>
      {!missing && <Waveform peaks={peaks.get(item.assetId) ?? undefined}
        offset={item.offset} duration={item.duration} total={asset?.duration ?? 0} />}
      {!ghost && (['trimStart', 'trimEnd'] as const).map(mode =>
        <span key={mode} class={`trim-handle ${mode}`} title={t(mode)} aria-hidden="true"
          onPointerDown={event => startGesture(event, item, mode)} />)}
    </div>
  }

  const timelineStyle = { '--lane-width': `${width}px`, '--grid-unit': `${pixels * labelStep}px` }
  return <section class="editor-section timeline-section" aria-labelledby="timeline-title">
    <div class="section-title timeline-title">
      <h2 id="timeline-title">{t('timeline')}</h2>
      <div class="toolbar">
        <IconButton icon="undo" label={t('undo')} onClick={() => onUndo(false)} disabled={!canUndo} />
        <IconButton icon="redo" label={t('redo')} onClick={() => onUndo(true)} disabled={!canRedo} />
        <button type="button" onClick={onTrack}><Icon name="plus" />{t('addTrack')}</button>
      </div>
    </div>
    <div class="timeline-scroll" ref={viewport} data-testid="timeline" tabIndex={0} aria-label={t('timeline')}
      onDragOver={event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault() }}
      onDrop={event => drop(event)}>
      <div class="timeline-grid" style={timelineStyle}>
        <div class="timeline-row ruler-row">
          <div class="track-controls ruler-corner">{t('track')}</div>
          <div class="ruler lane" ref={ruler} role="slider" tabIndex={0} aria-label={t('seek')}
            aria-valuemin={0} aria-valuemax={MAX_MIX_SECONDS} aria-valuenow={Math.round(playhead * 100) / 100}
            aria-valuetext={formatTime(playhead, true)}
            onDragOver={event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault() }}
            onDrop={event => drop(event)}
            onPointerDown={event => {
              if (!event.isPrimary || event.button !== 0) return
              event.currentTarget.setPointerCapture(event.pointerId)
              onSeek(position(event.clientX, event.currentTarget.getBoundingClientRect(), false))
            }}
            onPointerMove={event => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                onSeek(position(event.clientX, event.currentTarget.getBoundingClientRect(), false))
              }
            }}
            onKeyDown={event => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
              event.preventDefault()
              event.stopPropagation()
              onSeek(clamp(playhead + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : 0.25), 0, MAX_MIX_SECONDS))
            }}>
            {ticks.map(at => <span key={at} class="tick" style={{ left: at * pixels }}>{formatTime(at)}</span>)}
          </div>
        </div>
        {project.tracks.map(track => <div class="timeline-row" key={track.id}>
          <div class="track-controls">
            <CommitField className="track-name" label={t('trackName')} value={track.name} maxLength={MAX_NAME_LENGTH}
              onCommit={name => changeTrack(track.id, { name })} />
            <label class="track-gain" title={t('trackVolume')}><Icon name="volume" /><input type="range"
              aria-label={t('trackVolume')} min="0" max="2" step="0.01" value={track.gain}
              onChange={event => changeTrack(track.id, { gain: Number(event.currentTarget.value) })} /></label>
            <div class="track-buttons">
              <button type="button" aria-label={t('trackMute')} title={t('trackMute')} aria-pressed={track.muted}
                onClick={() => changeTrack(track.id, { muted: !track.muted })}>M</button>
              <button type="button" aria-label={t('trackSolo')} title={t('trackSolo')} aria-pressed={track.solo}
                onClick={() => changeTrack(track.id, { solo: !track.solo })}>S</button>
              <IconButton icon="trash" label={t('deleteTrack')} onClick={() => onEdit(current => ({
                ...current, tracks: current.tracks.filter(item => item.id !== track.id),
                clips: current.clips.filter(item => item.trackId !== track.id),
              }))} />
            </div>
          </div>
          <div class={`lane track-lane ${track.muted || (!track.solo && project.tracks.some(item => item.solo)) ? 'dim' : ''}`}
            data-track-id={track.id} onDragOver={event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault() }}
            onDrop={event => drop(event, track.id)} onPointerDown={event => {
              if (event.target === event.currentTarget) onSelect(null)
            }}>
            {clipsByTrack.get(track.id)?.map(item => drawClip(item))}
            {preview?.trackId === track.id && drawClip(preview, true)}
          </div>
        </div>)}
        {!project.tracks.length && <div class="timeline-row empty-row">
          <div class="track-controls" />
          <div class="lane track-lane" onDragOver={event => event.preventDefault()} onDrop={event => drop(event)} />
        </div>}
        <div class="playhead-line" style={{ left: `calc(var(--track-width) + ${playhead * pixels}px)` }} aria-hidden="true" />
      </div>
      {!project.clips.length && <p class="timeline-empty">{t('emptyTimeline')}</p>}
    </div>
    <div class="timeline-footer">
      <label class="checkbox"><input type="checkbox" checked={snap}
        onChange={event => onSnap(event.currentTarget.checked)} />{t('snap')}</label>
      <div class="zoom toolbar" role="group" aria-label={t('zoom')}>
        <IconButton icon="minus" label={t('zoomOut')} disabled={zoom === 0} onClick={() => setZoom(zoom - 1)} />
        <span>{Math.round(pixels / 48 * 100)}%</span>
        <IconButton icon="plus" label={t('zoomIn')} disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)} />
      </div>
    </div>
    {clip && <div class="clip-inspector">
      <div class="toolbar">
        <button type="button" onClick={split} disabled={!parts}><Icon name="split" />{t('split')}</button>
        <button type="button" onClick={duplicate} disabled={clip.start + clip.duration * 2 > MAX_MIX_SECONDS + 1e-8}>
          <Icon name="duplicate" />{t('duplicate')}</button>
        <IconButton icon="trash" label={t('deleteClip')} onClick={deleteClip} />
      </div>
      <div class="clip-fields">
        <label>{t('clipStart')}<CommitField key={clip.id + 'start'} label={t('clipStart')}
          value={short(clip.start)} number onCommit={value => changeClip(dragClip(clip, 'move',
            Number(value) - clip.start, clip.offset + clip.duration, false, clip.trackId))} /></label>
        <label>{t('clipOffset')}<CommitField key={clip.id + 'offset'} label={t('clipOffset')}
          value={short(clip.offset)} number onCommit={value => {
            const total = assets.get(clip.assetId)?.duration ?? clip.offset + clip.duration
            changeClip({ ...clip, offset: clamp(Number(value), 0, Math.max(0, total - clip.duration)) })
          }} /></label>
        <label>{t('clipDuration')}<CommitField key={clip.id + 'duration'} label={t('clipDuration')}
          value={short(clip.duration)} number onCommit={value => changeClip(dragClip(clip, 'trimEnd',
            Number(value) - clip.duration, assets.get(clip.assetId)?.duration ?? clip.offset + clip.duration,
            false, clip.trackId))} /></label>
        <label class="clip-gain">{t('clipVolume')}<input type="range" aria-label={t('clipVolume')}
          min="0" max="2" step="0.01" value={clip.gain}
          onChange={event => changeClip({ ...clip, gain: Number(event.currentTarget.value) })} /></label>
      </div>
    </div>}
  </section>
}

function short(value: number): string {
  return String(Math.round(value * 1000) / 1000)
}
