import { LlmSettings } from '@tik-choco/mistai/preact'
import type { LlmSettingsLocalAdapter } from '@tik-choco/mistai/preact'
import type { VaultController } from '@tik-choco/mistvault'
import { VaultPanel } from '@tik-choco/mistvault/preact'
import { useEffect, useState } from 'preact/hooks'
import type { Locale, Translate } from '../i18n'
import type { IdentityState } from '../identity'

const localSettings: LlmSettingsLocalAdapter = {
  get: () => ({ tasks: {}, roomProvide: {}, recentModels: [] }),
  set() {},
}

export function Settings({ vault, identity, locale, t, pendingCode, onPendingHandled, onLocale, onClose }: {
  vault: VaultController; identity: IdentityState; locale: Locale; t: Translate; pendingCode: string | null
  onPendingHandled: () => void; onLocale: (locale: Locale) => void; onClose: () => void
}) {
  const [copy, setCopy] = useState('')
  useEffect(() => {
    const close = document.querySelector<HTMLButtonElement>('.tc-settings .modal-heading button')
    close?.focus()
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.cancelBubble) onClose()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [onClose])

  const did = 'did' in identity ? identity.did : undefined
  return <LlmSettings locale={locale} tasks={[]} localSettings={localSettings} autoFetch={false}
    tabs={['connection']} initialTab="connection" title={t('settings')} className="tc-settings" onClose={onClose}
    headerSection={<label class="settings-language">{t('language')}<select aria-label={t('language')} value={locale}
      onChange={event => onLocale(event.currentTarget.value as Locale)}>
      <option value="ja">日本語</option><option value="en">English</option>
    </select></label>}
    extraSections={<div class="settings-extras">
      <section aria-labelledby="identity-title">
        <h3 id="identity-title">{t('identity')}</h3>
        {did && <div class="identity-row"><code>{did.slice(0, 19)}…{did.slice(-8)}</code>
          <button type="button" onClick={() => {
            void Promise.resolve().then(() => navigator.clipboard.writeText(did)).then(() => setCopy('copied'), () => setCopy('copyFailed'))
          }}>{t('copyDid')}</button>
          {copy && <small role="status">{t(copy === 'copied' ? 'copied' : 'copyFailed')}</small>}
        </div>}
        {identity.status === 'loading' && <p role="status">{t('identityLoading')}</p>}
        {identity.status === 'error' && <p role="status">{t('identityError')}</p>}
        {identity.status === 'local' && <p role="status">{t('identityLocal')}</p>}
      </section>
      <section aria-labelledby="vault-title">
        <h3 id="vault-title">{t('vault')}</h3>
        <p>{t('vaultGuide')}</p>
        <VaultPanel controller={vault} locale={locale} appName="TC Music" pendingCode={pendingCode} onPendingHandled={onPendingHandled} />
      </section>
      <a target="_blank" rel="noopener" href={import.meta.env.BASE_URL + 'third-party-notices.txt'}>{t('notices')}</a>
    </div>} />
}
