/**
 * The model dimension's two grouping modes. "By source" (default) keeps the
 * host's raw `provider/model` rows; "By model" folds rows that share a
 * fingerprint together while the provider section stays per-source, so the
 * source view is never lost. The preference is persisted in localStorage.
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { UsageStatsSection, type UsageStatsSectionProps } from '../src/client/index.tsx'
import type { UsageStatsRange } from '../src/wire.ts'

const GROUPING_KEY = 'dsh-usage.grouping'

/** Translates the key and appends the interpolation payload, so a row's
 *  "N sources" subtitle is assertable. */
const t = ((key: string, params?: Record<string, unknown>) =>
  params && 'n' in params ? `${key}:${String(params.n)}` : key) as unknown as UsageStatsSectionProps['t']

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Two providers serving the same model, plus one unrelated model. */
const range: UsageStatsRange = {
  from: '2026-08-01',
  to: '2026-08-24',
  tokens: 1000,
  requests: 4,
  turns: 2,
  cacheHit: 100,
  cacheMiss: 50,
  activeDays: 2,
  topModel: 'deepseek-official/deepseek-flash',
  topProvider: 'deepseek-official',
  granularity: 'day',
  daily: [
    {
      day: '2026-08-01',
      total: 1000,
      byModel: {
        'deepseek-official/deepseek-flash': 600,
        'dsh-api-free/deepseek-v4.1-flash': 300,
        'qodercn/qmodel_38max': 100,
      },
      byProvider: { 'deepseek-official': 600, 'dsh-api-free': 300, qodercn: 100 },
      requests: 4,
      turns: 2,
      cacheHit: 100,
      cacheMiss: 50,
    },
  ],
  models: [
    { model: 'deepseek-official/deepseek-flash', provider: 'deepseek-official', tokens: 600, percent: 60 },
    { model: 'dsh-api-free/deepseek-v4.1-flash', provider: 'dsh-api-free', tokens: 300, percent: 30 },
    { model: 'qodercn/qmodel_38max', provider: 'qodercn', tokens: 100, percent: 10 },
  ],
  providers: [
    { provider: 'deepseek-official', tokens: 600, percent: 60 },
    { provider: 'dsh-api-free', tokens: 300, percent: 30 },
    { provider: 'qodercn', tokens: 100, percent: 10 },
  ],
}

function stubFetch(value: UsageStatsRange): void {
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true, value }),
  } as unknown as Response)))
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  window.localStorage.clear()
  stubFetch(range)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

function sectionByTitle(container: HTMLElement, title: string): HTMLElement {
  const section = Array.from(container.querySelectorAll('section'))
    .find((el) => el.querySelector('h3')?.textContent === title)
  if (section === undefined || section === null) throw new Error(`section ${title} missing`)
  return section as HTMLElement
}

function modelRows(section: HTMLElement): string[] {
  return Array.from(section.querySelectorAll('ul[class*="modelList"] > li[class*="modelRow"]'))
    .map((el) => el.querySelector('[class*="modelName"]')?.textContent ?? '')
}

function providerRows(section: HTMLElement): string[] {
  const list = section.querySelector('ul[class*="modelList"]')
  if (list === null) throw new Error('provider list missing')
  return Array.from(list.children)
    .filter((el) => !el.className.includes('modelOther'))
    .map((el) => el.querySelector('[class*="modelName"]')?.textContent ?? '')
}

function subtitles(section: HTMLElement): string[] {
  return Array.from(section.querySelectorAll('[class*="modelProvider"]')).map((el) => el.textContent ?? '')
}

function legendTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('span[class*="legendItem"]')).map((el) => el.textContent ?? '')
}

async function renderPanel(): Promise<HTMLElement> {
  const { container } = render(<UsageStatsSection {...({ t } as UsageStatsSectionProps)} />)
  await waitFor(() => expect(container.querySelector('section')).not.toBeNull())
  return container
}

