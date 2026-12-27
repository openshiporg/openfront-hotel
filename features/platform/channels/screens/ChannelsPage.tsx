'use client';

import React from 'react';
import { ChannelDraftForm } from '../components/ChannelDraftForm';
import { DownloadCloud, RefreshCw, RotateCcw, Send, Waypoints } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { PlatformPage } from '@/features/platform/components/PlatformPage';
import { StatStrip } from '@/features/platform/components/Stats';
import { StatusPill, Tag } from '@/features/platform/components/StatusPill';
import { Callout, DetailList, Panel, PanelToolbar, SectionLabel } from '@/features/platform/components/Surface';
import { WorkspaceControls, WorkspaceEmpty, WorkspaceError, WorkspaceLoading, WorkspaceSelect } from '@/features/platform/components/WorkspaceControls';
import { formatDateTime, formatStayRange, humanize } from '@/features/platform/lib/format';
import { applyWorkspaceView, workspaceResultLabel } from '@/features/platform/lib/workspace';
import { getChannelWorkspace, retryFailedChannelSyncsAction, runChannelSyncAction } from '../actions';

interface ChannelItem {
  id: string;
  name: string;
  channelType: string;
  isActive: boolean;
  syncInventory?: boolean | null;
  syncRates?: boolean | null;
  commission?: number | null;
  syncStatus: string;
  lastSyncAt?: string | null;
  syncErrorCount: number;
  latestSyncError?: string | null;
  latestSyncErrorAt?: string | null;
}

interface ChannelReservationItem {
  id: string;
  externalId: string;
  guestName: string;
  checkInDate: string;
  checkOutDate: string;
  channelStatus?: string | null;
  totalAmount?: number | null;
  commission?: number | null;
  channel?: { id: string; name: string } | null;
  reservation?: { id: string; confirmationNumber: string; status: string } | null;
  roomType?: { id: string; name: string } | null;
}

interface ChannelSyncEventItem {
  id: string;
  action: string;
  status: string;
  message?: string | null;
  errorMessage?: string | null;
  attempts?: number | null;
  nextAttemptAt?: string | null;
  occurredAt?: string | null;
  channel?: { id: string; name: string } | null;
}

function formatMoneyCents(amount?: number | null) {
  if (amount === null || amount === undefined) return '--';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount / 100);
}

type SyncMode = 'push' | 'pull';
const SYNC_ACTION: Record<SyncMode, string> = { push: 'inventory_push', pull: 'reservation_pull' };
const RETRY = 'retry:all';
const SYNC_LABEL: Record<SyncMode, string> = { push: 'Inventory push', pull: 'Reservation pull' };

/** The newest recorded inventory push or reservation pull; each succeeds or fails on its own. */
const lastRun = (events: ChannelSyncEventItem[], mode: SyncMode) => events.find((event) => event.action === SYNC_ACTION[mode]);

function RunResult({ run }: { run?: ChannelSyncEventItem }) {
  if (!run) return <>None recorded recently</>;
  return (
    <>
      {humanize(run.status)}{run.occurredAt ? <> · {formatDateTime(run.occurredAt)}</> : null}
      {run.status === 'failed' ? <span className="block text-xs text-muted-foreground">{run.nextAttemptAt ? <>Can be retried from {formatDateTime(run.nextAttemptAt)}</> : 'Retry failures will not send this again. Check the channel before sending it yourself.'}</span> : null}
    </>
  );
}

