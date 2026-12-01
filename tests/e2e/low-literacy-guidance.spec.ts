import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { provision, signIn, stubFirebase } from './support/field-sign-in'

/**
 * Item 7 proof, in a real browser: the low-literacy brief says a picture reads
 * faster than a sentence and a voice reaches further than both. So this spec
 * proves the two things a worker actually sees:
 *
 *   1. danger-sign pictograms render in the visit form, next to the signs
 *      they stand for — risk on a toggle, on a choice, on a flag, with the
 *      non-danger neighbours untouched;
 *   2. a guidance card's Listen button genuinely speaks (via the device's
 *      speech synthesis), flips to Stop, and stops cleanly.
 *
 * Speech synthesis is a device capability, and headless Chromium may ship no
 * voices at all, so the page installs a deterministic stand-in before the app
 * loads. That only replaces the OS voice engine; the button, the utterance
 * the app builds from the card, and the start/stop state machine are all real
 * app code under test. The no-voice degradation (button hides) is covered by
 * the unit tests in tests/pictograms.test.ts.
 */

const VISIT_TITLE = 'Amara Bello'

function fakeSpeechSynthesis(page: Page) {
  return page.addInitScript(() => {
    type FakeUtterance = {
      text: string
      lang: string
      rate: number
      onend?: () => void
      onerror?: () => void
    }
    let current: FakeUtterance | null = null
    const spoken: { text: string; lang: string }[] = []
    let cancelled = 0
    const synth = {
      get speaking() {
        return current !== null
      },
      get pending() {
        return false
      },
      get paused() {
        return false
      },
      cancel() {
        if (current) {
          cancelled += 1
          const done = current.onend
          current = null
          done?.()
        }
      },
      pause() {},
      resume() {},
      speak(utterance: FakeUtterance) {
        current = utterance
        spoken.push({ text: utterance.text, lang: utterance.lang })
        // Keep the engine "reading" until cancelled or finished, so the
        // Stop state is observable; the test stops it explicitly.
        window.setTimeout(() => {
          if (current === utterance) {
            current = null
            utterance.onend?.()
          }
        }, 60_000)
      },
      getVoices() {
        return []
      },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true
      },
    }
    Object.defineProperty(window, 'speechSynthesis', {
      value: synth,
      configurable: true,
    })
    ;(
      window as unknown as {
        SpeechSynthesisUtterance: new (text: string) => FakeUtterance
      }
    ).SpeechSynthesisUtterance = class {
      text: string
      lang = ''
      rate = 1
      constructor(text: string) {
        this.text = text
      }
    }
    ;(
      window as unknown as {
        __speechSpoken: () => { text: string; lang: string }[]
      }
    ).__speechSpoken = () => spoken
    ;(
      window as unknown as { __speechCancelled: () => number }
    ).__speechCancelled = () => cancelled
  })
}

async function signInDevice(page: Page, context: BrowserContext) {
  await stubFirebase(context)
  await fakeSpeechSynthesis(page)
  await page.goto('/app.html')
  await signIn(page)
  await provision(page)
}

async function openVisit(page: Page, context: BrowserContext) {
  await signInDevice(page, context)
  // The sidebar's "next 10:30" teaser also names the household, so visit
  // cards are picked inside the list, not by name across the page.
  await page.locator('nav.side-nav').getByRole('button', { name: 'Today', exact: true }).click()
  await page.locator('.visit-card', { hasText: VISIT_TITLE }).click()
  // The visit sheet, not the list behind it.
  await expect(page.getByRole('heading', { name: VISIT_TITLE })).toBeVisible()
}

async function logNewbornWalkIn(page: Page) {
  await page.locator('nav.side-nav').getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('button', { name: /Log a visit not on the round/ }).click()
  await page.getByLabel('Household', { exact: true }).fill('Moyo household')
  await page.getByLabel('Head of household').fill('Grace Moyo')
  await page.getByLabel('Village', { exact: true }).fill('Testville')
  await page.getByRole('button', { name: 'Newborn', exact: true }).click()
  await page.getByRole('button', { name: /Start the visit/ }).click()
  // The visit sheet opens on the new record.
  await expect(page.getByRole('heading', { name: 'Moyo household' })).toBeVisible()
}

