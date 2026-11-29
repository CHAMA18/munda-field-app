import type {
  Answers,
  GuidanceItem,
  Predicate,
  ProtocolPack,
  Rule,
  VisitReason,
} from '../types'

const TONE_ORDER: Record<GuidanceItem['tone'], number> = {
  emergency: 0,
  referral: 1,
  advice: 2,
  routine: 3,
}

function valuesOf(predicate: Predicate): string[] {
  if (Array.isArray(predicate.value)) return predicate.value
  if (predicate.value === undefined) return []
  return [String(predicate.value)]
}

function matches(predicate: Predicate, answers: Answers): boolean {
  const answer = answers[predicate.field]

  switch (predicate.op) {
    case 'eq':
      return String(answer ?? '') === String(predicate.value ?? '')
    case 'in':
      return valuesOf(predicate).includes(String(answer ?? ''))
    case 'gte':
      return typeof answer === 'number' && answer >= Number(predicate.value)
    case 'lte':
      return typeof answer === 'number' && answer <= Number(predicate.value)
    case 'has':
      return Array.isArray(answer) && answer.includes(String(predicate.value))
    case 'isTrue':
      return answer === true
    case 'isFalse':
      return answer === false
    case 'empty':
      return answer === undefined || (Array.isArray(answer) && answer.length === 0)
    default:
      return false
  }
}

function conditionMatches(rule: Rule, answers: Answers): boolean {
  const { all = [], any = [] } = rule.when
  if (all.length === 0 && any.length === 0) return true
  const allOk = all.every((predicate) => matches(predicate, answers))
  const anyOk = any.length === 0 || any.some((predicate) => matches(predicate, answers))
  return allOk && anyOk
}

/**
 * Runs the protocol pack against the answers. This is the on-device path: no
 * network, no model call, just the rules the district published.
 *
 * Plain-language fallback rules ("no danger signs today") only appear when no
 * referral or emergency rule fired, so an urgent visit never reads as routine.
 */
export function evaluateProtocol(
  pack: ProtocolPack,
  reason: VisitReason,
  answers: Answers,
): GuidanceItem[] {
  // Nothing answered yet: show no guidance rather than a misleading "routine"
  // reading on an unexamined visit.
  if (Object.keys(answers).length === 0) return []

  const applicable = pack.rules.filter((rule) => rule.appliesTo.includes(reason))
  const fired: GuidanceItem[] = []

  for (const rule of applicable) {
    if (!conditionMatches(rule, answers)) continue
    fired.push({
      ruleId: rule.id,
      title: rule.title,
      note: rule.note,
      tone: rule.tone,
      steps: rule.steps,
      protocolRef: rule.protocolRef,
      referral: rule.referral,
    })
  }

  const urgent = fired.some((item) => item.tone === 'referral' || item.tone === 'emergency')
  const visible = fired.filter((item) => item.tone !== 'routine' || !urgent)

  return visible.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone])
}

export function referralItems(items: GuidanceItem[]): GuidanceItem[] {
  return items.filter((item) => Boolean(item.referral))
}

export function worstTone(items: GuidanceItem[]): GuidanceItem['tone'] | null {
  if (items.length === 0) return null
  return items.reduce(
    (worst, item) => (TONE_ORDER[item.tone] < TONE_ORDER[worst] ? item.tone : worst),
    items[0].tone,
  )
}

export function describeAge(reason: VisitReason, answers: Answers): string {
  if (reason === 'anc') {
    return typeof answers.weeksPregnant === 'number'
      ? `${answers.weeksPregnant} weeks pregnant`
      : 'pregnancy, weeks not recorded'
  }
  if (reason === 'newborn') {
    return typeof answers.ageDays === 'number'
      ? `${answers.ageDays} days old`
      : 'newborn, age not recorded'
  }
  return typeof answers.ageMonths === 'number'
    ? `${answers.ageMonths} months old`
    : 'child, age not recorded'
}

export function toneLabel(tone: GuidanceItem['tone']): string {
  switch (tone) {
    case 'emergency':
      return 'Emergency'
    case 'referral':
      return 'Refer today'
    case 'advice':
      return 'Advice for today'
    case 'routine':
      return 'Routine'
  }
}

