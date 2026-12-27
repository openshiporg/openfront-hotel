import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Channels: a failed or skipped sync is never announced as a success; inventory and reservations each keep their own last result;
// one channel's answer does not unlock another; an older read does not replace a newer one; and nothing read is not zero.
// The real page. Hooks (with effects), the UI kit and the server actions are in memory; nothing is sent.
// Run: node --import tsx --test tests/channel-sync-results.test.ts
const nodeRequire = createRequire(__filename)
const file = path.resolve(__dirname, '../features/platform/channels/screens/ChannelsPage.tsx')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : typeof node?.type === 'function' ? all(node.type(node.props)) : node?.props ? [node, ...all(node.props.children), ...all(node.props.actions)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : typeof node?.type === 'function' ? words(node.type(node.props)) : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const offline = () => Promise.reject(new Error('offline'))

type Actions = { read: Array<() => Promise<any>>; sync?: (id: string, mode: string) => Promise<any>; retry?: () => Promise<any> }
async function open({ read, sync = offline, retry = offline }: Actions) {
  const slots: any[] = [], toasts: string[] = [], sent: string[] = []
  let index = 0, changed = false, effects: Array<() => unknown> = []
  const differ = (slot: any, deps: unknown[]) => !slot || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: initial }
      return [slot.value, (next: any) => { const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useMemo: (make: () => unknown) => { index++; return make() },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { slots[i] = { deps }; effects.push(run) } },
  }
  React.default = React; React.__esModule = true
  const kit = new Proxy({}, { get: (_, name) => name === '__esModule' ? true : String(name) })
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    Function('exports', 'require', 'console', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit, { error() {} })
    return exports
  }
  const lib = (name: string) => path.resolve(__dirname, `../features/platform/lib/${name}.ts`)
  const ports: Record<string, any> = {
    react: React, sonner: { toast: Object.fromEntries(['success', 'error', 'info'].map(kind => [kind, (title: string, more: { description: string }) => { toasts.push(`${kind}: ${title} | ${more.description}`) }])) },
    '../actions': { getChannelWorkspace: () => { const next = read.shift(); assert.ok(next, 'unexpected read'); return next() }, runChannelSyncAction: (id: string, mode: string) => { sent.push(`${id} ${mode}`); return sync(id, mode) }, retryFailedChannelSyncsAction: retry },
    '@/features/platform/lib/format': { formatDateTime: String, formatStayRange: String, humanize: String },
  }
  ports['@/features/platform/lib/workspace'] = load(lib('workspace')); ports['@/features/platform/lib/actionOutcome'] = load(lib('actionOutcome'))
  const module = load(file)
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      index = 0; changed = false; effects = []
      const tree = module.ChannelsPage()
      effects.forEach(run => run())
      if (!changed) return all(tree)
    }
    throw new Error('Render did not settle')
  }
  view(); await settle()
  const find = (type: string) => view().find(node => node.type === type)?.props
  const card = (name: string) => view().find(node => node.type === 'li' && words(node).includes(name))
  const button = (label: string, name?: string) => (name ? all(card(name)) : view()).find(node => node.type === 'Button' && words(node) === label)!.props
  return {
    toasts, sent, button, find, listed: () => view().filter(node => node.type === 'StatusPill' && node.props.kind === 'channel').length,
    says: () => words(view()[0]), stats: () => find('StatStrip').items.map((item: any) => item.value), page: () => find('PlatformPage').description,
    status: (name: string) => all(card(name)).find(node => node.type === 'StatusPill').props.value,
    result: (name: string, label: string) => words(all(card(name)).find(node => node.type === 'DetailList').props.items.find((item: any) => item.label === label).value),
    error: (name: string) => { const node = all(card(name)).find(item => item.type === 'Callout'); return node && [node.props.tone, node.props.title, words(node)] },
    press(label: string, name?: string) { const { disabled, onClick } = button(label, name); assert.ok(!disabled, `${label} is disabled`); onClick() }, settle: async () => { await settle(); view(); await settle() },
  }
}

const channel = (id: string, over = {}) => ({ id, name: `Bridge ${id}`, channelType: 'ota', isActive: true, syncStatus: 'active', syncErrorCount: 0, ...over })
const event = (id: string, action: string, status: string, occurredAt: string, over = {}) => ({ id: `${id}${occurredAt}`, action, status, occurredAt, channel: { id }, errorMessage: status === 'failed' ? 'Sync failed.' : null, ...over })
const gives = (channels: any[], events: any[] = []) => async () => ({ channels, events, reservations: [] })
const PUSH = 'Push inventory', PULL = 'Pull reservations'

