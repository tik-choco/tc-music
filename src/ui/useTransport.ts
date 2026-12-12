import { useEffect, useRef, useState } from 'preact/hooks'
import { RealtimePlayer } from '../audio/engine'
import type { AudioCache } from '../audio/cache'
import { endTime } from '../store/types'
import type { Project } from '../store/types'

export function useTransport(
  project: Project | undefined, cache: AudioCache,
  onMissing: (ids: string[]) => void, onError: (error: unknown) => void,
) {
  const [player] = useState(() => new RealtimePlayer())
  const [playing, setPlaying] = useState(false)
  const [playhead, setPlayhead] = useState(0)
  const clock = useRef({ playing: false, at: 0, serial: 0 })
  const active = useRef(project)
  active.current = project
  const callbacks = useRef({ onMissing, onError })
  callbacks.current = { onMissing, onError }

  function update(at: number) {
    clock.current.at = at
    setPlayhead(at)
  }

  function pause() {
    clock.current.serial++
    clock.current.playing = false
    player.stop()
    setPlaying(false)
  }

  function seek(at: number) {
    pause()
    update(at)
  }

  function start(override?: number) {
    const current = active.current
    if (!current) return
    const end = endTime(current.clips)
    const now = override ?? clock.current.at
    const from = now >= end ? 0 : now
    const serial = ++clock.current.serial
    clock.current.playing = true
    update(from)
    setPlaying(true)
    void player.play(current, cache, from, update, () => {
      if (clock.current.serial !== serial) return
      clock.current.playing = false
      setPlaying(false)
    }, ids => callbacks.current.onMissing(ids)).catch(error => {
      if (clock.current.serial !== serial) return
      pause()
      callbacks.current.onError(error)
    })
  }

  useEffect(() => {
    const stop = () => pause()
    window.addEventListener('pagehide', stop)
    return () => { window.removeEventListener('pagehide', stop); player.stop() }
  }, [player])

  const previous = useRef(project)
  useEffect(() => {
    const old = previous.current
    previous.current = project
    if (old?.id !== project?.id) seek(0)
    else if (clock.current.playing && (old?.tracks !== project?.tracks || old?.clips !== project?.clips)) start()
  }, [project])

  return {
    playhead, playing, now: () => clock.current.at, seek, pause, start,
    unlock: () => player.unlock(),
    toggle() { if (clock.current.playing) pause(); else start() },
  }
}
