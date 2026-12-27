// Front desk: a guest due on an earlier business date who never checked in stays visible, view only, with a link that finds the
// stay in the calendar. The real queue, calendar, reservations page and UI kit, rendered statically. No database or network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const root = path.resolve(__dirname, '..')
const PACKAGES = /^(react|react\/jsx-runtime|lucide-react|clsx|tailwind-merge|class-variance-authority|@radix-ui\/.*|node:crypto)$/
function loader(mocks: Record<string, unknown>) {
  const cache = new Map<string, { exports: any }>()
  const load = (filename: string): any => {
    const hit = cache.get(filename)
    if (hit) return hit.exports
    const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      fileName: filename,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    })
    const mod = { exports: {} as any }
    cache.set(filename, mod)
    vm.compileFunction(outputText, ['module', 'exports', 'require'], { filename })(mod, mod.exports, (id: string): unknown => {
      if (Object.hasOwn(mocks, id)) return mocks[id]
      const base = id.startsWith('@/') ? path.join(root, id.slice(2)) : id.startsWith('.') ? path.resolve(path.dirname(filename), id) : null
      const file = base && [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find((candidate) => fs.existsSync(candidate))
      if (file) return load(file)
      if (PACKAGES.test(id)) return require(id)
      throw new Error(`Unmocked dependency: ${id} (from ${path.relative(root, filename)})`)
    })
    return mod.exports
  }
  return (relative: string) => load(path.join(root, relative))
}

const h = React.createElement
const none = () => null
const inline = ({ children }: any) => h('div', null, children)
const link = { __esModule: true, default: ({ href, children, ...rest }: any) => h('a', { href, 'aria-label': rest['aria-label'] }, children) }
const sheet = { Sheet: none, SheetContent: none, SheetDescription: none, SheetHeader: none, SheetTitle: none }
const COMPONENTS = 'features/platform/reservations/components/'

function frontDesk(view: string, reservations: unknown[], props: Record<string, unknown> = {}) {
  // Static rendering has no clicks: the queue under test is given as the first one selected.
  const { search = '', onView = () => {}, onButton = () => {}, ...given } = props as any
  const useState = (initial: any) => (initial === 'arrivals' ? [view, onView] : initial === '' ? [search, () => {}] : React.useState(initial))
  const { FrontDesk } = loader({
    react: { ...React, useState }, 'next/link': link, 'next/navigation': { useRouter: () => ({ push() {} }) },
    '@/components/ui/dropdown-menu': {
      DropdownMenu: inline, DropdownMenuContent: inline, DropdownMenuTrigger: inline, DropdownMenuLabel: inline, DropdownMenuSeparator: none,
      DropdownMenuItem: ({ children }: any) => h('button', null, children),
    },
    '@/components/ui/button': { Button: ({ children, onClick }: any) => { onButton(React.Children.toArray(children).filter((part) => typeof part !== 'object').join(''), onClick); return h('button', null, children) } },
    '@/components/ui/sheet': sheet, '@/features/platform/components/Tabs': {}, './InHouseStayControls': {},
    '@/features/platform/loyalty/components/LoyaltyStayPanel': {}, '@/features/platform/relocations/components/RelocationPanel': {},
    '@/features/platform/stay-service/components/StayServiceDesk': {},
  })(`${COMPONENTS}FrontDesk.tsx`)
  return renderToStaticMarkup(h(FrontDesk, {
    reservations, businessDate: '2026-12-25T00:00:00.000Z', onStatusChange() {}, onCancel() {}, onAssignRoom() {}, ...given,
  }))
}
const stay = (name: string, checkIn: string, checkOut: string, status: string, over = {}) => ({
  id: name, confirmationNumber: `C-${name}`, guestName: name, checkInDate: `${checkIn}T15:00:00.000Z`, checkOutDate: `${checkOut}T11:00:00.000Z`, status,
  numberOfGuests: 1, totalAmount: 100, balanceDue: 40, source: 'direct', roomId: null, roomNumber: null, roomTypeId: 'king', roomTypeName: 'King', ...over,
})
const STAYS = [
  stay('Missed', '2026-12-24', '2026-12-27', 'confirmed'), stay('Unconfirmed', '2026-12-23', '2026-12-26', 'pending'), stay('Ended', '2026-12-20', '2026-12-22', 'confirmed'),
  stay('Today', '2026-12-25', '2026-12-27', 'confirmed'), stay('Future', '2026-12-26', '2026-12-28', 'confirmed'),
  stay('InHouse', '2026-12-24', '2026-12-26', 'checked_in'), stay('Leaving', '2026-12-23', '2026-12-25', 'checked_in'),
  ...['cancelled', 'cancellation_pending', 'no_show', 'checked_out'].map((status) => stay(status, '2026-12-24', '2026-12-26', status)),
]
const listed = (html: string) => [...html.matchAll(/<span class="font-mono">C-([\w]+)<\/span>/g)].map((match) => match[1])

