import type { Household, Worker } from '../src/types'

/**
 * Invented records for tests only.
 *
 * The application ships with no households, schedule or worker profile: these
 * exist so the privacy boundary can be exercised against data that never enters
 * the build or the bundle.
 */

export const WORKER: Worker = {
  id: 'chw-test',
  name: 'Test Worker',
  role: 'Community health worker',
  clinicId: 'clinic-test',
  clinicName: 'Test Clinic',
  district: 'Test District',
}

export const HOUSEHOLDS: Household[] = [
  {
    id: 'T-101',
    label: 'Amara Bello',
    head: 'Bello household',
    village: 'Testville',
    houseNo: 'T-101',
    distanceKm: 2.4,
    lat: -18.15,
    lng: 30.62,
    phoneTail: '0001',
    summary: '32 weeks pregnant · antenatal follow-up',
    childAge: '32 weeks pregnant',
    landmark: 'Past the test borehole, red gate',
  },
  {
    id: 'T-102',
    label: 'Baby of Chinwe Okafor',
    head: 'Okafor household',
    village: 'Testville',
    houseNo: 'T-102',
    distanceKm: 3.1,
    lat: -18.16,
    lng: 30.63,
    phoneTail: '0002',
    summary: 'Newborn, 6 days · first visit after discharge',
    child: 'Baby Okafor',
    childAge: '6 days',
    landmark: 'Third homestead after the test school',
  },
  {
    id: 'T-103',
    label: 'Desta Abara',
    head: 'Abara household',
    village: 'Sampleton',
    houseNo: 'T-103',
    distanceKm: 5.8,
    lat: -18.17,
    lng: 30.65,
    phoneTail: '0003',
    summary: '18 months · growth monitoring',
    child: 'Desta Abara',
    childAge: '18 months',
    landmark: 'Behind the test mill',
  },
]
