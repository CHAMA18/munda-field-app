import type { FormSection, ProtocolPack, Rule, VisitReason } from '../types'
import { clinicalReleaseDigest, verifyPack } from '../lib/provenance'
import releaseManifest from './clinical-releases.json'

/**
 * One protocol pack, in the shape the field app downloads before leaving the
 * clinic. The content below is an illustrative adaptation written for this
 * demo: it follows the danger-sign approach of the WHO antenatal care
 * recommendations and the IMCI chart booklet, but it has not been through
 * clinical review and must not be used to make real health decisions.
 */

const ANC_SECTIONS: FormSection[] = [
  {
    id: 'pregnancy',
    title: 'Where she is in the pregnancy',
    hint: 'Ask, and check her antenatal card if she has it.',
    fields: [
      {
        id: 'weeksPregnant',
        label: 'Weeks pregnant',
        help: 'By her report or the card. Leave blank if she is not sure.',
        type: 'number',
        min: 4,
        max: 44,
        unit: 'weeks',
      },
      {
        id: 'ancVisits',
        label: 'Check-ups this pregnancy',
        type: 'choice',
        options: [
          { value: '0', label: 'None', tone: 'caution' },
          { value: '1', label: 'One', tone: 'caution' },
          { value: '2', label: 'Two' },
          { value: '3', label: 'Three or more', tone: 'good' },
        ],
      },
      {
        id: 'ironFolate',
        label: 'Iron and folate tablets',
        type: 'choice',
        options: [
          { value: 'taking', label: 'Taking them', tone: 'good' },
          { value: 'not-taking', label: 'Not taking them' },
        ],
      },
    ],
  },
  {
    id: 'danger',
    title: 'Danger signs — ask and look',
    hint: 'Tap every sign she has today. Tap none if the answer is no.',
    fields: [
      {
        id: 'danger',
        label: 'Does she have any of these?',
        type: 'flags',
        options: [
          { value: 'bleeding', label: 'Bleeding from the vagina', tone: 'danger' },
          { value: 'swelling', label: 'Swelling of the face or hands', tone: 'danger' },
          {
            value: 'headacheVision',
            label: 'Bad headache or blurred vision',
            tone: 'danger',
          },
          { value: 'fever', label: 'Fever or hot to touch', tone: 'danger' },
          { value: 'reducedMovement', label: 'Baby moving less than usual', tone: 'danger' },
          {
            value: 'convulsion',
            label: 'Convulsion or fits',
            tone: 'danger',
            help: 'Send immediately — do not wait for the protocol steps.',
          },
          { value: 'waterBroken', label: 'Waters have broken', tone: 'danger' },
        ],
      },
      {
        id: 'notes',
        label: 'Anything else you noticed',
        type: 'text',
        placeholder: 'Optional — what you saw, what the family asked',
      },
    ],
  },
]

const NEWBORN_SECTIONS: FormSection[] = [
  {
    id: 'baby',
    title: 'The baby today',
    fields: [
      {
        id: 'ageDays',
        label: 'Age in days',
        type: 'number',
        min: 0,
        max: 60,
        unit: 'days',
      },
      {
        id: 'feeding',
        label: 'How is the baby feeding?',
        type: 'choice',
        options: [
          { value: 'well', label: 'Feeding well', tone: 'good' },
          { value: 'poorly', label: 'Feeding poorly', tone: 'danger' },
          { value: 'not-at-all', label: 'Not feeding at all', tone: 'danger' },
        ],
      },
      {
        id: 'feedsLastDay',
        label: 'Feeds in the last 24 hours',
        help: 'A newborn should feed at least 8 times.',
        type: 'number',
        min: 0,
        max: 30,
        unit: 'feeds',
      },
      {
        id: 'weightKg',
        label: 'Weight if you can weigh today',
        type: 'number',
        min: 0.5,
        max: 12,
        step: 0.1,
        unit: 'kg',
      },
    ],
  },
  {
    id: 'danger',
    title: 'Danger signs — look and listen',
    hint: 'Undress the baby. Count breaths for one full minute.',
    fields: [
      {
        id: 'breathingFast',
        label: 'Breathing fast, or chest pulling in',
        type: 'toggle',
        help: '60 breaths a minute or more is fast for a newborn.',
      },
      {
        id: 'temperature',
        label: 'Temperature by touch',
        type: 'choice',
        options: [
          { value: 'normal', label: 'Normal', tone: 'good' },
          { value: 'hot', label: 'Hot to touch', tone: 'danger' },
          { value: 'cold', label: 'Cold below normal', tone: 'danger' },
        ],
      },
      {
        id: 'cord',
        label: 'The cord stump',
        type: 'choice',
        options: [
          { value: 'normal', label: 'Dry and clean', tone: 'good' },
          { value: 'redness', label: 'Redness spreading to the skin', tone: 'danger' },
          { value: 'pus', label: 'Pus or bad smell', tone: 'danger' },
        ],
      },
      {
        id: 'jaundice',
        label: 'Yellow skin or eyes',
        type: 'choice',
        options: [
          { value: 'none', label: 'None', tone: 'good' },
          { value: 'face', label: 'Face only' },
          { value: 'palms', label: 'Palms or soles', tone: 'danger' },
        ],
      },
      { id: 'convulsion', label: 'Convulsion or fits', type: 'toggle' },
      {
        id: 'notes',
        label: 'Anything else you noticed',
        type: 'text',
        placeholder: 'Optional',
      },
    ],
  },
]

