/**
 * Read guidance aloud with the device's own voices.
 *
 * Speech synthesis is on-device on most phones, so the audio works with no
 * signal — the same world the pack works in. When the device has no voice at
 * all, `speak` is a no-op and the buttons hide, so nothing here can fail.
 */

export function speechAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
}

/** Stop whatever is being read. Never throws. */
export function stopSpeaking(): void {
  try {
    if (speechAvailable()) window.speechSynthesis.cancel()
  } catch {
    // A voice that will not stop must not break the visit.
  }
}

/**
 * Read one card aloud. `onDone` fires when it finishes or is stopped, so the
 * button can return to its "Listen" state. Starting a new utterance replaces
 * whatever was playing.
 */
export function speak(text: string, lang: string | undefined, onDone: () => void): void {
  if (!speechAvailable()) {
    onDone()
    return
  }
  const synthesis = window.speechSynthesis
  synthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  if (lang) utterance.lang = lang
  utterance.rate = 0.92
  utterance.onend = onDone
  utterance.onerror = onDone
  synthesis.speak(utterance)
}
