import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client.js';
import { fmtPrice } from '../../lib/format.js';
import BarChart from './BarChart.jsx';

const PRESETS = [
  { id: '7d', label: 'Last 7 days' },
  { id: '7w', label: 'Last 7 weeks' },
  { id: '7m', label: 'Last 7 months' },
  { id: 'ytd', label: 'Year to date' },
];

export default function DashboardTab() {
  const [preset, setPreset] = useState('7d');
  const statsQuery = useQuery({
    queryKey: ['owner-dashboard', preset],
    queryFn: () => api(`/owner/dashboard?preset=${preset}`),
  });
  const stats = statsQuery.data;

  return (
    <>
      <div className="range-presets" style={{ justifyContent: 'flex-start', marginBottom: '1rem' }}>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={preset === p.id ? 'on' : ''}
            onClick={() => setPreset(p.id)}
          >
            {p.label}
          </button>
        ))}
      </div>

      {statsQuery.isLoading && <div className="loading">Loading dashboard…</div>}
      {statsQuery.isError && <p className="error-text">{statsQuery.error.message}</p>}

      {stats && (
        <>
          <div className="owner-grid cols-3">
            <Kpi
              label="Lessons"
              value={String(stats.lessons)}
              hint={stats.awaitingCount > 0 ? `${stats.awaitingCount} more awaiting completion` : undefined}
            />
            <Kpi
              label="Floor fees collected"
              value={fmtPrice(stats.floorFeeCents)}
              hint={
                stats.floorFeesPendingCents > 0
                  ? `${fmtPrice(stats.floorFeesPendingCents)} waiting on Requests`
                  : undefined
              }
            />
            <Kpi label="Lesson revenue" value={fmtPrice(stats.revenueCents)} />
            <Kpi label="Students" value={String(stats.uniqueStudents)} hint="Unique people in lessons" />
            <Kpi label="Coaches teaching" value={String(stats.coachesTeaching)} />
            <Kpi
              label="Late fees collected"
              value={fmtPrice(stats.lateFeesCollectedCents || 0)}
              hint={
                stats.lateFeesUnpaidCents > 0
                  ? `${fmtPrice(stats.lateFeesUnpaidCents)} added but not paid yet`
                  : undefined
              }
            />
          </div>

          <ManagedCoaches />

          <div className="owner-grid cols-2" style={{ marginTop: '1rem' }}>
            <div className="card">
              <div className="section-title">Lessons</div>
              <p className="muted" style={{ fontSize: '13px', marginBottom: '0.85rem' }}>
                Lessons coaches marked complete, plus past lessons for coaches who don&apos;t track
                payments. No-charge lessons aren&apos;t counted.
              </p>
              <BarChart points={stats.series} valueKey="lessons" formatValue={(n) => String(n)} />
            </div>
            <div className="card">
              <div className="section-title">Floor fees collected</div>
              <p className="muted" style={{ fontSize: '13px', marginBottom: '0.85rem' }}>
                Counted on the day you mark a lesson Floor Fee Received or Payout Sent on the
                Requests page, using the fee saved when the lesson was completed. For coaches who
                don&apos;t track payments, the fee counts once the lesson has ended.
              </p>
              <BarChart points={stats.series} valueKey="floorFeeCents" formatValue={fmtPrice} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0];
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return `${first}${last}`.toUpperCase();
}

function ManagedCoaches() {
  const studioQuery = useQuery({
    queryKey: ['owner-studio'],
    queryFn: () => api('/owner/studio'),
  });
  const coaches = (studioQuery.data?.teachers || [])
    .filter((t) => t.ownerManaged)
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.fullName.localeCompare(b.fullName));

  if (!studioQuery.data) return null;

  return (
    <div className="card managed-coaches">
      <div className="managed-coaches-head">
        <div className="section-title" style={{ marginBottom: 0 }}>Managed coaches</div>
        <span className="muted" style={{ fontSize: '13px' }}>
          {coaches.length} coach{coaches.length === 1 ? '' : 'es'}
        </span>
      </div>
      {coaches.length === 0 ? (
        <p className="muted" style={{ fontSize: '14px', margin: 0 }}>
          No managed coaches yet. Turn on Manage for a coach on the{' '}
          <Link to="/owner?tab=coaches">Coaches</Link> tab.
        </p>
      ) : (
        <div className="managed-coach-grid">
          {coaches.map((coach) => (
            <Link
              key={coach.id}
              to={`/owner/coaches/${coach.id}/schedule`}
              className={`managed-coach${coach.isActive ? '' : ' inactive'}`}
              aria-label={`Open ${coach.fullName}'s schedule`}
            >
              <span className="managed-coach-avatar" aria-hidden="true">{initials(coach.fullName)}</span>
              <span className="managed-coach-text">
                <span className="managed-coach-name">{coach.fullName}</span>
                <span className="managed-coach-sub">
                  {[coach.tierName, coach.isActive ? null : 'Inactive'].filter(Boolean).join(' · ') ||
                    'View schedule'}
                </span>
              </span>
              <span className="managed-coach-arrow" aria-hidden="true">›</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, hint }) {
  return (
    <div className="card kpi-card">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      {hint && <div className="kpi-hint">{hint}</div>}
    </div>
  );
}
