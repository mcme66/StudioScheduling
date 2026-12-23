import { useState, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { useToast } from '../components/Toast.jsx';
import SharePanel from '../components/SharePanel.jsx';
import CoachPayments, { useCoachPayments } from '../components/payments/CoachPayments.jsx';
import LessonDefaultsCard from '../components/owner/LessonDefaultsCard.jsx';
import LessonPartnerDialog from '../components/owner/LessonPartnerDialog.jsx';
import Modal, { ModalOption } from '../components/Modal.jsx';
import AddToCalendar from '../components/AddToCalendar.jsx';
import StudioRoomsSchedule from '../components/StudioRoomsSchedule.jsx';
import ManagedLabel from '../components/ManagedLabel.jsx';
import {
  WEEKDAYS,
  fmtTime,
  fmtTimeRange,
  fmtDate,
  getMonday,
  addWeeks,
  dateForWeekday,
  weekRangeLabel,
  todayISO,
  isSlotPast,
} from '../lib/format.js';

const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
const SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function weekdaySortIndex(weekday) {
  const i = DISPLAY_ORDER.indexOf(weekday);
  return i === -1 ? 99 : i;
}

function exceptionRecord(exceptions, slotId, date) {
  return exceptions.find((e) => e.slotId === slotId && e.date === date) || null;
}

/** Merge weekly spots and one-off bookings, ordered Monday → Sunday then by time. */
function mergeWeekLessons(data, weekStart) {
  const { bookings = [], recurring = [], exceptions = [] } = data || {};
  const items = [
    ...recurring.flatMap((r) => {
      const date = r.lessonDate || dateForWeekday(weekStart, r.weekday);
      const exception = exceptionRecord(exceptions, r.slotId, date);
      if (exception?.cancelledBy === 'studio') return [];
      const undoable = exception?.cancelledBy === 'student' || exception?.cancelledBy === 'teacher';
      const cancelled = undoable && (exception.kind === 'skipped' || exception.kind === 'blocked');
      return [{
        key: `rec-${r.id}`,
        kind: 'recurring',
        weekday: r.weekday,
        date,
        startTime: r.startTime,
        durationMin: r.durationMin,
        exception: exception?.kind || null,
        cancelled,
        cancelledBy: exception?.cancelledBy || null,
        canUndo: cancelled && !isSlotPast(date, r.startTime),
        student: r.student,
        paymentPartner: r.paymentPartner,
        source: r,
      }];
    }),
    ...bookings.map((b) => ({
      key: `bk-${b.id}`,
      kind: 'booking',
      weekday: b.weekday,
      date: b.lessonDate,
      startTime: b.startTime,
      durationMin: b.durationMin,
      exception: null,
      cancelled: b.status === 'cancelled',
      cancelledBy: b.cancelledBy || null,
      canUndo: b.status === 'cancelled' && b.canUndo === true && !isSlotPast(b.lessonDate, b.startTime),
      student: b.student,
      paymentPartner: b.paymentPartner,
      source: b,
    })),
  ];
  items.sort((a, b) => {
    const day = weekdaySortIndex(a.weekday) - weekdaySortIndex(b.weekday);
    if (day) return day;
    return a.startTime.localeCompare(b.startTime) || a.key.localeCompare(b.key);
  });
  return items;
}

function groupLessonsByDay(items) {
  const groups = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (!last || last.weekday !== item.weekday) {
      groups.push({ weekday: item.weekday, date: item.date, items: [item] });
    } else {
      last.items.push(item);
    }
  }
  return groups;
}

/** Child name on the lesson when present; parent contact underneath. */
function StudentLessonInfo({ student, paymentPartner }) {
  const lessonName = student.childName || student.name;
  const contactParts = [];
  if (student.childName) contactParts.push(`Parent: ${student.name}`);
  if (paymentPartner?.name) contactParts.push(`Partner: ${paymentPartner.name}`);
  if (student.email) contactParts.push(student.email);
  if (student.phone) contactParts.push(student.phone);
  return (
    <div className="grow">
      {lessonName}
      {contactParts.length > 0 && (
        <div className="contact">{contactParts.join(' · ')}</div>
      )}
    </div>
  );
}

/** Student search results list each of a parent's children separately. */
function searchMatchKey(match) {
  return `${match.id}:${match.childName || ''}`;
}

function searchMatchDescription(match) {
  return match.childName ? `Child of ${match.accountName} · ${match.email}` : match.email;
}

function defaultChildName(match) {
  if (match.childName) return match.childName;
  return match.isParent && match.childrenNames?.length === 1 ? match.childrenNames[0] : '';
}

function lessonPersonName(student) {
  return student.childName || student.name;
}

function teacherLessonCalendarTarget(student, lessonDate, startTime, durationMin) {
  const title = student.childName
    ? `${student.childName} — lesson`
    : `Lesson with ${student.name}`;
  return {
    teacherName: student.name,
    childName: student.childName,
    title,
    lessonDate,
    startTime,
    durationMin,
    manageUrl: `${window.location.origin}/teacher`,
    subtitle: `${fmtDate(lessonDate, { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtTimeRange(startTime, durationMin)}`,
  };
}

function lessonRequested(requests, item) {
  return (requests || []).some((request) => {
    if (request.slotId !== item.source.slotId) return false;
    if (item.kind === 'booking') {
      if (request.bookingId) return request.bookingId === item.source.id;
      return request.lessonDate === item.date;
    }
    if (request.recurringAssignmentId && request.recurringAssignmentId !== item.source.id) {
      return false;
    }
    if (request.lessonDate && request.lessonDate !== item.date) return false;
    return true;
  });
}

function LessonRow({
  item,
  whenLabel,
  onAddToCalendar,
  onManage,
  onUndo,
  onPartner = null,
  undoPending = false,
  past = false,
  upNext = false,
  requestMode = false,
  requested = false,
}) {
  const rowClass = ['list-row'];
  if (past) rowClass.push('is-past');
  if (upNext) rowClass.push('is-next');
  return (
    <div className={rowClass.join(' ')}>
      <div className="when">
        <div className="d">{whenLabel}</div>
        <div>{fmtTimeRange(item.startTime, item.durationMin)}</div>
      </div>
      <StudentLessonInfo student={item.student} paymentPartner={item.paymentPartner} />
      {item.cancelled ? (
        <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <span className="pill pill-warn">Cancelled</span>
          {item.canUndo && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onUndo}
              disabled={undoPending}
            >
              Undo
            </button>
          )}
        </div>
      ) : item.exception === 'blocked' ? (
        <span className="pill pill-warn">Unavailable this week</span>
      ) : item.exception === 'skipped' ? (
        <span className="pill pill-warn">Cancelled this week</span>
      ) : (
        <div className="row" style={{ gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {upNext && <span className="pill pill-taken">Up next</span>}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() =>
              onAddToCalendar(
                teacherLessonCalendarTarget(
                  item.student,
                  item.date,
                  item.startTime,
                  item.durationMin,
                ),
              )
            }
          >
            Calendar
          </button>
          {requested && <span className="pill pill-warn">Cancellation requested</span>}
          {onPartner && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPartner(item)}>
              Partner…
            </button>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onManage}>
            {requestMode ? 'Request…' : 'Cancel…'}
          </button>
        </div>
      )}
    </div>
  );
}