const CHILD_SECTIONS: FormSection[] = [
  {
    id: 'child',
    title: 'The child today',
    fields: [
      {
        id: 'ageMonths',
        label: 'Age in months',
        type: 'number',
        min: 0,
        max: 60,
        unit: 'months',
      },
      {
        id: 'weightKg',
        label: 'Weight today',
        help: 'Weigh if the scale is with you. Compare with the card.',
        type: 'number',
        min: 0.5,
        max: 30,
        step: 0.1,
        unit: 'kg',
      },
      {
        id: 'breastfeeding',
        label: 'Breastfeeding',
        type: 'choice',
        options: [
          { value: 'exclusive', label: 'Breast milk only', tone: 'good' },
          { value: 'mixed', label: 'Breast milk and other food' },
          { value: 'stopped', label: 'Stopped breastfeeding' },
        ],
      },
      {
        id: 'appetite',
        label: 'Eating and drinking',
        type: 'choice',
        options: [
          { value: 'good', label: 'Eating well', tone: 'good' },
          { value: 'poor', label: 'Eating less than usual' },
          { value: 'not-eating', label: 'Not eating or drinking', tone: 'danger' },
        ],
      },
      {
        id: 'immunization',
        label: 'Vaccines on the card',
        type: 'choice',
        options: [
          { value: 'up-to-date', label: 'Up to date', tone: 'good' },
          { value: 'due', label: 'One or more due', tone: 'caution' },
          { value: 'unknown', label: 'Card not seen' },
        ],
      },
    ],
  },
  {
    id: 'symptoms',
    title: 'Symptoms this week',
    hint: 'Count days. Zero means she has not had it.',
    fields: [
      {
        id: 'diarrheaDays',
        label: 'Days of diarrhoea',
        type: 'number',
        min: 0,
        max: 30,
        unit: 'days',
      },
      {
        id: 'coughDays',
        label: 'Days of cough',
        type: 'number',
        min: 0,
        max: 30,
        unit: 'days',
      },
      {
        id: 'feverDays',
        label: 'Days of fever',
        type: 'number',
        min: 0,
        max: 30,
        unit: 'days',
      },
      {
        id: 'fastBreathing',
        label: 'Breathing fast, or chest pulling in',
        type: 'toggle',
        help: 'Count for one minute while the child is calm.',
      },
      {
        id: 'drinking',
        label: 'Drinking',
        type: 'choice',
        options: [
          { value: 'well', label: 'Drinks normally', tone: 'good' },
          { value: 'poorly', label: 'Drinks only when urged' },
          { value: 'unable', label: 'Unable to drink', tone: 'danger' },
        ],
      },
      { id: 'bloodInStool', label: 'Blood in the stool', type: 'toggle' },
      { id: 'convulsion', label: 'Convulsion or fits', type: 'toggle' },
      {
        id: 'notes',
        label: 'Anything else you noticed',
        type: 'text',
        placeholder: 'Optional',
      },
    ],
  },
]

const ILLNESS_SECTIONS: FormSection[] = [
  {
    id: 'concern',
    title: "Mother's main concern",
    fields: [
      {
        id: 'mainConcern',
        label: 'What worries her most?',
        type: 'choice',
        options: [
          { value: 'fever', label: 'Fever' },
          { value: 'cough', label: 'Cough' },
          { value: 'diarrhea', label: 'Diarrhoea' },
          { value: 'rash', label: 'Rash' },
          { value: 'other', label: 'Something else' },
        ],
      },
    ],
  },
  ...CHILD_SECTIONS,
]

