const failures = {
  input: 'The request does not match the publication contract.',
  limit: 'The candidate has too many orders.',
  interval: 'The days are invalid, more than 14, or had not all ended when the source was read.',
  not_test: 'Only test orders can be published here.',
  currency: 'An order uses another currency.',
  outside: 'An order was processed outside the requested days.',
  duplicate: 'The candidate repeats an order.',
  moved: 'An order is already published on a day outside the request. Reload both days together.',
  missing: 'A published order is absent. If it moved, reload both days together.',
  stale: 'The dataset changed after this build was planned. Plan it again.',
  clock: 'The source was read before the current version, or in the future.',
  contract: 'The timezone or currency changed without a new producer.',
  conflict: 'This run already published something else.',
  unavailable: 'The publication store could not finish. Look up the run before trying again.',
}
export type PublicationCode = keyof typeof failures

/** Carries a code only. It never quotes an order, SQL or a database error. */
export class PublicationError extends Error {
  readonly code: PublicationCode
  constructor(code: PublicationCode) {
    super(failures[code])
    this.name = 'PublicationError'
    this.code = code
  }
}
