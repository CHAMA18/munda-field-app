import type { SignInRole } from './credentials'

export const ASSISTANT_PATHS = {
  worker: '/api/assistant',
  clinic: '/api/clinic/assistant',
  admin: '/api/admin/assistant',
} satisfies Record<SignInRole, string>
