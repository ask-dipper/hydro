import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareDays, latestTick, nextTick, reportingWindow } from '../src/index.ts'

const DENVER = 'America/Denver'
const hours = (from: string, until: string, timezone: string) => {
  const { start, end } = reportingWindow(from, until, timezone)
  return (Date.parse(end) - Date.parse(start)) / 3_600_000
}
const daily = (schedule: string, timezone = DENVER) => ({ schedule, timezone })

test('a window covers whole local days and excludes its upper date', () => {
  assert.deepEqual(reportingWindow('2028-02-28', '2028-03-01', 'america/denver'), {
    from: '2028-02-28',
    until: '2028-03-01',
    timezone: DENVER,
    start: '2028-02-28T07:00:00Z',
    end: '2028-03-01T07:00:00Z',
    days: ['2028-02-28', '2028-02-29'],
  })
  assert.equal(reportingWindow('2026-01-01', '2026-01-15', 'UTC').days.length, 14)
})

test('days last as long as local clocks say, including half-hour shifts and a skipped midnight', () => {
  assert.equal(hours('2026-03-08', '2026-03-09', DENVER), 23)
  assert.equal(hours('2026-11-01', '2026-11-02', DENVER), 25)
  assert.equal(hours('2026-10-04', '2026-10-05', 'Australia/Lord_Howe'), 23.5)
  assert.equal(hours('2026-04-05', '2026-04-06', 'Australia/Lord_Howe'), 24.5)
  // Chile skips from 00:00 to 01:00, so the day starts at 01:00 (-03:00).
  assert.equal(
    reportingWindow('2026-09-06', '2026-09-07', 'America/Santiago').start,
    '2026-09-06T04:00:00Z',
  )
})

test('a skipped day cannot be reported, but the days around it can', () => {
  const apia = 'Pacific/Apia'
  assert.throws(() => reportingWindow('2011-12-29', '2011-12-31', apia), /did not occur/)
  assert.throws(() => compareDays('2011-12-31T12:00:00+14:00', apia), /did not occur/)
  assert.throws(() => compareDays('2012-01-07T12:00:00+14:00', apia), /did not occur/)
  assert.equal(
    reportingWindow('2011-12-29', '2011-12-30', apia).end,
    reportingWindow('2011-12-31', '2012-01-01', apia).start,
  )
})

test('yesterday follows the local date and compares with the same weekday a week earlier', () => {
  assert.deepEqual(compareDays('2028-03-01T06:59:59Z', DENVER), {
    yesterday: '2028-02-28',
    previous: '2028-02-21',
  })
  assert.deepEqual(compareDays('2028-03-01T07:00:00Z', DENVER), {
    yesterday: '2028-02-29',
    previous: '2028-02-22',
  })
  // Late on a 25-hour day, subtracting 24 hours would stay on the same date.
  assert.equal(compareDays('2026-11-02T06:30:00Z', DENVER).yesterday, '2026-10-31')
})

test('latest includes the exact instant and next is strictly later', () => {
  const eight = daily('0 8 * * *')
  const today = { at: '2026-01-15T15:00:00Z', date: '2026-01-15' }
  assert.deepEqual(latestTick(eight, today.at), today)
  assert.deepEqual(latestTick(eight, '2026-01-15T14:59:59.999Z'), {
    at: '2026-01-14T15:00:00Z',
    date: '2026-01-14',
  })
  assert.deepEqual(nextTick(eight, '2026-01-15T14:59:59.999Z'), today)
  assert.deepEqual(nextTick(eight, today.at), { at: '2026-01-16T15:00:00Z', date: '2026-01-16' })
  assert.equal(nextTick(eight, '2026-03-08T00:00:00Z').at, '2026-03-08T14:00:00Z')
})

test('a skipped local time does not fire that day', () => {
  const skipped = daily('30 2 * * *')
  const before = { at: '2026-03-07T09:30:00Z', date: '2026-03-07' }
  assert.deepEqual(latestTick(skipped, '2026-03-08T20:00:00Z'), before)
  assert.deepEqual(nextTick(skipped, before.at), { at: '2026-03-09T08:30:00Z', date: '2026-03-09' })
  assert.equal(
    nextTick(daily('15 2 * * *', 'Australia/Lord_Howe'), '2026-10-03T12:00:00Z').date,
    '2026-10-05',
  )
  assert.equal(
    nextTick(daily('0 8 * * *', 'Pacific/Apia'), '2011-12-30T00:00:00Z').date,
    '2011-12-31',
  )
})

