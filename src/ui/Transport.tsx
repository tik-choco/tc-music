import type { Translate } from '../i18n'
import { formatTime } from './format'
import { Icon } from './Icon'

export function Transport({ t, playing, playhead, end, canPlay, canExport, reason, exporting,
  onPlay, onStop, onExport, onCancel }: {
  t: Translate; playing: boolean; playhead: number; end: number; canPlay: boolean; canExport: boolean
  reason: string; exporting: boolean; onPlay: () => void; onStop: () => void; onExport: () => void; onCancel: () => void
}) {
  return <section class="transport" aria-label={t('playhead')}>
    <div class="transport-main">
      <div class="toolbar">
        <button type="button" class="play-button" data-testid="play" disabled={!canPlay && !playing}
          title={playing ? t('pause') : t('play')} aria-label={playing ? t('pause') : t('play')}
          onClick={onPlay}><Icon name={playing ? 'pause' : 'play'} /></button>
        <button type="button" class="icon-button" data-testid="stop" title={t('stop')} aria-label={t('stop')}
          disabled={!playing && playhead === 0} onClick={onStop}><Icon name="stop" /></button>
        <span class="transport-time time"><output data-testid="playhead-time" aria-label={t('playhead')}>
          {formatTime(playhead, true)}</output><span aria-hidden="true"> / {formatTime(end)}</span></span>
      </div>
      <div class="toolbar">
        <button type="button" class="primary export-button" data-testid="export-mp3"
          disabled={!canExport || exporting} aria-describedby={reason ? 'transport-reason' : undefined}
          onClick={onExport}><Icon name="download" />{t('export')}</button>
        {exporting && <button type="button" onClick={onCancel}>{t('cancel')}</button>}
      </div>
    </div>
    {reason && <p id="transport-reason" class="hint">{reason}</p>}
  </section>
}
