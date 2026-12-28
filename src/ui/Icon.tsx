const icons = {
  wave: 'M2 12h4l3-7 4 14 3-10 2 3h4',
  settings: 'M4 7h16M4 17h16M8 4v6M16 14v6',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  edit: 'm4 20 4-.8L20 7l-3-3L5 16l-1 4ZM15 6l3 3',
  trash: 'M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7',
  record: 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0V5ZM6 11v1a6 6 0 0 0 12 0v-1M12 18v3m-3 0h6',
  file: 'M7 3h7l4 4v14H6V3h1Zm7 0v5h4m-6 3v6m-3-3h6',
  play: 'm8 4 12 8-12 8V4Z',
  pause: 'M9 5v14m6-14v14',
  stop: 'M6 6h12v12H6z',
  download: 'M12 3v12m-5-5 5 5 5-5M5 16v4h14v-4',
  archive: 'M4 4h16v5H4zM5 9v11h14V9M10 13h4',
  undo: 'm9 6-5 5 5 5m-5-5h10a5 5 0 0 1 5 5v2',
  redo: 'm15 6 5 5-5 5m5-5H10a5 5 0 0 0-5 5v2',
  split: 'M12 3v18M3 8h6v8H3zM15 8h6v8h-6z',
  duplicate: 'M9 9h11v11H9zM15 6V4H4v11h2',
  x: 'm6 6 12 12M18 6 6 18',
  volume: 'M4 9h4l4-4v14l-4-4H4zM16 9a4 4 0 0 1 0 6m2-8a7 7 0 0 1 0 10',
  check: 'm5 12 4 4L19 6',
}

export type IconName = keyof typeof icons

export function Icon({ name }: { name: IconName }) {
  return <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d={icons[name]} fill={name === 'play' || name === 'record' ? 'currentColor' : undefined} />
  </svg>
}

export function IconButton({ icon, label, disabled, pressed, onClick }: {
  icon: IconName; label: string; disabled?: boolean; pressed?: boolean; onClick: () => void
}) {
  return <button type="button" class="icon-button" aria-label={label} aria-pressed={pressed}
    title={label} disabled={disabled} onClick={onClick}><Icon name={icon} /></button>
}
