/**
 * Prints the content hash the district would sign for each pack on this phone.
 *
 *   bun run sign
 *
 * Copy the value into the pack's `provenance.signedHash`. If you edit a rule,
 * a question or the pack version without re-signing, `bun test` fails and the
 * app shows "content changed since signing".
 */
import { PACKS } from '../src/data/protocol'
import { clinicalReleaseDigest, computePackHash } from '../src/lib/provenance'

const candidatePath = process.argv[2]
if (candidatePath) {
  const candidate = await Bun.file(candidatePath).json()
  console.log(`Content hash: ${computePackHash(candidate)}`)
  console.log(`Release digest: ${clinicalReleaseDigest(candidate)}`)
} else for (const pack of PACKS) {
  console.log(`${pack.version}\t${computePackHash(pack)}`)
}
