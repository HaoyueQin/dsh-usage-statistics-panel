/**
 * Usage collector: turns the session event stream into atomic usage samples.
 * Two sources feed the same fold:
 *
 * - live: `session/event` subscription — every committed session event
 *   reaches this plugin after the fact. `assistant/message` carries the
 *   step's final `usage` (TokenUsage); `assistant/chunk` carries an early
 *   `usage` sample from the streaming adapter; `request/context` carries the
 *   provider/model route. A completed call's usage is attributed to the model
 *   the request used — in priority order: the message's own `source`
 *   (authoritative per call), then the session's last-known route, which
 *   comes from observed `request/context` events OR is lazily seeded from
 *   the live Session's `requestContext()` fold. That seed matters because
 *   `request/context` only lands in the log on route CHANGES: a session that
 *   predates this collector would otherwise attribute nothing. Both the fold
 *   bucket and the route are keyed by the session id carried by every
 *   callback, so concurrent sessions never share dedupe state or attribution.
 * - backfill: on first boot (when the domain is empty) the collector
 *   enumerates every persisted session (`sessionPersistence.list()`) and
 *   replays its event log (`inspect(id)`) through a FRESH per-session
 *   fold, so historical usage is accounted from the day the plugin is
 *   installed. Sessions the live listener already touched replay only their
 *   pre-observation PREFIX (see markLiveSession) — recovering history the
 *   live path never saw without double counting what it did. A forked
 *   child's stored log begins with the events it copied from its parent;
 *   the host always reports that cut (`inheritedEventCount`, DSH
 *   >= 0.1.2-rc.1, 0 for a non-forked session), and the replay skips it —
 *   the parent's own backfill already counted those events.
 *
 * Idempotence: within ONE session, the same (turn, step) may report usage
 * more than once (a streaming sample then the final assistant/message;
 * compaction replays). The fold emits each (turn, step) key exactly once and
 * keeps the newest values in its own state — see the replaceSample note for
 * why the store observably keeps the FIRST emission. Cross-session
 * (turn, step) collisions are NOT deduped: two sessions both own a turn 1 /
 * step 1, and each must count. The store's per-day rows accumulate, so
 * re-folding the same log must not add twice: live events are only folded
 * once per event, and every session the live listener touches is written
 * into the durable backfill cursor with its first observed seq, so a later
 * boot's backfill never re-processes what the live path already recorded.
 */

import type { Context } from './context-types.ts'
import type { UsageSessionEvent, UsageSessionHeader, UsageSessionPersistence, UsageSessionSnapshot, UsageSessionStore } from './context-types.ts'
import type { UsageStore } from './store.ts'
import type { UsageSample } from './query.ts'
import { dayKey, hourKey } from './query.ts'

/** A usage-bearing event shape we extract from the session log. */
interface UsageEventData {
  turn?: number
  step?: number
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number; reasoningTokens?: number }
}

/** The assistant/message payload. */
interface AssistantMessageData extends UsageEventData {
  message?: {
    source?: { provider?: string; model?: string }
  }
}

/** The assistant/chunk payload. */
interface AssistantChunkData extends UsageEventData {
  chunk?: { type?: string; usage?: UsageEventData['usage'] }
}

/** The request/context payload: the provider/model route. */
interface RequestContextData {
  provider?: string
  model?: string
}

/** The `compaction/summary` payload: the summarization call's own facts. The
 *  route that wrote the summary is authoritative — the call sits outside the
 *  agent loop, so no step can attribute it — and `usage` is optional because a
 *  backend reports it only "when emitted". */
interface CompactionSummaryData {
  compactionId?: string
  provider?: string
  model?: string
  usage?: UsageEventData['usage']
}

/** The `llm/stream` request fields this collector reads. The waterfall's own
 *  `GenerateOptions` is far wider; only the route and the purpose matter here. */
interface LlmStreamOptions {
  provider?: string
  model?: string
  purpose?: string
}

/** One `llm/stream` chunk; only the usage sample is read. */
interface LlmStreamChunk {
  type?: string
  usage?: UsageEventData['usage']
}

/**
 * The host events this collector subscribes to, each with its own listener
 * signature. `session/event` and `session/disposed` are plain notifications;
 * `llm/stream` is a cordis waterfall, so its listener receives the call's
 * options plus the downstream `next` and returns the (possibly wrapped) chunk
 * stream. Declaring the signatures per event keeps the event name and the
 * listener shape checked together, instead of asserting the listener away.
 */
