import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '../lib/markdown'

describe('renderMarkdown', () => {
  it('渲染 Markdown、代码高亮与引用上标', () => {
    const html = renderMarkdown('**hi**\n\n```ts\nconst a=1\n```\n[[cite:1]]')
    expect(html).toContain('<strong>hi</strong>')
    expect(html).toContain('class="hljs')
    expect(html).toContain('<sup class="cite"')
    expect(html).toContain('data-cite="1"')
    expect(html).toContain('href="#src-1"')
  })

  it('净化恶意 HTML', () => {
    const html = renderMarkdown('<script>alert(1)</script><img src=x onerror=alert(2)>')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('onerror')
  })

  it('净化 javascript: 链接并保留正常链接', () => {
    const html = renderMarkdown('[x](https://e.com) [y](javascript:alert(1))')
    expect(html).toContain('href="https://e.com"')
    expect(html).not.toContain('javascript:')
  })

  it('多编号引用', () => {
    const html = renderMarkdown('[[cite:1,2]]')
    expect(html).toContain('data-cite="1"')
    expect(html).toContain('data-cite="2"')
  })
})
