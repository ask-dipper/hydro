// Local days, reporting windows and daily schedules. Pure: callers always pass the time.
//
// - A day is a calendar day in a named timezone, so it may last 23, 24 or 25 hours. It starts at
//   its first instant, which is not midnight where clocks skip midnight.
// - Timezones are IANA names. Numeric offsets are refused because they hide daylight saving.
// - Invalid input throws RangeError. Dates and instants must fall in the years 1970 to 2999.

export interface ReportingWindow {
  from: string
  /** Exclusive. */
  until: string
  timezone: string
  /** First instant of `from`, in UTC. */
  start: string
  /** First instant after the last day, in UTC. Exclusive. */
  end: string
  days: string[]
}

export interface DailySchedule {
  /** `M H * * *`, without leading zeros. No other cron syntax. */
  schedule: string
  timezone: string
}

export interface Tick {
  /** When it fires, in UTC. */
  at: string
  /** The local date it fires for. At most one tick per date, so it can key a run. */
  date: string
}

const MAX_DAYS = 14
const YEAR = /^(19[7-9]\d|2\d{3})-/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/
const DAILY = /^(\d|[1-5]\d) (\d|1\d|2[0-3]) \* \* \*$/

// A calendar day has no time or timezone. Only one spelling is accepted, so comparing
// two days as text is exact and their order as text is their order in time.
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE.test(value) || value.startsWith('0000')) return false
  try {
    // Refuses a day its month does not have, rather than moving it to the next month.
    Temporal.PlainDate.from(value)
    return true
  } catch {
    return false
  }
}

function parseDate(value: string): Temporal.PlainDate {
  if (!DATE.test(value) || !YEAR.test(value))
    throw new RangeError('Expected a date like 2026-03-14 between 1970 and 2999')
  return Temporal.PlainDate.from(value)
}

function parseInstant(value: string): Temporal.Instant {
  if (!INSTANT.test(value) || !YEAR.test(value))
    throw new RangeError('Expected an instant like 2026-03-14T08:00:00Z between 1970 and 2999')
  return Temporal.Instant.from(value)
}

/** Checks the name and returns its usual capitalization. */
function parseTimezone(value: string): string {
  // Temporal treats an undefined timezone as UTC, so test the type too.
  if (typeof value !== 'string' || !/^[A-Za-z]/.test(value))
    throw new RangeError('Expected a timezone name like America/Denver')
  // Unlike `from`, the constructor accepts only identifiers, not timestamps containing one.
  return new Temporal.ZonedDateTime(0n, value).timeZoneId
}

/** Whole days are skipped when a place crosses the date line, as Samoa did on 2011-12-30. */
function requireDay(date: Temporal.PlainDate, timezone: string): void {
  if (!date.toZonedDateTime(timezone).toPlainDate().equals(date))
    throw new RangeError(`${date.toString()} did not occur in ${timezone}`)
}

/** Resolves 1 to 14 local days, `until` excluded. Refuses a window containing a skipped day. */
export function reportingWindow(from: string, until: string, timezone: string): ReportingWindow {
  const first = parseDate(from)
  const last = parseDate(until)
  const zone = parseTimezone(timezone)
  const count = first.until(last, { largestUnit: 'day' }).days
  if (count < 1 || count > MAX_DAYS)
    throw new RangeError(`A reporting window must cover 1 to ${MAX_DAYS} days`)
  const days = Array.from({ length: count }, (_, index) => first.add({ days: index }))
  for (const day of days) requireDay(day, zone)
  return {
    from,
    until,
    timezone: zone,
    start: first.toZonedDateTime(zone).toInstant().toString(),
    end: last.toZonedDateTime(zone).toInstant().toString(),
    days: days.map((day) => day.toString()),
  }
}

/**
 * The local day before the instant `asOf`, and the same weekday one week before that day.
 * Refuses the comparison if either day was skipped.
 */
export function compareDays(
  asOf: string,
  timezone: string,
): { yesterday: string; previous: string } {
  const zone = parseTimezone(timezone)
  const yesterday = parseInstant(asOf).toZonedDateTimeISO(zone).toPlainDate().subtract({ days: 1 })
  const previous = yesterday.subtract({ days: 7 })
  requireDay(yesterday, zone)
  requireDay(previous, zone)
  return { yesterday: yesterday.toString(), previous: previous.toString() }
}

/**
 * Finds the nearest tick by walking local dates. A local time that clocks skip does not fire that
 * day. A repeated one fires only the first time.
 */
function findTick(
  { schedule, timezone }: DailySchedule,
  at: string,
  step: 1 | -1,
  matches: (order: number) => boolean,
): Tick {
  const fields = DAILY.exec(schedule)
  if (!fields) throw new RangeError('Expected a daily schedule like "0 8 * * *"')
  const time = new Temporal.PlainTime(Number(fields[2]), Number(fields[1]))
  const zone = parseTimezone(timezone)
  const instant = parseInstant(at)
  // Start one date on the far side: clocks turned back over midnight can return to the prior date.
  let date = instant.toZonedDateTimeISO(zone).toPlainDate().subtract({ days: step })
  // Ends within days, because no timezone skips the same clock time for long.
  for (;;) {
    const local = date.toPlainDateTime(time)
    // Temporal picks the first of a repeated time, and moves a skipped time to one that exists.
    const zoned = local.toZonedDateTime(zone)
    const tick = zoned.toInstant()
    if (zoned.toPlainDateTime().equals(local) && matches(Temporal.Instant.compare(tick, instant)))
      return { at: tick.toString(), date: date.toString() }
    date = date.add({ days: step })
  }
}

/** The last tick at or before `at`. */
export function latestTick(schedule: DailySchedule, at: string): Tick {
  return findTick(schedule, at, -1, (order) => order <= 0)
}

/** The first tick strictly after `at`. */
export function nextTick(schedule: DailySchedule, at: string): Tick {
  return findTick(schedule, at, 1, (order) => order > 0)
}
