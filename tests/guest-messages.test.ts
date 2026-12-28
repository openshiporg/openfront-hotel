import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Guest Messages: a failed refresh keeps the messages already read; Reply goes only to the address the guest typed; Call dials one
// number or is not offered; and a full list says that older messages are not shown.
// The real page. Hooks (with effects), the UI kit and the server action are in memory; nothing is sent.
// Run: node --import tsx --test tests/guest-messages.test.ts
const nodeRequire = createRequire(__filename)
const file = path.resolve(__dirname, '../features/platform/messages/screens/GuestMessagesPage.tsx')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))

async function open(...reads: Array<() => Promise<any>>) {
  const slots: any[] = []
  let index = 0, effects: Array<() => unknown> = []
  const React = {
    useState: (initial: any) => { const slot = slots[index++] ??= { value: initial }; return [slot.value, (next: any) => { slot.value = next }] },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useCallback: (run: unknown) => slots[index++] ??= run,
    useEffect: (run: () => unknown) => { if (!slots[index]) { slots[index] = true; effects.push(run) } index++ },
  }
  // UI kit parts and icons render as an element with their own name.
  const kit = new Proxy({}, { get: (_, name) => name === '__esModule' ? true : String(name) })
  const ports: Record<string, any> = {
    react: { __esModule: true, default: React }, '../actions': { getGuestMessages: () => { const read = reads.shift(); assert.ok(read, 'unexpected read'); return read() } },
    '@/features/platform/lib/format': { formatDateTime: String, humanize: String },
  }
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  const exports: any = {}
  Function('exports', 'require', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit)
  const view = () => { index = 0; effects = []; const tree = exports.default(); effects.forEach(run => run()); return tree }
  view(); await settle()
  const find = (type: string) => all(view()).find(node => node.type === type)?.props
  return {
    refreshing: () => view().props.actions.props.disabled,
    retryClick: () => find('WorkspaceError').onRetry,
    labels: () => all(view()).filter(node => node.type === 'a').map(node => node.props['aria-label']),
    says: () => words(view()), error: () => find('WorkspaceError'), empty: () => Boolean(find('WorkspaceEmpty')),
    guests: () => all(view()).filter(node => node.type === 'Panel').map(node => words(node).match(/text of (\w+?)(?:From|$)/)![1]),
    links: () => all(view()).filter(node => node.type === 'a').map(node => node.props.href as string),
    async refresh() { view().props.actions.props.onClick(); await settle() }, async retry() { find('WorkspaceError').onRetry(); await settle() },
  }
}
const from = (name: string, over = {}) => ({ id: name, reference: `R-${name}`, receivedAt: '2026-12-25', guestName: name, replyTo: `${name}@guest.com`, phone: '', subject: 'billing', message: `text of ${name}`, ...over })
const gives = (...messages: any[]) => async () => ({ messages })
const offline = () => Promise.reject(new Error('offline'))

test('a failed refresh keeps the messages on screen, says they may be old, and can be tried again', async () => {
  const page = await open(gives(from('Ana'), from('Ben')), offline, gives(from('Cy'), from('Ana'), from('Ben')))
  await page.refresh()
  assert.deepEqual(page.guests(), ['Ana', 'Ben'])
  assert.deepEqual([page.error().message, page.error().title], ['offline', 'These messages may be out of date'])
  await page.retry()
  assert.deepEqual([page.guests(), page.error()], [['Cy', 'Ana', 'Ben'], undefined])
})

test('nothing read is an error, not an empty inbox; an inbox that was empty is not called empty after a failed refresh', async () => {
  const page = await open(offline, gives(), offline)
  assert.deepEqual([page.error().title, page.empty()], ['Guest messages unavailable', false])
  await page.retry()
  assert.deepEqual([page.error(), page.empty()], [undefined, true])
  await page.refresh()
  assert.deepEqual([page.error().title, page.empty()], ['Guest messages unavailable', false])
})

