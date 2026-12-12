import type { JobHandle, RoomConsumers } from '@tik-choco/mistai'
import { useEffect, useRef, useState } from 'preact/hooks'
import { generateMusic } from '../ai/generate'
import { AudioDecodeError } from '../audio/cache'
import type { DiscoveryView } from '../ai/discovery'
import type { GenerateRequest } from '../ai/generate'
import { MusicRequestError } from '../ai/http'
import { discardJob } from '../ai/room-job'
import type { Translate } from '../i18n'
import { EditorLimit } from '../store/editor'
import { readPreference, writePreference } from '../store/preferences'
import { MAX_PROMPT_LENGTH } from '../store/types'
import { Icon } from './Icon'

type SaveMusic = (result: { bytes: Uint8Array<ArrayBuffer>; mime: string; prompt: string; model: string },
  signal: AbortSignal) => Promise<string | undefined>
interface GenerationStatus { text: string; fraction?: number; error?: boolean }

export function GenerationPanel({ t, rooms, discovery, enabled, onSave, onSettings, onRetry }: {
  t: Translate; rooms: RoomConsumers; discovery: DiscoveryView; enabled: boolean;
  onSave: () => SaveMusic; onSettings: () => void; onRetry: () => void
}) {
  const [prompt, setPrompt] = useState('')
  const [choiceKey, setChoiceKey] = useState(readPreference('model'))
  const [status, setStatus] = useState<GenerationStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef<AbortController | null>(null)
  const [waiting, setWaiting] = useState<{ job: JobHandle; request: GenerateRequest } | null>(null)
  const choice = discovery.models.find(model => model.key === choiceKey)
    ?? discovery.models.find(model => model.id === choiceKey)
    ?? discovery.models[0]
  const hint = !discovery.configured ? t('connectGuide') :
    discovery.failures.length ? t('discoverError', { provider: discovery.failures.join(', ') }) :
      discovery.searching ? t('searchGuide') : t('noMusic')

  useEffect(() => {
    const abort = () => running.current?.abort()
    window.addEventListener('pagehide', abort)
    return () => { abort(); window.removeEventListener('pagehide', abort) }
  }, [])

  function remember(key: string) {
    setChoiceKey(key)
    writePreference('model', key)
  }

  async function generate(resume?: NonNullable<typeof waiting>) {
    const request = resume?.request ?? (choice && { choice, prompt: prompt.trim() })
    if (!request?.prompt || running.current || !enabled) return
    const save = onSave()
    const controller = new AbortController()
    running.current = controller
    setBusy(true)
    setStatus({ text: t(resume ? 'generating' : 'starting') })
    if (!resume) remember(request.choice.key)
    try {
      const result = await generateMusic(request, rooms, { signal: controller.signal, job: resume?.job,
        onJob: job => setWaiting(job ? { job, request } : null), onProgress: progress => {
        setStatus({
          text: t(progress.stage === 'polling' ? 'generating' : progress.stage === 'downloading' ? 'fetchingAudio' : 'decoding'),
          fraction: progress.fraction,
        })
      } })
      controller.signal.throwIfAborted()
      setStatus({ text: t('decoding') })
      const placementNote = await save({ ...result, prompt: request.prompt, model: request.choice.id }, controller.signal)
      setStatus({ text: [t('generated'), placementNote].filter(Boolean).join(' ') })
    } catch (error) {
      const message = controller.signal.aborted ? t('generationCancelled') : generationError(t, error)
      setStatus({ text: message, error: !controller.signal.aborted })
    } finally {
      running.current = null
      setBusy(false)
    }
  }

  return <section class="editor-section generation-section" aria-labelledby="generate-title">
    <div class="section-title"><h2 id="generate-title">{t('makeMusic')}</h2></div>
    <form class="generation-form" onSubmit={event => { event.preventDefault(); void generate() }}>
      <label class="prompt-field" for="music-prompt">
        {t('prompt')}
        <textarea id="music-prompt" data-testid="prompt" rows={4} maxLength={MAX_PROMPT_LENGTH}
          placeholder={t('promptExample')} value={prompt}
          onInput={event => setPrompt(event.currentTarget.value)} />
      </label>
      <div class="model-fields">
        <label for="music-model">{t('model')}
          <select id="music-model" data-testid="model-select" disabled={!discovery.models.length || busy}
            onChange={event => remember(event.currentTarget.value)}>
            {!discovery.models.length && <option value="">{t('chooseModel')}</option>}
            {discovery.models.map(model => <option key={model.key} value={model.key} selected={model.key === choice?.key}>
              {`${model.id} · ${model.label}${model.metered ? ' · ' + t('paid') : ''}`}
            </option>)}
          </select>
        </label>
        <p class="hint disclosure">{choice ? t('disclosure', { provider: choice.label }) : hint}</p>
        <div class="toolbar">
          <button type="submit" class="primary" data-testid="generate" disabled={busy || Boolean(waiting) || !choice || !prompt.trim() || !enabled}>
            <Icon name="wave" />{t('generate')}
          </button>
          {busy && <button type="button" onClick={() => running.current?.abort()}>{t('cancel')}</button>}
          {!busy && waiting && <>
            <button type="button" class="primary" data-testid="resume-job" onClick={() => { void generate(waiting) }}>{t('resumeJob')}</button>
            <button type="button" onClick={() => {
              discardJob(rooms, waiting.job)
              setWaiting(null)
              setStatus({ text: t('generationCancelled') })
            }}>{t('discardJob')}</button>
          </>}
          {!choice && <button type="button" data-testid="connect-model" onClick={onSettings}>
            {t(discovery.configured ? 'settings' : 'connectAction')}
          </button>}
          {discovery.configured && (!choice || discovery.failures.length > 0) &&
            <button type="button" onClick={onRetry}>{t('retry')}</button>}
        </div>
      </div>
    </form>
    <div data-testid="generate-status" class={`operation-status ${status?.error ? 'error-text' : ''}`} aria-live="polite">
      {status?.text ?? (!choice ? '' : discovery.failures.length ? hint : '')}
      {busy && <progress aria-label={status?.text ?? t('generating')} max={1}
        value={status?.fraction === undefined ? undefined : Math.max(0, Math.min(1, status.fraction))} />}
    </div>
  </section>
}

function generationError(t: Translate, error: unknown): string {
  if (error instanceof EditorLimit) return t(error.reason === 'bytes' ? 'generationSize' : 'countLimit')
  if (error instanceof MusicRequestError) {
    if (error.code === 'http') return t('generationHttp', { status: error.status ?? '' })
    if (error.code === 'unknown') return t('generationUnknown')
    if (error.code === 'waiting') return t('generationWaiting')
    if (error.code === 'invalid') return t('generationResponse')
    if (error.code === 'cancelled') return t('generationCancelled')
    if (error.code === 'format') return t('generationFormat')
    if (error.code === 'oversize') return t('generationSize')
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') return t('generationTimeout')
  if (error instanceof AudioDecodeError) return t('generationFormat')
  if (error && typeof error === 'object' && 'code' in error && error.code === 'REQUEST_TOO_LARGE') return t('generationSize')
  return t('generationFailed')
}
