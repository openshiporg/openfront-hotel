'use client';

import React from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Ban, CheckCircle2, ExternalLink, MoreHorizontal, Play, RefreshCw, ShieldCheck, UserCheck, Wrench } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { FilterTabs } from '@/features/platform/components/FilterTabs';
import { PlatformPage } from '@/features/platform/components/PlatformPage';
import { StatStrip } from '@/features/platform/components/Stats';
import { StatusPill, Tag } from '@/features/platform/components/StatusPill';
import { Panel, PanelToolbar } from '@/features/platform/components/Surface';
import { WorkspaceControls, WorkspaceEmpty, WorkspaceError, WorkspaceLoading, WorkspaceSelect } from '@/features/platform/components/WorkspaceControls';
import { formatDateTime, humanize } from '@/features/platform/lib/format';
import { statusMeta, TONE_EDGE } from '@/features/platform/lib/status';
import { workspaceResultLabel } from '@/features/platform/lib/workspace';
import { usePagedList } from '@/features/platform/lib/pagedList';
import { getMaintenanceWorkspace, updateMaintenanceStatusAction } from '../actions';
import MaintenanceCommercialPanel from '../MaintenanceCommercialPanel';

const maintenancePriorityOrder: Record<string, number> = { emergency: 4, high: 3, medium: 2, low: 1 };

const STATUS_TABS = ['reported', 'assigned', 'in_progress', 'completed', 'verified', 'cancelled'];

const ISO_STAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/;

const STAMP_FORMAT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

function stampText(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : STAMP_FORMAT.format(date);
}

/** Request history as staff read it: readable times, no record-keeping lines. */
function readableNotes(notes?: string | null) {
  if (!notes) return '';
  return notes.split('\n').map((line) => {
    const text = line.trim();
    if (!text || /^Created from /i.test(text)) return '';
    const stamped = text.match(new RegExp(`^\\[(${ISO_STAMP.source})\\]\\s*(.*)$`));
    if (stamped) return `${stampText(stamped[1])} · ${stamped[2]}`;
    return text.replace(new RegExp(`\\s*(?:at\\s+)?${ISO_STAMP.source}`, 'g'), '').trim();
  }).filter(Boolean).join('\n');
}

interface MaintenanceRequestItem {
  id: string;
  title: string;
  category: string;
  priority: string;
  status: string;
  notes?: string | null;
  completedAt?: string | null;
  room?: {
    id: string;
    roomNumber: string;
    status?: string | null;
  } | null;
  assignedTo?: {
    id: string;
    name: string;
  } | null;
  createdAt?: string | null;
}

/** Which issue a message is about; several rooms can be updated at once. */
const issueLabel = (request: MaintenanceRequestItem) => `${request.title}${request.room?.roomNumber ? ` · Room ${request.room.roomNumber}` : ''}`;

