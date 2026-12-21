import type { Citation, SourceItem, ToolEvent } from '../types'

export type SourceRef = { index: number; url: string; title: string }

type CallLike = {
  sources?: SourceItem[]
  page?: { url: string; title?: string }
}

type StepLike = { calls?: CallLike[] }

function addSource(map: Map<string, SourceItem>, item: SourceItem | undefined | null) {
  if (!item || typeof item.url !== 'string' || !item.url) return
  if (!map.has(item.url)) map.set(item.url, item)
}

type NestedCall = {
  index?: number
  id?: string
  status?: string
  action?: ToolEvent["action"]
  sources?: SourceItem[]
  page?: { url: string; title?: string }
  error?: { code?: string }
}

/**
 * 真实上游 server_tool_event 的 call 字段可能是嵌套对象：
 * {type:'call_started', step:0, call:{index:0, id:'...', action:{...}}}
 * 而 plan 的测试数据/类型是扁平数字 call:0 + 顶层 action/sources/page。
 * 这里统一归一化成扁平 ToolEvent，兼容两种形状。
 */
export function flattenToolEvent(ev: ToolEvent | null | undefined): ToolEvent | null {
  if (!ev || typeof ev !== "object") return null
  const raw = ev as ToolEvent & { call?: unknown }
  const call = raw.call
  if (call && typeof call === "object") {
    const c = call as NestedCall
    const flat: ToolEvent = { ...raw, call: typeof c.index === "number" ? c.index : undefined }
    if (flat.action === undefined && c.action) flat.action = c.action
    if (flat.sources === undefined && Array.isArray(c.sources)) flat.sources = c.sources
    if (flat.page === undefined && c.page) flat.page = c.page
    if (flat.error === undefined && c.error) flat.error = c.error
    if (flat.status === undefined && typeof c.status === "string") flat.status = c.status
    return flat
  }
  return raw
}

export function extractSources(serverToolCalls: unknown[], toolEvents: ToolEvent[]): SourceItem[] {
  const collected = new Map<string, SourceItem>()

  for (const rawEv of toolEvents) {
    const ev = flattenToolEvent(rawEv)
    if (ev?.type === 'call_completed' && Array.isArray(ev.sources)) {
      for (const s of ev.sources) addSource(collected, s)
    }
  }
  for (const rawStep of serverToolCalls) {
    const step = rawStep as StepLike | null
    if (!step || !Array.isArray(step.calls)) continue
    for (const call of step.calls) {
      if (call && Array.isArray(call.sources)) {
        for (const s of call.sources) addSource(collected, s)
      }
    }
  }
  for (const rawEv of toolEvents) {
    const ev = flattenToolEvent(rawEv)
    if (ev?.type === 'call_completed' && ev.page) {
      addSource(collected, { url: ev.page.url, title: ev.page.title })
    }
  }
  for (const rawStep of serverToolCalls) {
    const step = rawStep as StepLike | null
    if (!step || !Array.isArray(step.calls)) continue
    for (const call of step.calls) {
      if (call?.page) addSource(collected, { url: call.page.url, title: call.page.title })
    }
  }

  return Array.from(collected.values())
}