test('danger signs carry pictograms in the visit form', async ({ context, page }) => {
  await openVisit(page, context)

  // The seeded household is one pregnancy visit: every pregnancy danger sign
  // is a multi-select flag, and each one must show its picture.
  const feverFlag = page.getByRole('button', { name: /Fever or hot to touch/ })
  await expect(feverFlag.locator('.flag-pic')).toBeVisible()

  const bleedingFlag = page.getByRole('button', { name: /Bleeding from the vagina/ })
  await expect(bleedingFlag.locator('.flag-pic')).toBeVisible()

  // The healthy neighbours have no picture: this guards against a picture
  // being stamped on every row instead of only the danger signs.
  const noneFlag = page.getByRole('button', { name: /None of these/ })
  await expect(noneFlag.locator('.flag-pic')).toHaveCount(0)
  const ironChoice = page.getByRole('button', { name: /Taking them/ })
  await expect(ironChoice.locator('.choice-pic')).toHaveCount(0)

  // Pictures are decorative and contextual, so they must never displace the
  // reading order of the sign they belong to.
  await expect(feverFlag).toContainText('Fever')
  await expect(bleedingFlag).toContainText('Bleeding')

  // Toggles and choices live on the newborn form, so log a walk-in there.
  await page.getByRole('button', { name: /Back to today's list/ }).click()
  await logNewbornWalkIn(page)

  const breathingToggle = page.locator('.toggle-row', { hasText: 'Breathing fast' })
  await expect(breathingToggle.locator('.toggle-pic')).toBeVisible()

  const feedingPoorly = page.getByRole('button', { name: /Feeding poorly/ })
  await expect(feedingPoorly.locator('.choice-pic')).toBeVisible()

  const feedingWell = page.getByRole('button', { name: /Feeding well/ })
  await expect(feedingWell.locator('.choice-pic')).toHaveCount(0)

  await expect(breathingToggle).toContainText('Breathing fast')
  await expect(feedingPoorly).toContainText('Feeding poorly')
})

test('a guidance card can be read aloud and stopped', async ({ context, page }) => {
  await signInDevice(page, context)
  await logNewbornWalkIn(page)

  // A danger answer triggers the matching pack card, with its own pictogram.
  await page.getByRole('button', { name: /Feeding poorly/ }).click()
  const card = page.locator('.guidance article.g', { hasText: 'Not feeding well' }).first()
  await expect(card).toBeVisible()
  await expect(card.locator('.g-pic')).toBeVisible()

  const listen = card.getByRole('button', { name: 'Listen', exact: true })
  await expect(listen).toBeVisible()
  await listen.click()

  // While reading, the button announces the stop action and the engine is
  // speaking an utterance built from this card's own title and steps.
  // (Re-queried by its new name: the same exact-name locator no longer
  // resolves once the label flips to "Stop listening".)
  const stop = card.getByRole('button', { name: 'Stop listening', exact: true })
  await expect(stop).toHaveAttribute('aria-pressed', 'true')
  await expect(stop).toHaveAttribute('aria-label', 'Stop listening')
  await expect(stop).toContainText('Stop')
  const spoken = await page.evaluate(
    () =>
      (
        window as unknown as {
          __speechSpoken: () => { text: string; lang: string }[]
        }
      ).__speechSpoken(),
  )
  expect(spoken.length).toBeGreaterThan(0)
  expect(spoken[0].text).toContain('Not feeding well')
  // The app's language flows into the voice that reads it.
  expect(spoken[0].lang).toBeTruthy()

  // Stopping cancels the engine and restores the Listen state.
  await stop.click()
  const listenAgain = card.getByRole('button', { name: 'Listen', exact: true })
  await expect(listenAgain).toHaveAttribute('aria-pressed', 'false')
  await expect(listenAgain).toContainText('Listen')
  const cancelled = await page.evaluate(
    () => (window as unknown as { __speechCancelled: () => number }).__speechCancelled(),
  )
  expect(cancelled).toBeGreaterThan(0)
})
