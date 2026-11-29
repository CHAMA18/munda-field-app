import { describe, expect, test } from 'bun:test'
import { parseOpinion } from '../src/lib/ai'

/**
 * The model's reply is untrusted text. Only a well-formed draft leaves this
 * parser, so a chatty or malformed answer cannot become guidance.
 */

const reply = (value: unknown) => JSON.stringify(value)

describe('second-opinion reply parsing', () => {
  test('accepts the documented shape', () => {
    const draft = parseOpinion(
      reply({
        impression: 'Possible pneumonia.',
        urgency: 'immediate',
        actions: ['Go to the clinic now', 'Keep the child warm'],
        forFamily: 'Go now, do not wait for morning.',
      }),
    )
    expect(draft?.urgency).toBe('immediate')
    expect(draft?.actions).toHaveLength(2)
    expect(draft?.forFamily).toContain('Go now')
  })

  test('reads JSON wrapped in a code fence or prose', () => {
    const body = reply({ impression: 'Unclear.', urgency: 'same-day', actions: ['Check again'] })
    expect(parseOpinion('```json\n' + body + '\n```')?.impression).toBe('Unclear.')
    expect(parseOpinion(`Here you go:\n${body}\nHope this helps.`)?.urgency).toBe('same-day')
  })

  test('refuses a draft with no actions, no impression or an unknown urgency', () => {
    expect(parseOpinion(reply({ impression: 'x', urgency: 'immediate', actions: [] }))).toBeNull()
    expect(parseOpinion(reply({ impression: '', urgency: 'immediate', actions: ['y'] }))).toBeNull()
    expect(
      parseOpinion(reply({ impression: 'x', urgency: 'soon-ish', actions: ['y'] })),
    ).toBeNull()
  })

  test('refuses a reply that is not JSON at all', () => {
    expect(parseOpinion('Refer the patient immediately.')).toBeNull()
    expect(parseOpinion('')).toBeNull()
  })

  test('bounds what a long reply can put on screen', () => {
    const draft = parseOpinion(
      reply({
        impression: 'a'.repeat(900),
        urgency: 'routine',
        actions: Array.from({ length: 9 }, (_, index) => `Action ${index}`),
      }),
    )
    expect(draft?.impression.length).toBe(500)
    expect(draft?.actions).toHaveLength(4)
  })
})
