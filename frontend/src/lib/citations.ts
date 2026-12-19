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

export function extractSources(serverToolCalls: unknown[], toolEvents: ToolEvent[]): SourceItem[] {
  const collected = new Map<string, SourceItem>()

  for (const ev of toolEvents) {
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
  for (const ev of toolEvents) {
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
  for (const ev of events) {
    if (ev?.type !== 'call_completed') continue
    if (ev.sources?.length) searches++
    if (ev.page) pages++
  }
  return { searches, pages }
}
