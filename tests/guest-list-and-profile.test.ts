import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import ts from 'typescript'

// Guests: a search and a filter chosen together both apply; a failed list is not "no guests" and keeps the search box; two guests with
// one name are told apart; and a profile keeps what was saved, what is being typed, and says whose record an answer is about.
// The real list, profile page, edit dialog and address hook. React hooks, the UI kit, the router and the server actions are in memory.
// Run: node --import tsx --test tests/guest-list-and-profile.test.ts
const nodeRequire = createRequire(__filename)
const P = path.resolve(__dirname, '../features/platform')
const all = (node: any): any[] => Array.isArray(node) ? node.flatMap(all) : node?.props ? [node, ...all(node.props.actions), ...all(node.props.children)] : []
const words = (node: any): string => Array.isArray(node) ? node.map(words).join('') : node?.props ? words(node.props.children) : ['string', 'number'].includes(typeof node) ? String(node) : ''
const settle = () => new Promise(resolve => setTimeout(resolve, 5))
const later = <T>() => { let resolve!: (value: T) => void, reject!: (error: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const offline = () => Promise.reject(new Error('offline'))

function mount(file: string, name: string, props: any, actions: object = {}, address = '') {
  const slots: any[] = [], toasts: string[] = [], timers: Array<() => void> = []
  const router = { query: address, asked: address, refreshed: 0, reloaded: 0 }
  let index = 0, changed = false, loading = false, gone = false, effects: Array<() => void> = []
  const differ = (slot: any, deps?: unknown[]) => !slot || !deps || deps.some((value, n) => !Object.is(value, slot.deps[n]))
  const React: any = {
    useState: (initial: any) => {
      const slot = slots[index++] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slot.value, (next: any) => { if (gone) return; const value = typeof next === 'function' ? next(slot.value) : next; if (!Object.is(slot.value, value)) { slot.value = value; changed = true } }]
    },
    useRef: (current: unknown) => slots[index++] ??= { current },
    useCallback: (run: unknown, deps: unknown[]) => { const i = index++; if (differ(slots[i], deps)) slots[i] = { run, deps }; return slots[i].run },
    useEffect: (run: () => any, deps?: unknown[]) => { const i = index++; if (differ(slots[i], deps)) { const end = slots[i]?.end; const slot: any = slots[i] = { deps }; effects.push(() => { end?.(); slot.end = run() }) } },
    useTransition: () => [loading, (run: () => void) => { loading = true; run() }],
  }
  React.default = React; React.__esModule = true
  const kit = (id: string) => new Proxy({}, { get: (_, key) => key === '__esModule' ? true : key === 'default' ? id : String(key) })
  const toast = (kind: string) => (title: string, more?: { description?: string }) => { toasts.push(`${kind}: ${title} | ${more?.description}`) }
  const window = { location: { reload: () => { router.reloaded++ } }, setTimeout: (run: () => void) => timers.push(run), clearTimeout: (id: number) => { timers[id - 1] = () => {} } }
  const load = (source: string): any => {
    const { outputText } = ts.transpileModule(readFileSync(path.join(P, source), 'utf8'), { fileName: source, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
    const exports = {}
    Function('exports', 'require', 'window', outputText)(exports, (id: string) => id === 'react/jsx-runtime' ? nodeRequire(id) : ports[id] ?? kit(id), window)
    return exports
  }
  const navigation = { replace: (url: string) => { router.asked = url.split('?')[1] || '' }, refresh: () => { router.refreshed++ }, push(url: string) { router.asked = url } }
  const ports: Record<string, any> = {
    react: React, '../actions': actions, sonner: { toast: { success: toast('success'), error: toast('error') } }, '@/features/platform/lib/format': new Proxy({}, { get: () => String }),
    'next/navigation': { useRouter: () => navigation, usePathname: () => '/guests', useSearchParams: () => new URLSearchParams(router.query), useParams: () => ({ id: 'a' }) },
  }
  ports['@/features/platform/lib/actionOutcome'] = load('lib/actionOutcome.ts'); ports['@/features/platform/lib/listUrlState'] = load('lib/listUrlState.ts')
  if (file.endsWith('GuestProfilePage.tsx')) ports['../components/GuestRecordDialog'] = load('guests/components/GuestRecordDialog.tsx')
  const module = load(file)
  const view = () => {
    for (let pass = 0; pass < 20; pass++) {
      index = 0; changed = false; effects = []
      const tree = module[name](props)
      effects.forEach(run => run())
      if (!changed) return all(tree)
    }
    throw new Error('Render did not settle')
  }
  view()
  const find = (match: (node: any) => boolean) => view().find(match)?.props
  return {
    props, router, toasts, view, find, part: (type: string) => find(node => node.type === type), says: () => words(view()[0]),
    button: (label: string) => find(node => node.type === 'Button' && words(node) === label), settle: async () => { view(); await settle(); view(); await settle() },
    /** The user stops typing. */
    pause() { view(); timers.splice(0).forEach(run => run()); view() },
    /** The page for the last address asked for has been read. */
    arrive(data?: object) { router.query = router.asked; loading = false; Object.assign(props, data); view(); view() },
    leave() { view(); gone = true; slots.forEach(slot => slot?.end?.()) },
  }
}

const ana = { id: 'a', firstName: 'Ana', lastName: 'Diaz', email: 'ana.one@guest.com', phone: '', specialNotes: '' }, other = { ...ana, id: 'b', email: 'ana.two@guest.com' }
const found = (...guests: any[]) => ({ data: { guests, total: guests.length, pageSize: 50, segmentCounts: { all: guests.length, vip: 0, standard: guests.length, restricted: 0 } }, error: null })
const list = (props: object, address = '') => {
  const page = mount('guests/screens/GuestsPageClient.tsx', 'GuestsPageClient', props, {}, address)
  return { ...page, search: (text: string) => page.part('WorkspaceControls').onSearchChange(text), filter: (value: string) => page.part('FilterTabs').onChange(value), box: () => page.part('WorkspaceControls')?.search }
}

test('list: a search and a filter chosen while the other is loading both apply, in either order', () => {
  const page = list(found(ana, other))
  page.search('ana'); page.pause(); assert.equal(page.router.asked, 'search=ana')
  page.filter('vip'); assert.equal(page.router.asked, 'search=ana&segment=vip')
  page.part('WorkspaceSelect').onChange('name'); assert.equal(page.router.asked, 'search=ana&segment=vip&sort=name')
  page.arrive(); assert.deepEqual([page.box(), page.part('FilterTabs').value], ['ana', 'vip'])
  const reverse = list(found(ana, other))
  reverse.search('ana'); reverse.filter('vip'); reverse.pause(); assert.equal(reverse.router.asked, 'segment=vip&search=ana')
})

test('list: a change made after the page arrived starts from that address, so Back and cleared filters are not undone', () => {
  const page = list(found(ana)); page.filter('vip'); page.arrive()
  page.router.query = ''; page.view(); page.search('ben'); page.pause()
  assert.equal(page.router.asked, 'search=ben')
  page.arrive(found()); page.part('WorkspaceEmpty').onClear(); assert.equal(page.router.asked, '')
})

test('list: a failed read keeps the search box, is not zero or "no guests", and can be tried again', () => {
  const page = list({ data: null, error: 'offline' }, 'search=ana')
  assert.deepEqual([page.box(), page.part('WorkspaceError').message, page.part('WorkspaceEmpty'), page.part('DataTable'), page.part('WorkspaceControls').resultLabel], ['ana', 'offline', undefined, undefined, undefined])
  assert.deepEqual(page.part('FilterTabs').tabs.map((tab: any) => tab.count), [undefined, undefined, undefined, undefined])
  page.part('WorkspaceError').onRetry(); assert.equal(page.router.refreshed, 1)
  page.search('ben'); page.pause(); assert.equal(page.router.asked, 'search=ben')
  page.arrive(found(ana)); assert.deepEqual([page.part('WorkspaceError'), page.part('WorkspaceControls').resultLabel], [undefined, '1 guest'])
})

test('list: no match, no guests and a page past the end are told apart', () => {
  assert.equal(list(found(), 'search=zzz').part('WorkspaceEmpty').title, 'No matching guest profiles')
  assert.equal(list(found()).part('WorkspaceEmpty').title, 'No guest profiles yet')
  const past = list({ data: { ...found().data, total: 3 }, error: null }, 'search=a&page=4')
  assert.equal(past.part('WorkspaceEmpty').title, 'No guests on this page')
  past.part('WorkspaceEmpty').action.props.onClick(); assert.equal(past.router.asked, 'search=a')
})

test('list: the actions of two guests with one name are labelled apart', () => {
  const labels = list(found(ana, other, { ...ana, id: 'c', email: '' })).view().map(node => node.props['aria-label']).filter(label => /^Actions/.test(label))
  assert.deepEqual(labels, ['Actions for Ana Diaz, ana.one@guest.com', 'Actions for Ana Diaz, ana.two@guest.com', 'Actions for Ana Diaz'])
})

const directory = '/dashboard/platform/guests'
const profileLinks = (address: string, pageSize = 50) => {
  const props = found(ana, other)
  props.data.pageSize = pageSize
  return list(props, address).view().map(n => n.props.href).filter(href => href?.startsWith(directory + '/'))
}
const openProfile = (address: string, read: () => Promise<unknown>) =>
  mount('guests/screens/GuestProfilePage.tsx', 'default', {}, { getGuestProfile: read }, address)

for (const query of ['', 'segment=vip&sort=name&page=3&pageSize=30', 'segment=standard&page=2', 'segment=restricted&sort=reservations&page=9&pageSize=100']) {
  test('directory: name and menu links restore the settled view via the profile breadcrumb: ' + (query || 'default'), async () => {
    const suffix = query ? '?' + query : ''
    const links = profileLinks(query, Number(new URLSearchParams(query).get('pageSize')) || 50)
    assert.deepEqual(links, ['a', 'a', 'b', 'b'].map(id => directory + '/' + id + suffix))
    const page = openProfile(links[0].split('?')[1] || '', async () => ana)
    const crumb = () => page.part('PlatformPage').crumbs[0]
    assert.equal(crumb().href, directory + suffix)
    await page.settle()
    assert.equal(page.part('GuestProfile').guest.id, 'a')
    assert.deepEqual(crumb(), { label: 'Guests', href: directory + suffix })
  })
}

test('directory: do not forward searches, their page, edit focus or arbitrary destinations', async () => {
  const extra = 'search=example%40invalid.test&focus=specialNotes&returnTo=https%3A%2F%2Finvalid.test'
  assert.deepEqual(profileLinks(extra + '&segment=vip&page=6&sort=name', 25),
    ['a', 'a', 'b', 'b'].map(id => directory + '/' + id + '?segment=vip&sort=name&pageSize=25'))
  const invalid = 'segment=private&sort=wrong&page=-1&pageSize=999&returnTo=elsewhere'
  assert.equal(profileLinks(invalid)[0], directory + '/a')
  const page = openProfile(invalid, async () => ana); await page.settle()
  assert.equal(page.part('PlatformPage').crumbs[0].href, directory)
})

test('directory: failed or missing client profile keeps the same way back', async () => {
  const query = 'segment=standard&sort=name&page=4'
  const expected = directory + '?' + query
  const page = openProfile(query, offline)
  const back = () => page.find(n => words(n) === 'Back to guests' && n.props.href)?.href
  assert.equal(back(), expected); await page.settle()
  assert.equal(back(), expected); assert.equal(page.part('PlatformPage').crumbs[0].href, expected)
  const missing = openProfile(query, async () => null); await missing.settle()
  assert.equal(missing.part('PlatformPage').crumbs[0].href, expected)
  missing.part('WorkspaceEmpty').action.props.onClick(); assert.equal(missing.router.asked, expected)
})

function dialog(answer: () => Promise<any>, guest: any = ana) {
  const sent: any[] = [], saved: any[] = []
  const form = mount('guests/components/GuestRecordDialog.tsx', 'GuestRecordDialog', { guest, mode: 'record', onClose() {}, onSaved: (changed: any) => saved.push(changed) }, { updateGuestProfileAction: (id: string, changed: any) => { sent.push([id, changed]); return answer() } })
  return { ...form, sent, saved, value: (field: string) => form.find(node => node.props.id === `guest-${field}`)?.value, type: (field: string, value: string) => form.find(node => node.props.id === `guest-${field}`).onChange({ target: { value } }),
    message: () => form.part('ActionMessage').feedback?.text, async save() { form.part('form').onSubmit({ preventDefault() {} }); await form.settle() } }
}
const ok = async () => ({ ok: true, data: { id: 'a' } })

test('edit: a reload of the profile keeps what is being typed, and only what staff changed is sent', async () => {
  const form = dialog(ok); assert.match(form.says(), /Ana Diaz · ana\.one@guest\.com/)
  form.type('company', 'Acme'); form.props.guest = { ...ana, phone: '555' }; form.view()
  assert.equal(form.value('company'), 'Acme'); await form.save()
  assert.deepEqual([form.sent, form.saved], [[['a', { company: 'Acme' }]], [{ company: 'Acme' }]])
  form.props.mode = null; form.view(); form.props.mode = 'record'; assert.deepEqual([form.value('company'), form.value('phone')], ['', '555'])
})

test('edit: opened for notes, only notes are sent; nothing changed sends nothing', async () => {
  const form = dialog(ok); form.type('phone', '1'); form.props.mode = 'notes'; form.view()
  await form.save(); assert.deepEqual([form.sent, form.saved.length], [[], 1])
  form.type('specialNotes', 'Quiet room'); await form.save(); assert.deepEqual(form.sent, [['a', { specialNotes: 'Quiet room' }]])
})

test('edit: a refusal or lost answer keeps the entries; if another guest is open by then, a notice names this one', async () => {
  for (const [answer, text] of [[async () => ({ ok: false, message: 'Email is in use.' }), 'Email is in use.'], [offline, 'No answer came back, so this may have been saved. Save again to be sure.']] as const) {
    const stay = dialog(answer); stay.type('email', 'new@guest.com'); await stay.save()
    assert.deepEqual([stay.value('email'), stay.message(), stay.saved, stay.toasts], ['new@guest.com', text, [], []])
    const wait = later<void>(), left = dialog(() => wait.promise.then(answer)); left.type('email', 'new@guest.com'); await left.save(); left.leave(); wait.resolve(); await settle()
    assert.deepEqual(left.toasts, [`error: Guest record not saved | Ana Diaz · ana.one@guest.com: ${text}`])
  }
})

async function profile(...reads: Array<() => Promise<any>>) {
  const page = mount('guests/screens/GuestProfilePage.tsx', 'default', {}, { getGuestProfile: () => { const read = reads.shift(); assert.ok(read, 'unexpected read'); return read() } })
  await page.settle()
  return { ...page, reads, guest: () => page.part('GuestProfile')?.guest, error: () => page.part('WorkspaceError'), dialog: () => page.find(node => typeof node.type === 'function') }
}
const gives = (over = {}) => async () => ({ ...ana, ...over })

test('profile: a failed first load can be tried again in place', async () => {
  const page = await profile(offline, gives())
  assert.equal(page.error().title, 'Guest Profile Unavailable')
  page.error().onRetry(); await page.settle()
  assert.deepEqual([page.guest()?.id, page.error(), page.router.reloaded], ['a', undefined, 0])
})

test('profile: what was saved shows at once, and stays when the reload fails; the profile is then marked and can be read again', async () => {
  const slow = later<any>(), page = await profile(gives(), () => slow.promise, gives({ phone: '555', company: 'Acme' }))
  page.button('Edit record').onClick(); assert.equal(page.dialog().mode, 'record')
  page.dialog().onSaved({ phone: '555' })
  assert.deepEqual([page.guest().phone, page.dialog().mode, page.toasts], ['555', null, ['success: Guest record saved | Ana Diaz · ana.one@guest.com']])
  slow.reject(new Error('offline')); await page.settle()
  assert.deepEqual([page.guest().phone, page.error().title], ['555', 'This profile may be out of date'])
  page.error().onRetry(); await page.settle(); assert.deepEqual([page.guest().company, page.error()], ['Acme', undefined])
})

test('profile: an older reload that ends last neither undoes the newer save nor reports a failure', async () => {
  for (const end of ['answers', 'fails']) {
    const slow = later<any>(), page = await profile(gives(), () => slow.promise, gives({ phone: '222' }))
    page.dialog().onSaved({ phone: '111' }); page.dialog().onSaved({ phone: '222' }); await page.settle()
    if (end === 'answers') slow.resolve({ ...ana, phone: '111' }); else slow.reject(new Error('offline'))
    await page.settle(); assert.deepEqual([page.guest().phone, page.error(), page.toasts.length], ['222', undefined, 2])
  }
})

test('profile: once left, a save still says whose it was, but the profile is not read again and its failures stay quiet', async () => {
  const page = await profile(gives()), { onSaved } = page.dialog(); page.leave(); onSaved({ phone: '1' }); await settle()
  assert.deepEqual(page.toasts, ['success: Guest record saved | Ana Diaz · ana.one@guest.com'])
  const slow = later<any>(), leaving = await profile(() => slow.promise); leaving.leave(); slow.reject(new Error('offline')); await settle()
  assert.deepEqual(leaving.toasts, [])
})