interface CollectorContext {
  on?(event: 'session/event', listener: (session: { id: string }, event: UsageSessionEvent) => void): void
  on?(event: 'session/disposed', listener: (session: { id: string }) => void): void
  on?(
    event: 'llm/stream',
    listener: (options: LlmStreamOptions, next: () => AsyncIterable<LlmStreamChunk>) => AsyncIterable<LlmStreamChunk>,
  ): void
  logger?: { warn(message: unknown): void }
}

export interface CollectorOptions {
  /** The source label recorded with every sample (matches the reasonix Source). */
  source?: string
  /** Backfill concurrency (default 4, matching session-query-sqlite). */
  backfillConcurrency?: number
}

export interface CollectorStatus {
  running: boolean
  total: number
  done: number
  scannedSessions: number
  lastSessionId?: string
  error?: string
  /** Store operations this generation refused (degraded domain, write
   *  failure, ...): live samples AND durable cursor writes. Recording is
   *  observational and must never take the host down, so failures are
   *  counted here instead of escaping as rejections. */
  recordFailures: number
}

/** How many completed sessions accumulate before one batched cursor write.
 *  The backfill cursor is a full read-modify-write global, so batching keeps
 *  the rewrite count at N/batch instead of N (and shrinks the window in
 *  which a crash loses progress to "at most MARK_BATCH sessions replayed"). */
const MARK_BATCH = 32

/**
 * One in-memory fold state for ONE session: tracks the newest usage sample
 * per (turn, step) so a replayed log or a streaming-then-final pair never
 * double counts. The store is the durable side; this fold dedupes within a
 * single event pass (a session replay).
 */
export class UsageFold {
  private seen = new Map<string, UsageSample>()

  private keyOf(ev: UsageSessionEvent): string | null {
    const data = ev.data as UsageEventData
    if (typeof data?.turn !== 'number' || typeof data?.step !== 'number') return null
    // The dedupe key is the (turn, step) pair WITHIN this fold's session,
    // independent of the event type: a streaming usage sample and the final
    // assistant/message for the same call share one slot (the later report
    // replaces the earlier), matching dsh-token-meter's per-session usage
    // projection semantics.
    return `${data.turn}:${data.step}`
  }

  /** Fold one event. Returns the sample to persist, or null when the event
   *  carries no (new) usage or turn marker. */
  fold(ev: UsageSessionEvent): UsageSample | null {
    if (ev.type === 'turn/end') {
      // Every ended turn counts once (reasonix TurnDone parity): a turn ends
      // exactly once, so no dedupe key is needed. Failed turns end too, and
      // reasonix emits TurnDone regardless of the run's error.
      return { day: dayKey(ev.time), hour: hourKey(ev.time), inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, turn: true }
    }
    if (ev.type === 'step/start' || ev.type === 'llm/retry-started') {
      // Attribution note: agent-loop appends step/start BEFORE request/context
      // (core/agent-loop agent.ts), so the FIRST request marker of a fresh —
      // or subagent — session reaches the fold with no route known yet and is
      // recorded model-less (the store's "(unknown)" row). The REQUEST COUNT is
      // never lost; only the per-model slot of that one marker stays unknown.
      // One actual provider call. reasonix counts every provider call as a
      // request (usage.RequestCount, defaulting to 1) — including calls that
      // fail and report no tokens. DSH's TokenUsage has no RequestCount field,
      // so requests are derived from the call boundaries: `step/start` opens
      // exactly one model call ("one model call plus the tool executions it
      // requested"), and `llm/retry-started` marks each actually-started retry
      // of that call (a scheduled-but-cancelled retry never reaches -started).
      // The marker carries no tokens; the store counts it as one request.
      return {
        day: dayKey(ev.time),
        hour: hourKey(ev.time),
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        request: true,
      }
    }
    // `assistant/chunk` only exists on DSH <= 0.1.2 (streaming usage sample);
    // 0.1.3+ logs attempts as `assistant/attempt` (no usage) and the final
    // `assistant/message` stays authoritative. Kept as a dead branch for rc.1.
    if (ev.type === 'assistant/chunk') {
      const data = ev.data as AssistantChunkData
      const usage = data.chunk?.type === 'usage' ? data.chunk.usage : undefined
      return usage ? this.replaceSample(ev, usage) : null
    }
    if (ev.type === 'assistant/message') {
      const data = ev.data as AssistantMessageData
      return data.usage ? this.replaceSample(ev, data.usage) : null
    }
    if (ev.type === 'compaction/summary') return this.compactionSample(ev)
    return null
  }

