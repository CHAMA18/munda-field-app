import type { SecondOpinion, VisitReason } from '../types'
import { appCheckConfigured } from './appcheck'

/**
 * Gemini behind one interface: on the device when Chrome can run the on-device
 * model, in the cloud otherwise.
 *
 * Firebase AI Logic routes `PREFER_ON_DEVICE` itself (SDK 12.5+): it uses the
 * on-device model when it is available and falls back to the cloud-hosted one.
 * `inferenceSource` on the response says which ran, so the device can label the
 * note honestly. AI Logic is enforced by App Check, so without an App Check
 * provider there is no AI path at all — the local protocol pack still runs.
 *
 * The output is decision support, never a diagnosis, and never a prescription:
 * the clinic still receives the case and a clinician decides.
 */

export interface CaseForOpinion {
  reason: VisitReason
  summary: string
  flags: string[]
  ageLabel?: string
}

/** The cloud fallback. Keep it a current model — 2.5 models are deprecated. */
const CLOUD_MODEL = 'gemini-3.5-flash-lite'

/** AI Logic needs App Check, and App Check needs its public site key. */
export const aiEnabled = (): boolean => appCheckConfigured()

const INSTRUCTIONS = `You are decision support for a community health worker in Zimbabwe. A clinician at the clinic examines the patient and makes the final decision; you are not a diagnosis and you never prescribe.

Reply with ONLY a JSON object, no prose and no code fences:
{"impression":"one or two sentences on what this could be","urgency":"routine"|"same-day"|"immediate","actions":["up to four concrete next steps the worker can take today"],"forFamily":"one short sentence the worker can say to the family"}

Rules:
- Any flagged danger sign means urgency "immediate": the patient goes to the clinic now.
- Never name a medicine, a dose, an IV fluid or a procedure the worker cannot do.
- Do not invent measurements, test results or history that are not in the case.
- If the case is unclear, say what to check and choose "same-day".
- Keep every action something a village health worker can actually do today.`

function promptFor(input: CaseForOpinion): string {
  return [
    INSTRUCTIONS,
    '',
    'Case (de-identified: no name, phone number, address or landmark):',
    `Reason for visit: ${input.reason}`,
    `Age band: ${input.ageLabel ?? 'not recorded'}`,
    `Danger signs flagged by the local pack: ${input.flags.length > 0 ? input.flags.join('; ') : 'none'}`,
    `Answers summary: ${input.summary}`,
  ].join('\n')
}

type Draft = Pick<SecondOpinion, 'impression' | 'urgency' | 'actions' | 'forFamily'>

/** The model's text → a draft, or null when it did not follow the shape. */
export function parseOpinion(raw: string): Draft | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null

  let value: Record<string, unknown>
  try {
    value = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return null
  }

  const impression =
    typeof value.impression === 'string' ? value.impression.trim().slice(0, 500) : ''
  const urgency =
    value.urgency === 'immediate' || value.urgency === 'same-day' || value.urgency === 'routine'
      ? value.urgency
      : null
  const actions = Array.isArray(value.actions)
    ? value.actions
        .filter((action): action is string => typeof action === 'string' && action.trim().length > 0)
        .slice(0, 4)
        .map((action) => action.trim().slice(0, 200))
    : []
  const forFamily =
    typeof value.forFamily === 'string' && value.forFamily.trim()
      ? value.forFamily.trim().slice(0, 240)
      : undefined

  if (!impression || !urgency || actions.length === 0) return null
  return { impression, urgency, actions, forFamily }
}

/**
 * One second-opinion draft. Returns null when AI is not configured, when the
 * request fails, or when the reply is not usable — the caller keeps the queued
 * escalation either way.
 *
 * Must be called from (or after) a user action: Chrome will not create the
 * on-device model without user activation.
 */
export async function aiSecondOpinion(input: CaseForOpinion): Promise<SecondOpinion | null> {
  if (!aiEnabled()) return null

  try {
    const [{ getAI, getGenerativeModel, GoogleAIBackend, InferenceMode }, { firebaseApp }] =
      await Promise.all([import('firebase/ai'), import('./firebase')])
    const app = await firebaseApp()

    const ai = getAI(app, { backend: new GoogleAIBackend() })
    const model = getGenerativeModel(ai, {
      mode: InferenceMode.PREFER_ON_DEVICE,
      inCloudParams: { model: CLOUD_MODEL },
    })

    const deviceModel = model as unknown as { initializeDeviceModel?: () => Promise<void> }
    await deviceModel.initializeDeviceModel?.()

    const result = await model.generateContent(promptFor(input))
    const draft = parseOpinion(result.response.text())
    if (!draft) return null

    const onDevice = result.response.inferenceSource === 'on_device'
    return {
      ...draft,
      answeredBy: onDevice
        ? 'Gemini on this device · decision support'
        : 'Gemini in the cloud · decision support',
      simulated: false,
      source: onDevice ? 'on-device' : 'cloud',
    }
  } catch {
    return null
  }
}
