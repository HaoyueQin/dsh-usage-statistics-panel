/**
 * The merged model view's fingerprint function. The panel keeps the raw
 * `provider/model` rows intact everywhere else, so the folding rules pinned
 * here are the only place a cross-provider identity is assumed.
 */
import { describe, expect, it } from 'vitest'
import { modelFingerprintOf } from '../src/client/format.ts'

describe('modelFingerprintOf', () => {
  it('drops the provider prefix', () => {
    expect(modelFingerprintOf('deepseek-official/deepseek-flash')).toBe('deepseek-flash')
    expect(modelFingerprintOf('qodercn/qmodel_38max')).toBe('qmodel_38max')
  })

  it('drops a gateway routing namespace before the model name', () => {
    expect(modelFingerprintOf('magpie/workbuddy-ai/deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash')
    expect(modelFingerprintOf('our-free-model/z-ai/glm-5.3')).toBe('glm-5.3')
  })

  it('keeps a bare model name unchanged', () => {
    expect(modelFingerprintOf('deepseek-flash')).toBe('deepseek-flash')
    expect(modelFingerprintOf('(unknown)')).toBe('(unknown)')
  })

  it('keeps DeepSeek generations and dated build suffixes distinct', () => {
    expect(modelFingerprintOf('dsh-api-free/deepseek-v4.1-flash')).toBe('deepseek-v4.1-flash')
    expect(modelFingerprintOf('dsh-api-dsh/deepseek-v4.1-flash-1017')).toBe('deepseek-v4.1-flash-1017')
    expect(modelFingerprintOf('jiyuanlvdong/deepseek-v4.1-flash-1214')).toBe('deepseek-v4.1-flash-1214')
    expect(modelFingerprintOf('vendor/deepseek-v5.2-chat')).toBe('deepseek-v5.2-chat')
    expect(modelFingerprintOf('vendor/model-20261017')).toBe('model-20261017')
  })

  it('folds only a trailing -free edition tag', () => {
    expect(modelFingerprintOf('our-free-model/deepseek-v4.1-flash-free')).toBe('deepseek-v4.1-flash')
    expect(modelFingerprintOf('our-free-model/z-ai/glm-5.3-free')).toBe('glm-5.3')
  })

  it('leaves unrelated models alone', () => {
    expect(modelFingerprintOf('uuapi/gpt-6-sol')).toBe('gpt-6-sol')
    expect(modelFingerprintOf('uu-api/gpt-6.1-sol')).toBe('gpt-6.1-sol')
    expect(modelFingerprintOf('onetime-day/kimi-k3.1-pro')).toBe('kimi-k3.1-pro')
    expect(modelFingerprintOf('qodercn/auto')).toBe('auto')
  })

  it('is idempotent, including routed refs', () => {
    const once = modelFingerprintOf('our-free-model/deepseek-v4.1-flash-free')
    expect(modelFingerprintOf(once)).toBe(once)
    const routed = modelFingerprintOf('magpie/workbuddy-ai/deepseek-v4.1-flash')
    expect(modelFingerprintOf(routed)).toBe(routed)
  })
})
