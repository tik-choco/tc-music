import { useEffect, useRef, useState } from 'preact/hooks'
import { startRecording } from '../audio/recording'
import type { Recording } from '../audio/recording'
import type { Translate } from '../i18n'
import { formatTime } from './format'
import { Icon } from './Icon'

interface RecordingSession { controller: AbortController; recording?: Recording }

type SaveRecording = (blob: Blob, position: number) => Promise<void>
export interface RecordSetup {
  getPosition(): number
  startPlayback(at: number): void
  stopPlayback(): void
  save: SaveRecording
}

export function AudioPanel({ t, onFiles, capture, onNote }: {
  t: Translate; onFiles: (files: File[]) => void; capture: (along: boolean) => RecordSetup
  onNote: (message: string, error?: boolean) => void
}) {
  const [along, setAlong] = useState(false)
  const [stage, setStage] = useState<'idle' | 'waiting' | 'recording' | 'saving'>('idle')
  const [elapsed, setElapsed] = useState(0)
  const active = useRef<RecordingSession | null>(null)

  useEffect(() => {
    const abort = () => active.current?.controller.abort()
    window.addEventListener('pagehide', abort)
    return () => { abort(); window.removeEventListener('pagehide', abort) }
  }, [])

  async function record() {
    if (active.current) return
    const setup = capture(along)
    const controller = new AbortController()
    const session: RecordingSession = { controller }
    active.current = session
    setStage('waiting')
    setElapsed(0)
    let interval: ReturnType<typeof setInterval> | undefined
    let monitoring = false
    try {
      const recording = await startRecording(controller.signal)
      session.recording = recording
      const position = setup.getPosition()
      const started = performance.now()
      interval = setInterval(() => {
        const seconds = (performance.now() - started) / 1000
        setElapsed(seconds)
        if (seconds >= 15 * 60) recording.stop()
      }, 100)
      setStage('recording')
      setup.startPlayback(position)
      monitoring = true
      const blob = await recording.result
      clearInterval(interval)
      setup.stopPlayback()
      monitoring = false
      setStage('saving')
      await setup.save(blob, position)
    } catch (error) {
      if (controller.signal.aborted) return
      const name = error instanceof DOMException ? error.name : ''
      const message = name === 'NotAllowedError' || name === 'SecurityError' ? t('micDenied') :
        name === 'NotSupportedError' || name === 'NotFoundError' || name === 'NotReadableError' ? t('micUnavailable') :
          error instanceof RangeError ? t('importLarge', { name: t('recordedAudio') }) : t('recordFailed')
      onNote(message, true)
    } finally {
      clearInterval(interval)
      if (monitoring) setup.stopPlayback()
      session.recording?.stop()
      if (active.current === session) {
        active.current = null
        setStage('idle')
      }
    }
  }

  return <section class="editor-section audio-section" aria-labelledby="audio-title">
    <div class="section-title"><h2 id="audio-title">{t('addAudio')}</h2></div>
    <div class="audio-actions">
      {stage === 'recording' || stage === 'saving'
        ? <button type="button" class="recording-button" data-testid="record-stop" disabled={stage === 'saving'}
          onClick={() => { setStage('saving'); active.current?.recording?.stop() }}>
          <Icon name="stop" />{t('stopRecording')} <span class="time">{formatTime(elapsed)}</span>
        </button>
        : <button type="button" data-testid="record" disabled={stage === 'waiting'} onClick={() => { void record() }}>
          <Icon name="mic" />{t('record')}
        </button>}
      {stage === 'waiting' && <button type="button" onClick={() => {
        active.current?.controller.abort()
        active.current = null
        setStage('idle')
      }}>{t('cancel')}</button>}
      <label class="checkbox"><input type="checkbox" checked={along} disabled={stage !== 'idle'}
        onChange={event => setAlong(event.currentTarget.checked)} />{t('recordAlong')}</label>
      <label class="file-picker">
        <Icon name="file" />{t('addFiles')}
        <input data-testid="file-input" type="file" multiple
          accept="audio/*,.flac,.wav,.mp3,.m4a,.ogg,.opus,.aac,.webm,.mp4,.aif,.aiff"
          aria-label={t('addFiles')}
          onChange={event => {
            const files = Array.from(event.currentTarget.files ?? [])
            event.currentTarget.value = ''
            if (files.length) onFiles(files)
          }} />
      </label>
    </div>
    <p class="hint" aria-live="polite">{stage === 'waiting' ? t('waitingMic') : stage === 'saving' ? t('saving') : t('dropFiles')}</p>
  </section>
}