const RULES_V1: Rule[] = [
  // ---------------- Pregnancy ----------------
  {
    id: 'anc-bleeding',
    appliesTo: ['anc'],
    title: 'Bleeding — send her to the clinic now',
    note: 'Do not wait for the next clinic day.',
    tone: 'emergency',
    when: { all: [{ field: 'danger', op: 'has', value: 'bleeding' }] },
    steps: [
      'Tell her she needs to be seen today, and that you are sending her now.',
      'Arrange transport with the family — do not let her walk the whole way.',
      'Send a referral from this device so the clinic expects her.',
      'Stay with her until someone from the household leaves with her.',
    ],
    protocolRef: 'Field guide · Pregnancy danger signs · bleeding',
    referral: {
      reason: 'Bleeding in pregnancy',
      urgency: 'immediate',
      advice: 'Any bleeding after 28 weeks is an emergency. Go now, not tomorrow.',
    },
  },
  {
    id: 'anc-preeclampsia',
    appliesTo: ['anc'],
    title: 'Swelling or bad headache — refer today',
    note: 'Possible raised blood pressure in pregnancy.',
    tone: 'referral',
    when: {
      any: [
        { field: 'danger', op: 'has', value: 'swelling' },
        { field: 'danger', op: 'has', value: 'headacheVision' },
      ],
    },
    steps: [
      'Refer to the clinic today and say you saw swelling or headache with vision changes.',
      'Ask her not to take any medicine for the headache before she is seen.',
      'Note the time she leaves so the clinic knows how long she has been travelling.',
      'If she has a fit on the way, get help and send word ahead.',
    ],
    protocolRef: 'Field guide · Pregnancy danger signs · swelling and headache',
    referral: {
      reason: 'Swelling of face or hands with headache or blurred vision',
      urgency: 'same-day',
      advice: 'These signs can mean the blood pressure is dangerously high.',
    },
  },
  {
    id: 'anc-convulsion',
    appliesTo: ['anc'],
    title: 'Convulsion in pregnancy — emergency',
    note: 'Get help and send her immediately.',
    tone: 'emergency',
    when: { all: [{ field: 'danger', op: 'has', value: 'convulsion' }] },
    steps: [
      'Lay her on her side, away from hard objects, and do not put anything in her mouth.',
      'Send someone for help and arrange the fastest transport available.',
      'Tell the clinic she is coming with a convulsion.',
      'Keep timing the fits and note how long each one lasts.',
    ],
    protocolRef: 'Field guide · Pregnancy danger signs · convulsion',
    referral: {
      reason: 'Convulsion in pregnancy',
      urgency: 'immediate',
      advice: 'This is an emergency. She must be seen the same hour.',
    },
  },
  {
    id: 'anc-fever',
    appliesTo: ['anc'],
    title: 'Fever in pregnancy — refer today',
    note: 'Fever needs to be checked at the clinic.',
    tone: 'referral',
    when: { all: [{ field: 'danger', op: 'has', value: 'fever' }] },
    steps: [
      'Refer today for a malaria and infection check.',
      'Give plenty of fluids while she waits for transport.',
      'Record her temperature and how many days the fever has lasted.',
    ],
    protocolRef: 'Field guide · Pregnancy danger signs · fever',
    referral: {
      reason: 'Fever in pregnancy',
      urgency: 'same-day',
      advice: 'Fever in pregnancy is treated as urgent until it is checked.',
    },
  },
  {
    id: 'anc-reduced-movement',
    appliesTo: ['anc'],
    title: 'Baby moving less — refer today',
    note: 'A change in movement needs a check today.',
    tone: 'referral',
    when: { all: [{ field: 'danger', op: 'has', value: 'reducedMovement' }] },
    steps: [
      'Refer today, even if she feels the baby move once or twice.',
      'Ask when she last felt the baby move strongly.',
      'Do not send her home to "wait and see".',
    ],
    protocolRef: 'Field guide · Pregnancy danger signs · reduced movement',
    referral: {
      reason: 'Reduced fetal movement',
      urgency: 'same-day',
      advice: 'The baby should be listened to at the clinic today.',
    },
  },
  {
    id: 'anc-water-broken',
    appliesTo: ['anc'],
    title: 'Waters broken — go to the clinic now',
    note: 'Risk of infection, and labour may start early.',
    tone: 'referral',
    when: { all: [{ field: 'danger', op: 'has', value: 'waterBroken' }] },
    steps: [
      'Send her to the clinic now, with a referral from this device.',
      'Ask her not to put anything inside the vagina and to use a clean cloth.',
      'Note the time the waters broke and what colour they were.',
    ],
    protocolRef: 'Field guide · Pregnancy danger signs · waters broken',
    referral: {
      reason: 'Waters broken',
      urgency: 'immediate',
      advice: 'She should be checked before labour starts.',
    },
  },
  {
    id: 'anc-visits-few',
    appliesTo: ['anc'],
    title: 'Too few check-ups so far',
    note: 'Plan the remaining antenatal contacts with her.',
    tone: 'advice',
    when: {
      all: [
        { field: 'weeksPregnant', op: 'gte', value: 20 },
        { field: 'ancVisits', op: 'in', value: ['0', '1'] },
      ],
    },
    steps: [
      'Explain that eight contacts are recommended through the pregnancy.',
      'Agree the date of her next clinic visit and write it on her card.',
      'Ask what has kept her from coming — distance, transport, or someone at home.',
      'Offer to send a reminder through the household contact when you next have signal.',
    ],
    protocolRef: 'Field guide · Antenatal contacts',
  },
  {
    id: 'anc-iron',
    appliesTo: ['anc'],
    title: 'Iron and folate not being taken',
    note: 'Find out why before advising.',
    tone: 'advice',
    when: { all: [{ field: 'ironFolate', op: 'eq', value: 'not-taking' }] },
    steps: [
      'Ask why she stopped: side effects, running out, or forgetting.',
      'Advise taking it with food and avoiding tea at the same time.',
      'If she has none left, add it to her next clinic visit.',
      'Check her card for the date the tablets were last given.',
    ],
    protocolRef: 'Field guide · Antenatal supplements',
  },
  {
    id: 'anc-routine',
    appliesTo: ['anc'],
    title: 'No danger signs today',
    note: 'Routine antenatal visit.',
    tone: 'routine',
    when: {},
    steps: [
      'Congratulate her on coming to the visit and ask how the household is coping.',
      'Confirm the next antenatal date and how she will get there.',
      'Ask about the baby movement pattern and sleep.',
      'Leave the household with the danger-sign list: bleeding, swelling, headache, fever, fits.',
    ],
    protocolRef: 'Field guide · Routine antenatal contact',
  },

  // ---------------- Newborn ----------------
  {
    id: 'nb-not-feeding',
    appliesTo: ['newborn'],
    title: 'Not feeding well — refer today',
    note: 'A newborn who stops feeding can become sick very quickly.',
    tone: 'emergency',
    when: {
      all: [{ field: 'feeding', op: 'in', value: ['poorly', 'not-at-all'] }],
    },
    steps: [
      'Refer now. A newborn who is not feeding should not wait for tomorrow.',
      'Keep the baby skin-to-skin with the mother while transport is arranged.',
      'Show the mother how to express a little milk and offer it by cup if the baby will take it.',
      'Tell the clinic the feeding changed and when it started.',
    ],
    protocolRef: 'Field guide · Newborn danger signs · feeding',
    referral: {
      reason: 'Newborn not feeding well',
      urgency: 'immediate',
      advice: 'A newborn who cannot feed may have a serious infection.',
    },
  },
  {
    id: 'nb-fast-breathing',
    appliesTo: ['newborn'],
    title: 'Fast breathing — refer now',
    note: 'Possible infection in a newborn.',
    tone: 'emergency',
    when: { all: [{ field: 'breathingFast', op: 'isTrue' }] },
    steps: [
      'Refer immediately and say the baby is breathing fast.',
      'Count the breaths again for one minute and write the number down.',
      'Keep the baby warm during the journey and do not feed by bottle on the way.',
    ],
    protocolRef: 'Field guide · Newborn danger signs · breathing',
    referral: {
      reason: 'Fast breathing in a newborn',
      urgency: 'immediate',
      advice: 'Fast breathing in the first two months is an emergency.',
    },
  },
  {
    id: 'nb-fever',
    appliesTo: ['newborn'],
    title: 'Hot to touch — refer now',
    note: 'Fever in a newborn is always urgent.',
    tone: 'emergency',
    when: { all: [{ field: 'temperature', op: 'eq', value: 'hot' }] },
    steps: [
      'Refer immediately, even if the baby is feeding.',
      'Undress the baby to a single layer while you travel.',
      'Give breast milk often if the baby will take it.',
      'Tell the clinic the baby felt hot and for how long.',
    ],
    protocolRef: 'Field guide · Newborn danger signs · temperature',
    referral: {
      reason: 'Fever in a newborn',
      urgency: 'immediate',
      advice: 'Newborn fever is treated as a serious infection until proven otherwise.',
    },
  },
  {
    id: 'nb-cold',
    appliesTo: ['newborn'],
    title: 'Cold baby — warm first, then refer',
    note: 'Low temperature is as serious as fever.',
    tone: 'referral',
    when: { all: [{ field: 'temperature', op: 'eq', value: 'cold' }] },
    steps: [
      'Put the baby skin-to-skin on the mother and cover them both.',
      'Check again in fifteen minutes while transport is arranged.',
      'Refer today even if the baby warms up.',
      'Show the family how to keep the baby covered at night.',
    ],
    protocolRef: 'Field guide · Newborn danger signs · temperature',
    referral: {
      reason: 'Low temperature in a newborn',
      urgency: 'same-day',
      advice: 'A cold newborn can become sick quickly.',
    },
  },
  {
    id: 'nb-cord',
    appliesTo: ['newborn'],
    title: 'Cord looks infected — refer today',
    note: 'Redness spreading to the skin, or pus.',
    tone: 'referral',
    when: { all: [{ field: 'cord', op: 'in', value: ['redness', 'pus'] }] },
    steps: [
      'Refer today — cord infection can spread to the whole body.',
      'Show the mother how to keep the stump dry and clean, and not to put anything on it.',
      'Ask what has been applied to the cord so far.',
    ],
    protocolRef: 'Field guide · Newborn danger signs · cord',
    referral: {
      reason: 'Infected cord stump',
      urgency: 'same-day',
      advice: 'Spreading redness or pus needs antibiotics at the clinic.',
    },
  },
  {
    id: 'nb-jaundice',
    appliesTo: ['newborn'],
    title: 'Yellow palms or soles — refer now',
    note: 'Jaundice this far down the body needs a check today.',
    tone: 'emergency',
    when: { all: [{ field: 'jaundice', op: 'eq', value: 'palms' }] },
    steps: [
      'Refer immediately, in daylight if possible so the clinic can see the colour.',
      'Ask when the yellowing started and whether the baby is feeding and passing stool.',
      'Do not tell the family to put the baby in the sun instead of going.',
    ],
    protocolRef: 'Field guide · Newborn danger signs · jaundice',
    referral: {
      reason: 'Jaundice of the palms and soles',
      urgency: 'immediate',
      advice: 'This needs a bilirubin check today.',
    },
  },
  {
    id: 'nb-convulsion',
    appliesTo: ['newborn'],
    title: 'Convulsion — emergency',
    note: 'Send immediately.',
    tone: 'emergency',
    when: { all: [{ field: 'convulsion', op: 'isTrue' }] },
    steps: [
      'Keep the baby on the side, warm, and do not put anything in the mouth.',
      'Arrange the fastest transport and send word to the clinic.',
      'Note the time each fit started and how long it lasted.',
    ],
    protocolRef: 'Field guide · Newborn danger signs · convulsion',
    referral: {
      reason: 'Convulsion in a newborn',
      urgency: 'immediate',
      advice: 'This is an emergency. Go now.',
    },
  },
  {
    id: 'nb-feeding-support',
    appliesTo: ['newborn'],
    title: 'Feeding is going well — keep it that way',
    note: 'Reinforce what the mother is already doing.',
    tone: 'advice',
    when: { all: [{ field: 'feeding', op: 'eq', value: 'well' }] },
    steps: [
      'Watch one full feed. Good attachment: wide mouth, chin to breast, slow deep sucks.',
      'Confirm at least eight feeds in 24 hours, including at night.',
      'Check for at least six wet nappies a day by the end of the first week.',
      'Remind her that a baby who stops feeding or feels hot needs to be seen the same day.',
    ],
    protocolRef: 'Field guide · Breastfeeding support',
  },
  {
    id: 'nb-routine',
    appliesTo: ['newborn'],
    title: 'No danger signs today',
    note: 'Routine newborn contact.',
    tone: 'routine',
    when: {},
    steps: [
      'Weigh the baby if you have the scale and plot it on the card.',
      'Ask how the mother is sleeping and whether anyone is helping her.',
      'Confirm the next clinic date for growth and vaccines.',
      'Repeat the danger signs: not feeding, fast breathing, hot or cold, cord redness, yellow palms.',
    ],
    protocolRef: 'Field guide · Routine newborn contact',
  },

  // ---------------- Children (growth and illness) ----------------
  {
    id: 'ch-fast-breathing',
    appliesTo: ['growth', 'illness'],
    title: 'Fast breathing — refer now',
    note: 'Possible pneumonia. Do not wait for the cough to settle.',
    tone: 'emergency',
    when: { all: [{ field: 'fastBreathing', op: 'isTrue' }] },
    steps: [
      'Refer immediately and say the child is breathing fast.',
      'Count the breaths for one minute and record the number.',
      'Keep the child upright and give small sips of water on the way.',
      'Warn the family not to give cough medicine before the clinic sees the child.',
    ],
    protocolRef: 'Field guide · Child danger signs · breathing',
    referral: {
      reason: 'Fast breathing in a child',
      urgency: 'immediate',
      advice: 'Fast breathing with cough is treated as pneumonia until checked.',
    },
  },
  {
    id: 'ch-unable-drink',
    appliesTo: ['growth', 'illness'],
    title: 'Unable to drink — emergency',
    note: 'Sign of severe illness or dehydration.',
    tone: 'emergency',
    when: { all: [{ field: 'drinking', op: 'eq', value: 'unable' }] },
    steps: [
      'Refer immediately.',
      'If the child is awake, offer small sips of oral rehydration solution on the way.',
      'Keep the child cool and note how many times they have passed urine.',
    ],
    protocolRef: 'Field guide · Child danger signs · drinking',
    referral: {
      reason: 'Child unable to drink',
      urgency: 'immediate',
      advice: 'This child needs treatment now, not at the next clinic day.',
    },
  },
  {
    id: 'ch-convulsion',
    appliesTo: ['growth', 'illness'],
    title: 'Convulsion — emergency',
    note: 'Send immediately.',
    tone: 'emergency',
    when: { all: [{ field: 'convulsion', op: 'isTrue' }] },
    steps: [
      'Lay the child on the side and clear the area around them.',
      'Do not put anything in the mouth or try to hold the limbs still.',
      'Arrange transport now and send word ahead to the clinic.',
      'Note the time and how long the fit lasted.',
    ],
    protocolRef: 'Field guide · Child danger signs · convulsion',
    referral: {
      reason: 'Convulsion in a child',
      urgency: 'immediate',
      advice: 'This is an emergency. Go now.',
    },
  },
  {
    id: 'ch-blood-stool',
    appliesTo: ['growth', 'illness'],
    title: 'Blood in the stool — refer today',
    note: 'Needs to be checked for dysentery.',
    tone: 'referral',
    when: { all: [{ field: 'bloodInStool', op: 'isTrue' }] },
    steps: [
      'Refer today.',
      'Keep giving fluids and continue feeding.',
      'Tell the clinic how many days the blood has been there.',
    ],
    protocolRef: 'Field guide · Child danger signs · diarrhoea',
    referral: {
      reason: 'Blood in the stool',
      urgency: 'same-day',
      advice: 'Bloody diarrhoea needs assessment and possibly antibiotics.',
    },
  },
  {
    id: 'ch-fever-long',
    appliesTo: ['growth', 'illness'],
    title: 'Fever for 7 days or more — refer today',
    note: 'Long fever needs a malaria and infection check.',
    tone: 'referral',
    when: { all: [{ field: 'feverDays', op: 'gte', value: 7 }] },
    steps: [
      'Refer today for a malaria test and a full check.',
      'Record the number of days and whether the fever comes and goes.',
      'Ask about anyone else in the household with fever.',
    ],
    protocolRef: 'Field guide · Child danger signs · fever',
    referral: {
      reason: 'Fever for seven days or more',
      urgency: 'same-day',
      advice: 'A long fever should not wait for the next visit.',
    },
  },
  {
    id: 'ch-diarrhea-long',
    appliesTo: ['growth', 'illness'],
    title: 'Diarrhoea for 14 days or more — refer today',
    note: 'Persistent diarrhoea needs a growth and infection check.',
    tone: 'referral',
    when: { all: [{ field: 'diarrheaDays', op: 'gte', value: 14 }] },
    steps: [
      'Refer today.',
      'Ask about weight loss and what the child is eating.',
      'Continue fluids and feeding while arranging the visit.',
    ],
    protocolRef: 'Field guide · Child danger signs · diarrhoea',
    referral: {
      reason: 'Persistent diarrhoea (14 days or more)',
      urgency: 'same-day',
      advice: 'Persistent diarrhoea needs assessment at the clinic.',
    },
  },
  {
    id: 'ch-not-eating-diarrhea',
    appliesTo: ['growth', 'illness'],
    title: 'Not eating with diarrhoea — refer today',
    note: 'Watch for dehydration.',
    tone: 'referral',
    when: {
      all: [
        { field: 'diarrheaDays', op: 'gte', value: 1 },
        { field: 'appetite', op: 'eq', value: 'not-eating' },
      ],
    },
    steps: [
      'Refer today.',
      'Offer oral rehydration solution in small sips while waiting for transport.',
      'Check for sunken eyes, a skin pinch that goes back slowly, and sleepiness.',
      'Note how many times the child has passed stool and urine today.',
    ],
    protocolRef: 'Field guide · Child danger signs · dehydration',
    referral: {
      reason: 'Diarrhoea with poor feeding',
      urgency: 'same-day',
      advice: 'A child who stops eating with diarrhoea can dehydrate quickly.',
    },
  },
  {
    id: 'ch-diarrhea-care',
    appliesTo: ['growth', 'illness'],
    title: 'Diarrhoea without danger signs',
    note: 'Fluids and zinc, and when to come back.',
    tone: 'advice',
    when: {
      all: [
        { field: 'diarrheaDays', op: 'gte', value: 1 },
        { field: 'diarrheaDays', op: 'lte', value: 13 },
      ],
    },
    steps: [
      'Show the mother how to mix oral rehydration solution, one sachet to one litre of clean water.',
      'Give a small sip after each loose stool, and keep breastfeeding.',
      'Ask whether the child has had zinc in the last 14 days; if not, note it for the clinic.',
      'Come back the same day if the child stops drinking, has sunken eyes, or passes blood.',
    ],
    protocolRef: 'Field guide · Home care · diarrhoea',
  },
  {
    id: 'ch-cough-care',
    appliesTo: ['growth', 'illness'],
    title: 'Cough without fast breathing',
    note: 'Home care, with a clear reason to return.',
    tone: 'advice',
    when: {
      all: [
        { field: 'coughDays', op: 'gte', value: 1 },
        { field: 'fastBreathing', op: 'isFalse' },
      ],
    },
    steps: [
      'Keep the child warm and give warm fluids.',
      'Do not give cough syrups or antibiotics from the shop.',
      'Come back the same day if breathing gets fast, the child stops feeding, or the fever rises.',
      'Check the vaccine card while you are there.',
    ],
    protocolRef: 'Field guide · Home care · cough',
  },
  {
    id: 'ch-fever-care',
    appliesTo: ['growth', 'illness'],
    title: 'Fever under seven days',
    note: 'Cool, fluids, and a malaria check if it continues.',
    tone: 'advice',
    when: {
      all: [
        { field: 'feverDays', op: 'gte', value: 1 },
        { field: 'feverDays', op: 'lte', value: 6 },
      ],
    },
    steps: [
      'Give plenty of fluids and keep the child lightly covered.',
      'Ask whether the child has been tested for malaria in the last few days.',
      'Come back in two days, or the same day if the child gets worse.',
      'Do not give aspirin to a child.',
    ],
    protocolRef: 'Field guide · Home care · fever',
  },
  {
    id: 'ch-immunization',
    appliesTo: ['growth', 'illness'],
    title: 'Vaccines are due',
    note: 'Check the card and give her the clinic day.',
    tone: 'advice',
    when: { all: [{ field: 'immunization', op: 'eq', value: 'due' }] },
    steps: [
      'Look at the card with her and name the vaccines that are due.',
      'Tell her the next immunization day at the clinic and how to get there.',
      'Explain that a mild fever after a vaccine is normal.',
      'If she has missed several, refer to the clinic rather than waiting for the next round.',
    ],
    protocolRef: 'Field guide · Immunization schedule',
  },
  {
    id: 'ch-breastfeeding',
    appliesTo: ['growth', 'illness'],
    title: 'Breastfeeding needs support',
    note: 'Under six months, breast milk only.',
    tone: 'advice',
    when: {
      all: [
        { field: 'ageMonths', op: 'lte', value: 6 },
        { field: 'breastfeeding', op: 'in', value: ['mixed', 'stopped'] },
      ],
    },
    steps: [
      'Ask what the baby is being given besides breast milk, and why.',
      'Explain that water and porridge replace milk and can cause diarrhoea before six months.',
      'Watch a feed and help with attachment if it is painful.',
      'Come back in one week to check the baby is feeding and passing urine well.',
    ],
    protocolRef: 'Field guide · Infant feeding',
  },
  {
    id: 'ch-routine',
    appliesTo: ['growth', 'illness'],
    title: 'No danger signs today',
    note: 'Routine child contact.',
    tone: 'routine',
    when: {},
    steps: [
      'Weigh the child and plot the weight on the card.',
      'Ask what the child ate yesterday, and praise anything that is going well.',
      'Check the vaccine card and confirm the next clinic date.',
      'Repeat the danger signs: fast breathing, unable to drink, fits, blood in stool, not eating.',
    ],
    protocolRef: 'Field guide · Routine child contact',
  },
]

