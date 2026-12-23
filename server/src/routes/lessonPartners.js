import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, HttpError } from '../middleware/error.js';
import { requireScheduleTeacher } from '../middleware/scheduleTeacher.js';
import { setLessonPartner } from '../services/lessonPartners.js';
import { isValidDateStr } from '../utils/week.js';

export const lessonPartnersRouter = Router();

const bodySchema = z
  .object({
    bookingId: z.number().int().positive().optional(),
    recurringAssignmentId: z.number().int().positive().optional(),
    date: z.string().refine(isValidDateStr, 'Invalid date.').optional(),
    scope: z.enum(['lesson', 'forward']).default('lesson'),
    partnerStudentId: z.number().int().positive().nullable().optional(),
    partnerName: z.string().trim().max(120).nullable().optional(),
  })
  .refine((v) => v.bookingId || (v.recurringAssignmentId && v.date), {
    message: 'Choose a lesson.',
  });

// Studio owner: add, change, or remove the payment partner on a managed coach's lesson.
lessonPartnersRouter.post(
  '/',
  requireScheduleTeacher,
  asyncHandler(async (req, res) => {
    if (req.user.role !== 'studio_owner') {
      throw new HttpError(403, 'Only the studio can add a partner to a lesson.');
    }
    const body = bodySchema.parse(req.body);
    const partner = body.partnerStudentId
      ? { studentId: body.partnerStudentId }
      : body.partnerName
        ? { name: body.partnerName }
        : null;
    const result = await setLessonPartner({
      teacherId: req.scheduleTeacherId,
      bookingId: body.bookingId ?? null,
      recurringAssignmentId: body.bookingId ? null : body.recurringAssignmentId,
      date: body.date ?? null,
      scope: body.bookingId ? 'lesson' : body.scope,
      partner,
    });
    res.json({ ok: true, ...result });
  }),
);
