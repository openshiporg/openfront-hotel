// Task queue: when the person it is filtered to is no longer on the team list, it must still say it is filtered, and offer
// a way back, instead of reporting a clear queue while other tasks wait.
// The real HousekeepingDashboard and its components, rendered; only the empty state is replaced, to read what it is given.
// Run: node --import tsx --test tests/housekeeping-staff-filter.test.ts
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const nodeRequire = createRequire(__filename)
const root = path.resolve(__dirname, '..')
let empty: any = null
const controls = '@/features/platform/components/WorkspaceControls'
const ports: Record<string, unknown> = {}
const cache = new Map<string, any>()
function load(file: string): any {
  if (cache.has(file)) return cache.get(file)
  const exports = {}
  cache.set(file, exports)
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } })
  Function('exports', 'require', outputText)(exports, (id: string) => {
    if (id in ports) return ports[id]
    const base = id.startsWith('@/') ? path.join(root, id.slice(2)) : id.startsWith('.') ? path.resolve(path.dirname(file), id) : null
    const found = base && [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find(existsSync)
    return found ? load(found) : nodeRequire(id)
  })
  return exports
}
ports[controls] = { ...load(path.join(root, 'features/platform/components/WorkspaceControls.tsx')), WorkspaceEmpty: (props: any) => { empty = props; return null } }
const { HousekeepingDashboard } = load(path.join(root, 'features/platform/housekeeping/components/HousekeepingDashboard.tsx'))

const room = { id: 'r1', roomNumber: '101', floor: 1, status: 'cleaning' }
const task = (id: string, status: string, name?: string) => ({ id, room, taskType: 'checkout_clean', status, priority: 1, assignedTo: name ? { id: name.toLowerCase(), name } : undefined })
const member = (name: string) => ({ id: name.toLowerCase(), name, assignedRooms: 0, completedToday: 0, status: 'available' })

/** The Team panel and Task queue as text, and the queue's empty state when it shows one. */
function queue(selectedStaff: string, staff: string[], tasks: any[], props = {}) {
  const metrics = { totalRooms: 1, cleanRooms: 0, dirtyRooms: 1, inProgress: 0, inspectionNeeded: 0, maintenance: 0, averageCleanTime: 0, completedToday: 0, pendingTasks: 1 }
  const changes: string[] = []
  empty = null
  const html = renderToStaticMarkup(React.createElement(HousekeepingDashboard, { rooms: [room], tasks, staff: staff.map(member), metrics, selectedStaff, onStaffChange: (id: string) => changes.push(id), ...props }))
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  return { team: text.slice(text.indexOf(' Team '), text.indexOf(' Task queue Highest priority first')), queue: text.slice(text.indexOf(' Task queue Highest priority first')), empty, changes }
}

test('a person missing from the team list is still named from their tasks, and the queue is not called clear', () => {
  const view = queue('ana', ['Ben'], [task('a', 'pending'), task('b', 'completed', 'Ana')])
  assert.match(view.team, /Task queue filtered to Ana\./)
  assert.match(view.queue, /Assigned to Ana/)
  assert.equal(view.empty.description, 'Nothing in this state for Ana.')
})

test('with no name to show, it still says a filter is on, and clearing it shows everyone\'s tasks', () => {
  const tasks = [task('b', 'in_progress', 'Ben'), task('a', 'pending')]
  const view = queue('ana', ['Ben'], tasks)
  assert.match(view.team, /filtered to someone not on the team list\./)
  assert.equal(view.empty.description, 'Nothing in this state for someone not on the team list.')
  view.empty.onClear()
  assert.deepEqual(view.changes, ['all'])
  const all = queue(view.changes[0], ['Ben'], tasks)
  assert.equal(all.empty, null)
  assert.match(all.queue, /101 .*Checkout clean .*Unassigned/)
})

test('their own tasks stay in the filtered queue', () => {
  const view = queue('ana', ['Ben'], [task('a', 'pending', 'Ana'), task('b', 'pending', 'Ben')])
  assert.equal(view.empty, null)
  assert.match(view.queue, /Assigned to Ana .*Pending 1/)
  assert.doesNotMatch(view.queue, /Ben/)
})

test('someone on the team list, and no filter, read as before', () => {
  const listed = queue('ben', ['Ben'], [task('a', 'pending')])
  assert.match(listed.team, /filtered to Ben\./)
  assert.deepEqual([listed.empty.description, listed.empty.onClear], ['Nothing in this state for Ben.', undefined])
  const none = queue('all', ['Ben'], [])
  assert.match(none.team, /Select a person to filter the task queue\./)
  assert.doesNotMatch(none.queue, /Assigned to/)
  assert.deepEqual([none.empty.description, none.empty.onClear], ['The queue is clear for this state.', undefined])
})
