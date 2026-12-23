import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client.js';
import { useToast } from '../Toast.jsx';
import Modal, { ModalOption } from '../Modal.jsx';

/**
 * Studio owner: add, change, or remove the payment partner on one lesson.
 * `lesson.ref` is `{ bookingId }` or `{ recurringAssignmentId, date }`.
 * Weekly lessons with later weeks (`lesson.canForward`) can apply to every week from this one.
 */
export default function LessonPartnerDialog({ teacherId, lesson, onClose }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [queryText, setQueryText] = useState('');
  const [matches, setMatches] = useState(null);
  const [choice, setChoice] = useState(undefined);
  const [scope, setScope] = useState('lesson');
  const [error, setError] = useState('');
  const withTeacher = (path) => `${path}${path.includes('?') ? '&' : '?'}teacherId=${teacherId}`;

  const search = useMutation({
    mutationFn: (q) => api(withTeacher(`/invites/search?q=${encodeURIComponent(q)}`)),
    onSuccess: (data) => {
      setMatches((data.students || []).filter((s) => s.id !== lesson.bookerId));
      setError('');
    },
    onError: (err) => {
      setMatches(null);
      setError(err.message);
    },
  });

  const save = useMutation({
    mutationFn: () =>
      api(withTeacher('/lesson-partners'), {
        method: 'POST',
        body: {
          ...lesson.ref,
          scope,
          partnerStudentId: choice?.studentId ?? null,
          partnerName: choice && !choice.studentId ? choice.name : null,
        },
      }),
    onSuccess: () => {
      const where = scope === 'forward' ? 'this lesson and every week after' : 'this lesson';
      toast(choice ? `${choice.name} added as a partner on ${where}.` : `Partner removed from ${where}.`);
      for (const key of [
        'coach-payments',
        'teacher-bookings',
        'owner-coach-lessons',
        'owner-dashboard',
        'owner-settlement-requests',
      ]) {
        queryClient.invalidateQueries({ queryKey: [key] });
      }
      onClose();
    },
    onError: (err) => setError(err.message),
  });

  const busy = search.isPending || save.isPending;
  const close = () => !busy && onClose();
  const trimmed = queryText.trim();

  if (choice !== undefined) {
    return (
      <Modal title={choice ? 'Add partner' : 'Remove partner'} subtitle={lesson.subtitle} onClose={close}>
        <p style={{ margin: '0 0 0.9rem', fontSize: '14px' }}>
          {choice ? (
            <>
              Split <strong>{lesson.name}</strong>’s lesson 50/50 with <strong>{choice.name}</strong>
              {!choice.studentId
                ? ' (no student account)'
                : choice.accountName && choice.accountName !== choice.name
                  ? ` (charged to ${choice.accountName}’s account, ${choice.email})`
                  : ` (${choice.email})`}
              ?
            </>
          ) : (
            <>
              Remove <strong>{lesson.currentPartnerName}</strong> from <strong>{lesson.name}</strong>’s
              lesson? The full price goes back to {lesson.name}.
            </>
          )}
        </p>
        {lesson.canForward && (
          <>
            <ModalOption
              label="This lesson only"
              description="Only this week’s lesson changes."
              selected={scope === 'lesson'}
              disabled={busy}
              onClick={() => setScope('lesson')}
            />
            <ModalOption
              label="This week and every week after"
              description="Applies to every remaining lesson in this weekly series."
              selected={scope === 'forward'}
              disabled={busy}
              onClick={() => setScope('forward')}
            />
          </>
        )}
        <p className="muted" style={{ fontSize: '12px', margin: '0.5rem 0 0' }}>
          Lessons already marked complete are re-split too, unless a payment was recorded.
        </p>
        {error && <p className="error-text">{error}</p>}
        <div className="modal-actions-half" style={{ width: '100%', marginLeft: 0, marginTop: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => save.mutate()}
          >
            {save.isPending ? 'Saving…' : choice ? 'Add partner' : 'Remove partner'}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => {
              setChoice(undefined);
              setError('');
            }}
          >
            Back
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title={lesson.currentPartnerName ? 'Change partner' : 'Add partner'}
      subtitle={lesson.subtitle}
      onClose={close}
    >
      {lesson.currentPartnerName && (
        <p className="muted" style={{ fontSize: '13px', marginTop: 0 }}>
          Current partner: {lesson.currentPartnerName}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!trimmed) {
            setError('Enter a name or email to search.');
            return;
          }
          search.mutate(trimmed);
        }}
      >
        <div className="field">
          <label htmlFor="lesson-partner-query">Partner name or email</label>
          <input
            id="lesson-partner-query"
            type="text"
            autoComplete="off"
            autoFocus
            value={queryText}
            onChange={(e) => {
              setQueryText(e.target.value);
              setMatches(null);
              setError('');
            }}
          />
        </div>
        {error && <p className="error-text">{error}</p>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {search.isPending ? 'Searching…' : 'Find student'}
        </button>
      </form>
      {matches && (
        <div style={{ marginTop: '0.75rem' }}>
          <p className="muted" style={{ fontSize: '13px', marginBottom: '0.5rem' }}>
            {matches.length ? 'Select the partner:' : 'No students matched that name or email.'}
          </p>
          {matches.map((s) => (
            <ModalOption
              key={`${s.id}:${s.childName || ''}`}
              label={s.name}
              description={s.childName ? `Child of ${s.accountName} · ${s.email}` : s.email}
              disabled={busy}
              onClick={() =>
                setChoice({ studentId: s.id, name: s.name, accountName: s.accountName, email: s.email })
              }
            />
          ))}
          <ModalOption
            label={`Add “${trimmed}” by name only`}
            description="For someone without a student account. Their share shows on this lesson’s charges."
            disabled={busy || !trimmed}
            onClick={() => setChoice({ studentId: null, name: trimmed })}
          />
        </div>
      )}
      {lesson.currentPartnerName && (
        <button
          type="button"
          className="btn btn-ghost btn-block"
          style={{ marginTop: '0.75rem' }}
          disabled={busy}
          onClick={() => setChoice(null)}
        >
          Remove {lesson.currentPartnerName}
        </button>
      )}
    </Modal>
  );
}
