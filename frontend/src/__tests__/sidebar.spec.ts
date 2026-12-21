import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import Sidebar from '../components/Sidebar.vue'
import type { Conversation } from '../types'

const conv = (id: string, title: string): Conversation => ({ id, title, created_at: '', updated_at: '' })

function mountSidebar(props: Partial<{ conversations: Conversation[]; activeId: string | null; balance: { currency: string; total_balance: string }[] | null }> = {}) {
  return mount(Sidebar, {
    props: { conversations: [conv('c1', '对话一'), conv('c2', '对话二')], activeId: 'c1', balance: null, ...props },
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' } } },
  })
}

describe('Sidebar', () => {
  it('渲染会话、高亮当前项与余额', () => {
    const wrapper = mountSidebar({ balance: [{ currency: 'CNY', total_balance: '110.00' }] })
    expect(wrapper.text()).toContain('对话一')
    expect(wrapper.text()).toContain('对话二')
    expect(wrapper.findAll('li')[0].classes()).toContain('bg-gray-200')
    expect(wrapper.findAll('li')[1].classes()).not.toContain('bg-gray-200')
    expect(wrapper.text()).toContain('余额：CNY 110.00')
  })

  it('空列表显示暂无对话', () => {
    const wrapper = mountSidebar({ conversations: [], activeId: null })
    expect(wrapper.text()).toContain('暂无对话')
    expect(wrapper.text()).not.toContain('余额：')
  })

  it('新建对话与更换 Key 事件', async () => {
    const wrapper = mountSidebar()
    await wrapper.findAll('button').find((b) => b.text().includes('新建对话'))!.trigger('click')
    await wrapper.findAll('button').find((b) => b.text().includes('更换 API Key'))!.trigger('click')
    expect(wrapper.emitted('new')).toHaveLength(1)
    expect(wrapper.emitted('change-key')).toHaveLength(1)
  })

  it('重命名 Enter 提交 trim 后的标题', async () => {
    const wrapper = mountSidebar()
    await wrapper.find('button[title="重命名"]').trigger('click')
    const input = wrapper.find('li input')
    expect((input.element as HTMLInputElement).value).toBe('对话一')
    await input.setValue('  新标题 ')
    await input.trigger('keyup.enter')
    expect(wrapper.emitted('rename')).toEqual([['c1', '新标题']])
  })

  it('重命名 Esc 取消、空白不提交', async () => {
    const wrapper = mountSidebar()
    await wrapper.find('button[title="重命名"]').trigger('click')
    await wrapper.find('li input').trigger('keyup.esc')
    expect(wrapper.find('li input').exists()).toBe(false)
    expect(wrapper.emitted('rename')).toBeUndefined()
    await wrapper.find('button[title="重命名"]').trigger('click')
    await wrapper.find('li input').setValue('   ')
    await wrapper.find('li input').trigger('keyup.enter')
    expect(wrapper.emitted('rename')).toBeUndefined()
  })

  it('删除需 confirm 确认', async () => {
    const spy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const wrapper = mountSidebar()
    await wrapper.find('button[title="删除"]').trigger('click')
    expect(spy).toHaveBeenCalledWith('确定删除这个对话吗？')
    expect(wrapper.emitted('delete')).toEqual([['c1']])
    spy.mockReturnValue(false)
    await wrapper.find('button[title="删除"]').trigger('click')
    expect(wrapper.emitted('delete')).toHaveLength(1)
    spy.mockRestore()
  })
})
