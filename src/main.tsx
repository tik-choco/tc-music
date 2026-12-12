import { createRoomConsumers } from '@tik-choco/mistai'
import { configureNode, createSharedMistaiNode, writeAppManifest } from '@tik-choco/mistseed'
import { consumeVaultLink } from '@tik-choco/mistvault'
import { render } from 'preact'
import { watchMusicModels } from './ai/discovery'
import { defaultLocale, translator } from './i18n'
import { loadIdentity } from './identity'
import { openMusicDatabase } from './store/database'
import { EditorStore } from './store/editor'
import { App } from './ui/App'
import { openVault } from './vault/controller'
import '@tik-choco/mistai/ui.css'
import '@tik-choco/mistvault/ui.css'
import './ui/styles.css'

configureNode({ app: 'tc-music' })
try {
  writeAppManifest({ app: 'tc-music', version: '0.1.0', publishes: [], consumes: [], reads: [] })
} catch {
  // The manifest is advisory when localStorage is unavailable.
}

const initialPendingCode = consumeVaultLink()
const identity = loadIdentity()
const rooms = createRoomConsumers(createSharedMistaiNode, { nodeIdStorageKey: 'tc-music:node-id' })
const discovery = watchMusicModels(rooms)
const initialLocale = defaultLocale()
const t = translator(initialLocale)
document.documentElement.lang = initialLocale
const root = document.getElementById('app')!

async function start() {
  render(<main class="startup"><h1>TC Music</h1><p role="status">{t('loading')}</p></main>, root)
  try {
    const editor = new EditorStore(await openMusicDatabase())
    await editor.refresh()
    if (!editor.getView().project) {
      editor.create(t('untitled'))
      await editor.flush()
    }
    const flush = () => { void editor.flush().catch(() => {}) }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush() })
    const vault = openVault(editor)
    render(<App {...{ editor, vault, rooms, discovery, initialLocale, identity, initialPendingCode }} />, root)
  } catch {
    render(<main class="startup"><h1>TC Music</h1><p role="alert">{t('storageUnavailable')}</p></main>, root)
  }
}

void start()
