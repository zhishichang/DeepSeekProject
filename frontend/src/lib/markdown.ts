import { Marked } from 'marked'
import hljs from 'highlight.js'
import DOMPurify from 'dompurify'

const marked = new Marked({ gfm: true, breaks: true })

marked.use({
  extensions: [
    {
      name: 'cite',
      level: 'inline',
      start(src: string) {
        return src.indexOf('[[cite:')
      },
      tokenizer(src: string) {
        const m = /^\[\[cite:([\d,]+)\]\]/.exec(src)
        if (!m) return undefined
        return { type: 'cite', raw: m[0], numbers: m[1].split(',') }
      },
      renderer(token) {
        const numbers = (token as unknown as { numbers: string[] }).numbers
        const links = numbers
          .map((n) => `<a class="cite-link" href="#src-${n}" data-cite="${n}">[${n}]</a>`)
          .join(',')
        return `<sup class="cite">${links}</sup>`
      },
    },
  ],
  renderer: {
    code({ text, lang }) {
      const highlighted = hljs.highlightAuto(text).value
      return `<pre><code class="hljs language-${lang || 'text'}">${highlighted}</code></pre>`
    },
  },
})

export function renderMarkdown(text: string): string {
  const raw = marked.parse(text, { async: false }) as string
  return DOMPurify.sanitize(raw, { ADD_ATTR: ['target'] })
}