const TIME_OPTIONS = (() => {
  const out = [];
  for (let h = 7; h <= 20; h++) {
    for (const m of [0, 15, 30, 45]) {
      out.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }
  return out;
})();

export default function TeacherDashboard({ ownerTeacher = null }) {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const teacherId = ownerTeacher?.id ?? user?.id;
  const scope = ownerTeacher ? ownerTeacher.id : 'self';
  const withTeacher = (path) => {
    if (!ownerTeacher) return path;
    return `${path}${path.includes('?') ? '&' : '?'}teacherId=${ownerTeacher.id}`;
  };
  const noteResult = (data, done) => {
    if (data?.requested) {
      toast(
        data.alreadyRequested
          ? 'That cancellation is already requested. Your studio has the details.'
          : 'Cancellation requested. Your studio has been emailed, and the lesson stays until they handle it.',
      );
    } else {
      toast(done);
    }
  };

  const baseMonday = getMonday(todayISO());
  const [weekOffset, setWeekOffset] = useState(0);
  const weekStart = addWeeks(baseMonday, weekOffset);
  const [dialog, setDialog] = useState(null);
  const [calendarTarget, setCalendarTarget] = useState(null);
  const [partnerTarget, setPartnerTarget] = useState(null);
  const openPartner = ownerTeacher
    ? (item) => {
        const weekly = item.kind === 'recurring';
        const seriesEnd = item.source.seriesEndDate;
        setPartnerTarget({
          ref: weekly
            ? { recurringAssignmentId: item.source.id, date: item.date }
            : { bookingId: item.source.id },
          name: lessonPersonName(item.student),
          bookerId: item.student.id,
          currentPartnerName: item.paymentPartner?.name || null,
          subtitle: `${lessonPersonName(item.student)} · ${fmtDate(item.date, { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtTimeRange(item.startTime, item.durationMin)}`,
          canForward: weekly && (!seriesEnd || seriesEnd > item.date),
        });
      }
    : null;

  const slotsQuery = useQuery({
    queryKey: ['slots', scope, weekStart],
    queryFn: () => api(withTeacher(`/slots?week=${weekStart}`)),
  });
  const scheduleQuery = useQuery({
    queryKey: ['teacher-schedule', teacherId, weekStart],
    queryFn: () => api(`/teachers/${teacherId}/schedule?week=${weekStart}`),
    refetchInterval: 20000,
  });
  const bookingsQuery = useQuery({
    queryKey: ['teacher-bookings', scope, weekStart],
    queryFn: () => api(withTeacher(`/teachers/me/bookings?week=${weekStart}`)),
    refetchInterval: 20000,
  });
  const todayBookingsQuery = useQuery({
    queryKey: ['teacher-bookings', scope, baseMonday],
    queryFn: () => api(withTeacher(`/teachers/me/bookings?week=${baseMonday}`)),
    refetchInterval: 20000,
  });
  const pendingQuery = useQuery({
    queryKey: ['pending', scope],
    queryFn: () => api(withTeacher('/recurring/pending')),
    refetchInterval: 20000,
  });
  const invitesQuery = useQuery({
    queryKey: ['teacher-invites', scope, weekStart],
    queryFn: () => api(withTeacher(`/invites?week=${weekStart}`)),
    refetchInterval: 20000,
  });
  const myStudiosQuery = useQuery({
    queryKey: ownerTeacher ? ['owner-studio'] : ['my-studios'],
    queryFn: () => (ownerTeacher ? api('/owner/studio') : api('/teachers/me/studios')),
  });
  const studios = ownerTeacher
    ? myStudiosQuery.data?.studio
      ? [{
          id: myStudiosQuery.data.studio.id,
          name: myStudiosQuery.data.studio.name,
          slug: myStudiosQuery.data.studio.slug,
        }]
      : []
    : myStudiosQuery.data?.studios || [];
  const studioSlug = studios[0]?.slug;
  const viewOnly =
    !ownerTeacher &&
    (bookingsQuery.data?.ownerManaged === true || todayBookingsQuery.data?.ownerManaged === true);
  const [params, setParams] = useSearchParams();
  const showTabs = !!ownerTeacher || (!viewOnly && todayBookingsQuery.data?.paymentsEnabled === true);
  const activeTab = showTabs && params.get('tab') === 'payments' ? 'payments' : 'schedule';
  const selectTab = (id) => {
    const next = new URLSearchParams(params);
    if (id === 'schedule') next.delete('tab');
    else next.set('tab', id);
    setParams(next, { replace: true });
  };
  const coachPaymentsQuery = useCoachPayments(ownerTeacher, showTabs);
  const paymentsBadge = coachPaymentsQuery.data
    ? coachPaymentsQuery.data.toComplete.length +
      coachPaymentsQuery.data.completed.reduce(
        (n, c) => n + c.charges.filter((ch) => ch.status === 'reported').length,
        0,
      )
    : 0;
  const studioDetailQuery = useQuery({
    queryKey: ['studio', studioSlug],
    queryFn: () => api(`/studios/${studioSlug}`),
    enabled: !!studioSlug,
  });

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['slots'] });
    queryClient.invalidateQueries({ queryKey: ['teacher-schedule'] });
    queryClient.invalidateQueries({ queryKey: ['teacher-bookings'] });
    queryClient.invalidateQueries({ queryKey: ['pending'] });
    queryClient.invalidateQueries({ queryKey: ['teacher-invites'] });
  };

  const createSlot = useMutation({
    mutationFn: (body) => api(withTeacher('/slots'), { method: 'POST', body }),
    onSuccess: (_d, body) => {
      toast(body.date ? 'One-time lesson added.' : 'Weekly lesson time added.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const removeSlot = useMutation({
    mutationFn: (id) => api(withTeacher(`/slots/${id}`), { method: 'DELETE' }),
    onSuccess: (data) => {
      noteResult(data, 'Time removed.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const endSeries = useMutation({
    mutationFn: ({ slotId, fromDate }) =>
      api(withTeacher(`/slots/${slotId}/end-series`), { method: 'POST', body: { fromDate } }),
    onSuccess: (data) => {
      noteResult(data, 'Removed this week and all future times.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const undoCancellation = useMutation({
    mutationFn: (item) => {
      if (item.kind === 'booking') {
        return api(withTeacher(`/bookings/${item.source.id}/undo`), { method: 'POST' });
      }
      return api(withTeacher(`/recurring/${item.source.id}/undo`), {
        method: 'POST',
        body: { date: item.date },
      });
    },
    onSuccess: () => {
      toast('Lesson restored.');
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ['my-lessons'] });
    },
    onError: (err) => toast(err.message),
  });

  const cancelBooking = useMutation({
    mutationFn: (id) => api(withTeacher(`/bookings/${id}`), { method: 'DELETE' }),
    onSuccess: (data) => {
      noteResult(data, 'Booking cancelled.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const skipRecurring = useMutation({
    mutationFn: ({ id, date }) =>
      api(withTeacher(`/recurring/${id}/skip`), { method: 'POST', body: { date } }),
    onSuccess: (data) => {
      noteResult(data, 'Cancelled for that week. The slot has reopened.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const removeRecurring = useMutation({
    mutationFn: (id) => api(withTeacher(`/recurring/${id}`), { method: 'DELETE' }),
    onSuccess: (data) => {
      noteResult(data, 'Removed from the weekly slot.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const blockSlot = useMutation({
    mutationFn: ({ slotId, date }) =>
      api(withTeacher(`/slots/${slotId}/block`), { method: 'POST', body: { date } }),
    onSuccess: (data) => {
      noteResult(data, 'Time removed for this week only.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const unblockSlot = useMutation({
    mutationFn: ({ slotId, date }) =>
      api(withTeacher(`/slots/${slotId}/exceptions`), { method: 'DELETE', body: { date } }),
    onSuccess: () => {
      toast('Time restored for this week.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const decide = useMutation({
    mutationFn: ({ id, action }) => api(withTeacher(`/recurring/${id}/${action}`), { method: 'POST' }),
    onSuccess: (data, { action }) => {
      const messages = {
        approve: data?.startsOn
          ? `Weekly spot accepted, starting ${fmtDate(data.startsOn, { month: 'short', day: 'numeric' })}.`
          : 'Weekly spot accepted. They have this time every week.',
        'one-time': 'Booked this date only. The other weeks are open.',
        decline: 'Request declined. Nothing was booked.',
      };
      toast(messages[action] || 'Request updated.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const isStudentSearchDialog = (d) => d?.type === 'recordPastLesson' || d?.type === 'scheduleStudent';

  const searchStudents = useMutation({
    mutationFn: (q) => api(withTeacher(`/invites/search?q=${encodeURIComponent(q)}`)),
    onSuccess: (data) => {
      setDialog((d) =>
        isStudentSearchDialog(d)
          ? {
              ...d,
              matches: data.students || [],
              error: data.students?.length ? '' : 'No students matched that name or email.',
            }
          : d,
      );
    },
    onError: (err) => {
      setDialog((d) => (isStudentSearchDialog(d) ? { ...d, matches: [], error: err.message } : d));
    },
  });

  const recordPastLesson = useMutation({
    mutationFn: (body) => api(withTeacher('/bookings/record'), { method: 'POST', body }),
    onSuccess: () => {
      toast('Past lesson recorded. Mark it complete on the Payments tab.');
      invalidateAll();
      queryClient.invalidateQueries({ queryKey: ['coach-payments'] });
      setDialog(null);
    },
    onError: (err) => {
      setDialog((d) => (d?.type === 'recordPastLesson' ? { ...d, error: err.message } : d));
    },
  });

  const scheduleInvite = useMutation({
    mutationFn: ({ slotId, lessonDate, studentId, childName }) =>
      api(withTeacher('/invites'), {
        method: 'POST',
        body: { slotId, lessonDate, studentId, childName: childName || null },
      }),
    onSuccess: () => {
      toast('Scheduled. They will see it on My Lessons.');
      invalidateAll();
      setDialog(null);
    },
    onError: (err) => {
      setDialog((d) => (d?.type === 'scheduleStudent' ? { ...d, error: err.message } : d));
    },
  });

  const cancelInvite = useMutation({
    mutationFn: (id) => api(withTeacher(`/invites/${id}`), { method: 'DELETE' }),
    onSuccess: (data) => {
      noteResult(data, 'Invite cancelled. The time is open again.');
      invalidateAll();
    },
    onError: (err) => toast(err.message),
  });

  const dialogBusy =
    cancelBooking.isPending ||
    skipRecurring.isPending ||
    removeRecurring.isPending ||
    blockSlot.isPending ||
    unblockSlot.isPending ||
    createSlot.isPending ||
    endSeries.isPending ||
    removeSlot.isPending ||
    scheduleInvite.isPending ||
    searchStudents.isPending ||
    recordPastLesson.isPending ||
    cancelInvite.isPending;

  const pastLessonDates = useMemo(() => {
    const out = [];
    const today = todayISO();
    for (let i = 0; i < 120; i++) {
      // Walk back day-by-day using UTC noon dates (same as week helpers).
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - i);
      out.push(d.toISOString().slice(0, 10));
    }
    return out;
  }, []);

  const slotsByDay = useMemo(() => {
    const map = new Map(DISPLAY_ORDER.map((d) => [d, []]));
    for (const s of slotsQuery.data?.slots || []) {
      map.get(s.weekday)?.push(s);
    }
    for (const list of map.values()) list.sort((a, b) => a.startTime.localeCompare(b.startTime));
    return map;
  }, [slotsQuery.data]);

  const openSlots = (scheduleQuery.data?.slots || []).filter((s) => s.status === 'open');
  const openUpcoming = openSlots.filter((s) => !isSlotPast(s.lessonDate, s.startTime));
  const studioClasses = studioDetailQuery.data?.classSchedules || [];
  const studioRooms = studioDetailQuery.data?.rooms || [];
  const studioName = studios[0]?.name;

  return (
    <div className="container">
      {ownerTeacher && (
        <p style={{ marginTop: 0 }}>
          <Link to="/owner">← Studio</Link>
        </p>
      )}
      <h1 className="page-title">
        {ownerTeacher ? (
          <>
            {ownerTeacher.fullName}’s schedule
            <ManagedLabel
              show={myStudiosQuery.data?.studio?.showManagedLabel && ownerTeacher.ownerManaged}
            />
          </>
        ) : (
          'Your schedule'
        )}
      </h1>
      <p className="page-sub">
        {activeTab === 'payments'
          ? 'Mark lessons complete, track what students owe, and record payments.'
          : ownerTeacher
            ? 'Manage this coach’s lesson times, bookings, and weekly spot requests.'
            : 'Manage lesson times for the week you’re viewing, bookings, and weekly spot requests.'}
      </p>
      {viewOnly && (
        <p className="managed-banner">
          Your studio manages this schedule. You can view it and request a cancellation. The studio
          is emailed, and the lesson stays until they handle it.
        </p>
      )}

      {showTabs && (
        <div className="owner-tabs" role="tablist" aria-label="Dashboard sections">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'schedule'}
            className={`owner-tab${activeTab === 'schedule' ? ' on' : ''}`}
            onClick={() => selectTab('schedule')}
          >
            Schedule
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'payments'}
            className={`owner-tab${activeTab === 'payments' ? ' on' : ''}`}
            onClick={() => selectTab('payments')}
          >
            Payments
            {paymentsBadge > 0 && <span className="tab-count">{paymentsBadge}</span>}
          </button>
        </div>
      )}

      {activeTab === 'payments' && <CoachPayments ownerTeacher={ownerTeacher} />}

      {activeTab === 'schedule' && (
      <>
      {(studioRooms.length > 0 || studioClasses.length > 0) && (
        <StudioRoomsSchedule
          rooms={studioRooms}
          classes={studioClasses}
          scheduleTitle={studioName ? `${studioName} class schedule` : 'Studio class schedule'}
          scheduleDescription="Weekly group classes published by the studio. Private lessons are still booked on your schedule below."
        />
      )}

      {/* Week navigation for bookings/share */}
      <div className="week-nav">
        <button
          type="button"
          className="week-nav-btn"
          onClick={() => setWeekOffset((o) => o - 1)}
          aria-label="Previous week"
        >
          ‹
        </button>
        <span className="week-nav-text">
          Week of <strong>{weekRangeLabel(weekStart)}</strong>
        </span>
        <button
          type="button"
          className="week-nav-btn"
          onClick={() => setWeekOffset((o) => o + 1)}
          aria-label="Next week"
        >
          ›
        </button>
      </div>

      {/* Pending weekly-spot requests */}
      {!viewOnly && pendingQuery.data?.pending?.length > 0 && (
        <div className="card" style={{ borderColor: '#f0c090', borderWidth: 2 }}>
          <div className="section-title">Weekly spot requests</div>
          <p className="request-note">
            Nothing is booked yet. Accept every week from the requested date, book that date only, or decline.
          </p>
          {pendingQuery.data.pending.map((p) => {
            const startPassed = p.firstLessonDate && isSlotPast(p.firstLessonDate, p.startTime);
            return (
              <div className="weekly-request" key={p.id}>
                <div className="list-row">
                  <div className="when">
                    <div className="d">Every {WEEKDAYS[p.weekday]}</div>
                    <div>
                      {fmtTimeRange(p.startTime, p.durationMin)}
                      {p.firstLessonDate && (
                        <div className="muted" style={{ fontSize: '11px', marginTop: '2px' }}>
                          Starting {fmtDate(p.firstLessonDate, { month: 'short', day: 'numeric' })}
                          {startPassed ? ' · that date has passed' : ''}
                        </div>
                      )}
                    </div>
                  </div>
                  <StudentLessonInfo student={p.student} paymentPartner={p.paymentPartner} />
                </div>
                <div className="request-actions">
                  <button
                    type="button"
                    className="btn btn-green btn-sm"
                    onClick={() => decide.mutate({ id: p.id, action: 'approve' })}
                    disabled={decide.isPending}
                  >
                    Accept weekly
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    title={startPassed ? 'That date has already passed' : 'Book only the requested date'}
                    onClick={() => decide.mutate({ id: p.id, action: 'one-time' })}
                    disabled={decide.isPending || startPassed}
                  >
                    This date only
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => decide.mutate({ id: p.id, action: 'decline' })}
                    disabled={decide.isPending}
                  >
                    Decline
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="dashboard-split">
        <div className="card today-card">
          <div className="section-title">
            Today&apos;s Schedule ·{' '}
            {fmtDate(todayISO(), { weekday: 'short', month: 'short', day: 'numeric' })}
          </div>
          {todayBookingsQuery.isLoading && <div className="loading">Loading…</div>}
          {todayBookingsQuery.data && (
            <TodaySchedule
              data={todayBookingsQuery.data}
              weekStart={baseMonday}
              requestMode={viewOnly}
              cancellationRequests={todayBookingsQuery.data.cancellationRequests}
              onManageBooking={(b) => setDialog({ type: 'booking', booking: b })}
              onManageRecurring={(r) =>
                setDialog({ type: 'recurring', recurring: r, weekStart: baseMonday })
              }
              onAddToCalendar={setCalendarTarget}
              onUndo={(item) => undoCancellation.mutate(item)}
              onPartner={openPartner}
              undoPending={undoCancellation.isPending}
            />
          )}
        </div>
        <div className="card">
          <div className="section-title">Bookings · week of {weekRangeLabel(weekStart)}</div>
          {bookingsQuery.isLoading && <div className="loading">Loading…</div>}
          {bookingsQuery.data && (
            <BookingsList
              data={bookingsQuery.data}
              weekStart={weekStart}
              requestMode={viewOnly}
              cancellationRequests={bookingsQuery.data.cancellationRequests}
              onManageBooking={(b) => setDialog({ type: 'booking', booking: b })}
              onManageRecurring={(r) => setDialog({ type: 'recurring', recurring: r })}
              onAddToCalendar={setCalendarTarget}
              onUndo={(item) => undoCancellation.mutate(item)}
              onPartner={openPartner}
              undoPending={undoCancellation.isPending}
            />
          )}
        </div>
      </div>

      <div className="dashboard-split times-split">
        <div className="card">
          <div className="section-title">Lesson times</div>
          <p className="muted" style={{ fontSize: '12px', marginTop: '-4px', marginBottom: '10px' }}>
            Week of {weekRangeLabel(weekStart)}. Add one-time or weekly times for this week; weekly
            series can run for a set number of weeks, until a date, or forever.
          </p>
          <div className="day-grid">
          {DISPLAY_ORDER.map((wd) => {
            const slots = slotsByDay.get(wd) || [];
            const used = new Set(slots.map((s) => s.startTime));
            const available = TIME_OPTIONS.filter((t) => !used.has(t));
            return (
              <div className="day-col" key={wd}>
                <div className="day-col-head">{SHORT[wd]}</div>
                {slots.length === 0 && (
                  <span className="muted" style={{ fontSize: '11px' }}>
                    None
                  </span>
                )}
                {slots.map((s) => {
                  let tag = null;
                  if (s.oneOffDate) tag = 'one-time';
                  else if (s.blockedThisWeek) tag = 'off';
                  else if (s.seriesEndDate) {
                    tag = `to ${fmtDate(s.seriesEndDate, { month: 'short', day: 'numeric' })}`;
                  }
                  const cls = s.oneOffDate
                    ? 'slot-chip slot-chip-oneoff'
                    : s.blockedThisWeek
                      ? 'slot-chip slot-chip-blocked'
                      : 'slot-chip';
                  return (
                    <div className={cls} key={s.id}>
                      <span className="t">
                        {fmtTime(s.startTime)}
                        {tag && <em className="chip-tag">{tag}</em>}
                        {s.cancellationRequested && <em className="chip-tag">requested</em>}
                      </span>
                      <button
                        type="button"
                        className="chip-x"
                        title="Manage time"
                        onClick={() => setDialog({ type: 'deleteSlot', slot: s })}
                      >
                        ✕
                      </button>
                    </div>
                  );
                })}
                {!viewOnly && available.length > 0 && (
                  <div className="time-add">
                    <select
                      value=""
                      onChange={(e) => {
                        if (e.target.value) {
                          setDialog({
                            type: 'addSlot',
                            weekday: wd,
                            startTime: e.target.value,
                            step: 'kind',
                            weekCount: '4',
                            untilDate: '',
                          });
                        }
                      }}
                    >
                      <option value="">+ Add time</option>
                      {available.map((t) => (
                        <option key={t} value={t}>
                          {fmtTime(t)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        </div>

        {viewOnly ? (
          <SharePanel
            teacherId={teacherId}
            studios={studios}
            openSlots={openUpcoming}
            weekLabel={weekRangeLabel(weekStart)}
          />
        ) : (
          <div className="card open-times-card">
            <div className="coach-toolbar">
              <div className="section-title" style={{ marginBottom: 0 }}>
                Open times · week of {weekRangeLabel(weekStart)}
              </div>
              <button
                type="button"
                className="btn btn-green btn-sm"
                onClick={() =>
                  setDialog({
                    type: 'recordPastLesson',
                    lessonDate: todayISO(),
                    startTime: '16:00',
                    query: '',
                    matches: [],
                    student: null,
                    childName: '',
                    error: '',
                  })
                }
              >
                Record past lesson
              </button>
            </div>
            {scheduleQuery.isLoading && <div className="loading">Loading…</div>}
            {scheduleQuery.data && (
              <OpenTimesList
                slots={openSlots}
                pendingInvites={invitesQuery.data?.invites || []}
                onSchedule={(slot) =>
                  setDialog({
                    type: 'scheduleStudent',
                    slot,
                    query: '',
                    matches: [],
                    error: '',
                    student: null,
                    childName: '',
                  })
                }
                onCancelInvite={(id) => cancelInvite.mutate(id)}
                cancelPending={cancelInvite.isPending}
              />
            )}
          </div>
        )}
      </div>

      {ownerTeacher ? (
        <div className="dashboard-split">
          <SharePanel
            teacherId={teacherId}
            studios={studios}
            openSlots={openUpcoming}
            weekLabel={weekRangeLabel(weekStart)}
          />
          <LessonDefaultsCard teacherId={teacherId} />
        </div>
      ) : (
        !viewOnly && (
          <SharePanel
            teacherId={teacherId}
            studios={studios}
            openSlots={openUpcoming}
            weekLabel={weekRangeLabel(weekStart)}
          />
        )
      )}
      </>
      )}

      {dialog?.type === 'recurring' && (
        <Modal
          title={`${viewOnly ? 'Request cancellation of ' : 'Cancel '}${lessonPersonName(dialog.recurring.student)}'s lesson`}
          subtitle={`${WEEKDAYS[dialog.recurring.weekday]} ${fmtTimeRange(
            dialog.recurring.startTime,
            dialog.recurring.durationMin,
          )} · week of ${weekRangeLabel(dialog.weekStart || weekStart)}`}
          onClose={() => setDialog(null)}
        >
          {viewOnly && (
            <p className="muted" style={{ fontSize: '13px', marginTop: 0 }}>
              This emails your studio. The lesson stays on your schedule until they handle it.
            </p>
          )}
          <ModalOption
            label="Cancel this week only"
            description="The student skips this week; the slot reopens for others."
            disabled={dialogBusy}
            onClick={() => {
              skipRecurring.mutate({
                id: dialog.recurring.id,
                date: dateForWeekday(dialog.weekStart || weekStart, dialog.recurring.weekday),
              });
              setDialog(null);
            }}
          />
          <ModalOption
            label="Cancel the slot this week"
            description="Mark this time unavailable this week; nobody can book it."
            disabled={dialogBusy}
            onClick={() => {
              blockSlot.mutate({
                slotId: dialog.recurring.slotId,
                date: dateForWeekday(dialog.weekStart || weekStart, dialog.recurring.weekday),
              });
              setDialog(null);
            }}
          />
          <ModalOption
            label="Remove from weekly slot"
            description="Ends this weekly spot for good and frees the time every week."
            danger
            disabled={dialogBusy}
            onClick={() => {
              removeRecurring.mutate(dialog.recurring.id);
              setDialog(null);
            }}
          />
        </Modal>
      )}

      {dialog?.type === 'booking' && (
        <Modal
          title={`${viewOnly ? 'Request cancellation of ' : 'Cancel '}${lessonPersonName(dialog.booking.student)}'s lesson`}
          subtitle={`${fmtDate(dialog.booking.lessonDate, { weekday: 'long', month: 'short', day: 'numeric' })} · ${fmtTimeRange(
            dialog.booking.startTime,
            dialog.booking.durationMin,
          )}`}
          onClose={() => setDialog(null)}
        >
          {viewOnly && (
            <p className="muted" style={{ fontSize: '13px', marginTop: 0 }}>
              This emails your studio. The lesson stays on your schedule until they handle it.
            </p>
          )}
          <ModalOption
            label="Cancel this lesson"
            description="Cancels the booking; the slot reopens for others."
            disabled={dialogBusy}
            onClick={() => {
              cancelBooking.mutate(dialog.booking.id);
              setDialog(null);
            }}
          />
          <ModalOption
            label="Cancel the slot this week"
            description="Mark this time unavailable this week; nobody can book it."
            disabled={dialogBusy}
            onClick={() => {
              blockSlot.mutate({
                slotId: dialog.booking.slotId,
                date: dialog.booking.lessonDate,
              });
              setDialog(null);
            }}
          />
        </Modal>
      )}

      {dialog?.type === 'addSlot' && (
        <AddSlotDialog
          dialog={dialog}
          setDialog={setDialog}
          weekStart={weekStart}
          dialogBusy={dialogBusy}
          onCreate={(body) => {
            createSlot.mutate(body);
            setDialog(null);
          }}
        />
      )}

      {dialog?.type === 'deleteSlot' && (
        <DeleteSlotDialog
          slot={dialog.slot}
          weekStart={weekStart}
          dialogBusy={dialogBusy}
          requestMode={viewOnly}
          onClose={() => setDialog(null)}
          onRemoveOneOff={() => {
            removeSlot.mutate(dialog.slot.id);
            setDialog(null);
          }}
          onBlock={() => {
            blockSlot.mutate({
              slotId: dialog.slot.id,
              date: dateForWeekday(weekStart, dialog.slot.weekday),
            });
            setDialog(null);
          }}
          onEndSeries={() => {
            endSeries.mutate({
              slotId: dialog.slot.id,
              fromDate: dateForWeekday(weekStart, dialog.slot.weekday),
            });
            setDialog(null);
          }}
          onUnblock={() => {
            unblockSlot.mutate({
              slotId: dialog.slot.id,
              date: dateForWeekday(weekStart, dialog.slot.weekday),
            });
            setDialog(null);
          }}
        />
      )}

      {dialog?.type === 'recordPastLesson' && (
        <Modal
          title={dialog.student ? 'Confirm past lesson' : 'Record past lesson'}
          subtitle={
            dialog.student
              ? 'Make sure this is the right student, then save. It will show under Payments to mark complete.'
              : 'Enter a past date and time, then find the student by name or email.'
          }
          onClose={() => !dialogBusy && setDialog(null)}
        >
          {!dialog.student ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const q = String(dialog.query || '').trim();
                if (!dialog.lessonDate || !dialog.startTime) {
                  setDialog((d) => ({ ...d, error: 'Pick a date and time.' }));
                  return;
                }
                if (dialog.lessonDate === todayISO() && !isSlotPast(dialog.lessonDate, dialog.startTime)) {
                  setDialog((d) => ({
                    ...d,
                    error: 'That time has not started yet. Use Schedule for student for upcoming lessons.',
                  }));
                  return;
                }
                if (!q) {
                  setDialog((d) => ({ ...d, error: 'Enter a name or email to search.' }));
                  return;
                }
                searchStudents.mutate(q);
              }}
            >
              <div className="field">
                <label htmlFor="record-lesson-date">Date</label>
                <select
                  id="record-lesson-date"
                  value={dialog.lessonDate}
                  onChange={(e) =>
                    setDialog((d) => ({ ...d, lessonDate: e.target.value, error: '', matches: [] }))
                  }
                >
                  {pastLessonDates.map((d) => (
                    <option key={d} value={d}>
                      {fmtDate(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="record-lesson-time">Start time</label>
                <select
                  id="record-lesson-time"
                  value={dialog.startTime}
                  onChange={(e) =>
                    setDialog((d) => ({ ...d, startTime: e.target.value, error: '', matches: [] }))
                  }
                >
                  {TIME_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {fmtTime(t)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="record-lesson-query">Student name or email</label>
                <input
                  id="record-lesson-query"
                  type="text"
                  autoComplete="off"
                  value={dialog.query}
                  onChange={(e) =>
                    setDialog((d) => ({
                      ...d,
                      query: e.target.value,
                      error: '',
                      matches: [],
                      student: null,
                      childName: '',
                    }))
                  }
                />
              </div>
              {dialog.error && <p className="error-text">{dialog.error}</p>}
              <button type="submit" className="btn btn-primary btn-block" disabled={dialogBusy}>
                {searchStudents.isPending ? 'Searching…' : 'Find student'}
              </button>
              {dialog.matches?.length > 0 && (
                <div style={{ marginTop: '0.75rem' }}>
                  <p className="muted" style={{ fontSize: '13px', marginBottom: '0.5rem' }}>
                    Select who this lesson was with:
                  </p>
                  {dialog.matches.map((s) => (
                    <ModalOption
                      key={searchMatchKey(s)}
                      label={s.name}
                      description={searchMatchDescription(s)}
                      disabled={dialogBusy}
                      onClick={() =>
                        setDialog((d) => ({
                          ...d,
                          student: { ...s, name: s.accountName },
                          childName: defaultChildName(s),
                          error: '',
                        }))
                      }
                    />
                  ))}
                </div>
              )}
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (dialog.student.isParent && !String(dialog.childName || '').trim()) {
                  setDialog((d) => ({ ...d, error: 'Select which child this lesson was for.' }));
                  return;
                }
                recordPastLesson.mutate({
                  lessonDate: dialog.lessonDate,
                  startTime: dialog.startTime,
                  studentId: dialog.student.id,
                  childName: dialog.student.isParent ? dialog.childName : null,
                });
              }}
            >
              <p style={{ margin: '0 0 0.9rem', fontSize: '14px' }}>
                Record{' '}
                <strong>
                  {fmtDate(dialog.lessonDate, { weekday: 'short', month: 'short', day: 'numeric' })} ·{' '}
                  {fmtTime(dialog.startTime)}
                </strong>{' '}
                with <strong>{dialog.student.name}</strong> ({dialog.student.email})?
              </p>
              {dialog.student.isParent && (
                <div className="field">
                  <label htmlFor="record-lesson-child">Child</label>
                  <select
                    id="record-lesson-child"
                    required
                    value={dialog.childName}
                    onChange={(e) =>
                      setDialog((d) => ({ ...d, childName: e.target.value, error: '' }))
                    }
                  >
                    <option value="">Select a child</option>
                    {(dialog.student.childrenNames || []).map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {dialog.error && <p className="error-text">{dialog.error}</p>}
              <div className="modal-actions-half" style={{ width: '100%', marginLeft: 0, marginTop: '0.75rem' }}>
                <button type="submit" className="btn btn-primary" disabled={dialogBusy}>
                  {recordPastLesson.isPending ? 'Saving…' : 'Record lesson'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={dialogBusy}
                  onClick={() =>
                    setDialog((d) => ({ ...d, student: null, childName: '', error: '' }))
                  }
                >
                  Back
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {dialog?.type === 'scheduleStudent' && (
        <Modal
          title="Schedule for student"
          subtitle={`${WEEKDAYS[dialog.slot.weekday]} ${fmtTimeRange(
            dialog.slot.startTime,
            dialog.slot.durationMin,
          )} · ${fmtDate(dialog.slot.lessonDate, { weekday: 'short', month: 'short', day: 'numeric' })}`}
          onClose={() => !dialogBusy && setDialog(null)}
        >
          {!dialog.student ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const q = String(dialog.query || '').trim();
                if (!q) {
                  setDialog((d) => ({ ...d, error: 'Enter a name or email to search.' }));
                  return;
                }
                searchStudents.mutate(q);
              }}
            >
              <div className="field">
                <label htmlFor="schedule-student-query">Student name or email</label>
                <input
                  id="schedule-student-query"
                  type="text"
                  autoComplete="off"
                  value={dialog.query}
                  onChange={(e) =>
                    setDialog((d) => ({
                      ...d,
                      query: e.target.value,
                      error: '',
                      matches: [],
                      student: null,
                      childName: '',
                    }))
                  }
                />
              </div>
              {dialog.error && <p className="error-text">{dialog.error}</p>}
              <button type="submit" className="btn btn-primary btn-block" disabled={dialogBusy}>
                {searchStudents.isPending ? 'Searching…' : 'Find student'}
              </button>
              {dialog.matches?.length > 0 && (
                <div style={{ marginTop: '0.75rem' }}>
                  <p className="muted" style={{ fontSize: '13px', marginBottom: '0.5rem' }}>
                    Select who this lesson is for:
                  </p>
                  {dialog.matches.map((s) => (
                    <ModalOption
                      key={searchMatchKey(s)}
                      label={s.name}
                      description={searchMatchDescription(s)}
                      disabled={dialogBusy}
                      onClick={() =>
                        setDialog((d) =>
                          s.isParent && !s.childrenNames?.length
                            ? { ...d, error: `${s.name} is a parent with no children on their profile.` }
                            : {
                                ...d,
                                student: { ...s, name: s.accountName },
                                childName: defaultChildName(s),
                                error: '',
                              },
                        )
                      }
                    />
                  ))}
                </div>
              )}
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (dialog.student.isParent && !String(dialog.childName || '').trim()) {
                  setDialog((d) => ({ ...d, error: 'Select which child this lesson is for.' }));
                  return;
                }
                scheduleInvite.mutate({
                  slotId: dialog.slot.id,
                  lessonDate: dialog.slot.lessonDate,
                  studentId: dialog.student.id,
                  childName: dialog.student.isParent ? dialog.childName : null,
                });
              }}
            >
              <p style={{ margin: '0 0 0.9rem', fontSize: '14px' }}>
                Schedule this lesson for <strong>{dialog.student.name}</strong> ({dialog.student.email})?
              </p>
              {dialog.student.isParent && (
                <div className="field">
                  <label htmlFor="schedule-student-child">Child</label>
                  <select
                    id="schedule-student-child"
                    required
                    value={dialog.childName}
                    onChange={(e) =>
                      setDialog((d) => ({ ...d, childName: e.target.value, error: '' }))
                    }
                  >
                    <option value="">Select a child</option>
                    {dialog.student.childrenNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {dialog.error && <p className="error-text">{dialog.error}</p>}
              <div className="modal-actions-half" style={{ width: '100%', marginLeft: 0, marginTop: '0.75rem' }}>
                <button type="submit" className="btn btn-primary" disabled={dialogBusy}>
                  {scheduleInvite.isPending ? 'Scheduling…' : 'Schedule lesson'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={dialogBusy}
                  onClick={() =>
                    setDialog((d) => ({ ...d, student: null, childName: '', error: '' }))
                  }
                >
                  Back
                </button>
              </div>
            </form>
          )}
        </Modal>
      )}

      {partnerTarget && (
        <LessonPartnerDialog
          teacherId={ownerTeacher.id}
          lesson={partnerTarget}
          onClose={() => setPartnerTarget(null)}
        />
      )}

      {calendarTarget && (
        <AddToCalendar
          teacherName={calendarTarget.teacherName}
          childName={calendarTarget.childName}
          title={calendarTarget.title}
          lessonDate={calendarTarget.lessonDate}
          startTime={calendarTarget.startTime}
          durationMin={calendarTarget.durationMin}
          manageUrl={calendarTarget.manageUrl}
          subtitle={calendarTarget.subtitle}
          onClose={() => setCalendarTarget(null)}
        />
      )}

    </div>
  );
}

function lessonManageHandler(item, onManageBooking, onManageRecurring) {
  return () => {
    if (item.kind === 'recurring') onManageRecurring(item.source);
    else onManageBooking(item.source);
  };
}

function BookingsList({
  data,
  weekStart,
  onManageBooking,
  onManageRecurring,
  onAddToCalendar,
  onUndo,
  onPartner = null,
  undoPending = false,
  requestMode = false,
  cancellationRequests = [],
}) {
  const items = mergeWeekLessons(data, weekStart);
  if (!items.length) {
    return <p className="muted" style={{ fontSize: '14px' }}>No bookings for this week yet.</p>;
  }
  const groups = groupLessonsByDay(items);
  return (
    <>
      {groups.map((group) => (
        <div className="bookings-day" key={group.weekday}>
          <div className="bookings-day-head">
            <span className="bookings-day-date">{WEEKDAYS[group.weekday]}</span>
            {' · '}
            {fmtDate(group.date, { month: 'short', day: 'numeric' })}
          </div>
          {group.items.map((item) => (
            <LessonRow
              key={item.key}
              item={item}
              whenLabel={item.kind === 'recurring' ? 'Weekly' : 'One-time'}
              onAddToCalendar={onAddToCalendar}
              onManage={lessonManageHandler(item, onManageBooking, onManageRecurring)}
              onUndo={() => onUndo(item)}
              onPartner={onPartner}
              undoPending={undoPending}
              requestMode={requestMode}
              requested={lessonRequested(cancellationRequests, item)}
            />
          ))}
        </div>
      ))}
    </>
  );
}

function TodaySchedule({
  data,
  weekStart,
  onManageBooking,
  onManageRecurring,
  onAddToCalendar,
  onUndo,
  onPartner = null,
  undoPending = false,
  requestMode = false,
  cancellationRequests = [],
}) {
  const today = todayISO();
  const items = mergeWeekLessons(data, weekStart).filter((item) => item.date === today);
  if (!items.length) {
    return <p className="muted" style={{ fontSize: '14px' }}>No lessons scheduled for today.</p>;
  }
  const nextKey = items.find(
    (item) => !item.cancelled && !item.exception && !isSlotPast(item.date, item.startTime),
  )?.key;
  return (
    <>
      {items.map((item) => (
        <LessonRow
          key={item.key}
          item={item}
          whenLabel={item.kind === 'recurring' ? 'Weekly' : 'One-time'}
          onAddToCalendar={onAddToCalendar}
          onManage={lessonManageHandler(item, onManageBooking, onManageRecurring)}
          onUndo={() => onUndo(item)}
          onPartner={onPartner}
          undoPending={undoPending}
          past={!item.cancelled && !item.exception && isSlotPast(item.date, item.startTime)}
          upNext={item.key === nextKey}
          requestMode={requestMode}
          requested={lessonRequested(cancellationRequests, item)}
        />
      ))}
    </>
  );
}

function OpenTimesList({
  slots,
  pendingInvites,
  onSchedule,
  onCancelInvite,
  cancelPending,
}) {
  const groups = [];
  const sorted = [...slots].sort(
    (a, b) =>
      weekdaySortIndex(a.weekday) - weekdaySortIndex(b.weekday) ||
      a.startTime.localeCompare(b.startTime),
  );
  for (const slot of sorted) {
    const last = groups[groups.length - 1];
    if (!last || last.weekday !== slot.weekday) {
      groups.push({ weekday: slot.weekday, date: slot.lessonDate, slots: [slot] });
    } else {
      last.slots.push(slot);
    }
  }

  const waiting = [...pendingInvites].sort(
    (a, b) =>
      weekdaySortIndex(a.weekday) - weekdaySortIndex(b.weekday) ||
      a.startTime.localeCompare(b.startTime) ||
      a.lessonDate.localeCompare(b.lessonDate),
  );

  if (!groups.length && !waiting.length) {
    return (
      <p className="muted open-times-empty">No open times left this week.</p>
    );
  }

  return (
    <>
      {waiting.length > 0 && (
        <div className="bookings-day" style={{ marginBottom: groups.length ? '0.85rem' : 0 }}>
          <div className="bookings-day-head">Waiting for student</div>
          {waiting.map((inv) => (
            <div className="open-time-row" key={inv.id}>
              <div className="when">
                <div className="d">
                  {WEEKDAYS[inv.weekday]} · {fmtDate(inv.lessonDate, { month: 'short', day: 'numeric' })}
                </div>
                <div>{fmtTimeRange(inv.startTime, inv.durationMin)}</div>
              </div>
              <StudentLessonInfo student={{ ...inv.student, childName: inv.childName }} />
              <div className="open-time-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={cancelPending}
                  onClick={() => onCancelInvite(inv.id)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {groups.map((group) => (
        <div className="bookings-day" key={group.weekday}>
          <div className="bookings-day-head">
            <span className="bookings-day-date">{WEEKDAYS[group.weekday]}</span>
            {' · '}
            {fmtDate(group.date, { month: 'short', day: 'numeric' })}
          </div>
          {group.slots.map((slot) => {
            const past = isSlotPast(slot.lessonDate, slot.startTime);
            return (
              <div className={`open-time-row${past ? ' is-past' : ''}`} key={slot.id}>
                <div className="when">
                  <div className="d">{slot.oneOff ? 'One-time' : 'Weekly slot'}</div>
                  <div>{fmtTimeRange(slot.startTime, slot.durationMin)}</div>
                </div>
                <div className="open-time-actions">
                  {past ? (
                    <span className="muted">Passed</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-green btn-sm"
                      onClick={() => onSchedule(slot)}
                    >
                      Schedule for student
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

function AddSlotDialog({ dialog, setDialog, weekStart, dialogBusy, onCreate }) {
  const date = dateForWeekday(weekStart, dialog.weekday);
  const past = isSlotPast(date, dialog.startTime);
  const title = `Add ${SHORT[dialog.weekday]} ${fmtTime(dialog.startTime)}`;
  const subtitle = `Week of ${weekRangeLabel(weekStart)}`;

  if (dialog.step === 'weeklyDuration') {
    return (
      <Modal title="How many weeks?" subtitle={subtitle} onClose={() => setDialog(null)}>
        <ModalOption
          label="Number of weeks"
          description="Schedule this weekly time for a fixed number of weeks from this week."
          disabled={dialogBusy}
          onClick={() => setDialog((d) => ({ ...d, step: 'weeklyCount' }))}
        />
        <ModalOption
          label="Until date"
          description="Schedule weekly lessons through a chosen end date."
          disabled={dialogBusy}
          onClick={() => setDialog((d) => ({ ...d, step: 'weeklyUntil' }))}
        />
        <ModalOption
          label="Forever"
          description="Keep this time available every week going forward."
          disabled={dialogBusy}
          onClick={() =>
            onCreate({
              weekday: dialog.weekday,
              startTime: dialog.startTime,
              seriesMode: 'forever',
              anchorDate: date,
            })
          }
        />
        <ModalOption
          label="Back"
          description="Choose one-time or weekly again."
          disabled={dialogBusy}
          onClick={() => setDialog((d) => ({ ...d, step: 'kind' }))}
        />
      </Modal>
    );
  }

  if (dialog.step === 'weeklyCount') {
    const count = Number(dialog.weekCount);
    const valid = Number.isInteger(count) && count >= 1 && count <= 104;
    return (
      <Modal title="Number of weeks" subtitle={subtitle} onClose={() => setDialog(null)}>
        <div className="field" style={{ marginBottom: '0.75rem' }}>
          <label htmlFor="week-count">Weeks to schedule</label>
          <input
            id="week-count"
            type="number"
            min={1}
            max={104}
            value={dialog.weekCount}
            onChange={(e) => setDialog((d) => ({ ...d, weekCount: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: '12px', marginTop: '0.35rem' }}>
            Starts from {fmtDate(date)} in the week you&apos;re viewing
            {past ? ' (or the next future occurrence if that time has passed)' : ''}.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-block"
          style={{ marginBottom: '0.5rem' }}
          disabled={dialogBusy || !valid}
          onClick={() =>
            onCreate({
              weekday: dialog.weekday,
              startTime: dialog.startTime,
              seriesMode: 'count',
              weekCount: count,
              anchorDate: date,
            })
          }
        >
          Add for {valid ? count : '…'} week{count === 1 ? '' : 's'}
        </button>
        <ModalOption
          label="Back"
          description="Choose another weekly duration option."
          disabled={dialogBusy}
          onClick={() => setDialog((d) => ({ ...d, step: 'weeklyDuration' }))}
        />
      </Modal>
    );
  }

  if (dialog.step === 'weeklyUntil') {
    const untilOk = !!dialog.untilDate && dialog.untilDate >= date;
    return (
      <Modal title="Until date" subtitle={subtitle} onClose={() => setDialog(null)}>
        <div className="field" style={{ marginBottom: '0.75rem' }}>
          <label htmlFor="until-date">Schedule weekly through</label>
          <input
            id="until-date"
            type="date"
            value={dialog.untilDate}
            min={date}
            onChange={(e) => setDialog((d) => ({ ...d, untilDate: e.target.value }))}
          />
          <p className="muted" style={{ fontSize: '12px', marginTop: '0.35rem' }}>
            Last lesson will be the last {SHORT[dialog.weekday]} on or before this date.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-block"
          style={{ marginBottom: '0.5rem' }}
          disabled={dialogBusy || !untilOk}
          onClick={() =>
            onCreate({
              weekday: dialog.weekday,
              startTime: dialog.startTime,
              seriesMode: 'until',
              untilDate: dialog.untilDate,
              anchorDate: date,
            })
          }
        >
          Add weekly series
        </button>
        <ModalOption
          label="Back"
          description="Choose another weekly duration option."
          disabled={dialogBusy}
          onClick={() => setDialog((d) => ({ ...d, step: 'weeklyDuration' }))}
        />
      </Modal>
    );
  }

  // step === 'kind'
  return (
    <Modal title={title} subtitle={subtitle} onClose={() => setDialog(null)}>
      <ModalOption
        label="One-time slot"
        description={
          past
            ? 'Not allowed — that time has already passed.'
            : `Adds this time only for ${fmtDate(date)}.`
        }
        disabled={dialogBusy || past}
        onClick={() =>
          onCreate({
            weekday: dialog.weekday,
            startTime: dialog.startTime,
            date,
          })
        }
      />
      <ModalOption
        label="Weekly slot"
        description="Adds this time for this day each week, for a duration you choose next."
        disabled={dialogBusy}
        onClick={() => setDialog((d) => ({ ...d, step: 'weeklyDuration' }))}
      />
      <ModalOption
        label="Cancel"
        description="Close without adding anything."
        disabled={dialogBusy}
        onClick={() => setDialog(null)}
      />
    </Modal>
  );
}

function DeleteSlotDialog({
  slot,
  weekStart,
  dialogBusy,
  onClose,
  onRemoveOneOff,
  onBlock,
  onEndSeries,
  onUnblock,
  requestMode = false,
}) {
  const date = dateForWeekday(weekStart, slot.weekday);
  const past = date < todayISO();

  if (slot.oneOffDate) {
    return (
      <Modal
        title="Remove this one-time lesson?"
        subtitle={`${SHORT[slot.weekday]} ${fmtTime(slot.startTime)} · ${fmtDate(date)}`}
        onClose={onClose}
      >
        {requestMode && (
          <p className="muted" style={{ fontSize: '13px', marginTop: 0 }}>
            This emails your studio. The lesson stays on your schedule until they handle it.
          </p>
        )}
        <ModalOption
          label="Delete this slot"
          description="Removes this one-time lesson time and cancels any lesson on it."
          danger
          disabled={dialogBusy}
          onClick={onRemoveOneOff}
        />
        <ModalOption
          label="Keep it"
          description="Close without changing anything."
          disabled={dialogBusy}
          onClick={onClose}
        />
      </Modal>
    );
  }

  if (slot.blockedThisWeek) {
    return (
      <Modal
        title="This time is removed for this week"
        subtitle={`${SHORT[slot.weekday]} ${fmtTime(slot.startTime)} · week of ${weekRangeLabel(weekStart)}`}
        onClose={onClose}
      >
        {requestMode && (
          <p className="muted" style={{ fontSize: '13px', marginTop: 0 }}>
            This emails your studio. The lesson stays on your schedule until they handle it.
          </p>
        )}
        {!requestMode && slot.blockCancelledBy !== 'studio' && (
          <ModalOption
            label="Restore this week"
            description="Makes this time available again for this week."
            disabled={dialogBusy}
            onClick={onUnblock}
          />
        )}
        <ModalOption
          label="Delete this week and all future"
          description="Ends the series from this week forward. Past weeks stay in history."
          danger
          disabled={dialogBusy}
          onClick={onEndSeries}
        />
        <ModalOption
          label="Keep it"
          description="Close without changing anything."
          disabled={dialogBusy}
          onClick={onClose}
        />
      </Modal>
    );
  }

  return (
    <Modal
      title="Remove this time?"
      subtitle={`${SHORT[slot.weekday]} ${fmtTime(slot.startTime)} · week of ${weekRangeLabel(weekStart)}`}
      onClose={onClose}
    >
      {requestMode && (
        <p className="muted" style={{ fontSize: '13px', marginTop: 0 }}>
          This emails your studio. The lesson stays on your schedule until they handle it.
        </p>
      )}
      <ModalOption
        label="Delete this week only"
        description={
          past
            ? 'That day has already passed this week.'
            : `Removes it only for the week of ${weekRangeLabel(weekStart)} and cancels anyone booked that week.`
        }
        disabled={dialogBusy || past}
        onClick={onBlock}
      />
      <ModalOption
        label="Delete this week and all future"
        description="Ends the series from this week forward. Past weeks and past bookings stay intact."
        danger
        disabled={dialogBusy}
        onClick={onEndSeries}
      />
      <ModalOption
        label="Keep it"
        description="Close without changing anything."
        disabled={dialogBusy}
        onClick={onClose}
      />
    </Modal>
  );
}