/** v2 is what the district publishes: one new rule, one revised rule. */
const RULES_V2: Rule[] = [
  ...RULES_V1.filter((rule) => rule.id !== 'nb-feeding-support').map((rule) =>
    rule.id === 'nb-not-feeding'
      ? {
          ...rule,
          steps: [
            ...rule.steps,
            'If the family refuses to go, ask the village health worker to speak with the household head.',
          ],
        }
      : rule,
  ),
  {
    id: 'nb-jaundice-face',
    appliesTo: ['newborn'],
    title: 'Yellow face only — feed often, check in two days',
    note: 'Added in this protocol version.',
    tone: 'advice',
    when: { all: [{ field: 'jaundice', op: 'eq', value: 'face' }] },
    steps: [
      'Feed at least eight times a day — frequent feeding helps the jaundice clear.',
      'Look again in daylight in two days, and check the palms and soles.',
      'Refer the same day if the yellow spreads to the palms, soles, or the baby is sleepy and not feeding.',
    ],
    protocolRef: 'Field guide · Newborn jaundice · v2',
  },
  {
    id: 'nb-feeding-support',
    appliesTo: ['newborn'],
    title: 'Feeding is going well — keep it that way',
    note: 'Reinforced in this protocol version.',
    tone: 'advice',
    when: { all: [{ field: 'feeding', op: 'eq', value: 'well' }] },
    steps: [
      'Watch one full feed. Good attachment: wide mouth, chin to breast, slow deep sucks.',
      'Confirm at least eight feeds in 24 hours, including at night.',
      'Check for at least six wet nappies a day by the end of the first week.',
      'Weigh the baby at every contact for the first six weeks.',
      'Remind her that a baby who stops feeding or feels hot needs to be seen the same day.',
    ],
    protocolRef: 'Field guide · Breastfeeding support',
  },
]

