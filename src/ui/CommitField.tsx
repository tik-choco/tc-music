import { useEffect, useRef, useState } from 'preact/hooks'

export function CommitField({ label, value, onCommit, number, maxLength, className }: {
  label: string; value: string; onCommit: (value: string) => void; number?: boolean; maxLength?: number; className?: string
}) {
  const [draft, setDraft] = useState(value)
  const escaped = useRef(false)
  useEffect(() => { setDraft(value) }, [value])
  return <input class={className} aria-label={label} value={draft} maxLength={maxLength}
    type={number ? 'number' : 'text'} step={number ? 'any' : undefined} min={number ? 0 : undefined}
    onInput={event => setDraft(event.currentTarget.value)}
    onBlur={event => {
      const next = event.currentTarget.value.trim()
      if (escaped.current || !next || (number && !Number.isFinite(Number(next)))) {
        escaped.current = false
        setDraft(value)
      } else {
        onCommit(next)
        setDraft(value)
      }
    }}
    onKeyDown={event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return
      event.preventDefault()
      if (event.key === 'Escape') {
        event.stopPropagation()
        escaped.current = true
      }
      event.currentTarget.blur()
    }} />
}
