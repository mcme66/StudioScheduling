import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.js';
import { useToast } from '../Toast.jsx';
import { fmtDate, fmtPrice, fmtTimeRange } from '../../lib/format.js';
import { METHOD_LABEL } from '../payments/CoachPayments.jsx';
import { withManagedSuffix } from '../ManagedLabel.jsx';

export const settlementRequestsKey = ['owner-settlement-requests'];

export function useSettlementRequests() {
  return useQuery({
    queryKey: settlementRequestsKey,
    queryFn: () => api('/owner/settlement-requests'),
    refetchInterval: 30000,
  });
}

function LessonRow({ item, amountCents, amountNote, actionLabel, onSettle, busy, showManagedLabel, teachers }) {
  const who = item.childName || item.studentName;
  const managed = teachers?.find((t) => t.id === item.teacherId)?.ownerManaged === true;
  const detail = [
    withManagedSuffix(item.teacherName, { show: showManagedLabel, managed }),
  ];
  if (item.childName) detail.push(`Parent: ${item.studentName}`);
  if (item.paymentPartnerName) detail.push(`Split with ${item.paymentPartnerName}`);
  const methods = item.methods.map((m) => METHOD_LABEL[m] || m).join(' + ');
  return (
    <div className="list-row pay-row">
      <div className="when">
        <div className="d">{fmtDate(item.lessonDate, { weekday: 'short', month: 'short', day: 'numeric' })}</div>
        <div>{fmtTimeRange(item.startTime, item.durationMin)}</div>
      </div>
      <div className="grow">
        <strong>{who}</strong>
        <div className="contact">{detail.join(' · ')}</div>
        <div className="contact">
          Student paid {fmtPrice(item.paidCents)}
          {methods ? ` by ${methods}` : ''}
          {item.paidAt ? ` · ${fmtDate(String(item.paidAt).slice(0, 10), { month: 'short', day: 'numeric' })}` : ''}
        </div>
      </div>
      <div className="pay-actions">
        <div style={{ textAlign: 'right' }}>
          <div className="pay-amount">{fmtPrice(amountCents)}</div>
          <div className="contact">{amountNote}</div>
        </div>
        <button type="button" className="btn btn-green btn-sm" disabled={busy} onClick={onSettle}>
          {actionLabel}
        </button>
      </div>
    </div>
  );
}

/** Lessons grouped by the student account that booked them, A–Z, oldest lesson first. */
function groupByStudent(items, amountKey) {
  const groups = new Map();
  for (const item of items) {
    let group = groups.get(item.studentId);
    if (!group) {
      group = { studentId: item.studentId, studentName: item.studentName, items: [], totalCents: 0, children: new Set() };
      groups.set(item.studentId, group);
    }
    group.items.push(item);
    group.totalCents += item[amountKey];
    if (item.childName) group.children.add(item.childName);
  }
  return [...groups.values()].sort((a, b) => a.studentName.localeCompare(b.studentName));
}

function matchesSearch(item, needle) {
  if (!needle) return true;
  return [item.studentName, item.childName, item.paymentPartnerName, item.teacherName]
    .filter(Boolean)
    .some((v) => v.toLowerCase().includes(needle));
}

function StudentGroups({ section, items, amountKey, expanded, onToggle, renderRow }) {
  return groupByStudent(items, amountKey).map((group) => {
    const key = `${section}:${group.studentId}`;
    const open = expanded.has(key);
    const count = group.items.length;
    return (
      <div className="student-group" key={key}>
        <button
          type="button"
          className="student-group-head"
          aria-expanded={open}
          onClick={() => onToggle(key)}
        >
          <span className="student-group-caret">{open ? '▾' : '▸'}</span>
          <span className="grow">
            <strong>{group.studentName}</strong>
            {group.children.size > 0 && (
              <span className="muted"> · {[...group.children].join(', ')}</span>
            )}
          </span>
          <span className="muted">
            {count} lesson{count === 1 ? '' : 's'}
          </span>
          <span className="pay-amount">{fmtPrice(group.totalCents)}</span>
        </button>
        {open && <div className="student-group-body">{group.items.map(renderRow)}</div>}
      </div>
    );
  });
}

