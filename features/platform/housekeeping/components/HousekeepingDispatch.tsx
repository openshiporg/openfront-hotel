'use client';
import React from 'react';
import { CloudUpload, ListPlus, RefreshCw, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { ActionMessage, CheckboxField, Field, FieldInput, FormGrid, FormNote, NativeSelect, type Feedback } from '@/features/platform/components/Form';
import { StatusPill } from '@/features/platform/components/StatusPill';
import { Callout } from '@/features/platform/components/Surface';
import { humanize } from '@/features/platform/lib/format';
import { getHousekeepingStaffCapabilities, updateHousekeepingTaskAction } from '../actions';
import { unwrapAction } from '@/features/platform/lib/actionOutcome';
import { INSPECTION_CHECKLIST_NOTE, requiresInspectionChecklist } from '@/features/keystone/workforce/inspectionChecklist';

type Task = { id: string; status: string; taskType: string; updatedAt?: string; room?: { roomNumber?: string }; assignedTo?: { id: string; name?: string } | null };
/** `unconfirmed`: sent at least once without a clear answer, so the property may already have applied it. */
type Pending = { taskId: string; status: string; unconfirmed?: true; options: { assignedToId: string | null; notes: string; idempotencyKey: string; expectedStatus: string; expectedUpdatedAt?: string } };
const STORAGE_KEY = 'hotel-housekeeping-commands-v1';
/** What the server action returns when it lost the answer itself (actionResult.ts), as opposed to a stated refusal. */
const NO_ANSWER = /^(The )?request could not be completed/i;
const TOO_OLD = 'This saved update is out of date. Refresh tasks and enter it again.';
/** The task changed after the update was saved (housekeepingTasks.ts). The saved version never changes, so neither does the refusal. */
const CONFLICT = /resolve the offline update conflict/i;

/** Asks for exactly the same thing of the same version of the task; everything but the key. */
const isSameUpdate = (a: Pending, b: Pending) => a.taskId === b.taskId && a.status === b.status
  && (['assignedToId', 'notes', 'expectedStatus', 'expectedUpdatedAt'] as const).every(field => a.options[field] === b.options[field]);

/**
 * Assignment, inspection and completion commands queued on this device and
 * synced to the property. The server rechecks permissions and revisions.
 */
export function HousekeepingDispatch({ tasks, tasksRead = 'done', staff, onRefresh }: { tasks: Task[]; tasksRead?: 'loading' | 'failed' | 'done'; staff: Array<{ id: string; name: string }>; onRefresh: () => unknown }) {
  const [taskId, setTaskId] = React.useState('');
  const [staffId, setStaffId] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [inspected, setInspected] = React.useState(false);
  const [feedback, setFeedback] = React.useState<Feedback>(null);
  const [busy, setBusy] = React.useState(false);
  // The saved update that stopped the last send, by its own key: a room can have several. Kept for display only.
  const [refused, setRefused] = React.useState<{ key: string; reason: string } | null>(null);
  // Why the last send stopped. Apart from `feedback`, which a newer version of the open task clears or replaces.
  const [sendProblem, setSendProblem] = React.useState<Feedback>(null);
  const [loadedStaff, setLoadedStaff] = React.useState<typeof staff | null>(null);
  const [staffRead, setStaffRead] = React.useState<'loading' | 'failed' | 'retrying' | 'done'>('loading');
  // Until the staff request succeeds, use the staff the page loaded with its tasks; both follow the same eligibility.
  const dispatchStaff = loadedStaff ?? staff;
  const [pending, setPending] = React.useState<Pending[]>([]);

  // Only open tasks can be picked, so a selected task that is completed, or leaves the list, is no longer selected.
  const openTasks = tasks.filter(task => task.status !== 'completed');
  // A checklist confirmation belongs to one task at one revision; selecting another task or
  // receiving a newer revision clears it.
  const selectedRevision = tasks.find(item => item.id === taskId)?.updatedAt;
  const selectedIsOpen = openTasks.some(item => item.id === taskId);
  // A note typed for this task and not yet saved outlives a newer revision. One already saved does not, so it cannot be
  // added twice, and choosing another task drops it.
  const noteUnsaved = React.useRef(false);
  React.useEffect(() => {
    setInspected(false);
    if (!noteUnsaved.current) { setNotes(''); setFeedback(null); return; }
    setFeedback({ tone: 'info', text: selectedIsOpen ? 'This task was refreshed. Check your unsaved note before saving.' : 'This task is no longer open. Your note has not been saved.' });
  }, [taskId, selectedRevision, selectedIsOpen]);
  // After the effect above, which would otherwise clear a failed read's message as the page opens.
  React.useEffect(() => {
    try { const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); if (Array.isArray(stored)) setPending(stored); }
    catch { setFeedback({ tone: 'error', text: 'Updates saved on this device could not be read.' }); }
  }, []);
  // An assignee chosen here stands only while the task still has the assignee it was chosen over. Once someone
  // reassigns the task, show theirs, so saving cannot hand the room back. Other changes to the task keep the choice.
  const selectedTask = openTasks.find(item => item.id === taskId);
  const listed = Boolean(selectedTask);
  const currentAssigneeId = selectedTask?.assignedTo?.id || '';
  const chosenOver = React.useRef('');
  React.useEffect(() => {
    if (!listed) return;
    const previous = chosenOver.current;
    chosenOver.current = currentAssigneeId;
    if (previous === currentAssigneeId || staffId === currentAssigneeId) return;
    setStaffId(currentAssigneeId);
    setFeedback({ tone: 'info', text: 'This task was reassigned. The current assignee is now selected.' });
  }, [taskId, listed, currentAssigneeId, staffId]);
  function loadStaff() {
    getHousekeepingStaffCapabilities().then(value => { setLoadedStaff(value.staff); setStaffRead('done'); }).catch(() => setStaffRead('failed'));
  }
  React.useEffect(() => { loadStaff(); }, []);
  function retryStaff() { setStaffRead('retrying'); loadStaff(); }

  /** False when this device refuses to store the list (full or blocked); the list shown then still matches what is stored. */
  function savePending(next: Pending[]) {
    if (!store(next)) return false;
    setPending(next);
    return true;
  }
  function store(next: Pending[]) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); return true; } catch { return false; }
  }

  function discard(item: Pending) {
    if (!savePending(pending.filter(candidate => candidate.options.idempotencyKey !== item.options.idempotencyKey))) setFeedback({ tone: 'error', text: 'Not discarded. This device could not change its saved updates, so the update is still listed and can still be sent.' });
  }

  async function queue(complete: boolean) {
    const task = selectedTask; if (!task) return;
    setSendProblem(null);
    if (!task.updatedAt) { setFeedback({ tone: 'error', text: 'Refresh task data before queuing an offline update.' }); return; }
    if (complete && requiresInspectionChecklist(task) && !inspected) { setFeedback({ tone: 'error', text: 'Record the room safety, cleanliness and repair checks before inspection completion.' }); return; }
    const item: Pending = { taskId, status: complete ? 'completed' : task.status, options: { assignedToId: staffId || null, notes: `${inspected && requiresInspectionChecklist(task) ? `${INSPECTION_CHECKLIST_NOTE} ` : ''}${notes}`.trim(), idempotencyKey: crypto.randomUUID(), expectedStatus: task.status, expectedUpdatedAt: task.updatedAt } };
    // The same update saved twice conflicts with itself: accepting the first makes the second out of date. Only the latest
    // update for this task counts, so going back to an earlier choice is still saved.
    const latest = pending.filter(saved => saved.taskId === taskId).at(-1);
    if (latest && isSameUpdate(latest, item)) {
      noteUnsaved.current = false;
      setFeedback({ tone: 'info', text: 'This update is already saved on this device. It was not saved again.' });
      return;
    }
    if (!savePending([...pending, item])) { setFeedback({ tone: 'error', text: 'Not saved. This device could not store the update. Your entries are still here.' }); return; }
    noteUnsaved.current = false;
    setFeedback({ tone: 'info', text: 'Command saved on this device. Sync to persist it to the property.' });
  }

  async function sync() {
    setBusy(true); setRefused(null); setSendProblem(null); setFeedback(null); let remaining = [...pending], confirmed = 0;
    const earlier = () => confirmed ? ` ${confirmed} earlier update${confirmed === 1 ? ' was' : 's were'} sent.` : '';
    try {
      for (const item of pending) {
        if (!item.options.expectedUpdatedAt) throw new Error(TOO_OLD);
        // Recorded before sending, so closing the page mid-send cannot leave the update looking unsent.
        const unconfirmed = remaining.map(candidate => candidate.options.idempotencyKey === item.options.idempotencyKey ? { ...candidate, unconfirmed: true as const } : candidate);
        store(unconfirmed);
        const result = await updateHousekeepingTaskAction(item.taskId, item.status, item.options).catch(() => null);
        if (!result || (!result.ok && NO_ANSWER.test(result.message))) {
          setPending(unconfirmed);
          setSendProblem({ tone: 'error', text: `No answer came back for ${taskLabel(item.taskId)}, so it may already have been applied. Refresh tasks to check. Sending it again will not apply it twice.${earlier()}` });
          return;
        }
        // A stated refusal settles this attempt. An update left unconfirmed by an earlier one stays marked.
        if (!result.ok) store(remaining);
        unwrapAction(result);
        remaining = remaining.filter(candidate => candidate.options.idempotencyKey !== item.options.idempotencyKey);
        // The server recognises an update it has already applied, so sending the leftover copy again is safe.
        if (!savePending(remaining)) { setPending(unconfirmed); setSendProblem({ tone: 'error', text: `The update for ${taskLabel(item.taskId)} was sent, but this device could not remove its saved copy, so it is still listed. Sending it again will not apply it twice.${earlier()}` }); confirmed++; return; }
        confirmed++;
      }
      setFeedback({ tone: 'success', text: 'All saved updates were sent.' });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Sending failed.';
      // Updates are sent from the top and accepted ones removed, so the first one left is the one that stopped here.
      if (remaining.length) setRefused({ key: remaining[0].options.idempotencyKey, reason });
      setSendProblem({ tone: 'error', text: `${reason}${earlier()} The remaining updates stay on this device.` });
    } finally {
      setBusy(false);
      // Also when sending stopped partway: the updates already accepted have changed their tasks.
      if (confirmed) onRefresh();
    }
  }

  // The staff list can be loading, unavailable, or no longer include the assignee. Without an option of their own the
  // picker would read "Unassigned" while still saving them.
  const unlistedAssignee = selectedTask?.assignedTo && !dispatchStaff.some(person => person.id === currentAssigneeId) ? selectedTask.assignedTo : null;
  // A newer staff list can also lack the person just chosen here; the same applies to them.
  const unlistedChoice = selectedTask && staffId && staffId !== unlistedAssignee?.id && !dispatchStaff.some(person => person.id === staffId);
  // A saved update holds only its task's ID; the room comes from the loaded tasks. Without it, say why. The ID stays as a
  // reference so that two such updates can still be told apart.
  const taskLabel = (id: string) => {
    const task = tasks.find(item => item.id === id);
    return task ? `Room ${task.room?.roomNumber || '—'} · ${humanize(task.taskType)}`
      : `${tasksRead === 'loading' ? 'Room still loading' : tasksRead === 'failed' ? 'Room could not be loaded' : 'Room unknown, task not in the current list'} (task reference ${id})`;
  };
  // One task can have several saved updates; who each one assigns, and its notes, are what tell them apart.
  const updateDetails = ({ options }: Pending) => {
    const assignee = [...dispatchStaff, ...staff, ...tasks.map(task => task.assignedTo)].find(person => person?.id === options.assignedToId);
    return [options.assignedToId ? `Assign to ${assignee?.name || 'staff member (name unavailable)'}` : 'Unassigned', options.notes].filter(Boolean).join(' · ');
  };

  const untriedText = (count: number) => count ? `${count} later update${count === 1 ? ' has' : 's have'} not been tried. ` : '';
  const refusedMark = refused?.reason === TOO_OLD ? 'Too old to send' : 'Refused when last sent';
  const refusedAdvice = refused?.reason === TOO_OLD || CONFLICT.test(refused?.reason ?? '')
    ? 'Sending this saved copy again cannot succeed. Refresh tasks and review the task first. Then discard this copy, and enter the update again if it is still needed.'
    : 'Refresh tasks and review the task and the reason before sending again. Discard this copy only if it is no longer needed.';
  // Built from the list as it is now, so the message never points to a row that has been discarded.
  const refusedIndex = pending.findIndex(item => item.options.idempotencyKey === refused?.key);
  const shownProblem = !sendProblem || !refused ? sendProblem : refusedIndex < 0 ? null
    : { ...sendProblem, text: `${sendProblem.text} Sending stopped at ${taskLabel(pending[refusedIndex].taskId)}. ${untriedText(pending.length - refusedIndex - 1)}What to do is shown on its row below.` };
  const unconfirmedCount = pending.filter(item => item.unconfirmed).length;

  return (
    <div className="space-y-5">
      {pending.length ? (
        <Callout
          tone="warning"
          title={`${pending.length} update${pending.length === 1 ? '' : 's'} saved on this device${unconfirmedCount ? '' : ' only'}`}
          action={<Button size="sm" disabled={busy} onClick={sync}><CloudUpload aria-hidden="true" />{busy ? 'Sending…' : 'Send now'}</Button>}
        >
          {unconfirmedCount ? `${unconfirmedCount} may already have been applied. Refresh tasks to check; discarding an update here does not undo it.` : 'Other staff cannot see these updates until you send them.'}
        </Callout>
      ) : null}

      {(staffRead === 'failed' || staffRead === 'retrying') && !dispatchStaff.length ? (
        <Callout role="alert" tone="danger" title="The staff list could not be loaded" action={<Button type="button" size="sm" variant="outline" disabled={staffRead === 'retrying'} onClick={retryStaff}><RefreshCw aria-hidden="true" />{staffRead === 'retrying' ? 'Loading staff…' : 'Load staff again'}</Button>}>
          Tasks cannot be assigned to anyone new until it loads. Your entries are still here.
        </Callout>
      ) : null}

      <FormGrid columns={3}>
        <Field label="Open task" htmlFor="dispatch-task">
          <NativeSelect id="dispatch-task" aria-label="Housekeeping task" value={taskId} onChange={event => { noteUnsaved.current = false; setSendProblem(null); setTaskId(event.target.value); setStaffId(tasks.find(task => task.id === event.target.value)?.assignedTo?.id || ''); }}>
            <option value="">Select open task</option>
            {openTasks.map(task => <option key={task.id} value={task.id}>Room {task.room?.roomNumber} · {humanize(task.taskType)} · {humanize(task.status)}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Assign to" htmlFor="dispatch-staff">
          <NativeSelect id="dispatch-staff" aria-label="Assigned housekeeping staff" value={staffId} onChange={event => setStaffId(event.target.value)}>
            <option value="">Unassigned</option>
            {unlistedAssignee ? <option value={unlistedAssignee.id}>{unlistedAssignee.name || 'Name unavailable'} (current assignee)</option> : null}
            {unlistedChoice ? <option value={staffId}>Selected staff member (no longer listed)</option> : null}
            {dispatchStaff.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </NativeSelect>
        </Field>
        <Field label="Notes" htmlFor="dispatch-notes" optional>
          <FieldInput id="dispatch-notes" aria-label="Inspection or dispatch notes" placeholder="Inspection, discrepancy or dispatch notes" value={notes} onChange={event => { noteUnsaved.current = Boolean(event.target.value.trim()); setNotes(event.target.value); }} />
        </Field>
      </FormGrid>
      <CheckboxField checked={inspected} onChange={setInspected} label="Cleanliness, safety and repairs checked" description="Required before completing an inspection task." />
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={busy || !selectedTask} onClick={() => queue(false)}><ListPlus aria-hidden="true" />Save assignment</Button>
        <Button type="button" size="sm" variant="outline" disabled={busy || !selectedTask} onClick={() => queue(true)}><ListPlus aria-hidden="true" />Mark complete</Button>
        <Button type="button" size="sm" disabled={busy || !pending.length} onClick={sync}><CloudUpload aria-hidden="true" />Send {pending.length} saved</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { if (staffRead === 'failed') retryStaff(); onRefresh(); }}><RefreshCw aria-hidden="true" />Refresh tasks</Button>
      </div>
      <ActionMessage feedback={shownProblem} />
      <ActionMessage feedback={feedback} />

      {pending.length ? (
        <ul className="divide-y rounded-lg border">
          {pending.map((item, index) => (
            <li key={item.options.idempotencyKey} className="flex flex-col gap-2 px-3 py-2.5 text-sm sm:flex-row sm:items-center sm:justify-between">
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{taskLabel(item.taskId)}</span>
                <StatusPill kind="task" value={item.options.expectedStatus} />
                <span className="text-muted-foreground" aria-hidden="true">→</span>
                <StatusPill kind="task" value={item.status} />
                <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{updateDetails(item)}</span>
                {item.unconfirmed ? <StatusPill tone="warning" label="May already be applied" /> : null}
                {item.options.idempotencyKey === refused?.key ? <>
                  <StatusPill tone="danger" label={refusedMark} />
                  <span className="basis-full text-muted-foreground">{`${refused.reason === TOO_OLD ? '' : `Reason: ${refused.reason} `}${refusedAdvice} ${untriedText(pending.length - index - 1)}`.trim()}</span>
                </> : null}
              </span>
              <Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Discard update: ${taskLabel(item.taskId)} · ${humanize(item.status)} · ${updateDetails(item)}${item.options.idempotencyKey === refused?.key ? ` · ${refusedMark.toLowerCase()}` : ''}${item.unconfirmed ? ' · may already be applied' : ''}`} onClick={() => discard(item)}><Trash2 aria-hidden="true" />Discard</Button>
            </li>
          ))}
        </ul>
      ) : null}
      <FormNote>Updates stay on this device until you send them. Each one is checked against the task's current status when it is sent.</FormNote>
    </div>
  );
}