  private replaceSample(ev: UsageSessionEvent, usage: UsageEventData['usage']): UsageSample | null {
    const usage2 = usage
    if (!usage2) return null
    // A sample with nothing at all is noise; a pure-cache call (zero
    // uncached input AND zero output but real cache traffic) still counts —
    // its cacheRead/cacheWrite buckets are real provider-reported tokens.
    if (
      (usage2.inputTokens ?? 0)
      + (usage2.outputTokens ?? 0)
      + (usage2.cacheReadTokens ?? 0)
      + (usage2.cacheWriteTokens ?? 0)
      <= 0
    ) {
      return null
    }
    const key = this.keyOf(ev)
    const sample: UsageSample = {
      day: dayKey(ev.time),
      hour: hourKey(ev.time),
      inputTokens: usage2.inputTokens,
      outputTokens: usage2.outputTokens,
      cacheReadTokens: usage2.cacheReadTokens ?? 0,
      cacheWriteTokens: usage2.cacheWriteTokens ?? 0,
    }
    if (key === null) {
      // No (turn, step) marker: every emission counts (no dedupe slot). The
      // shipped adapters always stamp both on usage events, so this path is
      // a defensive tail, not a live double-count source. ponytail: a
      // synthetic key (e.g. by time+usage hash) could dedupe it if an
      // adapter ever reports usage without turn/step.
      return sample
    }
    const prev = this.seen.get(key)
    // Track the newest report internally either way; the fold must NEVER
    // mutate an object the store already received.
    this.seen.set(key, sample)
    if (prev) {
      // Duplicate report for a known (turn, step): swallow it. The shipped
      // adapters emit the identical TokenUsage on the streaming chunk and
      // the final message (llm-deepseek yields one `pendingUsage` at DONE;
      // llm-pi-ai only on done/error), so first == last observationally.
      // ponytail: true last-wins would need store-side delta corrections
      // keyed by (session, turn, step); add them only if an adapter ever
      // reports differing values for one call.
      return null
    }
    // First emission: hand the store its own copy. The internal object stays
    // fold-owned — mutating it on a later duplicate would rewrite the sample
    // already sitting in the store's write path through the shared reference.
    return { ...sample }
  }

  /**
   * Fold one `compaction/summary` — the one place a provider call's usage
   * reaches the log OUTSIDE the agent loop. The summarization call produces no
   * `assistant/message` (its summary enters the surface as a `user/message`,
   * which carries no usage), so this event is the only record of that call and
   * the only source for its tokens. Two consequences:
   *
   * - The sample carries tokens AND the request marker. The marker is not
   *   redundant here: nothing else counts this call as a request, because no
   *   `step/start` opened it. (A plain token sample leaves the marker unset.)
   * - The event names the route that wrote the summary, and that route is
   *   authoritative — there is no step, and often no session route at all, to
   *   attribute the call to. The collector must therefore NOT overwrite this
   *   sample's model with the session's last-known route.
   *
   * A summary with no `usage` still counts as one request (the call happened);
   * dedupe is by `compactionId`, since there is no (turn, step) slot to key by
   * and a replayed log reports the same summary once per replay.
   */
  private compactionSample(ev: UsageSessionEvent): UsageSample | null {
    const data = ev.data as CompactionSummaryData
    const id = data?.compactionId
    const key = typeof id === 'string' && id !== '' ? `compaction:${id}` : null
    if (key !== null && this.seen.has(key)) return null
    const usage = data?.usage
    const sample: UsageSample = {
      day: dayKey(ev.time),
      hour: hourKey(ev.time),
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      cacheReadTokens: usage?.cacheReadTokens ?? 0,
      cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
      request: true,
    }
    const provider = data?.provider
    const model = data?.model
    if (typeof provider === 'string' && provider !== '' && typeof model === 'string' && model !== '') {
      sample.model = `${provider}/${model}`
    } else if (typeof model === 'string' && model !== '') {
      sample.model = model
    }
    if (key !== null) this.seen.set(key, sample)
    return { ...sample }
  }
}