export function ChannelsPage() {
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('all');
  // Every sync still waiting for an answer, by channel; one channel's answer must not unlock another.
  const [syncing, setSyncing] = React.useState<string[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [channels, setChannels] = React.useState<ChannelItem[]>([]);
  const [reservations, setReservations] = React.useState<ChannelReservationItem[]>([]);
  const [events, setEvents] = React.useState<ChannelSyncEventItem[]>([]);

  // Each read is numbered; an older response must not put back a channel's previous state.
  const latestRequest = React.useRef(0);
  const fetchChannels = React.useCallback(async () => {
    const requestId = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      const data = await getChannelWorkspace() as {
        channels: ChannelItem[];
        reservations: ChannelReservationItem[];
        events: ChannelSyncEventItem[];
      };
      if (requestId !== latestRequest.current) return;
      setLoaded(true);
      setChannels(data.channels || []);
      setReservations(data.reservations || []);
      setEvents(data.events || []);
    } catch (error) {
      if (requestId !== latestRequest.current) return;
      console.error('Failed to load channels:', error);
      const message = error instanceof Error ? error.message : 'Channels could not be loaded.';
      setError(message);
      toast.error('Channel evidence unavailable', { description: message });
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    fetchChannels();
  }, [fetchChannels]);

  const retryFailedSyncs = async () => {
    setSyncing((prev) => [...prev, RETRY]);
    try {
      const response = await retryFailedChannelSyncsAction();
      await fetchChannels();
      if (!response.ok) {
        toast.error('Retry failed', { description: response.message });
        return;
      }
      const result = response.data;
      const description = `${result.processed} syncs processed, ${result.succeeded} succeeded, ${result.failed} failed.`;
      if (result.failed) toast.error('Some syncs failed again', { description });
      else if (!result.processed) toast.info('Nothing was retried', { description: 'No failed sync is due yet, or its channel is off or busy.' });
      else toast.success('Retry queue processed', { description });
    } catch (error) {
      console.error('Failed to retry channel syncs:', error);
      await fetchChannels();
      toast.error('No answer about the retry', { description: 'Some syncs may have been sent. Check each channel before trying again.' });
    } finally {
      setSyncing((prev) => prev.filter((id) => id !== RETRY));
    }
  };

  const runChannelSync = async (channel: ChannelItem, mode: SyncMode) => {
    const label = `${channel.name} · ${SYNC_LABEL[mode]}`;
    setSyncing((prev) => [...prev, channel.id]);
    try {
      const response = await runChannelSyncAction(channel.id, mode);
      await fetchChannels();
      const result = response.ok ? response.data : null;
      if (result?.status === 'success') toast.success('Channel sync complete', { description: `${label} succeeded.` });
      // Skipped: another run holds the channel, it is off, or the run lost its turn. The server says which.
      else if (result?.status === 'skipped') toast.info('Channel sync skipped', { description: `${label}: ${result.message || 'nothing was recorded.'}` });
      else toast.error('Channel sync failed', { description: `${label}: ${(response.ok ? result?.message : response.message) || 'the sync could not be completed.'}` });
    } catch (error) {
      console.error('Channel sync failed:', error);
      await fetchChannels();
      toast.error('No answer about this sync', { description: `${label} may have been sent. Check its last result before trying again.` });
    } finally {
      setSyncing((prev) => { const at = prev.indexOf(channel.id); return prev.filter((_, index) => index !== at); });
    }
  };

  const reservationsByChannel = React.useMemo(() => {
    const map = new Map<string, ChannelReservationItem[]>();
    reservations.forEach((reservation) => {
      const channelId = reservation.channel?.id;
      if (!channelId) return;
      map.set(channelId, [...(map.get(channelId) || []), reservation]);
    });
    return map;
  }, [reservations]);

  const eventsByChannel = React.useMemo(() => {
    const map = new Map<string, ChannelSyncEventItem[]>();
    events.forEach((event) => {
      const channelId = event.channel?.id;
      if (!channelId) return;
      map.set(channelId, [...(map.get(channelId) || []), event]);
    });
    return map;
  }, [events]);

  const active = channels.filter((channel) => channel.isActive);
  // A later success of one kind of sync marks the channel active; the other kind may still be failing.
  const statusOf = React.useCallback((channel: ChannelItem) => {
    const channelEvents = eventsByChannel.get(channel.id) || [];
    return (['push', 'pull'] as const).some((mode) => lastRun(channelEvents, mode)?.status === 'failed') ? 'error' : channel.syncStatus;
  }, [eventsByChannel]);
  const errored = channels.filter((channel) => statusOf(channel) === 'error');
  const paused = channels.filter((channel) => statusOf(channel) === 'paused');
  const visibleChannels = React.useMemo(() => applyWorkspaceView(channels, { search, status: statusFilter, statusOf, searchText: (channel) => [channel.name, channel.channelType, channel.latestSyncError], sortValue: (channel) => channel.name, direction: 'asc' }), [channels, search, statusFilter, statusOf]);

  // Nothing read is not zero.
  const stat = (value: number) => loaded ? value : '—';

  return (
    <PlatformPage
      title="Channels"
      description={active.length || !loaded ? 'Connections to booking channels and the last result of each sync.' : 'Connections to booking channels. Channels are off; bookings come directly through your storefront.'}
      actions={(
        <>
          <Button variant="outline" size="sm" onClick={fetchChannels} disabled={loading}><RefreshCw className={loading ? 'animate-spin' : undefined} aria-hidden="true" />Refresh</Button>
          <Button variant="outline" size="sm" onClick={retryFailedSyncs} disabled={!channels.some(channel => channel.isActive) || syncing.length > 0}><RotateCcw aria-hidden="true" />Retry failures</Button>
        </>
      )}
    >
      <Callout tone="warning" title="No channel connections are included">
        Booking.com, Expedia, Airbnb, Mews and Cloudbeds connections are not included. {!loaded ? null : active.length ? `${active.length === 1 ? 'One custom channel is' : `${active.length} custom channels are`} on and can send availability and import reservations. Rates are not sent.` : 'Channels stay off, and rates and availability are not sent to any channel.'}
      </Callout>

      <StatStrip
        loading={loading && !channels.length}
        items={[
          { label: 'Active channels', value: stat(active.length), tone: active.length ? 'success' : 'neutral', hint: loaded ? `${channels.length} configured` : 'Not loaded' },
          { label: 'Sync errors', value: stat(errored.length), tone: errored.length ? 'danger' : 'neutral', hint: 'Channels in error state', onSelect: () => setStatusFilter(statusFilter === 'error' ? 'all' : 'error'), active: statusFilter === 'error' },
          { label: 'Paused', value: stat(paused.length), tone: paused.length ? 'warning' : 'neutral', hint: 'Sync suspended', onSelect: () => setStatusFilter(statusFilter === 'paused' ? 'all' : 'paused'), active: statusFilter === 'paused' },
          { label: 'Imported bookings', value: stat(reservations.length), tone: 'info', hint: 'Pulled through the bridge' },
        ]}
      />

      <ChannelDraftForm onSaved={fetchChannels} />

      {error ? <WorkspaceError message={error} onRetry={fetchChannels} title={loaded ? 'Channels could not be refreshed' : 'Channels unavailable'} /> : null}
      {!loaded && error ? null : loading && channels.length === 0 ? <WorkspaceLoading label="Loading channels" rows={3} /> : (
        <Panel>
          <PanelToolbar>
            <WorkspaceControls search={search} onSearchChange={setSearch} searchLabel="Search channel, bridge type or sync error" resultLabel={workspaceResultLabel(visibleChannels.length, channels.length, 'channels')}>
              <WorkspaceSelect label="Filter channel sync status" value={statusFilter} onChange={setStatusFilter}><option value="all">All statuses</option><option value="active">Active</option><option value="paused">Paused</option><option value="error">Error</option><option value="success">Healthy</option></WorkspaceSelect>
            </WorkspaceControls>
          </PanelToolbar>
          {visibleChannels.length === 0 ? (
            <WorkspaceEmpty icon={Waypoints} title={channels.length ? 'No channels match this view' : 'No channels connected'} description={channels.length ? 'Clear the search or status filter.' : 'Channel connections need an agreement with the channel before they can be turned on.'} onClear={channels.length ? () => { setSearch(''); setStatusFilter('all'); } : undefined} />
          ) : (
            <ul className="divide-y">
              {visibleChannels.map((channel) => {
                const channelReservations = reservationsByChannel.get(channel.id) || [];
                const channelEvents = eventsByChannel.get(channel.id) || [];
                const lastEvent = channelEvents[0];
                const runs = { push: lastRun(channelEvents, 'push'), pull: lastRun(channelEvents, 'pull') };
                const status = statusOf(channel);
                const latestError = channel.latestSyncError || runs.push?.errorMessage || runs.pull?.errorMessage;
                const busy = syncing.includes(channel.id) || syncing.includes(RETRY);
                return (
                  <li key={channel.id} className="space-y-4 px-4 py-4 sm:px-5">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{channel.name}</p>
                          <Tag>{channel.channelType.toUpperCase()}</Tag>
                          <StatusPill kind="channel" value={status} />
                          {!channel.isActive ? <StatusPill tone="neutral" label="Inactive" /> : null}
                        </div>
                        <p className="text-xs text-muted-foreground">{channel.lastSyncAt ? <>Last attempt {formatDateTime(channel.lastSyncAt)}</> : 'Never synced'}{lastEvent ? ` · last event ${humanize(lastEvent.action)} (${humanize(lastEvent.status)})` : ''}</p>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <Button size="sm" variant="outline" disabled={!channel.isActive || busy} onClick={() => runChannelSync(channel, 'push')}><Send aria-hidden="true" />Push inventory</Button>
                        <Button size="sm" variant="outline" disabled={!channel.isActive || busy} onClick={() => runChannelSync(channel, 'pull')}><DownloadCloud aria-hidden="true" />Pull reservations</Button>
                      </div>
                    </div>
                    <DetailList
                      columns={4}
                      items={[
                        { label: 'Inventory sync', value: channel.syncInventory ? 'On' : 'Off' },
                        { label: 'Last inventory push', value: <RunResult run={runs.push} /> },
                        { label: 'Last reservation pull', value: <RunResult run={runs.pull} /> },
                        { label: 'Rate sync', value: 'Not shipped' },
                        { label: 'Commission', value: `${channel.commission || 0}%` },
                        { label: 'Errors recorded', value: channel.syncErrorCount },
                      ]}
                    />
                    {latestError ? (
                      <Callout tone={status === 'error' ? 'danger' : 'neutral'} title={status === 'error' ? 'Latest sync error' : 'Earlier sync error'}>
                        <p className="[overflow-wrap:anywhere]">{latestError}</p>
                        {channel.latestSyncErrorAt ? <p className="mt-1 text-xs opacity-80">Recorded {formatDateTime(channel.latestSyncErrorAt)}</p> : null}
                      </Callout>
                    ) : null}
                    {channelReservations.length > 0 ? (
                      <div className="space-y-2">
                        <SectionLabel>Recent channel reservations</SectionLabel>
                        <ul className="divide-y rounded-lg border text-sm">
                          {channelReservations.slice(0, 4).map((reservation) => (
                            <li key={reservation.id} className="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0">
                                <p className="truncate font-medium">{reservation.guestName} <span className="font-mono text-xs font-normal text-muted-foreground">{reservation.externalId}{reservation.reservation?.confirmationNumber ? ` → ${reservation.reservation.confirmationNumber}` : ''}</span></p>
                                <p className="text-xs text-muted-foreground">{formatStayRange(reservation.checkInDate, reservation.checkOutDate)}{reservation.roomType?.name ? ` · ${reservation.roomType.name}` : ''}</p>
                              </div>
                              <div className="flex shrink-0 items-center gap-3 text-xs">
                                <span className="tabular-nums">{formatMoneyCents(reservation.totalAmount)} <span className="text-muted-foreground">· fee {formatMoneyCents(reservation.commission)}</span></span>
                                <StatusPill tone="neutral" label={humanize(reservation.channelStatus || 'unknown')} />
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      )}
    </PlatformPage>
  );
}

export default ChannelsPage;
