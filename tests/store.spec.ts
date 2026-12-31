/**
 * UsageStore tests against an in-memory storage-domain stand-in: the day
 * rows accumulate atomically (KvTable.update semantics), turn markers land
 * on their own row, and rangeRows filters by day.
 */
import { describe, expect, it, vi } from 'vitest'
import { UsageStore, dayRowKey, type UsageDayRow, type UsageHourRow } from '../src/store.ts'
import { UsageCollector } from '../src/collector.ts'
import { aggregateRange } from '../src/routes.ts'
import type { UsageDomain, UsageKvTable, UsageStorageDomain } from '../src/context-types.ts'

function memoryDomain(): UsageStorageDomain {
  return memoryDomainWith(new Map())
}

/** One in-memory table mirroring the real KvTable contract (update requires
 *  an existing record, so the store's seed-and-retry path is exercised). */
function memoryTable<V>(records: Map<string, V>, name: string): UsageKvTable<string, V> {
  return {
    get: (k) => records.get(k),
    entries: () => records.entries() as IterableIterator<[string, V]>,
    keys: () => records.keys() as IterableIterator<string>,
    get size() { return records.size },
    delete: async (k) => records.delete(k),
    put: async (k, v) => { records.set(k, v) },
    update: async (k, fn) => {
      const cur = records.get(k)
      if (cur === undefined) {
        throw new Error(`domain 'usage_history' table '${name}' has no record '${k}' to update`)
      }
      const next = fn(cur)
      records.set(k, next)
      return next
    },
  }
}

/** A storage-domain stand-in whose tables start with the given records and
 *  whose global starts at `globalValue` (mirroring an absent cursor). */
function memoryDomainWith(
  records: Map<string, UsageDayRow>,
  globalValue?: {
    backfilledSessions: string[]
    liveFirstSeq?: Record<string, number>
    hoursBackfilledSessions?: string[]
    hoursLiveFirstSeq?: Record<string, number>
    hoursReady?: boolean
  },
  hourRecords: Map<string, UsageHourRow> = new Map(),
): UsageStorageDomain {
  const dayTable = memoryTable(records, 'days')
  const hourTable = memoryTable(hourRecords, 'hours')
  const state = { global: globalValue }
  const domain: UsageDomain = {
    table: (name: string) => (name === 'hours' ? hourTable : dayTable) as UsageKvTable<string, unknown>,
    global: {
      get: () => state.global,
      set: async (value) => { state.global = value as typeof globalValue },
    },
  }
  return {
    open: async () => domain,
  }
}

