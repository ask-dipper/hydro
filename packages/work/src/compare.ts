// Money stays exact at the scale of the warehouse. Round only the displayed
// percentage, never the threshold decision. 20% exactly is not "more than 20%".
const SCALE = 10
function units(amount: string) {
  if (!/^-?(0|[1-9][0-9]{0,29})(\.[0-9]{1,10})?$/.test(amount)) throw new Error('Invalid amount')
  const [whole, fraction = ''] = amount.split('.')
  return BigInt(whole + fraction.padEnd(SCALE, '0'))
}
const format = (n: bigint, scale: number) => {
  const digits = (n < 0n ? -n : n).toString().padStart(scale + 1, '0')
  return (n < 0n ? '-' : '') + digits.slice(0, -scale) + '.' + digits.slice(-scale)
}
export function compareAmounts(now: string, previous: string) {
  const a = units(now)
  const b = units(previous)
  const diff = a - b
  const delta = format(diff, SCALE)
  if (b <= 0n) return { delta, percent: null, drop_over_20: null }
  // Round half away from zero to two decimal places.
  const abs = diff < 0n ? -diff : diff
  const pct = (abs * 10000n + b / 2n) / b
  return { delta, percent: format(diff < 0n ? -pct : pct, 2), drop_over_20: a * 5n < b * 4n }
}
