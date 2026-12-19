import { describe, expect, it } from 'vitest'
import { extractSources, insertCitationMarkers, sourceCounts } from '../lib/citations'
import type { Citation, ToolEvent } from '../types'

function ann(start: number, end: number, url: string, title: string): Citation {
  return {
    type: 'url_citation',
    url_citation: { url, title, start_index: start, end_index: end },
  }
}

describe('insertCitationMarkers', () => {
  it('按 Unicode 码点插入，emoji 不错位', () => {
    const { text, refs } = insertCitationMarkers('😀你好世界', [ann(1, 3, 'https://a.com', 'A')], [])
    expect(text).toBe('😀你好[[cite:1]]世界')
    expect(refs).toEqual([{ index: 1, url: 'https://a.com', title: 'A' }])
  })

  it('两处不同 URL 依次编号', () => {
    const { text, refs } = insertCitationMarkers(
      'abcdef',
      [ann(0, 2, 'https://a.com', 'A'), ann(3, 5, 'https://b.com', 'B')],
      [],
    )
    expect(text).toBe('ab[[cite:1]]cde[[cite:2]]f')
    expect(refs.length).toBe(2)
    expect(refs.map((r) => r.index)).toEqual([1, 2])
  })

  it('同一 URL 复用编号', () => {
    const { text, refs } = insertCitationMarkers(
      'abcdef',
      [ann(0, 2, 'https://a.com', 'A'), ann(3, 5, 'https://a.com', 'A')],
      [],
    )
    expect(text).toBe('ab[[cite:1]]cde[[cite:1]]f')
    expect(refs.length).toBe(1)
  })

  it('同一 end 的不同 URL 合并标记', () => {
    const { text } = insertCitationMarkers(
      'abcd',
      [ann(0, 2, 'https://a.com', 'A'), ann(1, 2, 'https://b.com', 'B')],
      [],
    )
    expect(text).toContain('ab[[cite:1,2]]cd')
  })

  it('越界与 start >= end 的标注被跳过', () => {
    const { text, refs } = insertCitationMarkers(
      'abc',
      [
        ann(0, 99, 'https://a.com', 'A'),
        ann(2, 2, 'https://b.com', 'B'),
        ann(3, 1, 'https://c.com', 'C'),
      ],
      [],
    )
    expect(text).toBe('abc')
    expect(refs).toEqual([])
  })

  it('sources 中的标题优先于 annotation 标题', () => {
    const { refs } = insertCitationMarkers('abc', [ann(0, 1, 'https://a.com', '')], [
      { url: 'https://a.com', title: '站点标题' },
    ])
    expect(refs[0].title).toBe('站点标题')
  })
})

describe('extractSources', () => {
  it('按首次出现顺序去重，并包含 page', () => {
    const toolEvents: ToolEvent[] = [
      {
        type: 'call_completed',
        step: 1,
        call: 1,
        status: 'success',
        sources: [
          { url: 'https://a.com', title: 'A' },
          { url: 'https://b.com', title: 'B' },
        ],
      },
    ]
    const serverToolCalls = [
      {
        calls: [
          {
            sources: [{ url: 'https://a.com', title: 'A' }],
            page: { url: 'https://c.com', title: 'C' },
          },
        ],
      },
    ]
    const urls = extractSources(serverToolCalls, toolEvents).map((s) => s.url)
    expect(urls).toEqual(['https://a.com', 'https://b.com', 'https://c.com'])
  })
})

describe('sourceCounts', () => {
  it('统计搜索与读取网页次数', () => {
    const events: ToolEvent[] = [
      { type: 'call_completed', step: 1, sources: [{ url: 'https://a.com' }] },
      { type: 'call_completed', step: 2, sources: [{ url: 'https://b.com' }] },
      { type: 'call_completed', step: 3, page: { url: 'https://c.com', title: 'C' } },
    ]
    expect(sourceCounts(events)).toEqual({ searches: 2, pages: 1 })
  })
})

describe('extractSources / sourceCounts 对真实上游 server_tool_event 形状的兼容', () => {
  const callStarted = {
    type: 'call_started',
    step: 0,
    call: { index: 0, id: 'srvtoolu_s_00_x', type: 'deepseek_web_search', kind: 'search', action: { type: 'search', queries: ['北京 天气'] } },
  } as unknown as ToolEvent
  const callCompleted = {
    type: 'call_completed',
    step: 0,
    call: {
      index: 0,
      id: 'srvtoolu_s_00_x',
      status: 'completed',
      sources: [{ url: 'https://a.com', title: 'A', site_name: 'a.com' }],
    },
  } as unknown as ToolEvent

  it('extractSources 从嵌套在 call 对象里的 sources 收集来源', () => {
    const sources = extractSources([], [callStarted, callCompleted])
    expect(sources.map((s) => s.url)).toEqual(['https://a.com'])
  })

  it('sourceCounts 统计嵌套在 call 对象里的 call_completed', () => {
    expect(sourceCounts([callStarted, callCompleted])).toEqual({ searches: 1, pages: 0 })
  })
})
