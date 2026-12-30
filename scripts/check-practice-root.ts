// scripts/check-practice-root.ts
//
// Codex 12/30 (#219): the package.json line practice:us-weekly-tail runs this before the isolated launcher, which makes its
// folders and its owner mark in the root it is given. A root that is no marked practice root, or meets a production place,
// stops here, before anything is made in it. Reads names, the mark and stats only: no database, no settings file.
import { checkPracticeRoot } from '@/lib/us-weekly-practice'

try {
  console.log(`practice root ${checkPracticeRoot(process.argv[2] ?? '')}: checked before the launcher`)
} catch (error) {
  console.error('US weekly tail practice stopped before the launcher:', error instanceof Error ? error.message : error)
  process.exit(1)
}