/**
 * The collector: subscribes to live events and runs the one-time backfill.
 * Samples are folded into the durable store; per-session folds keep
 * replayed/duplicate reports from double counting without ever swallowing a
 * concurrent session's samples.
 */
export class UsageCollector {
  readonly status: CollectorStatus = {
    running: false,
    total: 0,
    done: 0,
    scannedSessions: 0,
    lastSessionId: undefined,
    error: undefined,
    recordFailures: 0,
  }
  /** One fold bucket per live session id: (turn, step) dedupe keys are
   *  session-scoped, so concurrent sessions never collide. */
  private folds = new Map<string, UsageFold>()
  /** Per-session last-seen request route ("provider/model" or bare model).
   *  `request/context` only logs on route CHANGES, so each session carries
   *  its own last-known route for attributing subsequent usage samples. */
  private routes = new Map<string, string>()
  private started = false
  /** Live session ids already written (or queued) into the backfill cursor
   *  this boot — one entry per session, not per event. */
  private liveMarked = new Set<string>()
  /** Coalescing buffer for cursor writes: a burst of first events flushes as
   *  one markLiveSequences call instead of one global rewrite per session.
   *  Value = the first observed seq (-1 sentinel when unknown). */
  private liveMarkBuffer = new Map<string, number>()
  private liveMarkFlushScheduled = false

  constructor(
    private ctx: Context,
    private store: UsageStore,
    private options: CollectorOptions = {},
  ) {}

  /** Extract a stable session id from a callback's session argument. */
  private static sessionIdOf(session: unknown): string {
    const id = (session as { id?: unknown } | null | undefined)?.id
    return typeof id === 'string' && id !== '' ? id : '(unknown-session)'
  }

  /** Canonical "provider/model" (or bare model) ref from a route shape. */
  private static refOf(rc: { provider?: string; model?: string } | undefined | null): string | undefined {
    if (!rc) return undefined
    if (rc.provider && rc.model) return `${rc.provider}/${rc.model}`
    return rc.model || undefined
  }

  /** The session's own route fold, read through the live Session object.
   *  `request/context` only lands in the log on route CHANGES, so a session
   *  that predates this collector (host restart, plugin reload) would never
   *  re-announce its route — the authoritative per-session fold is the only
   *  way to attribute such sessions instead of dropping their usage into
   *  "(unknown)". */
  private routeFor(sid: string): string | undefined {
    const known = this.routes.get(sid)
    if (known !== undefined) return known
    const sessions = (this.ctx as unknown as {
      sessions?: { get?(id: string): { requestContext?(): { provider?: string; model?: string } | undefined } | undefined }
    }).sessions
    const rc = sessions?.get?.(sid)?.requestContext?.()
    const ref = UsageCollector.refOf(rc)
    if (ref !== undefined) this.routes.set(sid, ref)
    return ref
  }

  private foldFor(sessionId: string): UsageFold {
    let fold = this.folds.get(sessionId)
    if (!fold) {
      fold = new UsageFold()
      this.folds.set(sessionId, fold)
    }
    return fold
  }

  /** Write a live session into the durable backfill cursor (coalesced per
   *  tick) together with the seq of its FIRST observed event. This is the
   *  restart-safety invariant, upgraded: `SessionStore.list()` only reports
   *  LIVE sessions, and the first-observed seq partitions the persisted log
   *  into [0, firstSeq) — which no live pass ever folded, so the next boot's
   *  backfill replays exactly that prefix to recover pre-attach history —
   *  and [firstSeq, ∞), which the live path owns. The sentinel -1 records
   *  "observed with an unknown boundary" and replays nothing (never risk a
   *  duplicate). */
  private markLiveSession(sessionId: string, firstSeq: number | undefined): void {
    if (sessionId === '(unknown-session)' || this.liveMarked.has(sessionId)) return
    this.liveMarked.add(sessionId)
    this.liveMarkBuffer.set(sessionId, typeof firstSeq === 'number' ? firstSeq : -1)
    if (this.liveMarkFlushScheduled) return
    this.liveMarkFlushScheduled = true
    queueMicrotask(() => {
      this.liveMarkFlushScheduled = false
      const batch = [...this.liveMarkBuffer.entries()]
      this.liveMarkBuffer.clear()
      // Same observational contract as record(): a degraded store must never
      // turn a cursor write into an unhandled rejection.
      if (batch.length > 0) {
        void this.store.markLiveSequences(batch).catch(() => { this.status.recordFailures++ })
        // The hour table keeps its own boundary pair; write it on the same
        // tick so the two never drift apart.
        void this.store.markHoursLiveSequences(batch).catch(() => { this.status.recordFailures++ })
      }
    })
  }

