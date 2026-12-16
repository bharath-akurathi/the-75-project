import {
  calculateSafeBunks,
  calculateClassesNeeded,
  isAttendanceEligible,
  formatAttendancePercentage,
  formatAttendanceCsvPercentage,
  buildSubjectAttendanceHistory,
} from './calculations';

describe('calculations', () => {
  describe('calculateSafeBunks', () => {
    it('returns 0 if 0 classes held', () => {
      expect(calculateSafeBunks(0, 0)).toBe(0);
    });

    it('returns 0 if exact 75% attendance', () => {
      expect(calculateSafeBunks(3, 4)).toBe(0);
    });

    it('returns positive integer for safe skips', () => {
      expect(calculateSafeBunks(9, 9)).toBe(3);
    });

    it('returns negative integer if below 75%', () => {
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

    it('calculates exact consecutive classes needed', () => {
      expect(calculateClassesNeeded(2, 4)).toBe(4);
    });

    it('handles edge cases just below 75%', () => {
      expect(calculateClassesNeeded(22, 30)).toBe(2);
    });
  });

  describe('integer eligibility & 2-decimal precision (A5)', () => {
    it('never rounds below-threshold fractions up to 75.00%', () => {
      expect(isAttendanceEligible(38, 51)).toBe(false);
      expect(formatAttendancePercentage(38, 51)).toBe('74.51%');
      expect(formatAttendanceCsvPercentage(38, 51)).toBe('74.51');
      expect(calculateClassesNeeded(38, 51)).toBe(1);

      expect(isAttendanceEligible(39, 52)).toBe(true);
      expect(formatAttendancePercentage(39, 52)).toBe('75.00%');
      expect(formatAttendancePercentage(0, 0)).toBe('No classes held');
    });
  });

  describe('buildSubjectAttendanceHistory', () => {
    it('builds newest-first history applying exceptions while skipping Sundays and exams', () => {
      const slots = [
        { subject_id: 'sub-1', day_of_week: 'Monday', period_num: 3, start_time: '14:00', end_time: '15:30' },
        { subject_id: 'sub-1', day_of_week: 'Monday', period_num: 1, start_time: '10:00', end_time: '11:30' },
        { subject_id: 'sub-1', day_of_week: 'Thursday', period_num: 2, start_time: '11:30', end_time: '13:00' },
        { subject_id: 'sub-2', day_of_week: 'Saturday', period_num: 2, start_time: '11:30', end_time: '13:00' },
      ];
      const exceptions = [
        { id: 'ex-1', date: '2026-12-14', period_num: 3, subject_id: 'sub-1', status: 'absent' as const },
        { id: 'ex-2', date: '2026-12-07', period_num: 1, subject_id: 'sub-1', status: 'cancelled' as const },
      ];
      const exams = [
        { id: 'ep-1', name: 'Midterms', start_date: '2026-12-10', end_date: '2026-12-11' },
      ];

      const history = buildSubjectAttendanceHistory(
        '2026-12-07',
        slots,
        exceptions,
        exams,
        '2026-12-14'
      );

      expect(history['sub-1'].map((e) => ({ date: e.date, period: e.periodNum, status: e.status }))).toEqual([
        { date: '2026-12-14', period: 1, status: 'attended' },
        { date: '2026-12-14', period: 3, status: 'absent' },
        { date: '2026-12-07', period: 1, status: 'cancelled' },
        { date: '2026-12-07', period: 3, status: 'attended' },
      ]);
      expect(history['sub-2'].map((e) => e.date)).toEqual(['2026-12-12']);
    });
  });
});
