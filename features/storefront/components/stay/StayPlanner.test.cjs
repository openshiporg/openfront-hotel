// From the repo root: node --test features/storefront/components/stay/StayPlanner.test.cjs
const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const fs = require('node:fs')
const path = require('node:path')

// Exercise the search form, its real date formatting and search validation, without an app or network.
function load(file, ports, expose = '') {
  const input = fs.readFileSync(path.join(__dirname, file), 'utf8')
  const result = ts.transpileModule(input + expose, { fileName: file, reportDiagnostics: true,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } })
  assert.deepEqual(result.diagnostics, [])
  const exports = {}
  Function('exports', 'require', result.outputText)(exports, name => {
    assert.ok(Object.hasOwn(ports, name), name)
    return ports[name]
  })
  return exports
}
const context = load('../../lib/stay-context.ts', {})
const calendar = load('../../lib/calendar.ts', {'./stay-context':context})
const validation = load('../../lib/qa-workflows.ts', {'./stay-context':context, 'date-fns':{}})
const jsx = (type, props) => ({type, props})
const all = n => Array.isArray(n) ? n.flatMap(all) : n?.props ? [n,...all(n.props.children)] : []
function planner(initial, variant = 'bar') {
  let cursor = 0
  const state = [], routes = [], saved = []
  const react = {forwardRef: fn => fn, useRef: current => ({current}), useMemo: fn => fn(),
    useState(initial) {
      const i = cursor++
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
      return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value }]
    }}
  const {PlannerForm, WeekStrip} = load('StayPlanner.tsx', {
    react, 'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'fragment'},
    'next/navigation':{useRouter:()=>({push:value=>routes.push(value)})},
    '@radix-ui/react-popover':{}, 'lucide-react':{}, '../StayProvider':{useStay:()=>({setStay:value=>saved.push(value)})},
    '../HotelSettingsProvider':{useHotelSettings:()=>({timeZone:'UTC'})},
    '../../lib/qa-workflows':validation, '../../lib/stay-context':context,
    '../../lib/calendar':{...calendar,propertyToday:()=> '2032-02-28'},
    '../../lib/use-media-query':{useMediaQuery:()=>true}, '../../lib/use-stay-availability':{useStayAvailability:()=>undefined},
    './StayCalendar':{StayPicker:'picker'}, './GuestStepper':{},
  }, '\nexport { PlannerForm, WeekStrip };')
  function render() {
    cursor = 0
    const nodes = all(PlannerForm({initial,variant,className:''}))
    const strip = nodes.find(n=>n.type===WeekStrip)
    if (strip) WeekStrip(strip.props)
    const fields = nodes.find(n=>n.type==='picker').props
    const submit = () => nodes.find(n=>n.type==='form').props.onSubmit({preventDefault(){}})
    return { fields, submit, alert:nodes.find(n=>n.props.role==='alert')?.props.children }
  }
  return {render, routes, saved}
}
for (const [name,initial,variant,expectedIn,expectedOut] of [
  ['bad month', 'checkIn=2032-13-10&checkOut=2032-12-01','bar','','2032-12-01'],
  ['unparseable departure', 'checkIn=2032-02-28&checkOut=oops','bar','2032-02-28',''],
  ['nonleap rollover', 'checkIn=2031-02-29&checkOut=2032-03-03','bar','','2032-03-03'],
  ['impossible remembered arrival', 'checkIn=2032-00-00&checkOut=2032-03-01','hero','','2032-03-01'],
  ['remembered departure alone', 'checkOut=2032-03-02','hero','','2032-03-02'],
  ['empty arrival', 'checkIn=&checkOut=2032-03-02','hero','','2032-03-02'],
  ['empty results query', '', 'bar','',''],
  ['arrival only', 'checkIn=2032-02-28','hero','2032-02-28',''],
]) test(name+' stays editable without routing to another stay',()=>{
  const {render,routes,saved} = planner(initial,variant)
  const {fields,submit} = render()
  assert.deepEqual([fields.checkIn, fields.checkOut],[expectedIn,expectedOut])
  submit();assert.deepEqual(routes,[]);assert.deepEqual(saved,[]);assert.match(render().alert,/Choose check-in/)
  fields.onChange({checkIn:'2032-02-29',checkOut:'2032-03-02'})
  render().submit();assert.deepEqual(routes,['/rooms?checkIn=2032-02-29&checkOut=2032-03-02&adults=2&children=0#results'])
  assert.equal(routes[0],'/rooms?'+saved[0]+'#results')
})
test('undated hero keeps property tonight and guests',()=>{
  const {render,routes}=planner('adults=3&children=1','hero');render().submit()
  assert.deepEqual(routes,['/rooms?checkIn=2032-02-28&checkOut=2032-02-29&adults=3&children=1#results'])
})
test('valid explicit leap dates remain unchanged',()=>{
  const {render,routes}=planner('checkIn=2032-02-29&checkOut=2032-03-01');render().submit()
  assert.deepEqual(routes,['/rooms?checkIn=2032-02-29&checkOut=2032-03-01&adults=2&children=0#results'])
})
test('reversed dates still reach existing validation',()=>{
  const {render,routes}=planner('checkIn=2032-03-02&checkOut=2032-03-01');render().submit()
  assert.deepEqual(routes,[]);assert.match(render().alert,/Departure must be after arrival/)
})