const DISCLAIMER =
  'Illustrative demo content. This pack is adapted for a hackathon demonstration from the danger-sign approach of the WHO antenatal care recommendations and the IMCI chart booklet. It has not been clinically reviewed and must not be used for real patient care. Guidance supports a trained health worker’s judgment — it is not a diagnosis.'

export const PROTOCOL_V1: ProtocolPack = {
  id: 'mch-field',
  version: '2026.11-r1',
  publishedAt: '2026-11-02T06:00:00.000Z',
  title: 'Maternal & child health field guide',
  source: 'Adapted from WHO ANC (2016) and IMCI danger-sign lists · demo adaptation',
  disclaimer: DISCLAIMER,
  provenance: {
    author: 'Dr. R. Chirwa',
    authorRole: 'District clinical lead · Chikwanda',
    reviewer: 'Sr. N. Moyo',
    reviewerRole: 'Senior midwife · Chikwanda Rural Clinic',
    reviewedAt: '2026-11-01T14:00:00.000Z',
    effectiveFrom: '2026-11-02',
    signedHash: 'sha256:a54a7adf5011c864f655d2d8f79124a4fd59c7ff209257f71b0bf3e52a721229',
  },
  sections: {
    anc: ANC_SECTIONS,
    newborn: NEWBORN_SECTIONS,
    growth: CHILD_SECTIONS,
    illness: ILLNESS_SECTIONS,
  },
  rules: RULES_V1,
}