  /** Attach the live listeners (call once from apply). */
  start(): void {
    if (this.started) return
    this.started = true
    const ctx = this.ctx as unknown as CollectorContext
    if (typeof ctx.on !== 'function') {
      // A cordis Context always has `on`; the optional chaining below is
      // defensive. If it is ever missing, the LIVE path would die silently
      // while the backfill still works — surface that instead of hiding it.
      ctx.logger?.warn('[dsh-usage-statistics-panel] live session-event subscription unavailable (ctx.on missing); only the boot backfill will record usage')
    }
    ctx.on?.('session/event', (session: { id: string }, event: UsageSessionEvent) => {
      const sid = UsageCollector.sessionIdOf(session)
      this.markLiveSession(sid, typeof event?.seq === 'number' ? event.seq : undefined)
      if (event.type === 'request/context') {
        const data = event.data as RequestContextData
        if (data.provider && data.model) this.routes.set(sid, `${data.provider}/${data.model}`)
        else if (data.model) this.routes.set(sid, data.model)
      }
      // The message itself names the model that served THIS call (every
      // shipped adapter stamps message.source). It is authoritative for the
      // sample below AND refreshes the session's last-known route for later
      // chunk-borne samples, which carry no model of their own.
      let fromSource: string | undefined
      if (event.type === 'assistant/message') {
        fromSource = UsageCollector.refOf((event.data as AssistantMessageData).message?.source)
        if (fromSource !== undefined) this.routes.set(sid, fromSource)
      }
      const sample = this.foldFor(sid).fold(event)
      if (!sample) return
      // Turn markers carry no model attribution (the store lands them on the
      // synthetic "(turns)" row); everything else attributes to the event's
      // own source first, then this session's route (observed or seeded). A
      // sample that already named its own route (compaction/summary) keeps it:
      // the session route belongs to the agent loop's calls, not to a
      // summarization call the loop never made.
      if (!sample.turn && sample.model === undefined) sample.model = fromSource ?? this.routeFor(sid)
      // Recording is observational: a store refusal (degraded domain, disk
      // failure, ...) is counted, never allowed to escape as an unhandled
      // rejection — those take the whole host down.
      void this.store.record(sample).catch(() => {
        this.status.recordFailures++
      })
    })
    // Drop a disposed session's buckets so a long-running host does not
    // accumulate one small map entry per session forever.
    ctx.on?.('session/disposed', (session: { id: string }) => {
      const sid = UsageCollector.sessionIdOf(session)
      this.folds.delete(sid)
      this.routes.delete(sid)
    })
    // Auxiliary model calls that leave no usage in the session log. A session
    // title is generated through this context's `ctx.llm.stream()` with
    // `purpose: 'session-title'`; the call is billed like any other, but the
    // only event it logs is its REQUEST (`session/title-llm-request`), whose
    // response usage is discarded before it can reach a session event. The
    // waterfall is therefore the only place that usage is observable — and
    // because it is not in the log, it cannot be backfilled: a title call that
    // happens while this plugin is not running is lost for good.
    ctx.on?.('llm/stream', (options: LlmStreamOptions, next: () => AsyncIterable<LlmStreamChunk>) =>
      this.observeAuxiliaryCall(options, next))
  }

  /**
   * Wrap one `llm/stream` call at the waterfall. Every other call — the whole
   * agent loop, compaction — is returned UNWRAPPED (`next()` untouched), so
   * the hot path pays nothing for this subscription; only a `session-title`
   * call gets an observing wrapper.
   *
   * The wrapper's one rule: record what the call actually reported. Whether
   * the stream settles or is abandoned, `next()` has already been invoked, so
   * the call is one provider call — a timeout or a cancelled session does not
   * make it unobserved.
   */
  private observeAuxiliaryCall(
    options: LlmStreamOptions,
    next: () => AsyncIterable<LlmStreamChunk>,
  ): AsyncIterable<LlmStreamChunk> {
    if (options?.purpose !== 'session-title') return next()
    // Use the same start time for both buckets, even if the stream crosses midnight.
    const startedAt = Date.now()
    const model = UsageCollector.refOf({ provider: options.provider, model: options.model })
    return this.recordTitleCall(next(), dayKey(startedAt), hourKey(startedAt), model)
  }

