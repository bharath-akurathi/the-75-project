import {
  calculateSafeBunks,
  calculateClassesNeeded,
  buildSubjectAttendanceHistory,
} from './calculations';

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
  });
});
