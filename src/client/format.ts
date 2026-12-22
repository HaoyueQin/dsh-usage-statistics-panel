/**
 * Number/date formatting helpers for the usage panel — a TS translation of
 * reasonix's usageStatsFormat.ts plus the pure chart helpers from the panel
 * component.
 *
 * Pure date/model-ref helpers (`providerOf`, `daysBetween`) are re-exported
 * from the shared zero-dependency module so the host and client halves share
 * one implementation.
 */

// Shared with the host half (src/shared.ts has no Node/DOM types, so the
// client bundle may import it at runtime).
export { providerOf, modelNameOf, daysInRange as daysBetween } from '../shared.ts'
import { modelNameOf } from '../shared.ts'

/**
 * Canonical model fingerprint used by the panel's merged model view.
 *
 * The usage store only knows the `provider/model` reference a call reported, so
 * "the same model from another provider" can only be recognised by folding the
 * parts of the name that providers vary. The rule is deliberately narrow:
 *   1. drop the provider prefix (the part before the first slash);
 *   2. strip a trailing `-free` edition tag and pure numeric build stamps
 *      (`-1017`, `-20261017`), repeating until stable;
 *   3. fold DeepSeek's generation segment: `deepseek-v4.1-flash` and
 *      `deepseek-flash` both fingerprint to `deepseek-flash`.
 * Everything else keeps its own name, so unrelated models never merge. The
 * panel always shows the raw refs behind a merged row, so the assumption stays
 * visible instead of silently rewriting the data.
 */
export function modelFingerprintOf(modelRef: string): string {
  let name = modelNameOf(modelRef)
  for (;;) {
    const next = name.replace(/-free$/i, '').replace(/-\d{3,}$/, '')
    if (next === name) break
    name = next
  }
  const versioned = /^(deepseek)-v\d+(?:\.\d+)*(-.+)$/i.exec(name)
  if (versioned) name = `${versioned[1]}${versioned[2]}`
  return name
}

/** Exact token counts with thousands separators — no 万/亿/k/M units, the
 *  user reads the precise number (long values shrink to fit via FitText).
 *  Compact units stay on the axis labels and card sub-values only. */
export function formatTokens(n: number): string {
  return n.toLocaleString('en-US')
}

/** English-style compact (B/M/K) for axis labels and card sub-values. */
export function formatCompact(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B'
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'
  return String(n)
}

export function formatPercent(p: number): string {
  return (Math.round(p * 10) / 10).toFixed(1) + '%'
}

/** Prompt-cache hit ratio as 0..100 from cached/missed input tokens, or null
 *  when there is no usage to judge (0/0). */
export function cacheRate(hit: number, miss: number): number | null {
  const total = hit + miss
  if (total <= 0) return null
  return (hit / total) * 100
}

/** Format a hit ratio for display; no data renders as "—". */
export function cacheRateText(hit: number, miss: number): string {
  const r = cacheRate(hit, miss)
  return r === null ? '—' : formatPercent(r)
}

/** Today's local date (plus/minus offsetDays) in "YYYY-MM-DD". */
export function localDay(offsetDays: number): string {
  const d = new Date()
  d.setDate(d.getDate() + offsetDays)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 0 = Monday … 6 = Sunday (GitHub-style heatmap rows). */
export function indexOfDay(day: string): number {
  const d = new Date(day + 'T00:00:00')
  return (d.getDay() + 6) % 7
}

export function shortDay(day: string): string {
  const parts = day.split('-')
  const m = parts[1]
  const d = parts[2]
  return `${Number(m)}/${Number(d)}`
}

/** X-axis label for a trend bucket key. Day mode keeps the short date; hour
 *  mode names the day at 00:00 (so a three-day span keeps its day boundaries
 *  readable) and the hour everywhere else. */
export function bucketAxisLabel(key: string, granularity: 'day' | 'hour'): string {
  if (granularity === 'day') return shortDay(key)
  const hour = key.slice(11, 13)
  return hour === '00' ? shortDay(key.slice(0, 10)) : `${hour}:00`
}

/** Tooltip title for a trend bucket key: the date in day mode, date + hour
 *  in hour mode. */
export function bucketTitle(key: string, granularity: 'day' | 'hour'): string {
  return granularity === 'hour' ? `${key.slice(0, 10)} ${key.slice(11, 13)}:00` : key
}

/** model refs are "provider/model"; a bare model name has no slash.
 *  (Re-exported from ../shared.ts at the top of this file.) */

/** Build a Catmull-Rom spline through the points (converted to cubic
 *  Beziers). A null entry ends the current subpath, so a data-less bucket
 *  leaves a real gap instead of an interpolated trend. Control points stay
 *  inside their own segment — x within [p1.x, p1.x + dx/3] /
 *  [p2.x - dx/3, p2.x] and y between the two endpoints — so the curve never
 *  folds back in x and never overshoots the 0..100% band. */
export function smoothPath(pts: Array<{ x: number; y: number } | null>): string {
  const subpaths: string[] = []
  let run: Array<{ x: number; y: number }> = []
  const flush = (): void => {
    if (run.length > 0) subpaths.push(smoothSegment(run))
    run = []
  }
  for (const p of pts) {
    if (p === null) flush()
    else run.push(p)
  }
  flush()
  return subpaths.join(' ')
}

function smoothSegment(pts: Array<{ x: number; y: number }>): string {
  const first = pts[0]!
  if (pts.length === 1) return `M ${first.x} ${first.y}`
  let d = `M ${first.x} ${first.y}`
  const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi)
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i]!
    const p1 = pts[i]!
    const p2 = pts[i + 1]!
    const p3 = pts[i + 2] ?? p2
    const dx = p2.x - p1.x
    const c1x = clamp(p1.x + (p2.x - p0.x) / 6, p1.x, p1.x + dx / 3)
    const c2x = clamp(p2.x - (p3.x - p1.x) / 6, p2.x - dx / 3, p2.x)
    const lo = Math.min(p1.y, p2.y)
    const hi = Math.max(p1.y, p2.y)
    const c1y = clamp(p1.y + (p2.y - p0.y) / 6, lo, hi)
    const c2y = clamp(p2.y - (p3.y - p1.y) / 6, lo, hi)
    d += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`
  }
  return d
}

/** Nice axis ticks: 1/2/5 × 10^k steps covering [step, max]. Non-positive
 *  maxima produce no ticks (guards the log10 against 0/NaN and the loop
 *  against a zero step). */
export function niceTicks(max: number, count: number): number[] {
  if (!(max > 0) || !(count > 0) || !Number.isFinite(max)) return []
  const raw = max / count
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag
  if (!(step > 0)) return []
  const out: number[] = []
  for (let v = step; v <= max; v += step) out.push(v)
  return out
}
