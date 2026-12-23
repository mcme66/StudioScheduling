import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.js';
import { useToast } from '../Toast.jsx';
import RangePicker from '../RangePicker.jsx';
import { fmtDate, fmtPrice } from '../../lib/format.js';
import {
  initialAnchor,
  lastMonthAnchor,
  lastWeekAnchor,
  rangeBounds,
  shiftAnchor,
  thisMonthAnchor,
  thisWeekAnchor,
} from '../../lib/lessonRange.js';
import ManagedLabel from '../ManagedLabel.jsx';

function dollars(cents) {
  return String(((cents ?? 0) / 100).toFixed(2)).replace(/\.00$/, '');
}

function BalancesCard({ showManagedLabel }) {
  const balancesQuery = useQuery({
    queryKey: ['owner-balances'],
    queryFn: () => api('/owner/balances'),
  });

  const data = balancesQuery.data;
  return (
    <div className="card">
      <div className="section-title">Balances</div>
      <p className="muted" style={{ fontSize: '13px', marginBottom: '0.9rem' }}>
        Floor fees from lessons coaches have been paid for, and payouts owed for lessons the studio
        collected. Settle each lesson on the <Link to="/owner/requests">Requests</Link> page.
      </p>
      {balancesQuery.isLoading && <div className="loading">Loading…</div>}
      {balancesQuery.isError && <p className="error-text">{balancesQuery.error.message}</p>}
      {data && data.coaches.length === 0 && (
        <p className="muted" style={{ fontSize: '14px' }}>All settled up.</p>
      )}
      {data && data.coaches.length > 0 && (
        <table className="fee-table">
          <thead>
            <tr>
              <th>Coach</th>
              <th className="num">Floor fees owed</th>
              <th className="num">Payout owed</th>
            </tr>
          </thead>
          <tbody>
            {data.coaches.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.fullName}
                  <ManagedLabel show={showManagedLabel && c.ownerManaged} />
                </td>
                <td className="num">{c.floorFeesOwedCents > 0 ? fmtPrice(c.floorFeesOwedCents) : '—'}</td>
                <td className="num">{c.payoutOwedCents > 0 ? fmtPrice(c.payoutOwedCents) : '—'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Studio total</td>
              <td className="num">{fmtPrice(data.floorFeesOwedCents)}</td>
              <td className="num">{fmtPrice(data.payoutOwedCents)}</td>
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  );
}

function ratesText(percent, flatCents) {
  return `higher of ${Number(percent) || 0}% or ${fmtPrice(flatCents || 0)}`;
}

function invalidateFeeQueries(queryClient) {
  queryClient.invalidateQueries({ queryKey: ['owner-studio'] });
  queryClient.invalidateQueries({ queryKey: ['owner-floor-fees'] });
  queryClient.invalidateQueries({ queryKey: ['owner-dashboard'] });
}

function CoachRateRow({ coach, studio, showManagedLabel }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const hasOwn = coach.floorFeePercent != null || coach.floorFeeFlatCents != null;
  const initial = {
    percent: coach.floorFeePercent == null ? '' : String(coach.floorFeePercent),
    flat: coach.floorFeeFlatCents == null ? '' : dollars(coach.floorFeeFlatCents),
  };
  const [form, setForm] = useState(initial);
  useEffect(() => {
    setForm(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coach.floorFeePercent, coach.floorFeeFlatCents]);

  const dirty = form.percent !== initial.percent || form.flat !== initial.flat;

  const save = useMutation({
    mutationFn: (body) =>
      api(`/owner/teachers/${coach.id}/floor-fee-rates`, { method: 'PATCH', body }),
    onSuccess: (_data, body) => {
      const cleared = body.floorFeePercent == null && body.floorFeeFlatCents == null;
      toast(cleared ? `${coach.fullName} now uses the master rates.` : `${coach.fullName}'s rates saved.`);
      invalidateFeeQueries(queryClient);
    },
    onError: (err) => toast(err.message),
  });

  const submit = () => {
    const percent = form.percent.trim();
    const flat = form.flat.trim();
    save.mutate({
      floorFeePercent: percent === '' ? null : Number(percent),
      floorFeeFlatCents: flat === '' ? null : Math.round(Number(flat) * 100),
    });
  };

  let status;
  if (coach.floorFeeExempt) status = 'Floor fee exempt — no fee is charged';
  else if (hasOwn) status = `Own rates: ${ratesText(coach.floorFeePercent, coach.floorFeeFlatCents)}`;
  else status = 'Using master rates';

  return (
    <form
      className="coach-rate-row"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="coach-rate-name">
        <div>
          {coach.fullName}
          <ManagedLabel show={showManagedLabel && coach.ownerManaged} />
          {!coach.isActive && <span className="contact"> Inactive</span>}
        </div>
        <div className={`contact${hasOwn && !coach.floorFeeExempt ? ' coach-rate-own' : ''}`}>{status}</div>
      </div>
      <input
        type="number"
        min="0"
        max="100"
        step="0.01"
        aria-label={`${coach.fullName} percent of lesson`}
        placeholder={`${Number(studio.floorFeePercent) || 0}%`}
        value={form.percent}
        onChange={(e) => setForm((f) => ({ ...f, percent: e.target.value }))}
      />
      <input
        type="number"
        min="0"
        step="0.01"
        aria-label={`${coach.fullName} flat fee in dollars`}
        placeholder={`$${dollars(studio.floorFeeFlatCents)}`}
        value={form.flat}
        onChange={(e) => setForm((f) => ({ ...f, flat: e.target.value }))}
      />
      <div className="coach-rate-actions">
        <button type="submit" className="btn btn-primary btn-sm" disabled={!dirty || save.isPending}>
          Save
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={!hasOwn || save.isPending}
          title="Clear this coach's rates and use the master rates"
          onClick={() => save.mutate({ floorFeePercent: null, floorFeeFlatCents: null })}
        >
          Use master
        </button>
      </div>
    </form>
  );
}

function RatesCard({ studio, teachers }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    floorFeePercent: '0',
    floorFeeFlat: '0',
    lateFeePercent: '0',
    lateFeeAfterHours: '24',
  });
  const [error, setError] = useState('');

  useEffect(() => {
    setForm({
      floorFeePercent: String(studio.floorFeePercent ?? 0),
      floorFeeFlat: dollars(studio.floorFeeFlatCents),
      lateFeePercent: String(studio.lateFeePercent ?? 0),
      lateFeeAfterHours: String(studio.lateFeeAfterHours ?? 24),
    });
  }, [studio]);

  const save = useMutation({
    mutationFn: () => {
      const hours = Number(form.lateFeeAfterHours);
      if (!Number.isInteger(hours) || hours < 1) {
        throw new Error('Late fees need a whole number of hours, 1 or more.');
      }
      return api('/owner/studio', {
        method: 'PATCH',
        body: {
          floorFeePercent: Number(form.floorFeePercent || 0),
          floorFeeFlatCents: Math.round(Number(form.floorFeeFlat || 0) * 100),
          lateFeePercent: Number(form.lateFeePercent || 0),
          lateFeeAfterHours: hours,
        },
      });
    },
    onSuccess: () => {
      toast('Master rates and late fees saved.');
      setError('');
      invalidateFeeQueries(queryClient);
    },
    onError: (err) => setError(err.message),
  });

  const coaches = [...teachers].sort((a, b) => a.fullName.localeCompare(b.fullName));
  const ownCount = coaches.filter((c) => c.floorFeePercent != null || c.floorFeeFlatCents != null).length;

  return (
    <div className="card" style={{ gridColumn: '1 / -1' }}>
      <div className="section-title">Rates</div>
      <p className="muted" style={{ fontSize: '13px', marginBottom: '0.85rem' }}>
        Each lesson is charged the higher of a percent of the coach&apos;s price and a flat fee. A
        coach with their own rates uses those; leave both blank to use the master rates. New rates
        apply to lessons completed from now on.
      </p>

      <form
        className="master-rates"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="section-title" style={{ fontSize: '13px' }}>Master rates</div>
        <div className="row" style={{ gap: '0.75rem', alignItems: 'flex-end' }}>
          <div className="field" style={{ flex: 1, marginBottom: 0 }}>
            <label htmlFor="owner-floor-percent">Percent of lesson (%)</label>
            <input
              id="owner-floor-percent"
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={form.floorFeePercent}
              onChange={(e) => setForm((f) => ({ ...f, floorFeePercent: e.target.value }))}
            />
          </div>
          <div className="field" style={{ flex: 1, marginBottom: 0 }}>
            <label htmlFor="owner-floor-flat">Flat fee ($)</label>
            <input
              id="owner-floor-flat"
              type="number"
              min="0"
              step="0.01"
              value={form.floorFeeFlat}
              onChange={(e) => setForm((f) => ({ ...f, floorFeeFlat: e.target.value }))}
            />
          </div>
        </div>

        <div className="late-fee-section">
          <div className="section-title" style={{ fontSize: '13px' }}>Late fees</div>
          <p className="muted" style={{ fontSize: '12px', margin: '0 0 0.6rem' }}>
            If a student hasn&apos;t paid (or tapped I paid) this long after their lesson is
            charged, this percent of what they owe is added. Only for studio-managed coaches;
            the fee goes to the studio and coaches never see it. Set 0% to turn late fees off.
          </p>
          <div className="row" style={{ gap: '0.75rem', alignItems: 'flex-end' }}>
            <div className="field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="owner-late-percent">Late fee (% of amount owed)</label>
              <input
                id="owner-late-percent"
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={form.lateFeePercent}
                onChange={(e) => setForm((f) => ({ ...f, lateFeePercent: e.target.value }))}
              />
            </div>
            <div className="field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="owner-late-hours">Applies after (hours)</label>
              <input
                id="owner-late-hours"
                type="number"
                min="1"
                max="8760"
                step="1"
                value={form.lateFeeAfterHours}
                onChange={(e) => setForm((f) => ({ ...f, lateFeeAfterHours: e.target.value }))}
              />
            </div>
          </div>
        </div>

        <div className="master-rates-actions">
          <button type="submit" className="btn btn-primary" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}
      </form>

      <div className="section-title" style={{ fontSize: '13px', marginTop: '1.1rem' }}>
        Coach rates
        <span className="muted" style={{ fontWeight: 400, marginLeft: '0.4rem' }}>
          {ownCount} of {coaches.length} with their own rates
        </span>
      </div>
      <div className="coach-rate-head">
        <span>Coach</span>
        <span>Percent (%)</span>
        <span>Flat fee ($)</span>
        <span />
      </div>
      {coaches.length === 0 && (
        <p className="muted" style={{ fontSize: '14px' }}>No coaches at this studio yet.</p>
      )}
      {coaches.map((coach) => (
        <CoachRateRow
          key={coach.id}
          coach={coach}
          studio={studio}
          showManagedLabel={studio.showManagedLabel === true}
        />
      ))}
    </div>
  );
}

export default function FeesTab({ studio, teachers }) {
  const [rangeMode, setRangeMode] = useState('month');
  const [rangeAnchor, setRangeAnchor] = useState(() => initialAnchor('month'));
  const coachRange = useMemo(() => rangeBounds(rangeMode, rangeAnchor), [rangeMode, rangeAnchor]);
  const isWeek = rangeMode === 'week';
  const currentAnchor = isWeek ? thisWeekAnchor() : thisMonthAnchor();
  const previousAnchor = isWeek ? lastWeekAnchor() : lastMonthAnchor();

  const floorFeesQuery = useQuery({
    queryKey: ['owner-floor-fees', coachRange.from, coachRange.to],
    queryFn: () =>
      api(
        `/owner/floor-fees?from=${encodeURIComponent(coachRange.from)}&to=${encodeURIComponent(coachRange.to)}`,
      ),
  });

  const rangePresets = [
    {
      id: 'current',
      label: isWeek ? 'This week' : 'This month',
      active: rangeAnchor === currentAnchor,
      onClick: () => setRangeAnchor(currentAnchor),
    },
    {
      id: 'previous',
      label: isWeek ? 'Last week' : 'Last month',
      active: rangeAnchor === previousAnchor,
      onClick: () => setRangeAnchor(previousAnchor),
    },
  ];

  return (
    <div className="owner-grid cols-2">
      <RatesCard studio={studio} teachers={teachers} />

      <div className="card">
        <div className="section-title">Floor fees</div>
        <p className="muted" style={{ fontSize: '13px', marginBottom: '0.9rem' }}>
          Lessons coaches marked complete, using the fee from when they were marked, plus past
          lessons for coaches who don&apos;t track payments (priced at that coach&apos;s current
          rates). No-charge lessons aren&apos;t counted.
        </p>
        <RangePicker
          mode={rangeMode}
          label={coachRange.label}
          presets={rangePresets}
          onModeChange={(next) => {
            setRangeMode(next);
            setRangeAnchor(initialAnchor(next));
          }}
          onPrev={() => setRangeAnchor((a) => shiftAnchor(rangeMode, a, -1))}
          onNext={() => setRangeAnchor((a) => shiftAnchor(rangeMode, a, 1))}
        />
        {floorFeesQuery.isLoading && <div className="loading">Calculating…</div>}
        {floorFeesQuery.isError && <p className="error-text">{floorFeesQuery.error.message}</p>}
        {floorFeesQuery.data && (
          <>
            <table className="fee-table">
              <thead>
                <tr>
                  <th>Coach</th>
                  <th className="num">Lessons</th>
                  <th className="num">Floor fee</th>
                </tr>
              </thead>
              <tbody>
                {floorFeesQuery.data.coaches.map((c) => (
                  <tr key={c.id}>
                    <td>
                      {c.fullName}
                      <ManagedLabel
                        show={
                          studio.showManagedLabel &&
                          teachers.find((t) => t.id === c.id)?.ownerManaged
                        }
                      />
                      {!c.isActive && <span className="contact"> Inactive</span>}
                      {c.floorFeeExempt && <span className="contact"> Exempt</span>}
                      {!c.floorFeeExempt && c.ownRates && <span className="contact"> Own rates</span>}
                    </td>
                    <td className="num">{c.lessonCount}</td>
                    <td className="num">{fmtPrice(c.floorFeeCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td>Studio total</td>
                  <td className="num">
                    {floorFeesQuery.data.coaches.reduce((n, c) => n + c.lessonCount, 0)}
                  </td>
                  <td className="num">{fmtPrice(floorFeesQuery.data.studioTotalCents)}</td>
                </tr>
              </tfoot>
            </table>
            {floorFeesQuery.data.awaitingCount > 0 && (
              <p className="muted" style={{ fontSize: '13px', marginTop: '0.6rem' }}>
                {floorFeesQuery.data.awaitingCount} more lesson
                {floorFeesQuery.data.awaitingCount === 1 ? '' : 's'} awaiting completion by the coach.
              </p>
            )}
            {floorFeesQuery.data.weeks.length > 1 && (
              <div className="fee-weeks">
                <div className="section-title" style={{ marginTop: '1.1rem' }}>Weeks in this range</div>
                {floorFeesQuery.data.weeks.map((week) => (
                  <div className="fee-week" key={`${week.from}-${week.to}`}>
                    <div className="fee-week-label">
                      {fmtDate(week.from, { month: 'short', day: 'numeric' })} –{' '}
                      {fmtDate(week.to, { month: 'short', day: 'numeric' })}
                      <span className="muted" style={{ marginLeft: '0.5rem' }}>
                        {fmtPrice(week.totalCents)}
                      </span>
                    </div>
                    {week.coaches.length === 0 ? (
                      <p className="muted" style={{ fontSize: '13px' }}>No lessons this week.</p>
                    ) : (
                      week.coaches.map((c) => {
                        const coach = teachers.find((t) => t.id === c.id);
                        return (
                          <div className="list-row" key={c.id}>
                            <div className="grow">
                              {coach?.fullName || 'Coach'}
                              <ManagedLabel
                                show={studio.showManagedLabel && coach?.ownerManaged}
                              />
                            </div>
                            <span className="muted" style={{ fontSize: '13px' }}>
                              {c.lessonCount} lesson{c.lessonCount === 1 ? '' : 's'}
                            </span>
                            <strong>{fmtPrice(c.floorFeeCents)}</strong>
                          </div>
                        );
                      })
                    )}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <BalancesCard showManagedLabel={studio.showManagedLabel === true} />
    </div>
  );
}