test('guests who missed an earlier arrival date are counted and listed; nobody else is', () => {
  assert.match(frontDesk('arrivals', STAYS), /Not arrived<span[^>]*>3<\/span>/)
  assert.deepEqual(listed(frontDesk('not_arrived', STAYS)), ['Missed', 'Unconfirmed', 'Ended'])
})

test('the queue only shows and links: no status, room, stay or cancel control', () => {
  const html = frontDesk('not_arrived', STAYS, { availableRooms: [{ id: 'r', roomNumber: '9', status: 'vacant', roomType: { id: 'king', name: 'King' } }] })
  assert.doesNotMatch(html, /Check in<|Confirm<|Mark no-show|Cancel reservation|Assign|Manage|Room 9/)
  assert.match(html, /href="\/dashboard\/platform\/reservations\?search=C-Missed&amp;date=2026-12-24"[^>]*>.*Open in calendar/)
})

test('the other queues keep their guests and actions', () => {
  const arrivals = frontDesk('arrivals', STAYS)
  assert.deepEqual(listed(arrivals), ['Today'])
  for (const action of ['Check in<', 'Mark no-show', 'Cancel reservation', 'Manage<']) assert.match(arrivals, new RegExp(action))
  assert.deepEqual(listed(frontDesk('in_house', STAYS)), ['InHouse'])
  assert.deepEqual(listed(frontDesk('departures', STAYS)), ['Leaving'])
})

test('the queue follows the business date, not the calendar, and says when it is empty', () => {
  const before = { businessDate: '2026-12-24T00:00:00.000Z' }
  assert.deepEqual(listed(frontDesk('not_arrived', STAYS, before)), ['Unconfirmed', 'Ended'])
  assert.deepEqual(listed(frontDesk('arrivals', STAYS, before)).includes('Missed'), true)
  assert.match(frontDesk('not_arrived', [stay('Today', '2026-12-25', '2026-12-27', 'confirmed')]), /No missed arrivals this week/)
})

const calendarPorts = { 'next/link': link, '@/components/ui/sheet': sheet }
test('the link opens the calendar on the arrival day, so a stay that has already ended is on screen', () => {
  const { ReservationCalendar } = loader(calendarPorts)(`${COMPONENTS}ReservationCalendar.tsx`)
  const show = (props: object) => renderToStaticMarkup(h(ReservationCalendar, { reservations: STAYS, rooms: [], businessDate: '2026-12-25T00:00:00.000Z', initialSearch: 'C-Ended', ...props }))
  assert.match(show({ initialDate: '2026-12-20' }), /aria-label="Ended, Confirmed/)
  assert.match(show({ initialDate: '2026-12-20' }), /Dec 20 – Jan 2, 2027/)
})

test('the reservations page passes on only a real day', () => {
  const opened = (query: string) => {
    let props: any
    const { ReservationsPage } = loader({
      'next/navigation': { useSearchParams: () => new URLSearchParams(query) }, sonner: { toast: {} }, '../actions': {},
      '@/features/platform/reservations/components/ReservationCalendar': { ReservationCalendar: (given: any) => { props = given; return null } },
      '@/features/platform/reservations/components/StaffReservationForm': { StaffReservationForm: none },
      '@/features/platform/components/PlatformPage': { PlatformPage: inline, MetaItem: none },
    })('features/platform/reservations/screens/ReservationsPage.tsx')
    renderToStaticMarkup(h(ReservationsPage))
    return [props.initialSearch, props.initialDate]
  }
  assert.deepEqual(opened('search=C-Ended&date=2026-12-20'), ['C-Ended', '2026-12-20'])
  for (const query of ['', 'date=2026-02-30', 'date=2026-13-01', 'date=tomorrow', 'date=2026-12-20T00:00:00Z']) assert.deepEqual(opened(query), ['', null], query)
})

test('searching another queue for a guest who missed arrival says where they are and opens it', () => {
  const buttons = new Map<string, () => void>(), opened: string[] = []
  const html = frontDesk('arrivals', STAYS, { search: 'Missed', onView: (view: string) => opened.push(view), onButton: (text: string, press: () => void) => buttons.set(text, press) })
  assert.match(html, /No match in Arrivals/); assert.doesNotMatch(html, /No reservations match this search/)
  assert.deepEqual([...buttons.keys()].filter((text) => text.startsWith('Show')), ['Show Not arrived (1)'])
  buttons.get('Show Not arrived (1)')!()
  assert.deepEqual(opened, ['not_arrived'])
  assert.deepEqual(listed(frontDesk('not_arrived', STAYS, { search: 'Missed' })), ['Missed'])
})

test('a search that matches nobody still says so, and one that matches here points nowhere else', () => {
  const none = frontDesk('arrivals', STAYS, { search: 'zzz' })
  assert.match(none, /No reservations match this search/); assert.doesNotMatch(none, /Show |another queue/)
  const here = frontDesk('arrivals', STAYS, { search: 'C-' })
  assert.deepEqual(listed(here), ['Today']); assert.doesNotMatch(here, /Show |another queue/)
  assert.doesNotMatch(frontDesk('departures', [STAYS[0]]), /Show |another queue/)
})