test('a repeated local time fires only the first time', () => {
  const repeated = daily('30 1 * * *')
  const first = { at: '2026-11-01T07:30:00Z', date: '2026-11-01' }
  assert.deepEqual(nextTick(repeated, '2026-11-01T07:00:00Z'), first)
  assert.deepEqual(latestTick(repeated, '2026-11-01T08:30:00Z'), first)
  assert.equal(nextTick(repeated, first.at).date, '2026-11-02')
  const lordHowe = daily('45 1 * * *', 'Australia/Lord_Howe')
  assert.equal(nextTick(lordHowe, '2026-04-04T12:00:00Z').at, '2026-04-04T14:45:00Z')
  assert.equal(nextTick(lordHowe, '2026-04-04T14:45:00Z').date, '2026-04-06')
})

test('clocks turned back over midnight do not hide or repeat a tick', () => {
  // St John's went from 00:01 back to 23:01 on 2010-11-07, so that midnight came twice.
  const midnight = daily('0 0 * * *', 'America/St_Johns')
  const first = { at: '2010-11-07T02:30:00Z', date: '2010-11-07' }
  assert.deepEqual(latestTick(midnight, '2010-11-07T02:45:00Z'), first)
  assert.equal(nextTick(midnight, '2010-11-07T02:45:00Z').date, '2010-11-08')
})

test('ticks chain without gaps or duplicates through a year', () => {
  for (const timezone of [DENVER, 'Australia/Lord_Howe', 'America/Santiago', 'UTC']) {
    const schedule = daily('0 0 * * *', timezone)
    let tick = nextTick(schedule, '2026-01-01T00:00:00Z')
    for (let index = 0; index < 366; index++) {
      const next = nextTick(schedule, tick.at)
      assert.ok(next.date > tick.date)
      assert.deepEqual(latestTick(schedule, next.at), next)
      const justBefore = new Date(Date.parse(next.at) - 1).toISOString()
      assert.deepEqual(latestTick(schedule, justBefore), tick)
      tick = next
    }
  }
})

test('malformed dates, instants, timezones and schedules are refused', () => {
  const refuse = (run: () => unknown, value: unknown) =>
    assert.throws(run, RangeError, JSON.stringify(value))
  for (const date of [
    '',
    '2026-2-01',
    '2026-02-29',
    '2026-13-01',
    '20260201',
    '2026-02-01T00:00',
    ' 2026-02-01',
    '2026-02-01\n',
    '1969-12-31',
    '3000-01-01',
    '+002026-02-01',
    '2026-02-01[u-ca=hebrew]',
  ]) {
    refuse(() => reportingWindow(date, '2026-02-03', 'UTC'), date)
    refuse(() => reportingWindow('2026-02-01', date, 'UTC'), date)
  }
  for (const until of ['2026-02-01', '2026-01-31', '2026-02-16'])
    refuse(() => reportingWindow('2026-02-01', until, 'UTC'), until)

  const eight = daily('0 8 * * *')
  for (const at of [
    '',
    '2026-02-01',
    '2026-02-01T08:00:00',
    '2026-02-01T08:00Z',
    '2026-02-30T08:00:00Z',
    '2026-02-01T24:00:00Z',
    '2026-02-01T08:00:60Z',
    '2026-02-01T08:00:00Z[UTC]',
    '1969-12-31T23:59:59Z',
    '3000-01-01T00:00:00Z',
  ]) {
    refuse(() => compareDays(at, 'UTC'), at)
    refuse(() => latestTick(eight, at), at)
    refuse(() => nextTick(eight, at), at)
  }
  // An untyped caller can omit the timezone, which must not become UTC.
  assert.throws(() => {
    Reflect.apply(reportingWindow, undefined, ['2026-02-01', '2026-02-02'])
  }, RangeError)
  for (const timezone of [
    '',
    '+05:00',
    '-0700',
    '5',
    'Z',
    'Foo/Bar',
    'T1200Z',
    '2026-01-01T00:00Z',
    ' UTC',
  ]) {
    refuse(() => reportingWindow('2026-02-01', '2026-02-02', timezone), timezone)
    refuse(() => compareDays('2026-02-01T00:00:00Z', timezone), timezone)
    refuse(() => nextTick({ schedule: '0 8 * * *', timezone }, '2026-02-01T00:00:00Z'), timezone)
  }
  for (const schedule of [
    '',
    '60 8 * * *',
    '0 24 * * *',
    '-1 8 * * *',
    '00 8 * * *',
    '0 08 * * *',
    '* 8 * * *',
    '*/5 8 * * *',
    '0 8,9 * * *',
    '0 8-9 * * *',
    '0 8 1 * *',
    '0 8 * * 1',
    '0 8 * *',
    '0 8 * * * *',
    '0  8 * * *',
    '0 8 * * *\n',
    '@daily',
  ]) {
    refuse(() => latestTick(daily(schedule), '2026-02-01T00:00:00Z'), schedule)
    refuse(() => nextTick(daily(schedule), '2026-02-01T00:00:00Z'), schedule)
  }
})
