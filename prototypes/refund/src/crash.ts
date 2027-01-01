/** Places where the server can be told to die, as if the power went out. */
export const crashPoints = [
  'before_delivery_marked',  // work handed to DBOS, but the outbox still says it was not
  'before_sending_saved',    // every check passed, nothing saved
  'before_request',          // saved as "sending", nothing has left
  'before_outcome_saved',    // the shop answered, we have not saved the answer
  'after_outcome_saved',     // we saved it, DBOS has not recorded the step
] as const
export type CrashPoint = (typeof crashPoints)[number]

export function crashPoint(name: CrashPoint): Promise<void> | void {
  if (process.env.CRASH_AT !== name) return
  process.stderr.write(`CRASH ${name}\n`)
  process.kill(process.pid, 'SIGKILL')
  return new Promise(() => {}) // nothing after this line may run
}