export function insertCitationMarkers(
  content: string,
  annotations: Citation[],
  sources: SourceItem[],
): { text: string; refs: SourceRef[] } {
  const cps = Array.from(content)
  const valid = annotations
    .map((a) => a?.url_citation)
    .filter(
      (c): c is Citation['url_citation'] =>
        !!c &&
        typeof c.url === 'string' &&
        c.url.length > 0 &&
        typeof c.start_index === 'number' &&
        typeof c.end_index === 'number' &&
        c.start_index >= 0 &&
        c.start_index < c.end_index &&
        c.end_index <= cps.length,
    )
    .sort((a, b) => a.end_index - b.end_index || a.start_index - b.start_index)

  const sourceTitles = new Map<string, string>()
  for (const s of sources) {
    if (s?.url && s.title) sourceTitles.set(s.url, s.title)
  }

  const urlToIndex = new Map<string, number>()
  const refs: SourceRef[] = []
  const groups: { end: number; indexes: number[] }[] = []

  for (const c of valid) {
    let index = urlToIndex.get(c.url)
    if (index === undefined) {
      index = refs.length + 1
      urlToIndex.set(c.url, index)
      refs.push({ index, url: c.url, title: sourceTitles.get(c.url) ?? c.title ?? '' })
    }
    const last = groups[groups.length - 1]
    if (last && last.end === c.end_index) {
      if (!last.indexes.includes(index)) last.indexes.push(index)
    } else {
      groups.push({ end: c.end_index, indexes: [index] })
    }
  }

  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i]
    cps.splice(g.end, 0, `[[cite:${g.indexes.join(',')}]]`)
  }

  return { text: cps.join(''), refs }
}

export function sourceCounts(events: ToolEvent[]): { searches: number; pages: number } {
  let searches = 0
  let pages = 0
  for (const rawEv of events) {
    const ev = flattenToolEvent(rawEv)
    if (ev?.type !== 'call_completed') continue
    if (ev.sources?.length) searches++
    if (ev.page) pages++
  }
  return { searches, pages }
}

type ToolCallItem = { index?: number; [key: string]: unknown }

type ServerToolCallStep = {
  index?: number
  calls?: ToolCallItem[]
  [key: string]: unknown
}

/**
 * 把落库的 meta.server_tool_calls（官方 delta.server_tool_calls 原样）平铺成 call_completed 事件，
 * 供刷新后恢复「来源卡片 + 搜索次数」展示。
 */
export function eventsFromServerToolCalls(serverToolCalls: unknown[]): ToolEvent[] {
  const events: ToolEvent[] = []
  if (!Array.isArray(serverToolCalls)) return events
  serverToolCalls.forEach((rawStep, stepIdx) => {
    const step = rawStep as ServerToolCallStep | null
    if (!step || !Array.isArray(step.calls)) return
    const stepNo = typeof step.index === 'number' ? step.index : stepIdx
    step.calls.forEach((rawCall, callIdx) => {
      const call = rawCall as ToolCallItem | null
      if (!call) return
      const ev: ToolEvent = {
        type: 'call_completed',
        step: stepNo,
        call: typeof call.index === 'number' ? call.index : callIdx,
        status: typeof call.status === 'string' ? call.status : 'success',
      }
      if (Array.isArray(call.sources)) ev.sources = call.sources as SourceItem[]
      if (call.page && typeof call.page === 'object') {
        const page = call.page as { url: string; title?: string }
        if (typeof page.url === 'string') ev.page = { url: page.url, title: page.title }
      }
      events.push(ev)
    })
  })
  return events
}

/**
 * 把本次流式期间的归一化 toolEvents 合成 server_tool_calls 结构，
 * 供 done 时写入 meta，保证不刷新页面也能持续显示来源卡片/搜索次数。
 * 刷新后以服务端落库的原始 server_tool_calls 为准。
 */
export function toolEventsToServerToolCalls(events: ToolEvent[]): unknown[] {
  const steps = new Map<number, { index: number; calls: Record<string, unknown>[] }>()
  for (const raw of events) {
    const ev = flattenToolEvent(raw)
    if (!ev || ev.type !== 'call_completed') continue
    let step = steps.get(ev.step)
    if (!step) {
      step = { index: ev.step, calls: [] }
      steps.set(ev.step, step)
    }
    const call: Record<string, unknown> = {
      index: ev.call ?? step.calls.length,
      status: ev.status ?? 'completed',
    }
    if (ev.action) call.action = ev.action
    if (ev.sources) call.sources = ev.sources
    if (ev.page) call.page = ev.page
    step.calls.push(call)
  }
  return Array.from(steps.values())
}
