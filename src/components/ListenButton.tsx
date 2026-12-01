import { useEffect, useState } from 'react'
import { Icon } from './Icon'
import { speechAvailable, speak, stopSpeaking } from '../lib/speak'

/**
 * "Listen" for written guidance: the same card, spoken. Hidden when the
 * device has no voice, so it never becomes a dead button.
 */
export function ListenButton({ text, lang }: { text: string; lang?: string }) {
  const [reading, setReading] = useState(false)

  useEffect(() => () => stopSpeaking(), [])
  if (!speechAvailable()) return null

  return (
    <button
      type="button"
      className={`listen${reading ? ' listen--on' : ''}`}
      aria-pressed={reading}
      aria-label={reading ? 'Stop listening' : 'Listen'}
      onClick={() => {
        if (reading) {
          stopSpeaking()
          setReading(false)
          return
        }
        setReading(true)
        speak(text, lang, () => setReading(false))
      }}
    >
      <Icon name="audio" size={15} />
      <span>{reading ? 'Stop' : 'Listen'}</span>
    </button>
  )
}
