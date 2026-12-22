/**
 * Host teardown safety (issue #24).
 *
 * The boot backfill runs fire-and-forget behind the collector effect. On a
 * plugin reload its disposer aborts the scan controller; DSH session
 * persistence then rejects the in-flight list/open/read with the controller's
 * abort reason (it calls `signal.throwIfAborted()`). That rejection used to be
 * unobserved: Node's unhandledRejection handler in app-boot logs
 * "fatal load failure" and exits the host. The DOMException's stack starts at
 * the `AbortController.abort()` call in the disposer because that is where
 * the reason object is created — `abort()` itself does not throw.
 *
 * `runBootScan` is the guard that keeps the boot scan rejection observed.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { _resetSharedStoreForTests, apply, runBootScan } from '../src/index.ts'

describe('runBootScan', () => {
  it('routes a rejection to onError instead of leaving it unhandled', async () => {
    const seen: unknown[] = []
    runBootScan(
      async () => { throw new Error('backfill failed') },
      (error) => { seen.push(error) },
    )
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    expect(seen).toHaveLength(1)
    expect((seen[0] as Error).message).toBe('backfill failed')
  })

  it('stays quiet when the scan resolves', async () => {
    const seen: unknown[] = []
    let ran = false
    runBootScan(
      async () => { ran = true },
      (error) => { seen.push(error) },
    )
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    expect(ran).toBe(true)
    expect(seen).toHaveLength(0)
  })
})

/** A minimal functional storage domain, enough for the store to initialize. */
function memoryDomain(): unknown {
  const rows = new Map<string, unknown>()
  return {
    table: () => ({
      get: (k: string) => rows.get(k),
      entries: () => rows.entries(),
      keys: () => rows.keys(),
      size: rows.size,
      put: async (k: string, v: unknown) => { rows.set(k, v) },
      delete: async (k: string) => rows.delete(k),
      update: async (k: string, fn: (cur: unknown) => unknown) => {
        const cur = rows.get(k)
        if (cur === undefined) throw new Error(`no record '${k}' to update`)
        const next = fn(cur)
        rows.set(k, next)
        return next
      },
    }),
    global: { get: () => undefined, set: async () => {} },
  }
}

describe('aborting the boot scan during fiber teardown', () => {
  beforeEach(() => {
    _resetSharedStoreForTests()
  })

  it('keeps the aborted scan rejection observed instead of reaching unhandledRejection', async () => {
    let markListStarted!: () => void
    const listStarted = new Promise<void>((resolve) => { markListStarted = resolve })
    const disposers: Array<() => void> = []
    const ctx = {
      effect: (fn: () => unknown) => {
        const result = fn()
        if (typeof result === 'function') disposers.push(result as () => void)
      },
      on: () => {},
      get: () => undefined,
      webServer: { register: () => () => {}, host: '127.0.0.1', protocol: 'http:' },
      sessionPersistence: {
        open: async () => { throw new Error('not reached: list is empty') },
        list: async (options?: { signal?: AbortSignal }) => {
          const signal = options?.signal
          markListStarted()
          await new Promise<void>((resolve) => {
            if (signal?.aborted === true) resolve()
            else signal?.addEventListener('abort', () => resolve(), { once: true })
          })
          // What DSH persistence does when the scan was cancelled.
          signal?.throwIfAborted()
          return []
        },
      },
      sessions: { list: () => [], get: () => undefined },
      storageDomain: { open: async () => memoryDomain() },
    }
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      apply(ctx as never)
      await listStarted
      for (const dispose of disposers.reverse()) dispose()
      await new Promise<void>((resolve) => { setTimeout(resolve, 10) })
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
    expect(unhandled).toEqual([])
  })
})