  /**
   * Forward a title generation's stream while observing its usage, then
   * record the settled call as ONE sample carrying both its tokens and the
   * request marker.
   *
   * One sample, not two: the store's marker is orthogonal to its buckets, so
   * a single write states "this call happened and reported these tokens" —
   * the same shape the compaction path stores, and one write instead of two
   * against the same row.
   */
  private async *recordTitleCall(
    stream: AsyncIterable<LlmStreamChunk>,
    day: string,
    hour: string,
    model: string | undefined,
  ): AsyncIterable<LlmStreamChunk> {
    let usage: UsageEventData['usage'] | undefined
    try {
      for await (const chunk of stream) {
        // The LAST usage sample wins: adapters emit cumulative samples, and the
        // assembler's own contract is overwrite (see BlockAssembler.usage).
        if (chunk?.type === 'usage' && chunk.usage !== undefined) usage = chunk.usage
        yield chunk
      }
    } finally {
      // In a `finally` because a consumer can abandon the stream mid-flight:
      // session-title-llm checks its fused deadline signal inside its own loop
      // and throws on a timeout or a cancelled session, which returns this
      // generator at the suspended `yield` and would otherwise skip the
      // bookkeeping entirely — silently losing a call the provider already
      // billed. The call is one provider call whether or not it reported
      // tokens. Same observational contract as every other record: a degraded
      // store is counted, never allowed to escape as an unhandled rejection.
      // A consumer's failure still propagates; nothing here swallows it.
      void this.store.record({
        day,
        hour,
        model,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
        request: true,
      }).catch(() => { this.status.recordFailures++ })
    }
  }

  /** Whether a backfill is in progress or was completed. */
  get running(): boolean {
    return this.status.running
  }

  /** Run the one-time backfill: enumerate persisted sessions and replay each
   *  through its own fold. Idempotent — the cursor partitions every session's
   *  log exactly once across boots and live passes:
   *  - a session NOT in backfilledSessions replays up to its cursor boundary:
   *    FULLY when none is recorded (no live pass ever folded this log), only
   *    the PREFIX [0, boundary) when one is — including a STILL-LIVE session,
   *    whose post-boundary events the live path owns (a /reset watermark uses
   *    the same shape: everything below the wipe-time log length must be
   *    rebuilt from the log because the wipe destroyed it);
   *  - whatever the boundary, a fork-inherited prefix reported by the host
   *    (SessionInspection.inheritedEventCount, DSH >= 0.1.2-rc.1) is skipped:
   *    the child copied those events from its parent, whose own backfill
   *    already counted them;
   *  - a session already in backfilledSessions is NEVER replayed again: it
   *    lands there only after a clean replay of its full replayable range,
   *    so re-selecting it would double that range on every later boot;
   *  - a live session without a usable boundary is skipped (its events are
   *    owned by this boot's live pass — or it resumed mid-scan and our
   *    boundary snapshot is stale; stale absence must never widen a replay).
   *  Resolves early (mid-scan) when `signal` aborts — the fiber teardown
   *  path uses this so disposal does not leave a fire-and-forget scan
   *  writing behind it. */
  async backfill(persistence: UsageSessionPersistence, sessions: UsageSessionStore, signal?: AbortSignal): Promise<void> {
    await this.scan(persistence, sessions, signal, 'all')
  }

  /** The upgrade pass: replay every session the HOUR cursors have not seen,
   *  writing only the hour rows. The day table and its cursors stay
   *  untouched, so a user who upgraded never loses day history because a
   *  session log was pruned. */
  async backfillHours(persistence: UsageSessionPersistence, sessions: UsageSessionStore, signal?: AbortSignal): Promise<void> {
    await this.scan(persistence, sessions, signal, 'hours')
  }

