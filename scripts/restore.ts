import { restoreJourney } from '../test/support/quarantine.ts'

console.log('External restore drill. Disposable data and a loopback test shop.')
console.log(await restoreJourney((message) => console.log(message)))
