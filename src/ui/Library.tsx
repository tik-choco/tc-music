import type { Translate } from '../i18n'
import type { Asset } from '../store/types'
import { Icon, IconButton } from './Icon'
import { formatTime } from './format'

export function Library({ assets, available, t, onPlace, onDelete, hasProject }: {
  assets: readonly Asset[]; available: ReadonlySet<string>; t: Translate; hasProject: boolean
  onPlace: (asset: Asset) => void; onDelete: (asset: Asset) => void
}) {
  return <section class="editor-section library-section" aria-labelledby="library-title">
    <div class="section-title"><h2 id="library-title">{t('library')}</h2><span class="library-count">{assets.length}</span></div>
    {!assets.length ? <p class="hint">{t('emptyLibrary')}</p> :
      <ul class="asset-list">{assets.map(asset =>
        <li key={asset.id} data-testid="library-item">
          <Icon name={asset.kind === 'recording' ? 'mic' : asset.kind === 'file' ? 'file' : 'wave'} />
          <div class="asset-title">
            <strong title={asset.name}>{asset.name}</strong>
            {(!available.has(asset.id) || asset.model) &&
              <small>{!available.has(asset.id) ? t('missingAudio') : asset.model}</small>}
          </div>
          <span class="time">{formatTime(asset.duration, true)}</span>
          <IconButton icon="plus" label={t('addClip')} disabled={!hasProject}
            onClick={() => onPlace(asset)} />
          <IconButton icon="trash" label={t('deleteAudio')} onClick={() => onDelete(asset)} />
        </li>)}</ul>}
  </section>
}