  /** Shared replay engine behind {@link backfill} and {@link backfillHours}.
   *  `target` selects the cursor pair, the write function, and the cursor
   *  the completed sessions land in. */
  private async scan(
    persistence: UsageSessionPersistence,
    sessions: UsageSessionStore,
    signal: AbortSignal | undefined,
    target: 'all' | 'hours',
  ): Promise<void> {
    if (this.status.running) return
    if (signal?.aborted) return
    this.status.running = true
    this.status.error = undefined
    try {
      // Dual-path list: alpha (0.1.3+, incl. 0.1.5-alpha.1) exposes open()
      // and takes { signal }; rc.1 takes a bare signal and returns header
      // rows. Snapshots normalize to their inner header; malformed rows
      // are dropped, never crash.
      const useAlphaList = typeof persistence.open === 'function'
      const rawList = useAlphaList
        ? await persistence.list(signal === undefined ? undefined : { signal })
        : await persistence.list(signal as never)
      const headers = (rawList as Array<UsageSessionHeader | UsageSessionSnapshot>)
        .map((item) => {
          const snap = item as { header?: { id?: unknown } }
          if (snap !== null && typeof snap === 'object' && 'header' in snap && snap.header !== null && typeof snap.header === 'object' && typeof snap.header.id === 'string') return snap.header as UsageSessionHeader
          return item as UsageSessionHeader
        })
        .filter((h) => typeof h?.id === 'string' && h.id !== '')
      // The cursor keeps a reboot's backfill from re-folding sessions the
      // store already saw: the fold's replace semantics dedupe within one
      // pass only, so a full replay would double every counter. The hour
      // pass uses its own pair for the same reason.
      const seen = target === 'hours' ? await this.store.hoursSeenSessions() : await this.store.seenSessions()
      // A pass that starts with an empty day cursor is a first install or a
      // rebuild: it writes both tables, so its completion is also the moment
      // the hour history becomes complete. An upgrade pass starts with a full
      // day cursor and must NOT claim that.
      const dayCursorWasEmpty = seen.size === 0
      const liveSeq = target === 'hours' ? await this.store.hoursLiveSequences() : await this.store.liveSequences()
      // seen alone decides target selection: a session enters
      // backfilledSessions only after its whole replayable range was cleanly
      // folded, so selecting it again would multiply that range by the boot
      // count (the boundary bounds WHAT a not-yet-seen session may replay,
      // never WHETHER a seen one does).
      const targets = headers.filter((h) => !seen.has(h.id))
      this.status.total = targets.length
      this.status.done = 0
      const concurrency = this.options.backfillConcurrency ?? 4
      let next = 0
      const completed: string[] = []
      // Each target writes and marks its own surfaces: the upgrade pass must
      // not touch day rows (their cursors are already advanced) and must not
      // mark day sessions seen.
      const writeSample = target === 'hours'
        ? (sample: UsageSample): Promise<void> => this.store.recordHours(sample)
        : (sample: UsageSample): Promise<void> => this.store.record(sample)
      const flushCompleted = async (): Promise<void> => {
        if (completed.length === 0) return
        const batch = completed.splice(0, completed.length)
        if (target === 'hours') {
          await this.store.markHoursSeenSessions(batch)
          return
        }
        await this.store.markSeenSessions(batch)
        // `record()` above wrote both tables, so the hour cursor advances in
        // the same batch.
        await this.store.markHoursSeenSessions(batch)
      }
      const worker = async () => {
        for (;;) {
          if (signal?.aborted) return
          const i = next++
          if (i >= targets.length) return
          const header = targets[i]!
          this.status.lastSessionId = header.id
          const boundary = liveSeq.get(header.id)
          // Liveness recheck at replay time: the snapshot above ages as the
          // scan runs. A LIVE session is only safe to touch when its cursor
          // boundary is known and non-negative (prefix replay); otherwise
          // its events belong to the live path of this boot — or it resumed
          // mid-scan with a boundary written after our snapshot, and the
          // stale absence must not widen what we replay.
          const isLiveNow = sessions.list().some((s) => s.id === header.id)
          const liveOwnedWhole = isLiveNow && (boundary === undefined || boundary < 0)
          if (liveOwnedWhole) {
            this.status.done++
            continue
          }
          // Seq partition for everything below:
          // - no boundary recorded → no live pass ever folded this log →
          //   replay from scratch;
          // - negative sentinel (-1, observed with unknown boundary) →
          //   replay nothing rather than risk a duplicate;
          // - valid boundary N → replay exactly [0, N);
          // - a fork-inherited prefix [0, inheritedEventCount) is skipped
          //   separately in the loop (the parent session owns those events).
          const fromScratch = boundary === undefined
          const replayNothing = !fromScratch && boundary < 0
          const skipLiveOwned = (ev: UsageSessionEvent): boolean => {
            if (replayNothing) return true
            if (fromScratch) return false
            return typeof ev.seq === 'number' && ev.seq >= (boundary as number)
          }
          // One FRESH fold per session replay: (turn, step) keys are
          // session-scoped, so concurrent replays must never share a fold.
          const fold = new UsageFold()
          let route = ''
          try {
            // Dual-path read: alpha open()+paged read()+close() wins when
            // present (the only seam on 0.1.3+, `inspect` removed upstream);
            // rc.1 inspect() is the fallback. Both yield the same
            // (events, inheritedCut) pair for the shared fold below.
            let sessionEvents: readonly UsageSessionEvent[]
            let inheritedCut: number
            if (typeof persistence.open === 'function') {
              const handle = await persistence.open(header.id, 'read', signal === undefined ? undefined : { signal })
              try {
                const cut = handle.inheritedEventCount
                inheritedCut = typeof cut === 'number' && Number.isSafeInteger(cut) && cut >= 0 ? cut : 0
                const collected: UsageSessionEvent[] = []
                let offset = 0
                const PAGE = 500
                for (;;) {
                  if (signal?.aborted) return
                  const slice = await handle.read(offset, PAGE, signal === undefined ? undefined : { signal })
                  const page = ((slice && slice.events) ? slice.events : []) as readonly UsageSessionEvent[]
                  if (page.length === 0) break
                  for (const ev of page) collected.push(ev)
                  offset += page.length
                }
                sessionEvents = collected
              } finally {
                await handle.close().catch(() => {})
              }
            } else if (typeof persistence.inspect === 'function') {
              const inspection = await persistence.inspect(header.id, signal)
              // Fork-inherited cut (DSH >= 0.1.2-rc.1): a forked child keeps
              // parent-copied prefix; parent backfill owns it, skip here.
              inheritedCut = inspection.inheritedEventCount ?? 0
              sessionEvents = inspection.events
            } else {
              throw new Error('no readable persistence seam (need open or inspect)')
            }
            for (const ev of sessionEvents) {
              if (signal?.aborted) return
              if (skipLiveOwned(ev)) continue
              if (inheritedCut > 0 && typeof ev.seq === 'number' && ev.seq < inheritedCut) continue
              if (ev.type === 'request/context') {
                const data = ev.data as RequestContextData
                if (data.provider && data.model) route = `${data.provider}/${data.model}`
                else if (data.model) route = data.model
              } else if (ev.type === 'assistant/message') {
                // The message's own source names the model that served that
                // call — authoritative even when request/context is missing
                // from old logs. It also refreshes last-known route for any
                // following chunk-borne samples.
                const ref = UsageCollector.refOf((ev.data as AssistantMessageData).message?.source)
                if (ref !== undefined) route = ref
              }
              const sample = fold.fold(ev)
              if (sample) {
                // Same rule as the live path: a sample that named its own
                // route (compaction/summary) is not re-attributed to the
                // session's agent-loop route.
                if (!sample.turn && sample.model === undefined) sample.model = route || undefined
                await writeSample(sample)
              }
            }
            // Mark only after a clean replay, so a failed session retries on
            // the next boot instead of being silently skipped forever.
            completed.push(header.id)
            if (completed.length >= MARK_BATCH) await flushCompleted()
            this.status.scannedSessions++
          } catch (err) {
            // A single unreadable session must not abort the whole backfill.
            this.status.error = `session ${header.id}: ${err instanceof Error ? err.message : String(err)}`
          } finally {
            this.status.done++
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, worker))
      await flushCompleted()
      // Claim the hour history only when this pass covered what it set out
      // to cover. A first install / rebuild starts with an empty day cursor
      // and double-writes; the upgrade pass is the hour pass itself. An
      // aborted or erroring scan leaves the flag off, and the seen sets make
      // the retry exact.
      const hourPassCompleted = target === 'hours' || dayCursorWasEmpty
      if (hourPassCompleted && !signal?.aborted && this.status.error === undefined) {
        await this.store.markHoursReady()
      }
    } finally {
      this.status.running = false
    }
  }
}