describe('UsageStore', () => {
  it('accumulates samples into one day/model row', async () => {
    const store = new UsageStore(memoryDomain())
    await store.record({ day: '2026-08-01', model: 'deepseek/deepseek-chat', inputTokens: 100, outputTokens: 50, cacheReadTokens: 40, cacheWriteTokens: 0 })
    await store.record({ day: '2026-08-01', model: 'deepseek/deepseek-chat', inputTokens: 200, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 10 })
    // Requests come only from the per-call markers (step/start / retry), not
    // from the usage samples — counting both would double every call.
    await store.record({ day: '2026-08-01', model: 'deepseek/deepseek-chat', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, request: true })
    await store.record({ day: '2026-08-01', model: 'deepseek/deepseek-chat', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, request: true })
    const rows = await store.rangeRows('2026-08-01', '2026-08-01')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.inputTokens).toBe(300)
    expect(rows[0]!.outputTokens).toBe(50)
    expect(rows[0]!.cacheReadTokens).toBe(40)
    expect(rows[0]!.cacheWriteTokens).toBe(10)
    expect(rows[0]!.requests).toBe(2)
  })

  it('counts a failed call marker as one request with no tokens', async () => {
    const store = new UsageStore(memoryDomain())
    await store.record({ day: '2026-08-01', model: 'deepseek/deepseek-chat', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, request: true })
    const rows = await store.rangeRows('2026-08-01', '2026-08-01')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.requests).toBe(1)
    expect(rows[0]!.inputTokens + rows[0]!.outputTokens).toBe(0)
  })

  it('counts one request together with the call tokens (a call that reports both)', async () => {
    const store = new UsageStore(memoryDomain())
    // A compaction summary reports provider usage AND is one real provider
    // call: unlike the token-free step/start marker, its row must carry both.
    await store.record({ day: '2026-08-01', model: 'deepseek/deepseek-flash', inputTokens: 1000, outputTokens: 200, cacheReadTokens: 30, cacheWriteTokens: 0, request: true })
    const rows = await store.rangeRows('2026-08-01', '2026-08-01')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.requests).toBe(1)
    expect(rows[0]!.inputTokens).toBe(1000)
    expect(rows[0]!.outputTokens).toBe(200)
    expect(rows[0]!.cacheReadTokens).toBe(30)
  })

  it('keeps different models and days on separate rows', async () => {
    const store = new UsageStore(memoryDomain())
    await store.record({ day: '2026-08-01', model: 'a/m1', inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })
    await store.record({ day: '2026-08-01', model: 'b/m2', inputTokens: 20, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 })
    await store.record({ day: '2026-08-02', model: 'a/m1', inputTokens: 30, outputTokens: 3, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(await store.count()).toBe(3)
    const rows = await store.rangeRows('2026-08-01', '2026-08-01')
    expect(rows).toHaveLength(2)
  })

  it('counts turn markers on the synthetic (turns) row', async () => {
    const store = new UsageStore(memoryDomain())
    await store.record({ day: '2026-08-01', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, turn: true })
    await store.record({ day: '2026-08-01', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, turn: true })
    const rows = await store.rangeRows('2026-08-01', '2026-08-01')
    const turnRow = rows.find((r) => r.model === '(turns)')
    expect(turnRow?.turns).toBe(2)
  })

  it('rangeRows filters by inclusive day bounds', async () => {
    const store = new UsageStore(memoryDomain())
    await store.record({ day: '2026-08-01', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    await store.record({ day: '2026-08-03', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    const rows = await store.rangeRows('2026-08-02', '2026-08-04')
    expect(rows.map((r) => r.day)).toEqual(['2026-08-03'])
  })

  it('formats the day row key as day|provider|model', async () => {
    expect(dayRowKey('2026-08-01', 'deepseek', 'deepseek/deepseek-chat')).toBe('2026-08-01|deepseek|deepseek/deepseek-chat')
  })

  it('rebuilds a pre-cursor store once at open (legacy rows, empty cursor)', async () => {
    // The ≤0.1.1 shape: rows exist but no cursor was ever written. The
    // rebuild decision runs inside ready(), so the rows are gone before the
    // first record/seen call and the backfill repopulates from scratch.
    const records = new Map<string, UsageDayRow>([
      ['2026-08-01|deepseek|m', { day: '2026-08-01', provider: 'deepseek', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0, turns: 0, lastSeen: 0 }],
    ])
    const domain = memoryDomainWith(records)
    const store = new UsageStore(domain)
    await store.readyPromise()
    expect(await store.count()).toBe(0)
  })

  it('keeps rows when the cursor is populated (no false rebuild)', async () => {
    const records = new Map<string, UsageDayRow>([
      ['2026-08-01|deepseek|m', { day: '2026-08-01', provider: 'deepseek', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0, turns: 0, lastSeen: 0 }],
    ])
    const domain = memoryDomainWith(records, { backfilledSessions: ['s1'] })
    const store = new UsageStore(domain)
    await store.readyPromise()
    expect(await store.count()).toBe(1)
  })

  it('serializes concurrent cursor writes so no session id is lost', async () => {
    // A domain whose global.set resolves on a later macrotask widens the
    // get→set window that a concurrent caller would race through.
    let globalValue: { backfilledSessions: string[] } | undefined
    const emptyTable = {
      get: () => undefined,
      entries: () => [][Symbol.iterator](),
      keys: () => [][Symbol.iterator](),
      size: 0,
      put: async () => {},
      delete: async () => false,
      update: async () => {
        throw new Error('missing-key')
      },
    }
    const domain: UsageDomain = {
      table: () => emptyTable as unknown as ReturnType<UsageDomain['table']>,
      global: {
        get: () => globalValue,
        set: async (value) => {
          await new Promise((resolve) => setTimeout(resolve, 5))
          globalValue = value as { backfilledSessions: string[] }
        },
      },
    }
    const store = new UsageStore({ open: async () => domain } as unknown as UsageStorageDomain)
    await Promise.all([
      store.markSeenSessions(['a']),
      store.markSeenSessions(['b']),
      store.markSeenSessions(['c']),
    ])
    const seen = await store.seenSessions()
    expect([...seen].sort()).toEqual(['a', 'b', 'c'])
  })

  it('merges live observation sequences keeping the earliest boundary per session', async () => {
    const store = new UsageStore(memoryDomain())
    await store.markLiveSequences([['a', 5], ['b', 7]])
    // A later boot may observe the same session at an earlier seq? No — but
    // concurrent flushes can reorder, so min() keeps the safest boundary.
    await store.markLiveSequences([['a', 3]])
    const seq = await store.liveSequences()
    expect(seq.get('a')).toBe(3)
    expect(seq.get('b')).toBe(7)
  })

  it('keeps backfilledSessions intact when merging live sequences', async () => {
    const records = new Map<string, UsageDayRow>()
    const store = new UsageStore(memoryDomainWith(records, { backfilledSessions: ['s1'] }))
    await store.readyPromise()
    await store.markLiveSequences([['s2', 4]])
    const seen = await store.seenSessions()
    expect([...seen]).toEqual(['s1'])
    const seq = await store.liveSequences()
    expect(seq.get('s2')).toBe(4)
  })

  it('resets rows and the whole cursor on reset()', async () => {
    const records = new Map<string, UsageDayRow>()
    const store = new UsageStore(memoryDomainWith(records, { backfilledSessions: ['s1'], liveFirstSeq: { s2: 3 } }))
    await store.readyPromise()
    await store.record({ day: '2026-08-01', model: 'm', inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(await store.count()).toBe(1)
    await store.reset()
    expect(await store.count()).toBe(0)
    expect(await store.seenSessions()).toEqual(new Set())
    expect((await store.liveSequences()).size).toBe(0)
  })

  it('reset() re-bounds named sessions at their wipe-time watermarks', async () => {
    const records = new Map<string, UsageDayRow>()
    const store = new UsageStore(memoryDomainWith(records, { backfilledSessions: ['s1'], liveFirstSeq: { s2: 3, s3: 9 } }))
    await store.readyPromise()
    // Only s2 is still open at wipe time, and its watermark is its CURRENT
    // log length (10), not its old attach boundary: the wipe destroys the
    // live path's recorded samples too, so the follow-up backfill must
    // reconstruct everything below the watermark — including the span
    // [3,10) the live path had folded before the wipe. Everything else
    // (rows, backfilled ids, s3's stale boundary) is gone.
    await store.record({ day: '2026-08-01', model: 'm', inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(await store.count()).toBe(1)
    await store.reset(new Map([['s2', 10]]))
    expect(await store.count()).toBe(0)
    expect(await store.seenSessions()).toEqual(new Set())
    const seq = await store.liveSequences()
    expect(seq.get('s2')).toBe(10)
    expect(seq.has('s3')).toBe(false)
  })

  it('degrades instead of rejecting forever when the domain cannot open', async () => {
    // The 2026-08-22 hot-reload crash: a second open of the same domain used
    // to leave this.ready permanently rejected — an unhandled rejection one
    // `void record()` away from taking the host down. Now the failure is
    // captured and every operation fails per-call with a clear error.
    const store = new UsageStore({
      open: async () => {
        throw Object.assign(new Error("domain 'usage_history' is already open"), { name: 'DomainError' })
      },
    } as unknown as UsageStorageDomain)
    await store.readyPromise() // resolves (degraded), never rejects
    expect(store.degradation).toBeInstanceOf(Error)
    await expect(store.seenSessions()).resolves.toEqual(new Set())
    await expect(store.record({ day: '2026-08-01', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }))
      .rejects.toThrow(/degraded/)
  })

  it('fails cursor writes per-call when degraded instead of silently no-op', async () => {
    // A silent success here would tell callers a replay boundary was made
    // durable when nothing persisted — the same observational contract as
    // record(): throw per-call, count the failure upstream.
    const store = new UsageStore({
      open: async () => {
        throw Object.assign(new Error("domain 'usage_history' is already open"), { name: 'DomainError' })
      },
    } as unknown as UsageStorageDomain)
    await store.readyPromise()
    await expect(store.markSeenSessions(['a'])).rejects.toThrow(/degraded/)
    await expect(store.markLiveSequences([['a', 1]])).rejects.toThrow(/degraded/)
    await expect(store.reset()).rejects.toThrow(/degraded/)
    // One rejection must not poison the chain: later writes still observe
    // the degradation clearly rather than hanging or losing ids quietly.
    await expect(store.markSeenSessions(['b'])).rejects.toThrow(/degraded/)
  })

  it('reset() writes the cursor before deleting rows (crash-safe order)', async () => {
    // A crash between the row wipe and the cursor write would leave empty
    // rows behind an old "already seen" cursor, so the next boot's backfill
    // would skip every session (silent loss). Cursor-first inverts the torn
    // state to rows-behind-an-empty-cursor, which the open-time rebuild
    // already drops before any replay (see the pre-cursor test above).
    const order: string[] = []
    const records = new Map<string, UsageDayRow>([
      ['2026-08-01|default|m', { day: '2026-08-01', provider: 'default', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, requests: 0, turns: 0, lastSeen: 0 }],
    ])
    const table: UsageKvTable<string, UsageDayRow> = {
      get: (k) => records.get(k),
      entries: () => records.entries() as IterableIterator<[string, UsageDayRow]>,
      keys: () => records.keys() as IterableIterator<string>,
      get size() { return records.size },
      delete: async (k) => { order.push('delete:' + k); return records.delete(k) },
      put: async (k, v) => { records.set(k, v) },
      update: async (k, fn) => {
        const cur = records.get(k)
        if (cur === undefined) throw new Error('no record ' + k + ' to update')
        const next = fn(cur)
        records.set(k, next)
        return next
      },
    }
    let globalValue: { backfilledSessions: string[]; liveFirstSeq?: Record<string, number> } | undefined = { backfilledSessions: ['s1'] }
    const domain: UsageDomain = {
      table: () => table as UsageKvTable<string, unknown>,
      global: {
        get: () => globalValue,
        set: async (value) => { order.push('set-cursor'); globalValue = value as typeof globalValue },
      },
    }
    const store = new UsageStore({ open: async () => domain })
    await store.readyPromise()
    // The pre-cursor rebuild must not fire here: the cursor is non-empty.
    expect(await store.count()).toBe(1)
    await store.reset(new Map([['s9', 7]]))
    expect(order[0]).toBe('set-cursor')
    expect(order.filter((o) => o === 'set-cursor')).toHaveLength(1)
    expect(await store.count()).toBe(0)
    expect(await store.seenSessions()).toEqual(new Set())
    expect((await store.liveSequences()).get('s9')).toBe(7)
  })

  it('writes the day and hour rows together when the sample carries an hour', async () => {
    const store = new UsageStore(memoryDomain())
    await store.record({ day: '2026-08-01', hour: '2026-08-01T07', model: 'deepseek/deepseek-chat', inputTokens: 100, outputTokens: 50, cacheReadTokens: 40, cacheWriteTokens: 0 })
    const days = await store.rangeRows('2026-08-01', '2026-08-01')
    const hours = await store.rangeHourRows('2026-08-01', '2026-08-01')
    expect(days).toHaveLength(1)
    expect(hours).toHaveLength(1)
    expect(hours[0]!.hour).toBe('2026-08-01T07')
    expect(hours[0]!.inputTokens).toBe(100)
    expect(hours[0]!.outputTokens).toBe(50)
    expect(hours[0]!.cacheReadTokens).toBe(40)
    expect(hours[0]!.requests).toBe(0)
  })

  it('recordHours leaves the day table untouched', async () => {
    const store = new UsageStore(memoryDomain())
    await store.recordHours({ day: '2026-08-01', hour: '2026-08-01T07', model: 'm', inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(await store.count()).toBe(0)
    const hours = await store.rangeHourRows('2026-08-01', '2026-08-01')
    expect(hours).toHaveLength(1)
    expect(hours[0]!.inputTokens).toBe(5)
  })

  it('requires an hour key for recordHours', async () => {
    const store = new UsageStore(memoryDomain())
    await expect(store.recordHours({ day: '2026-08-01', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }))
      .rejects.toThrow(/needs sample\.hour/)
  })

  it('rangeHourRows filters by the inclusive day window', async () => {
    const store = new UsageStore(memoryDomain())
    await store.recordHours({ day: '2026-08-01', hour: '2026-08-01T23', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    await store.recordHours({ day: '2026-08-02', hour: '2026-08-02T00', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    const rows = await store.rangeHourRows('2026-08-01', '2026-08-01')
    expect(rows.map((r) => r.hour)).toEqual(['2026-08-01T23'])
  })

  it('keeps the hour cursors when a day cursor write lands', async () => {
    const records = new Map<string, UsageDayRow>()
    const store = new UsageStore(memoryDomainWith(records, {
      backfilledSessions: [],
      hoursBackfilledSessions: ['h1'],
      hoursLiveFirstSeq: { h2: 4 },
      hoursReady: true,
    }))
    await store.markSeenSessions(['s1'])
    await store.markLiveSequences([['s2', 7]])
    expect(await store.seenSessions()).toEqual(new Set(['s1']))
    expect(await store.hoursSeenSessions()).toEqual(new Set(['h1']))
    expect((await store.hoursLiveSequences()).get('h2')).toBe(4)
    expect(await store.hoursReady()).toBe(true)
  })

  it('keeps the day cursors when an hour cursor write lands', async () => {
    const records = new Map<string, UsageDayRow>()
    const store = new UsageStore(memoryDomainWith(records, {
      backfilledSessions: ['s1'],
      liveFirstSeq: { s2: 3 },
    }))
    await store.markHoursSeenSessions(['h1'])
    await store.markHoursLiveSequences([['h2', 5]])
    await store.markHoursReady()
    expect(await store.seenSessions()).toEqual(new Set(['s1']))
    expect((await store.liveSequences()).get('s2')).toBe(3)
    expect(await store.hoursSeenSessions()).toEqual(new Set(['h1']))
    expect((await store.hoursLiveSequences()).get('h2')).toBe(5)
    expect(await store.hoursReady()).toBe(true)
  })

  it('reset() clears both tables and both cursor pairs', async () => {
    const records = new Map<string, UsageDayRow>()
    const hours = new Map<string, UsageHourRow>()
    const store = new UsageStore(memoryDomainWith(records, {
      backfilledSessions: ['s1'],
      hoursBackfilledSessions: ['h1'],
      hoursLiveFirstSeq: { h2: 2 },
      hoursReady: true,
    }, hours))
    await store.record({ day: '2026-08-01', hour: '2026-08-01T07', model: 'm', inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(await store.rangeHourRows('2026-08-01', '2026-08-01')).toHaveLength(1)
    await store.reset(new Map([['s9', 7]]))
    expect(await store.count()).toBe(0)
    expect(await store.rangeHourRows('2026-08-01', '2026-08-01')).toHaveLength(0)
    expect(await store.hoursSeenSessions()).toEqual(new Set())
    expect((await store.hoursLiveSequences()).get('s9')).toBe(7)
    expect(await store.hoursReady()).toBe(false)
  })

  it('reports whether the day table has rows', async () => {
    const empty = new UsageStore(memoryDomain())
    expect(await empty.hasAnyDayRows()).toBe(false)
    await empty.record({ day: '2026-08-01', model: 'm', inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    expect(await empty.hasAnyDayRows()).toBe(true)
  })
})

describe('session-title usage → hourly query', () => {
  it('counts a cross-midnight title call in its start hour through the real store', async () => {
    const store = new UsageStore(memoryDomain())
    let waterfall: ((
      options: Record<string, unknown>,
      next: () => AsyncIterable<Record<string, unknown>>,
    ) => AsyncIterable<Record<string, unknown>>) | undefined
    const collector = new UsageCollector({
      on: (event: string, listener: (...args: never[]) => void) => {
        if (event === 'llm/stream') waterfall = listener as unknown as typeof waterfall
      },
    } as never, store)
    collector.start()

    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 7, 2, 23, 59, 59).getTime())
    const out: Array<Record<string, unknown>> = []
    try {
      const stream = waterfall!(
        { purpose: 'session-title', provider: 'deepseek', model: 'deepseek-flash' },
        () => (async function* () {
          yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 1 } }
        })(),
      )
      now.mockReturnValue(new Date(2026, 7, 3, 0, 0, 1).getTime())
      for await (const chunk of stream) out.push(chunk)
    } finally {
      now.mockRestore()
    }
    expect(out).toHaveLength(1)
    // The collector records through the real store after the stream settles.
    await new Promise((resolve) => setTimeout(resolve, 0))

    const hourly = await aggregateRange(store, '2026-08-02', '2026-08-02', 'hour')
    expect(hourly.tokens).toBe(6)
    expect(hourly.requests).toBe(1)
    expect(hourly.daily.find((bucket) => bucket.day === '2026-08-02T23')).toMatchObject({ total: 6, requests: 1 })
    expect(hourly.daily.find((bucket) => bucket.day === '2026-08-02T00')).toMatchObject({ total: 0, requests: 0 })

    const nextDay = await aggregateRange(store, '2026-08-03', '2026-08-03', 'hour')
    expect(nextDay.tokens).toBe(0)
    expect(nextDay.requests).toBe(0)

    const daily = await aggregateRange(store, '2026-08-02', '2026-08-02', 'day')
    expect(daily.tokens).toBe(6)
    expect(daily.requests).toBe(1)
  })
})