export const PROTOCOL_V2: ProtocolPack = {
  ...PROTOCOL_V1,
  version: '2026.11-r2',
  publishedAt: '2026-11-24T15:30:00.000Z',
  provenance: {
    author: 'Dr. R. Chirwa',
    authorRole: 'District clinical lead · Chikwanda',
    reviewer: 'Sr. N. Moyo',
    reviewerRole: 'Senior midwife · Chikwanda Rural Clinic',
    reviewedAt: '2026-11-23T09:15:00.000Z',
    effectiveFrom: '2026-11-24',
    signedHash: 'sha256:ff65e5a35e2f34bfba140b8ed4ac54f698a12db56292af40192760c9fe75df48',
  },
  rules: RULES_V2,
}

const versions = new Set([PROTOCOL_V1.version, PROTOCOL_V2.version])
const approved = new Map<string, string>()
const reviewedPacks = (releaseManifest as { pack: ProtocolPack; approvedDigest: string }[]).map(({ pack, approvedDigest }) => {
  const { author, authorRole, reviewer, reviewerRole, reviewedAt, effectiveFrom } = pack.provenance
  const reviewed = Date.parse(reviewedAt)
  const effective = Date.parse(effectiveFrom)
  if (versions.has(pack.version) ||
    ![author, authorRole, reviewer, reviewerRole, pack.source].every((value) => value?.trim()) ||
    !Number.isFinite(reviewed) || !Number.isFinite(effective) || reviewed > effective || effective > Date.now() ||
    !verifyPack(pack).verified || clinicalReleaseDigest(pack) !== approvedDigest) {
    throw new Error(`Invalid clinical release: ${pack.version}`)
  }
  versions.add(pack.version)
  approved.set(pack.version, approvedDigest)
  return pack
})

export function isClinicallyReviewed(pack: ProtocolPack): boolean {
  const digest = approved.get(pack.version)
  return Boolean(digest && verifyPack(pack).verified && clinicalReleaseDigest(pack) === digest)
}

export const PACKS: ProtocolPack[] = [PROTOCOL_V1, PROTOCOL_V2, ...reviewedPacks]

export const LATEST_PACK = reviewedPacks.sort((a, b) =>
  Date.parse(b.provenance.effectiveFrom) - Date.parse(a.provenance.effectiveFrom) ||
  Date.parse(b.publishedAt) - Date.parse(a.publishedAt))[0] ?? PROTOCOL_V2

export const INITIAL_PACK = isClinicallyReviewed(LATEST_PACK) ? LATEST_PACK : PROTOCOL_V1