const FLAG_TEXT: Record<string, string> = {
  bleeding: 'bleeding',
  swelling: 'swelling of the face or hands',
  headacheVision: 'headache or blurred vision',
  fever: 'fever',
  reducedMovement: 'baby moving less',
  convulsion: 'convulsion',
  waterBroken: 'waters broken',
}

/**
 * The de-identified case summary sent to the district. Names, phone numbers, the
 * house number, the village and the landmark never leave the device; the clinic
 * resolves the household from its id. The worker's free-text note is left out
 * on purpose: it is written by hand and could name anyone, so it stays in the
 * encrypted local record.
 */
export function buildCaseSummary(input: {
  reason: VisitReason
  answers: Answers
  guidance: GuidanceItem[]
  ageLabel: string
}): string {
  const { reason, answers, guidance, ageLabel } = input
  const parts: string[] = []

  const reasonText: Record<VisitReason, string> = {
    anc: 'Antenatal visit',
    newborn: 'Newborn visit',
    growth: 'Growth monitoring visit',
    illness: 'Sick child visit',
  }
  parts.push(
    ageLabel.includes('not recorded')
      ? `${reasonText[reason]}.`
      : `${reasonText[reason]}, ${ageLabel}.`,
  )

  if (reason === 'anc') {
    const visits = answers.ancVisits
    if (typeof visits === 'string') parts.push(`${visits} antenatal check-ups so far.`)
    const danger = (answers.danger as string[] | undefined) ?? []
    if (danger.length > 0) {
      parts.push(`Danger signs: ${danger.map((d) => FLAG_TEXT[d] ?? d).join(', ')}.`)
    } else {
      parts.push('No danger signs reported.')
    }
  }

  if (reason === 'newborn') {
    if (answers.feeding) parts.push(`Feeding: ${String(answers.feeding).replaceAll('-', ' ')}.`)
    if (typeof answers.feedsLastDay === 'number') {
      parts.push(`${answers.feedsLastDay} feeds in the last 24 hours.`)
    }
    if (answers.breathingFast === true) parts.push('Breathing fast or chest pulling in.')
    if (answers.temperature === 'hot') parts.push('Hot to touch.')
    if (answers.temperature === 'cold') parts.push('Cold to touch.')
    if (answers.cord === 'redness' || answers.cord === 'pus') {
      parts.push(`Cord: ${answers.cord === 'pus' ? 'pus or bad smell' : 'redness spreading'}.`)
    }
    if (answers.jaundice === 'palms') parts.push('Yellow palms or soles.')
    if (answers.jaundice === 'face') parts.push('Yellow face only.')
    if (answers.convulsion === true) parts.push('Convulsion reported.')
  }

  if (reason === 'growth' || reason === 'illness') {
    if (typeof answers.weightKg === 'number') parts.push(`Weight ${answers.weightKg} kg.`)
    if (answers.breastfeeding === 'stopped') parts.push('Breastfeeding stopped.')
    if (typeof answers.diarrheaDays === 'number' && answers.diarrheaDays > 0) {
      parts.push(`Diarrhoea for ${answers.diarrheaDays} day(s).`)
    }
    if (typeof answers.coughDays === 'number' && answers.coughDays > 0) {
      parts.push(`Cough for ${answers.coughDays} day(s).`)
    }
    if (typeof answers.feverDays === 'number' && answers.feverDays > 0) {
      parts.push(`Fever for ${answers.feverDays} day(s).`)
    }
    if (answers.fastBreathing === true) parts.push('Breathing fast or chest pulling in.')
    if (answers.drinking === 'unable') parts.push('Unable to drink.')
    if (answers.drinking === 'poorly') parts.push('Drinking only when urged.')
    if (answers.bloodInStool === true) parts.push('Blood in the stool.')
    if (answers.convulsion === true) parts.push('Convulsion reported.')
    if (answers.appetite === 'not-eating') parts.push('Not eating or drinking.')
  }

  const flags = guidance
    .filter((item) => item.tone === 'referral' || item.tone === 'emergency')
    .map((item) => item.title)
  if (flags.length > 0) parts.push(`Protocol flags: ${flags.join('; ')}.`)

  // No village, no landmark and no household name: this summary is uploaded and
  // may be handed to a model. The district resolves the household from its id.
  return parts.join(' ')
}
