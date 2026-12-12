import { useEffect, useRef, useState } from 'preact/hooks'
import type { Translate } from '../i18n'
import { MAX_NAME_LENGTH } from '../store/types'

export function ProjectDialog({ mode, projectName, t, onSave, onClose }: {
  mode: 'new' | 'rename'; projectName?: string; t: Translate;
  onSave: (name: string) => void; onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(mode === 'rename' ? projectName ?? '' : '')
  useEffect(() => {
    ref.current?.showModal()
    nameInput.current?.focus()
    if (mode === 'rename') nameInput.current?.select()
  }, [mode])
  return <dialog class="project-dialog" ref={ref} aria-labelledby="project-dialog-title"
    onCancel={event => { event.preventDefault(); onClose() }}>
    <form onSubmit={event => {
      event.preventDefault()
      if (name.trim()) onSave(name.trim())
    }}>
      <h2 id="project-dialog-title">{t(mode === 'new' ? 'createProject' : 'renameProject')}</h2>
      <label>{t('projectName')}<input ref={nameInput} value={name} required maxLength={MAX_NAME_LENGTH}
        placeholder={t('untitled')} onInput={event => setName(event.currentTarget.value)} /></label>
      <div class="toolbar">
        <button type="button" onClick={onClose}>{t('cancel')}</button>
        <button type="submit" class="primary" disabled={!name.trim()}>{t(mode === 'new' ? 'create' : 'save')}</button>
      </div>
    </form>
  </dialog>
}
