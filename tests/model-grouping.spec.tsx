/**
 * The model dimension's two grouping modes. "By source" (default) keeps the
 * host's raw `provider/model` rows and the provider section; "By model" folds
 * equal model names together while the lower block becomes a model →
 * provider breakdown. The preference is persisted in localStorage.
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
  topModel: 'deepseek-official/deepseek-v4.1-flash',
  topProvider: 'deepseek-official',
  granularity: 'day',
  daily: [
    {
      day: '2026-08-01',
      total: 1000,
      byModel: {
        'deepseek-official/deepseek-v4.1-flash': 600,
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
    { model: 'deepseek-official/deepseek-v4.1-flash', provider: 'deepseek-official', tokens: 600, percent: 60 },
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

function headingTexts(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('h3')).map((el) => el.textContent ?? '')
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

function groupButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === label)
  if (button === undefined) throw new Error(`button ${label} missing`)
  return button as HTMLButtonElement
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
      'deepseek-v4.1-flash',
      'deepseek-v4.1-flash',
      'qmodel_38max',
    ])
    expect(headingTexts(container)).toContain('providerUsage')
    expect(headingTexts(container)).not.toContain('modelUsageByProvider')
  })

  it('folds equal model names from different providers and keeps the numbers', async () => {
    const container = await renderPanel()
    fireEvent.click(groupButton(container, 'groupByModel'))

    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual([
      'deepseek-v4.1-flash',
      'qmodel_38max',
    ]))
    const merged = sectionByTitle(container, 'modelUsage')
    const mergedRow = Array.from(merged.querySelectorAll('ul[class*="modelList"] > li[class*="modelRow"]'))
      .find((el) => el.querySelector('[class*="modelName"]')?.textContent === 'deepseek-v4.1-flash')!
    expect(subtitles(merged)).toContain('sources:2')
    expect(mergedRow.querySelector('[class*="modelTokens"]')?.textContent).toBe('900')
    expect(mergedRow.querySelector('[class*="modelPct"]')?.textContent).toBe('90.0%')
    expect(legendTexts(container)).toEqual(['deepseek-v4.1-flash', 'qmodel_38max', 'hitRateLegend'])
    const cards = container.querySelectorAll('[data-dsh-usage-glass="card"]')
    expect(cards[cards.length - 1]?.textContent).toContain('deepseek-v4.1-flash')
    expect(cards[cards.length - 1]?.textContent).toContain('sources:2')
    expect(groupButton(container, 'groupByModel').getAttribute('aria-pressed')).toBe('true')
    expect(groupButton(container, 'groupBySource').getAttribute('aria-pressed')).toBe('false')
    expect(window.localStorage.getItem(GROUPING_KEY)).toBe('model')
  })

  it('lists every raw source and token count in the merged segment tooltip', async () => {
    const container = await renderPanel()
    fireEvent.click(groupButton(container, 'groupByModel'))

    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual([
      'deepseek-v4.1-flash',
      'qmodel_38max',
    ]))
    const segment = container.querySelector('svg[aria-label="modelUsage"] [role="img"][aria-label]')!
    fireEvent.focus(segment)
    await waitFor(() => {
      const tip = Array.from(document.body.querySelectorAll('[role="tooltip"]'))
        .find((el) => el.textContent?.includes('deepseek-official/deepseek-v4.1-flash'))
      expect(tip).toBeDefined()
      expect(tip?.textContent).toContain('dsh-api-free/deepseek-v4.1-flash: 300')
      expect(tip?.textContent).toContain('900')
    })
  })

  it('keeps DeepSeek generations and dated builds distinct while stripping router namespaces', async () => {
    const models: UsageStatsRange['models'] = [
      { model: 'jiyuanlvdong/deepseek-v4.1-flash-1214', provider: 'jiyuanlvdong', tokens: 500, percent: 50 },
      { model: 'jiyuanlvdong/deepseek-v4.1-flash-1017', provider: 'jiyuanlvdong', tokens: 300, percent: 30 },
      { model: 'magpie/workbuddy-ai/deepseek-v4.1-flash', provider: 'magpie', tokens: 200, percent: 20 },
    ]
    stubFetch({
      ...range,
      tokens: 1000,
      topModel: models[0]!.model,
      topProvider: 'jiyuanlvdong',
      daily: [],
      models,
      providers: [
        { provider: 'jiyuanlvdong', tokens: 800, percent: 80 },
        { provider: 'magpie', tokens: 200, percent: 20 },
      ],
    })
    const container = await renderPanel()
    fireEvent.click(groupButton(container, 'groupByModel'))

    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toEqual([
      'deepseek-v4.1-flash-1214',
      'deepseek-v4.1-flash-1017',
      'deepseek-v4.1-flash',
    ]))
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

  it('replaces the provider section with a per-model provider breakdown in by-model view', async () => {
    window.localStorage.setItem(GROUPING_KEY, 'model')
    const container = await renderPanel()
    expect(headingTexts(container)).toContain('modelUsageByProvider')
    expect(headingTexts(container)).not.toContain('providerUsage')

    const breakdown = sectionByTitle(container, 'modelUsageByProvider')
    expect(modelRows(breakdown)).toEqual(['deepseek-v4.1-flash', 'qmodel_38max'])
    expect(breakdown.querySelector('svg[aria-label="modelUsageByProvider"]')).not.toBeNull()

    const firstToggle = breakdown.querySelector('button[aria-expanded]')!
    expect(firstToggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(firstToggle)
    await waitFor(() => expect(firstToggle.getAttribute('aria-expanded')).toBe('true'))
    const opened = breakdown.querySelector('[class*="modelOtherOpen"]')
    expect(opened).not.toBeNull()
    expect(Array.from(opened!.querySelectorAll('li')).map((el) => el.querySelector('[class*="modelName"]')?.textContent))
      .toEqual(['deepseek-official', 'dsh-api-free'])
    expect(opened!.textContent).toContain('600')
    expect(opened!.textContent).toContain('300')
  })

  it('keeps the provider section in the source view', async () => {
    const container = await renderPanel()
    const providers = sectionByTitle(container, 'providerUsage')
    expect(providerRows(providers)).toEqual(['deepseek-official', 'dsh-api-free', 'qodercn'])
  })

  it('marks the model-grouping group as a glass surface', async () => {
    const container = await renderPanel()
    const group = container.querySelector('[role="group"][aria-label="groupBy"]')
    expect(group?.getAttribute('data-dsh-usage-glass')).toBe('group')
  })

  it('switching back restores the per-source rows and provider section', async () => {
    window.localStorage.setItem(GROUPING_KEY, 'model')
    const container = await renderPanel()
    fireEvent.click(groupButton(container, 'groupBySource'))
    await waitFor(() => expect(modelRows(sectionByTitle(container, 'modelUsage'))).toHaveLength(3))
    expect(headingTexts(container)).toContain('providerUsage')
    expect(headingTexts(container)).not.toContain('modelUsageByProvider')
  })
})