describe('model grouping', () => {
  it('groups raw provider/model refs by source by default', async () => {
    const container = await renderPanel()
    expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual([
      'deepseek-flash',
      'deepseek-v4.1-flash',
      'qmodel_38max',
    ])
  })

  it('folds the same model from different providers into one row', async () => {
    const container = await renderPanel()
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'groupByModel')!)

    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual([
      'deepseek-flash',
      'qmodel_38max',
    ]))
    const merged = sectionByTitle(container, 'modelUsage')
    const mergedRow = Array.from(merged.querySelectorAll('ul[class*="modelList"] > li[class*="modelRow"]'))
      .find((el) => el.querySelector('[class*="modelName"]')?.textContent === 'deepseek-flash')!
    expect(subtitles(merged)).toContain('sources:2')
    expect(mergedRow.querySelector('[class*="modelTokens"]')?.textContent).toBe('900')
    expect(mergedRow.querySelector('[class*="modelPct"]')?.textContent).toBe('90.0%')
    expect(legendTexts(container)).toEqual(['deepseek-flash', 'qmodel_38max', 'hitRateLegend'])
    const cards = container.querySelectorAll('[data-dsh-usage-glass="card"]')
    expect(cards[cards.length - 1]?.textContent).toContain('deepseek-flash')
    expect(cards[cards.length - 1]?.textContent).toContain('sources:2')
    expect(window.localStorage.getItem(GROUPING_KEY)).toBe('model')
  })

  it('lists every raw source and token count in the merged segment tooltip', async () => {
    const container = await renderPanel()
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'groupByModel')!)

    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual([
      'deepseek-flash',
      'qmodel_38max',
    ]))
    const segment = container.querySelector('svg[aria-label="modelUsage"] [role="img"][aria-label]')!
    fireEvent.focus(segment)
    await waitFor(() => {
      const tip = Array.from(document.body.querySelectorAll('[role="tooltip"]'))
        .find((el) => el.textContent?.includes('deepseek-official/deepseek-flash'))
      expect(tip).toBeDefined()
      expect(tip?.textContent).toContain('dsh-api-free/deepseek-v4.1-flash: 300')
      expect(tip?.textContent).toContain('900')
    })
  })

  it('keeps an inner namespace in merged labels instead of cutting a second slash', async () => {
    const nested: UsageStatsRange = {
      ...range,
      tokens: 200,
      topModel: 'magpie/workbuddy-ai/deepseek-v4.1-flash',
      topProvider: 'magpie',
      daily: [
        {
          day: '2026-08-01',
          total: 200,
          byModel: {
            'magpie/workbuddy-ai/deepseek-v4.1-flash': 120,
            'deepseek-official/deepseek-v4.1-flash': 80,
          },
          byProvider: { magpie: 120, 'deepseek-official': 80 },
          requests: 2,
          turns: 1,
          cacheHit: 100,
          cacheMiss: 50,
        },
      ],
      models: [
        { model: 'magpie/workbuddy-ai/deepseek-v4.1-flash', provider: 'magpie', tokens: 120, percent: 60 },
        { model: 'deepseek-official/deepseek-v4.1-flash', provider: 'deepseek-official', tokens: 80, percent: 40 },
      ],
      providers: [
        { provider: 'magpie', tokens: 120, percent: 60 },
        { provider: 'deepseek-official', tokens: 80, percent: 40 },
      ],
    }
    stubFetch(nested)
    const container = await renderPanel()
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'groupByModel')!)

    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual([
      'workbuddy-ai/deepseek-v4.1-flash',
      'deepseek-flash',
    ]))
    expect(legendTexts(container)).toEqual([
      'workbuddy-ai/deepseek-v4.1-flash',
      'deepseek-flash',
      'hitRateLegend',
    ])
    const cards = container.querySelectorAll('[data-dsh-usage-glass="card"]')
    expect(cards[cards.length - 1]?.textContent).toContain('workbuddy-ai/deepseek-v4.1-flash')
  })

  it('shows the raw sources inline when a merged model falls into Other', async () => {
    const models: UsageStatsRange['models'] = Array.from({ length: 10 }, (_, i) => ({
      model: `p/single-${i}`,
      provider: 'p',
      tokens: 1000 - i * 50,
      percent: 0,
    }))
    models.push(
      { model: 'pa/deepseek-v4.1-flash', provider: 'pa', tokens: 60, percent: 0 },
      { model: 'pb/deepseek-v4.1-flash', provider: 'pb', tokens: 40, percent: 0 },
    )
    stubFetch({
      ...range,
      tokens: 7850,
      topModel: 'p/single-0',
      topProvider: 'p',
      daily: [],
      models,
      providers: [
        { provider: 'p', tokens: 7750, percent: 98.7 },
        { provider: 'pa', tokens: 60, percent: 0.8 },
        { provider: 'pb', tokens: 40, percent: 0.5 },
      ],
    })
    window.localStorage.setItem(GROUPING_KEY, 'model')
    const container = await renderPanel()
    const merged = sectionByTitle(container, 'modelUsage')
    expect(modelRows(merged)).toEqual([...Array.from({ length: 10 }, (_, i) => `single-${i}`), 'other'])

    const otherRow = Array.from(merged.querySelectorAll('ul[class*="modelList"] > li[class*="modelRow"]'))
      .find((el) => el.querySelector('[class*="modelName"]')?.textContent === 'other')!
    fireEvent.click(otherRow.querySelector('button[aria-expanded]')!)
    await waitFor(() => expect(merged.querySelector('[class*="modelOtherOpen"]')).not.toBeNull())

    const sources = merged.querySelector('ul[class*="modelSources"]')
    expect(sources).not.toBeNull()
    expect(sources?.textContent).toContain('pa/deepseek-v4.1-flash')
    expect(sources?.textContent).toContain('pb/deepseek-v4.1-flash')
    expect(sources?.textContent).toContain('60')
    expect(sources?.textContent).toContain('40')
  })

  it('marks the model-grouping group as a glass surface', async () => {
    const container = await renderPanel()
    const group = container.querySelector('[role="group"][aria-label="groupBy"]')
    expect(group?.getAttribute('data-dsh-usage-glass')).toBe('group')
  })

  it('keeps the provider section per-source in the merged view', async () => {
    window.localStorage.setItem(GROUPING_KEY, 'model')
    const container = await renderPanel()
    const providers = sectionByTitle(container, 'providerUsage')
    expect(providerRows(providers)).toEqual(['deepseek-official', 'dsh-api-free', 'qodercn'])
    expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual(['deepseek-flash', 'qmodel_38max'])
  })

  it('switching back restores the per-source rows', async () => {
    window.localStorage.setItem(GROUPING_KEY, 'model')
    const container = await renderPanel()
    fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'groupBySource')!)
    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toHaveLength(3))
  })
})