export default function SettlementRequests() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const requestsQuery = useSettlementRequests();
  const studioQuery = useQuery({
    queryKey: ['owner-studio'],
    queryFn: () => api('/owner/studio'),
  });
  const showManagedLabel = studioQuery.data?.studio?.showManagedLabel === true;
  const teachers = studioQuery.data?.teachers || [];
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(() => new Set());
  const toggle = (key) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const settle = useMutation({
    mutationFn: ({ completionId, direction }) =>
      api(`/owner/lesson-completions/${completionId}/settle`, { method: 'POST', body: { direction } }),
    onSuccess: (data) => {
      const amount = fmtPrice(data.settlement.amountCents);
      toast(
        data.settlement.direction === 'coach_to_studio'
          ? `Floor fee received (${amount}). This lesson is settled.`
          : `Payout sent (${amount}). This lesson is settled.`,
      );
      queryClient.invalidateQueries({ queryKey: settlementRequestsKey });
      queryClient.invalidateQueries({ queryKey: ['owner-balances'] });
      queryClient.invalidateQueries({ queryKey: ['owner-dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['coach-payments'] });
    },
    onError: (err) => toast(err.message),
  });

  if (requestsQuery.isLoading) return <div className="loading">Loading…</div>;
  if (requestsQuery.isError) return <p className="error-text">{requestsQuery.error.message}</p>;
  const { floorFees, payouts } = requestsQuery.data;
  const total = (list, key) => list.reduce((n, item) => n + item[key], 0);
  const needle = search.trim().toLowerCase();
  const shownFees = floorFees.filter((item) => matchesSearch(item, needle));
  const shownPayouts = payouts.filter((item) => matchesSearch(item, needle));
  const allGroupKeys = [
    ...new Set([
      ...shownFees.map((item) => `fees:${item.studentId}`),
      ...shownPayouts.map((item) => `payouts:${item.studentId}`),
    ]),
  ];
  const allOpen = allGroupKeys.length > 0 && allGroupKeys.every((key) => expanded.has(key));

  const renderRow = (item, { amountCents, amountNote, actionLabel }) => (
    <LessonRow
      key={`${item.direction}-${item.completionId}`}
      item={item}
      amountCents={amountCents}
      amountNote={amountNote}
      actionLabel={actionLabel}
      busy={settle.isPending}
      showManagedLabel={showManagedLabel}
      teachers={teachers}
      onSettle={() => settle.mutate({ completionId: item.completionId, direction: item.direction })}
    />
  );
  const sectionTitle = (label, shown, all, amountKey) =>
    `${label} · ${shown.length}${needle ? ` of ${all.length}` : ''} lesson${all.length === 1 ? '' : 's'} · ${fmtPrice(total(shown, amountKey))}`;

  return (
    <>
      {floorFees.length + payouts.length > 0 && (
        <div className="card settlement-toolbar">
          <div className="field" style={{ margin: 0 }}>
            <label htmlFor="settlement-search">Find a student</label>
            <input
              id="settlement-search"
              type="search"
              autoComplete="off"
              placeholder="Student, child, partner, or coach"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!allGroupKeys.length}
            onClick={() => setExpanded(allOpen ? new Set() : new Set(allGroupKeys))}
          >
            {allOpen ? 'Collapse all' : 'Expand all'}
          </button>
        </div>
      )}

      <div className="card">
        <div className="section-title">{sectionTitle('Floor fees', shownFees, floorFees, 'floorFeeCents')}</div>
        <p className="request-note">
          The coach collected payment for these lessons. Mark each one once the coach has paid you
          the floor fee.
        </p>
        {floorFees.length === 0 ? (
          <p className="muted" style={{ fontSize: '14px', margin: 0 }}>No floor fees waiting.</p>
        ) : shownFees.length === 0 ? (
          <p className="muted" style={{ fontSize: '14px', margin: 0 }}>No floor fees match that search.</p>
        ) : (
          <StudentGroups
            section="fees"
            items={shownFees}
            amountKey="floorFeeCents"
            expanded={expanded}
            onToggle={toggle}
            renderRow={(item) =>
              renderRow(item, {
                amountCents: item.floorFeeCents,
                amountNote: 'Floor fee',
                actionLabel: 'Floor Fee Received',
              })
            }
          />
        )}
      </div>

      {payouts.length > 0 && (
        <div className="card">
          <div className="section-title">{sectionTitle('Payouts', shownPayouts, payouts, 'payoutCents')}</div>
          <p className="request-note">
            The studio collected payment for these managed-coach lessons. Mark each one once you’ve
            paid the coach their share (lesson price minus the floor fee).
          </p>
          {shownPayouts.length === 0 ? (
            <p className="muted" style={{ fontSize: '14px', margin: 0 }}>No payouts match that search.</p>
          ) : (
            <StudentGroups
              section="payouts"
              items={shownPayouts}
              amountKey="payoutCents"
              expanded={expanded}
              onToggle={toggle}
              renderRow={(item) =>
                renderRow(item, {
                  amountCents: item.payoutCents,
                  amountNote: `Coach share · ${fmtPrice(item.floorFeeCents)} fee kept`,
                  actionLabel: 'Payout Sent',
                })
              }
            />
          )}
        </div>
      )}
    </>
  );
}
