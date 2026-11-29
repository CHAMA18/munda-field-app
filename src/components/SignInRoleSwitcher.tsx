import type { SignInRole } from '../lib/credentials'
import './sign-in-role-switcher.css'

const roles = {
  worker: { label: 'Field worker', href: '/app.html' },
  clinic: { label: 'Clinic staff', href: '/clinic.html' },
  admin: { label: 'District admin', href: '/admin.html' },
} satisfies Record<SignInRole, { label: string; href: string }>

export function SignInRoleSwitcher({ role }: { role: SignInRole }) {
  return (
    <nav className="sign-in-role-switcher" aria-label="Sign-in role" lang="en">
      {Object.entries(roles).map(([id, { label, href }]) => (
        <a key={id} href={href} aria-current={id === role ? 'page' : undefined}>
          {label}
        </a>
      ))}
    </nav>
  )
}