test('Reply is addressed only to what the guest typed, with that message\'s reference', async () => {
  for (const address of ['ana@guest.com', 'ana+stay@guest.com', 'ana?bcc=other@guest.com', 'ana&cc=x@guest.com', 'a%62@guest.com', 'ana#1@guest.com', 'a,b@guest.com']) {
    const [link] = (await open(gives(from('Ana', { replyTo: address })))).links(), url = new URL(link)
    assert.equal(decodeURIComponent(url.pathname), address)
    assert.deepEqual([[...url.searchParams], url.hash], [[['subject', 'Re: your message to the property (R-Ana)']], ''])
    assert.doesNotMatch(url.pathname, /,/)
  }
  const two = await open(gives(from('Ana'), from('Ben')))
  assert.deepEqual(two.links().map(link => [new URL(link).pathname, link.includes('R-Ana')]), [['Ana@guest.com', true], ['Ben@guest.com', false]])
})

test('Call dials one number, and is not offered when there is none; what the guest typed stays readable', async () => {
  const cases = { '+1 (212) 555-0100': '+12125550100', '212.555.0100': '2125550100', 'Cell: +44 20 7946 0958': '+442079460958', '212-555-0100 ext. 12': '2125550100', '212-555-0100 x12': '2125550100',
    '212-555-0100 / 917-555-0199': '2125550100', '212-555-0100 or 917-555-0199': '2125550100', '212-555-0100, 917-555-0199': '2125550100', '212-555-0100 917-555-0199': null, 'none': null }
  for (const [phone, dialled] of Object.entries(cases)) {
    const page = await open(gives(from('Ana', { phone })))
    assert.deepEqual(page.links().filter(link => link.startsWith('tel:')), dialled ? [`tel:${dialled}`] : [], phone)
    assert.ok(page.says().includes(phone))
  }
})

test('a full list says older messages are not shown; a shorter one does not', async () => {
  const many = (count: number) => gives(...Array.from({ length: count }, (_, i) => from(`G${i}`)))
  assert.match((await open(many(100))).says(), /Only the 100 most recent messages are shown/)
  assert.doesNotMatch((await open(many(99))).says(), /most recent/)
})

test('same-name inquiries keep their own action labels and received instants in server order', async () => {
  const messages = ['Z', 'A', 'B'].map((id, i) => from(id, {
    guestName: 'Sam Lee', phone: '2125550100', receivedAt: i < 2 ? '2027-01-01T00:00:01Z' : '2026-12-31T23:59:59Z',
  }))
  const page = await open(gives(...messages))
  assert.deepEqual(page.guests(), ['Z', 'A', 'B'])
  assert.deepEqual(page.labels(), messages.flatMap(m => ['Reply by email for message ' + m.reference, 'Call for message ' + m.reference]))
  for (const m of messages) assert.ok(page.says().includes('Received ' + m.receivedAt + ' · Reference ' + m.reference))
})

function pending() {
  let resolve!: (value: unknown) => void, reject!: (error: Error) => void
  const result = new Promise((yes, no) => { resolve = yes; reject = no })
  return { read: () => result, resolve, reject }
}

for (const outcome of ['empty', 'older messages', 'failure']) {
  test('a late retry returning ' + outcome + ' cannot replace the newer successful inbox', async () => {
    const older = pending()
    const page = await open(offline, older.read, gives(from('New')))
    const retry = page.retryClick(); retry(); retry(); await settle()
    assert.deepEqual(page.guests(), ['New'])
    if (outcome === 'failure') older.reject(new Error('late'))
    else older.resolve({ messages: outcome === 'empty' ? [] : [from('Old')] })
    await settle()
    assert.deepEqual([page.guests(), page.error(), page.refreshing()], [['New'], undefined, false])
  })
}

test('older success does not end the pending read or supply data for a newer failure', async () => {
  const newer = pending()
  const page = await open(offline, gives(from('Old')), newer.read, gives(from('Recovered')))
  const retry = page.retryClick(); retry(); retry(); await settle()
  assert.equal(page.refreshing(), true)
  assert.deepEqual(page.guests(), [])
  newer.reject(new Error('latest')); await settle()
  assert.equal(page.error().message, 'latest'); assert.equal(page.refreshing(), false)
  assert.deepEqual(page.guests(), [])
  await page.retry(); assert.deepEqual(page.guests(), ['Recovered'])
})