export function MaintenancePage() {
  // The view is kept in the address, so Back from a request record returns to the same list.
  const params = useSearchParams();
  const fromAddress = (name: string, allowed: string[], fallback: string) => { const value = params?.get(name) || ''; return allowed.includes(value) ? value : fallback; };
  const [updating, setUpdating] = React.useState<string[]>([]);
  const [saved, setSaved] = React.useState<Array<{ row: MaintenanceRequestItem; now: Partial<MaintenanceRequestItem> }>>([]);
  const [searchText, setSearchText] = React.useState(() => (params?.get('search') || '').slice(0, 160));
  const [search, setSearch] = React.useState(() => searchText.trim());
  const [statusFilter, setStatusFilter] = React.useState(() => fromAddress('status', STATUS_TABS, 'all'));
  const [sort, setSort] = React.useState(() => fromAddress('sort', ['recent'], 'priority'));
  const [priorityFilter, setPriorityFilter] = React.useState(() => fromAddress('priority', Object.keys(maintenancePriorityOrder), 'all'));

  React.useEffect(() => { const timer = window.setTimeout(() => setSearch(searchText.trim()), 300); return () => window.clearTimeout(timer); }, [searchText]);
  React.useEffect(() => {
    const next = new URLSearchParams();
    if (search) next.set('search', search);
    if (statusFilter !== 'all') next.set('status', statusFilter);
    if (priorityFilter !== 'all') next.set('priority', priorityFilter);
    if (sort !== 'priority') next.set('sort', sort);
    const query = next.size ? `?${next}` : '';
    if (window.location.search !== query) window.history.replaceState(null, '', `${window.location.pathname}${query}`);
  }, [search, statusFilter, priorityFilter, sort]);
  // Search, filters and priority order run on the server over every request; pages load on demand.
  const view = JSON.stringify({ search, statusFilter, priorityFilter, sort });
  const list = usePagedList<MaintenanceRequestItem, { counts: Record<string, number>; view: string }>(async (skip) => {
    const data = await getMaintenanceWorkspace({ search, status: statusFilter, priority: priorityFilter, sort, skip });
    return { items: data.requests as MaintenanceRequestItem[], total: data.total, extra: { counts: data.statusCounts, view } };
  }, view);
  const { total, loading, error } = list;
  // After a failed read the rows on hand may belong to the previous search or filter; those are not this view's requests.
  const otherView = Boolean(error) && list.extra?.view !== view;
  // A row keeps its saved status until the list is read again, in case that read fails.
  const requests = otherView ? [] : list.items.map((row) => ({ ...row, ...saved.find((entry) => entry.row === row)?.now }));
  const rows = React.useRef(list.items);
  rows.current = list.items;
  const counts = otherView ? undefined : list.extra?.counts;
  const fetchRequests = list.reload;

  const updateStatus = async (request: MaintenanceRequestItem, status: string, notes: string) => {
    setUpdating((prev) => [...prev, request.id]);
    try {
      const response = await updateMaintenanceStatusAction(request.id, status, notes);
      const row = rows.current.find((item) => item.id === request.id);
      if (response.ok && response.data && row) setSaved((prev) => [...prev.filter((entry) => entry.row !== row), { row, now: response.data }]);
      await fetchRequests();
      if (!response.ok) {
        toast.error('Unable to update request', { description: `${issueLabel(request)}: ${response.message}` });
        return;
      }
      toast.success('Maintenance updated', { description: `${issueLabel(request)}: marked ${status.replace('_', ' ')}.` });
    } catch (error) {
      console.error('Failed to update maintenance request:', error);
      await fetchRequests();
      toast.error('No answer about this request', { description: `${issueLabel(request)}: the change may have been saved. Check its status before trying again.` });
    } finally {
      setUpdating((prev) => prev.filter((id) => id !== request.id));
    }
  };

  const statusCount = (value: string) => Number(counts?.[value] || 0);
  // Nothing read is not zero.
  const stat = (value: number) => counts ? value : '—';
  const openCount = statusCount('reported') + statusCount('assigned') + statusCount('in_progress');
  const allCount = ['reported', 'assigned', 'in_progress', 'completed', 'verified', 'cancelled'].reduce((sum, value) => sum + statusCount(value), 0);
  const visibleRequests = requests;

  const nextStep = (request: MaintenanceRequestItem) => {
    if (request.status === 'reported') return { status: 'assigned', label: 'Accept', icon: UserCheck, note: 'Accepted from maintenance dashboard' };
    if (request.status === 'assigned') return { status: 'in_progress', label: 'Start work', icon: Play, note: 'Work started from maintenance dashboard' };
    if (request.status === 'in_progress') return { status: 'completed', label: 'Complete', icon: CheckCircle2, note: 'Maintenance marked complete; room sent to inspection' };
    if (request.status === 'completed') return { status: 'verified', label: 'Return to service', icon: ShieldCheck, note: 'Verified and returned to service' };
    return null;
  };

  return (
    <PlatformPage
      title="Maintenance"
      description="Property issues from report to repair to a separate return-to-service verification."
      actions={(
        <>
          <Button variant="outline" size="sm" onClick={fetchRequests} disabled={loading}><RefreshCw className={loading ? 'animate-spin' : undefined} aria-hidden="true" />Refresh</Button>
          <Button size="sm" asChild><Link href="/dashboard/platform/housekeeping"><Wrench aria-hidden="true" />Report from room board</Link></Button>
        </>
      )}
    >
      <StatStrip
        loading={loading && !requests.length}
        items={[
          { label: 'Open', value: stat(openCount), tone: 'info', hint: 'Reported, assigned or in progress' },
          { label: 'Emergency', value: stat(statusCount('emergencyOpen')), tone: statusCount('emergencyOpen') ? 'danger' : 'neutral', hint: 'Not yet verified', onSelect: () => setPriorityFilter(priorityFilter === 'emergency' ? 'all' : 'emergency'), active: priorityFilter === 'emergency' },
          { label: 'In progress', value: stat(statusCount('in_progress')), tone: 'progress', hint: 'Work underway', onSelect: () => setStatusFilter(statusFilter === 'in_progress' ? 'all' : 'in_progress'), active: statusFilter === 'in_progress' },
          { label: 'Needs verification', value: stat(statusCount('completed')), tone: 'accent', hint: 'Ready to return to service', onSelect: () => setStatusFilter(statusFilter === 'completed' ? 'all' : 'completed'), active: statusFilter === 'completed' },
        ]}
      />

      {/* Once a list has been read the search stays in place, so typing is not interrupted while it reloads or fails. */}
      {!list.extra ? (error ? <WorkspaceError message={error} onRetry={fetchRequests} title="Maintenance workspace unavailable" /> : <WorkspaceLoading label="Loading maintenance queue" />) : (
        <Panel>
          <div className="border-b px-4 sm:px-5">
            <FilterTabs
              label="Filter maintenance requests"
              value={statusFilter}
              onChange={setStatusFilter}
              tabs={[{ value: 'all', label: 'All', count: counts ? allCount : undefined }, ...STATUS_TABS.map((value) => ({ value, label: statusMeta('maintenance', value).label, count: counts ? statusCount(value) : undefined, tone: statusMeta('maintenance', value).tone }))]}
            />
          </div>
          <PanelToolbar>
            <WorkspaceControls search={searchText} onSearchChange={setSearchText} searchLabel="Search issue, room, category, assignee or note" resultLabel={loading ? 'Searching…' : otherView ? undefined : workspaceResultLabel(requests.length, total, 'requests')}>
              <WorkspaceSelect label="Filter by priority" value={priorityFilter} onChange={setPriorityFilter}><option value="all">All priorities</option>{Object.keys(maintenancePriorityOrder).map((value) => <option key={value} value={value}>{statusMeta('priority', value).label}</option>)}</WorkspaceSelect>
              <WorkspaceSelect label="Sort maintenance requests" value={sort} onChange={setSort}><option value="priority">Sort: priority</option><option value="recent">Sort: most recent</option></WorkspaceSelect>
            </WorkspaceControls>
          </PanelToolbar>
          {error && !requests.length ? <div className="p-4"><WorkspaceError message={error} onRetry={fetchRequests} title="Maintenance requests could not be loaded" /></div>
          : loading && !requests.length ? <WorkspaceLoading label="Loading maintenance queue" className="rounded-none border-0" />
          : visibleRequests.length === 0 ? (
            <WorkspaceEmpty icon={Wrench} title={search || statusFilter !== 'all' || priorityFilter !== 'all' ? 'No requests match this view' : 'No maintenance issues reported'} description={search || statusFilter !== 'all' || priorityFilter !== 'all' ? 'Clear the search or filters.' : 'Reported room issues enter this queue for triage, repair and return-to-service verification.'} onClear={search || statusFilter !== 'all' || priorityFilter !== 'all' ? () => { setSearchText(''); setStatusFilter('all'); setPriorityFilter('all'); } : undefined} />
          ) : (
            <ul className="divide-y">
              {visibleRequests.map((request) => {
                const step = nextStep(request);
                const priorityTone = statusMeta('priority', request.priority).tone;
                const busy = updating.includes(request.id);
                const closed = ['verified', 'cancelled'].includes(request.status);
                return (
                  <li key={request.id} className={cn('border-l-[3px] px-4 py-4 sm:px-5', TONE_EDGE[priorityTone], closed && 'opacity-75')}>
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{request.title}</p>
                          <StatusPill kind="priority" value={request.priority} />
                          <StatusPill kind="maintenance" value={request.status} />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">{request.room?.roomNumber ? `Room ${request.room.roomNumber}` : 'No room'}</span>
                          {request.room?.status ? <StatusPill kind="room" value={request.room.status} /> : null}
                          <Tag>{humanize(request.category)}</Tag>
                          <span>{request.assignedTo?.name ? `Assigned to ${request.assignedTo.name}` : 'Unassigned'}</span>
                          {request.createdAt ? <span>Reported {formatDateTime(request.createdAt)}</span> : null}
                          {request.completedAt ? <span>Completed {formatDateTime(request.completedAt)}</span> : null}
                        </div>
                        {readableNotes(request.notes) ? <p className="max-w-3xl whitespace-pre-line text-sm text-muted-foreground">{readableNotes(request.notes)}</p> : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {step ? (
                          <Button size="sm" variant={step.status === 'verified' ? 'default' : 'outline'} disabled={busy} onClick={() => updateStatus(request, step.status, step.note)}>
                            <step.icon aria-hidden="true" />{step.label}
                          </Button>
                        ) : null}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" className="size-8" aria-label={`More actions for ${request.title}`}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-52 [&_svg]:size-4">
                            {request.status === 'reported' ? (
                              <DropdownMenuItem disabled={busy} onSelect={() => updateStatus(request, 'in_progress', 'Work started from maintenance dashboard')}><Play aria-hidden="true" />Start work now</DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem asChild><Link href={`/dashboard/maintenance-requests/${request.id}`}><ExternalLink aria-hidden="true" />Request record</Link></DropdownMenuItem>
                            {!['completed', 'verified', 'cancelled'].includes(request.status) ? (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem disabled={busy} className="text-rose-700 focus:text-rose-700 dark:text-rose-400" onSelect={() => updateStatus(request, 'cancelled', 'Cancelled from maintenance dashboard')}><Ban aria-hidden="true" />Cancel request</DropdownMenuItem>
                              </>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                    <div className="mt-3"><MaintenanceCommercialPanel requestId={request.id} issue={issueLabel(request)} /></div>
                  </li>
                );
              })}
            </ul>
          )}
          {error && requests.length ? <div className="border-t p-4"><WorkspaceError message={error} onRetry={fetchRequests} title="Maintenance could not be refreshed" /></div> : null}
          {list.hasMore && list.extra?.view === view ? (
            <div className="flex items-center justify-between gap-3 border-t px-4 py-3 text-xs text-muted-foreground">
              <span role="status">Showing {requests.length} of {total} requests</span>
              <Button size="sm" variant="outline" disabled={list.loadingMore} onClick={() => void list.loadMore()}>{list.loadingMore ? 'Loading…' : 'Load more'}</Button>
            </div>
          ) : null}
        </Panel>
      )}
    </PlatformPage>
  );
}

export default MaintenancePage;