test('only a success is announced as one; failed, skipped and unanswered syncs say so and name the channel', async () => {
  const run = async (answer: () => Promise<any>) => { const page = await open({ read: [gives([channel('A')]), gives([channel('A')])], sync: answer }); page.press(PUSH, 'Bridge A'); await page.settle(); return page.toasts }
  const result = (status: string, message: string | null) => async () => ({ ok: true, data: { status, message } })
  assert.deepEqual(await run(result('success', null)), ['success: Channel sync complete | Bridge A · Inventory push succeeded.'])
  assert.deepEqual(await run(result('failed', 'Inspect it.')), ['error: Channel sync failed | Bridge A · Inventory push: Inspect it.'])
  assert.deepEqual(await run(result('skipped', 'Another operation is running.')), ['info: Channel sync skipped | Bridge A · Inventory push: Another operation is running.'])
  assert.deepEqual(await run(async () => ({ ok: false, message: 'Not authorized.' })), ['error: Channel sync failed | Bridge A · Inventory push: Not authorized.'])
  assert.deepEqual(await run(offline), ['error: No answer about this sync | Bridge A · Inventory push may have been sent. Check its last result before trying again.'])
})

test('after no answer the channels are read again, so a sync that was recorded shows', async () => {
  for (const label of [PUSH, 'Retry failures']) {
    const page = await open({ read: [gives([channel('A', { syncStatus: 'paused' })]), gives([channel('A')], [event('A', 'inventory_push', 'success', '10:00')])] })
    page.press(label, label === PUSH ? 'Bridge A' : undefined); await page.settle()
    assert.deepEqual([page.status('Bridge A'), page.result('Bridge A', 'Last inventory push')], ['active', 'success · 10:00'])
  }
})

test('the retry result is a success only when something was retried and none failed', async () => {
  const run = async (answer: () => Promise<any>) => { const page = await open({ read: [gives([channel('A')]), gives([channel('A')])], retry: answer }); page.press('Retry failures'); await page.settle(); return page.toasts[0].split(' | ')[0] }
  const counts = (processed: number, succeeded: number, failed: number) => async () => ({ ok: true, data: { processed, succeeded, failed } })
  assert.deepEqual([await run(counts(2, 2, 0)), await run(counts(2, 1, 1)), await run(counts(0, 0, 0)), await run(async () => ({ ok: false, message: 'No.' })), await run(offline)],
    ['success: Retry queue processed', 'error: Some syncs failed again', 'info: Nothing was retried', 'error: Retry failed', 'error: No answer about the retry'])
})

test('a later inventory success does not hide a failed reservation pull; once that succeeds the old error is history', async () => {
  const failing = [event('A', 'inventory_push', 'success', '10:05'), event('A', 'webhook_event', 'success', '10:04'), event('A', 'reservation_pull', 'failed', '10:00', { nextAttemptAt: '10:02' })]
  const A = channel('A', { latestSyncError: 'Sync failed.', latestSyncErrorAt: '10:00', syncErrorCount: 1 })
  const page = await open({ read: [gives([A, channel('B')], failing), gives([A, channel('B')], [event('A', 'reservation_pull', 'success', '10:06'), ...failing])] })
  assert.deepEqual([page.status('Bridge A'), page.status('Bridge B'), page.stats()[1]], ['error', 'active', 1])
  assert.match(page.result('Bridge A', 'Last inventory push'), /^success · 10:05$/)
  assert.match(page.result('Bridge A', 'Last reservation pull'), /^failed · 10:00Can be retried from 10:02$/)
  assert.deepEqual(page.error('Bridge A'), ['danger', 'Latest sync error', 'Sync failed.Recorded 10:00'])
  assert.equal(page.result('Bridge B', 'Last reservation pull'), 'None recorded recently')
  page.find('WorkspaceSelect').onChange('error'); assert.equal(page.listed(), 1)
  page.press('Refresh'); page.find('WorkspaceSelect').onChange('all'); await page.settle()
  assert.deepEqual([page.status('Bridge A'), page.stats()[1], page.error('Bridge A')], ['active', 0, ['neutral', 'Earlier sync error', 'Sync failed.Recorded 10:00']])
})

