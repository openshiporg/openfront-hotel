'use client';

import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';

import { CalendarDays, Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { downloadReport, ExecutiveDashboard, REPORT_PERIODS, type OperationalReport } from '@/features/platform/analytics/components/ExecutiveDashboard';
import { toast } from 'sonner';
import { Segmented } from '@/features/platform/components/FilterTabs';
import { MetaItem, PlatformPage } from '@/features/platform/components/PlatformPage';
import { WorkspaceError } from '@/features/platform/components/WorkspaceControls';
import { formatStay } from '@/features/platform/lib/format';
import { getOperationalReport } from '../actions';

function reportRange(period: string, businessDate: string) {
  const now = new Date(businessDate);
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const addUtcDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);
  const tomorrow = addUtcDays(today, 1);
  if (period === 'today') return { start: today, end: tomorrow };
  if (period === '7d') return { start: addUtcDays(tomorrow, -7), end: tomorrow };
  if (period === 'mtd') return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: tomorrow };
  if (period === 'ytd') return { start: new Date(Date.UTC(now.getUTCFullYear(), 0, 1)), end: tomorrow };
  if (period === 'next30') return { start: today, end: addUtcDays(today, 30) };
  return { start: addUtcDays(tomorrow, -30), end: tomorrow };
}

export function AnalyticsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const period = searchParams?.get('period');
  const selectedPeriod = REPORT_PERIODS.find(option => option.value === period)?.value ?? '30d';
  const latestRead = React.useRef(0);
  const [result, setResult] = React.useState<{
    period: string;
    read: number;
    report: OperationalReport | null;
    error: string | null;
  } | null>(null);
  const current = result?.period === selectedPeriod ? result : null;
  const loading = !current;
  const report = current?.report;
  const error = current?.error;
  const [businessDate, setBusinessDate] = React.useState(() => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  });

  const fetchData = React.useCallback(async () => {
    const read = ++latestRead.current;
    setResult(null);
    try {
      const { start, end } = reportRange(selectedPeriod, businessDate);
      const report = await getOperationalReport(start.toISOString(), end.toISOString()) as OperationalReport;
      if (read !== latestRead.current) return;
      const { summary } = report;
      // The first read may be anchored to the device day, not the hotel's open day.
      if (summary.businessDate.slice(0, 10) !== businessDate.slice(0, 10)) {
        setBusinessDate(summary.businessDate);
        return;
      }
      if (Date.parse(summary.start) !== start.getTime() || Date.parse(summary.end) !== end.getTime()) {
        throw new Error('The returned report does not match the requested period.');
      }
      setResult({ period: selectedPeriod, read, report, error: null });
    } catch (error) {
      if (read !== latestRead.current) return;
      console.error('Failed to fetch operational report:', error);
      const message = error instanceof Error && error.message ? error.message : 'Source records could not be aggregated.';
      setResult({ period: selectedPeriod, read, report: null, error: message });
      toast.error('Report unavailable', { description: message });
    }
  }, [selectedPeriod, businessDate]);

  React.useEffect(() => {
    void fetchData();
    return () => { latestRead.current++; };
  }, [fetchData]);

  const handlePeriodChange = (period: string) => {
    const params = new URLSearchParams(searchParams?.toString() || '');
    params.set('period', period);
    router.push(`?${params.toString()}`);
  };

  return (
    <PlatformPage
      title="Analytics"
      description="Occupancy, ADR, RevPAR, posted revenue, tax, payments, refunds and folio exposure — derived from source records."
      meta={report && <MetaItem icon={CalendarDays}>Business date {formatStay(report.summary.businessDate)}</MetaItem>}
      actions={(
        <>
          <Segmented label="Reporting period" value={selectedPeriod} onChange={handlePeriodChange} options={REPORT_PERIODS.map((period) => ({ value: period.value, label: period.label }))} />
          <Button variant="outline" size="sm" onClick={fetchData} disabled={loading}><RefreshCw className={loading ? 'animate-spin' : undefined} aria-hidden="true" />Refresh</Button>
          <Button variant="outline" size="sm" disabled={!report} onClick={() => report && current.read === latestRead.current && downloadReport(report)}><Download aria-hidden="true" />Export CSV</Button>
        </>
      )}
    >
      {error ? <WorkspaceError message={error} onRetry={fetchData} title="Report unavailable" /> : (
        <ExecutiveDashboard report={report ?? null} selectedPeriod={selectedPeriod} onPeriodChange={handlePeriodChange} onRefresh={fetchData} loading={loading} />
      )}
    </PlatformPage>
  );
}
