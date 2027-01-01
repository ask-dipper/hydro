// Preloaded by the disposable fixture only. Freeze just the schedule clock.
// Database leases, sign-in, receipts and network deadlines keep real time.
import { readFileSync } from 'node:fs'
const file = new URL(import.meta.url).searchParams.get('at')
if (!file) throw new Error('Missing calendar')
Temporal.Now.instant = () => Temporal.Instant.from(readFileSync(file, 'utf8'))
