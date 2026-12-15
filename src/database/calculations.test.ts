import type { SQLiteDatabase } from 'expo-sqlite';
import {
  calculateSafeBunks,
  calculateClassesNeeded,
  calculateAggregate,
  calculatePerSubject,
  getTodayStats,
  getSubjectAttendanceHistory,
  buildSubjectAttendanceHistory,
} from './calculations';
import { formatDate } from '@/utils/dateHelpers';

describe('calculations', () => {
  describe('calculateSafeBunks', () => {
    it('returns 0 if 0 classes held', () => {
      expect(calculateSafeBunks(0, 0)).toBe(0);
    });

    it('returns 0 if exact 75% attendance', () => {
      // 3 attended out of 4 held is 75%
      expect(calculateSafeBunks(3, 4)).toBe(0);
    });

    it('returns positive integer for safe skips', () => {
      // 9 attended out of 9 held
      // Math.floor(9 / 0.75 - 9) = Math.floor(12 - 9) = 3
      expect(calculateSafeBunks(9, 9)).toBe(3);
    });

    it('returns negative integer if below 75%', () => {
      // 2 attended out of 4 held is 50%
      // Math.floor(2 / 0.75 - 4) = Math.floor(2.66 - 4) = -2
      expect(calculateSafeBunks(2, 4)).toBe(-2);
    });
  });

  describe('calculateClassesNeeded', () => {
    it('returns 0 if 0 classes held', () => {
      expect(calculateClassesNeeded(0, 0)).toBe(0);
    });

    it('returns 0 if attendance is already >= 75%', () => {
      expect(calculateClassesNeeded(3, 4)).toBe(0);
      expect(calculateClassesNeeded(9, 9)).toBe(0);
    });

    it('calculates the exact number of consecutive classes needed', () => {
      // 2 attended out of 4 held. Percentage = 50%
      // Next class: 3/5 = 60%
      // Next class: 4/6 = 66%
      // Next class: 5/7 = 71%
      // Next class: 6/8 = 75%
      // So we need 4 classes.
      expect(calculateClassesNeeded(2, 4)).toBe(4);
    });

    it('handles edge cases just below 75%', () => {
      // 22 attended out of 30 held. Percentage = 73.33%
      // Need x where (22 + x) / (30 + x) >= 0.75
      // 22 + x >= 22.5 + 0.75x
      // 0.25x >= 0.5
      // x >= 2
      // Let's verify: 23/31 = 74.19%. 24/32 = 75%. So 2 classes needed.
      expect(calculateClassesNeeded(22, 30)).toBe(2);
    });
  });

  describe('buildSubjectAttendanceHistory', () => {
    it('builds newest-first per-subject history and applies exceptions while skipping Sundays and exams', () => {
      // 2026-12-07 (Mon) through 2026-12-14 (Mon)
      // 2026-12-13 is Sunday (skipped); 2026-12-10..2026-12-11 is exam range (skipped)
      const slots = [
        { subject_id: 1, day_of_week: 'Monday', period_num: 3, start_time: '14:00', end_time: '15:30' },
        { subject_id: 1, day_of_week: 'Monday', period_num: 1, start_time: '10:00', end_time: '11:30' },
        { subject_id: 1, day_of_week: 'Thursday', period_num: 2, start_time: '11:30', end_time: '13:00' },
        { subject_id: 2, day_of_week: 'Friday', period_num: 1, start_time: '10:00', end_time: '11:30' },
        { subject_id: 2, day_of_week: 'Saturday', period_num: 2, start_time: '11:30', end_time: '13:00' },
      ];
      const exceptions = [
        { id: 1, date: '2026-12-14', period_num: 3, subject_id: 1, status: 'absent' as const },
        { id: 2, date: '2026-12-07', period_num: 1, subject_id: 1, status: 'cancelled' as const },
      ];
      const exams = [
        { id: 1, name: 'Midterms', start_date: '2026-12-10', end_date: '2026-12-11' },
      ];

      const history = buildSubjectAttendanceHistory(
        '2026-12-07',
        slots,
        exceptions,
        exams,
        '2026-12-14'
      );

      // Subject 1: Mon Dec 14 (P1 attended, P3 absent), Thu Dec 10 skipped (exam), Mon Dec 7 (P1 cancelled, P3 attended)
      expect(history[1]).toEqual([
        { date: '2026-12-14', dayOfWeek: 'Monday', periodNum: 1, startTime: '10:00', endTime: '11:30', status: 'attended' },
        { date: '2026-12-14', dayOfWeek: 'Monday', periodNum: 3, startTime: '14:00', endTime: '15:30', status: 'absent' },
        { date: '2026-12-07', dayOfWeek: 'Monday', periodNum: 1, startTime: '10:00', endTime: '11:30', status: 'cancelled' },
        { date: '2026-12-07', dayOfWeek: 'Monday', periodNum: 3, startTime: '14:00', endTime: '15:30', status: 'attended' },
      ]);

      // Subject 2: Fri Dec 11 skipped (exam), Sat Dec 12 attended
      expect(history[2]).toEqual([
        { date: '2026-12-12', dayOfWeek: 'Saturday', periodNum: 2, startTime: '11:30', endTime: '13:00', status: 'attended' },
      ]);
    });

    it('returns empty object when semesterStart is missing or after today', () => {
      const slots = [{ subject_id: 1, day_of_week: 'Monday', period_num: 1 }];
      expect(buildSubjectAttendanceHistory('', slots, [], [], '2026-12-14')).toEqual({});
      expect(buildSubjectAttendanceHistory('2026-12-20', slots, [], [], '2026-12-14')).toEqual({});
    });

    it('merges dated manual adjustments chronologically and works even without semesterStart', () => {
      const slots = [
        { subject_id: 1, day_of_week: 'Monday', period_num: 1, start_time: '10:00', end_time: '11:30' },
      ];
      const manualAdjustments = [
        {
          id: 10,
          subject_id: 1,
          date: '2026-12-12',
          held_delta: 1,
          attended_delta: 1,
          action_type: 'add_held_attended' as const,
          note: 'Saturday makeup class',
        },
        {
          id: 11,
          subject_id: 1,
          date: '2026-12-14',
          held_delta: -1,
          attended_delta: -1,
          action_type: 'remove_held_attended' as const,
          note: null,
        },
      ];

      const merged = buildSubjectAttendanceHistory(
        '2026-12-14',
        slots,
        [],
        [],
        '2026-12-14',
        manualAdjustments
      );

      expect(merged[1]).toEqual([
        {
          date: '2026-12-14',
          dayOfWeek: 'Monday',
          periodNum: 1,
          startTime: '10:00',
          endTime: '11:30',
          status: 'attended',
        },
        {
          date: '2026-12-14',
          dayOfWeek: 'Monday',
          periodNum: 0,
          status: 'cancelled',
          source: 'manual',
          adjustmentId: 11,
          heldDelta: -1,
          attendedDelta: -1,
          actionType: 'remove_held_attended',
          actionLabel: 'Removed Held (Was Attended)',
          note: null,
        },
        {
          date: '2026-12-12',
          dayOfWeek: 'Saturday',
          periodNum: 0,
          status: 'attended',
          source: 'manual',
          adjustmentId: 10,
          heldDelta: 1,
          attendedDelta: 1,
          actionType: 'add_held_attended',
          actionLabel: 'Added Held (Attended)',
          note: 'Saturday makeup class',
        },
      ]);

      const withoutSemester = buildSubjectAttendanceHistory(
        '',
        [],
        [],
        [],
        '2026-12-14',
        [manualAdjustments[0]]
      );
      expect(withoutSemester[1]).toHaveLength(1);
      expect(withoutSemester[1][0].note).toBe('Saturday makeup class');
    });
  });

  describe('SQLite-backed calculation queries', () => {
    it('calculates aggregate totals with manual offsets when slots are empty', async () => {
      const mockDb = {
        getAllAsync: jest.fn().mockResolvedValue([]),
        getFirstAsync: jest.fn().mockResolvedValue({ h: 4, a: 3 }),
      } as unknown as SQLiteDatabase;

      const result = await calculateAggregate(mockDb, '2026-12-01');
      expect(result).toEqual({
        totalHeld: 4,
        totalAttended: 3,
        percentage: 75,
        safeBunks: 0,
        classesNeeded: 0,
      });
    });

    it('calculates per-subject attendance sorted lowest-first with cancellations, absences, and offsets', async () => {
      const today = formatDate(new Date());
      const todayDay = new Date().toLocaleDateString('en-US', { weekday: 'long' });
      const targetDay = todayDay === 'Sunday' ? 'Monday' : todayDay;
      const semesterStart = today;

      const subjects = [
        { id: 1, name: 'Physics', manual_held_offset: 1, manual_attended_offset: 0 },
        { id: 2, name: 'Chemistry', manual_held_offset: 0, manual_attended_offset: 0 },
      ];
      const slots = [
        { subject_id: 1, day_of_week: targetDay },
        { subject_id: 2, day_of_week: targetDay },
      ];
      const exceptions = [
        { id: 1, date: today, period_num: 1, subject_id: 2, status: 'absent' },
      ];

      const mockDb = {
        getAllAsync: jest.fn(async (sql: string) => {
          if (sql.includes('FROM Subjects')) return subjects;
          if (sql.includes('FROM TimetableSlots')) return slots;
          if (sql.includes('FROM ExamPeriods')) return [];
          if (sql.includes('FROM DailyExceptions')) return exceptions;
          return [];
        }),
      } as unknown as SQLiteDatabase;

      const results = await calculatePerSubject(mockDb, semesterStart);
      if (todayDay !== 'Sunday') {
        expect(results[0]).toMatchObject({ subjectId: 2, held: 1, attended: 0, percentage: 0 });
        expect(results[1]).toMatchObject({ subjectId: 1, held: 2, attended: 1, percentage: 50 });
      } else {
        expect(results[0]).toMatchObject({ subjectId: 1, held: 1, attended: 0, percentage: 0 });
        expect(results[1]).toMatchObject({ subjectId: 2, held: 0, attended: 0, percentage: 100 });
      }
    });

    it('computes today stats and includes dated manual adjustments in getSubjectAttendanceHistory', async () => {
      const mockDb = {
        getAllAsync: jest.fn(async (sql: string) => {
          if (sql.includes('FROM TimetableSlots WHERE day_of_week')) return [{ id: 1 }, { id: 2 }, { id: 3 }];
          if (sql.includes('FROM DailyExceptions WHERE date =')) {
            return [
              { id: 1, date: '2026-12-16', period_num: 1, subject_id: 1, status: 'absent' },
              { id: 2, date: '2026-12-16', period_num: 2, subject_id: 1, status: 'cancelled' },
            ];
          }
          if (sql.includes('FROM ManualAdjustments')) {
            return [
              {
                id: 5,
                subject_id: 9,
                date: '2026-12-10',
                held_delta: 1,
                attended_delta: 1,
                action_type: 'add_held_attended',
                note: 'Extra session',
              },
            ];
          }
          return [];
        }),
      } as unknown as SQLiteDatabase;

      const stats = await getTodayStats(mockDb, 'Wednesday', '2026-12-16');
      expect(stats).toEqual({ totalClasses: 3, attended: 1, absent: 1, cancelled: 1 });

      const historyWithoutSemStart = await getSubjectAttendanceHistory(mockDb, '');
      expect(historyWithoutSemStart[9]).toHaveLength(1);
      expect(historyWithoutSemStart[9][0]).toMatchObject({
        date: '2026-12-10',
        source: 'manual',
        note: 'Extra session',
      });
    });
  });
});