test('a failed sync that will not be retried says so', async () => {
  const page = await open({ read: [gives([channel('A')], [event('A', 'inventory_push', 'failed', '10:00', { nextAttemptAt: null })])] })
  assert.match(page.result('Bridge A', 'Last inventory push'), /will not send this again/)
  const pushFailing = await open({ read: [gives([channel('A')], [event('A', 'reservation_pull', 'success', '10:05'), event('A', 'inventory_push', 'failed', '10:00')])] })
  assert.deepEqual([pushFailing.status('Bridge A'), pushFailing.stats()[1]], ['error', 1])
})

test('two channels: both syncs of a channel stay locked until its own answer; retry is locked meanwhile and locks both', async () => {
  const waits: Record<string, ReturnType<typeof later<any>>> = { A: later(), B: later() }, retry = later<any>(), both = gives([channel('A'), channel('B')])
  const page = await open({ read: [both, both, both, both], sync: id => waits[id].promise, retry: () => retry.promise })
  const locked = () => [...['A', 'B'].flatMap(id => [PUSH, PULL].map(label => page.button(label, `Bridge ${id}`).disabled)), page.button('Retry failures').disabled]
  assert.deepEqual(locked(), [false, false, false, false, false])
  page.press(PUSH, 'Bridge A'); assert.deepEqual(locked(), [true, true, false, false, true])
  page.press(PULL, 'Bridge B'); assert.deepEqual(locked(), [true, true, true, true, true])
  waits.A.resolve({ ok: true, data: { status: 'success' } }); await page.settle()
  assert.deepEqual([locked(), page.sent], [[false, false, true, true, true], ['A push', 'B pull']])
  waits.B.reject(new Error('offline')); await page.settle(); assert.deepEqual(locked(), [false, false, false, false, false])
  page.press('Retry failures'); assert.deepEqual(locked(), [true, true, true, true, true])
  retry.resolve({ ok: true, data: { processed: 0, succeeded: 0, failed: 0 } }); await page.settle(); assert.deepEqual(locked(), [false, false, false, false, false])
})

test('an inactive channel cannot be synced or retried', async () => {
  const page = await open({ read: [gives([channel('A', { isActive: false, syncStatus: 'paused' })])] })
  assert.deepEqual([page.button(PUSH, 'Bridge A').disabled, page.button(PULL, 'Bridge A').disabled, page.button('Retry failures').disabled], [true, true, true])
})

test('an older refresh that ends last neither replaces a newer result nor reports a failure', async () => {
  for (const end of ['answers', 'fails']) {
    const slow = later<any>(), page = await open({ read: [gives([channel('A')]), () => slow.promise, gives([channel('A', { syncStatus: 'error' })])], sync: async () => ({ ok: true, data: { status: 'failed' } }) })
    page.press('Refresh'); page.press(PULL, 'Bridge A'); await page.settle()
    if (end === 'answers') slow.resolve({ channels: [channel('A')] }); else slow.reject(new Error('offline'))
    await page.settle()
    assert.deepEqual([page.status('Bridge A'), page.find('WorkspaceError'), page.button('Refresh').disabled, page.toasts.length], ['error', undefined, false, 1])
  }
})

test('nothing read is not zero or "off"; a failed refresh keeps the channels; both can be tried again', async () => {
  const page = await open({ read: [offline, gives([channel('A')]), offline] })
  assert.deepEqual([page.stats(), page.find('WorkspaceError').title, page.find('WorkspaceEmpty')], [['—', '—', '—', '—'], 'Channels unavailable', undefined])
  assert.doesNotMatch(page.says() + page.page(), /Channels stay off|Channels are off/)
  page.find('WorkspaceError').onRetry(); await page.settle()
  assert.deepEqual([page.stats(), page.find('WorkspaceError')], [[1, 0, 0, 0], undefined])
  page.press('Refresh'); await page.settle()
  assert.deepEqual([page.listed(), page.find('WorkspaceError').title], [1, 'Channels could not be refreshed'])
})

test('the page says channels are off only when they are', async () => {
  const off = await open({ read: [gives([channel('A', { isActive: false })])] }), on = await open({ read: [gives([channel('A')])] })
  assert.match(off.page(), /Channels are off/); assert.match(off.says(), /not sent to any channel/)
  assert.doesNotMatch(on.page() + on.says(), /Channels are off|not sent to any channel/); assert.match(on.says(), /One custom channel is on/)
})
