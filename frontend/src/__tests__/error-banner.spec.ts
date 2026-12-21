import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ErrorBanner from '../components/ErrorBanner.vue'
import type { ChatError } from '../stores/chat'

function mountBanner(error: ChatError) {
  return mount(ErrorBanner, { props: { error } })
}

describe('ErrorBanner', () => {
  it('retryable 显示重试按钮并 emit retry', async () => {
    const wrapper = mountBanner({ code: 'rate_limited', message: '请求过于频繁，请稍后再试', retryable: true })
    const retry = wrapper.findAll('button').find((b) => b.text() === '重试')!
    await retry.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
    expect(mountBanner({ code: 'upstream_error', message: 'x', retryable: false }).text()).not.toContain('重试')
  })

  it('invalid_key 显示重新填写 Key 并 emit change-key', async () => {
    const wrapper = mountBanner({ code: 'invalid_key', message: 'API Key 无效，请重新填写', retryable: false })
    const btn = wrapper.findAll('button').find((b) => b.text() === '重新填写 Key')!
    await btn.trigger('click')
    expect(wrapper.emitted('change-key')).toHaveLength(1)
  })

  it('insufficient_balance 显示去充值链接', () => {
    const wrapper = mountBanner({
      code: 'insufficient_balance',
      message: '账户余额不足，请前往 DeepSeek 平台充值',
      retryable: false,
      topUpUrl: 'https://platform.deepseek.com/top_up',
    })
    const link = wrapper.find('a')
    expect(link.text()).toBe('去充值')
    expect(link.attributes('href')).toBe('https://platform.deepseek.com/top_up')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener')
  })

  it('始终显示错误消息', () => {
    expect(mountBanner({ code: 'context_length', message: '对话太长，请新建会话', retryable: true }).text()).toContain('对话太长，请新建会话')
  })
})
