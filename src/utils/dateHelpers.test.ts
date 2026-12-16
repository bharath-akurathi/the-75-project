import {
  formatDate,
  parseDate,
  formatDateDisplay,
  getWeekdaysBetween,
  getPreviousDateStr,
  getEffectiveEndDateStr,
  getDatesFromStart,
  parseTimeToMinutes,
  validatePeriodTimings,
} from './dateHelpers';

describe('dateHelpers', () => {
  describe('formatDate', () => {
    it('formats date as YYYY-MM-DD', () => {
      const date = new Date(2026, 7, 30);
      expect(formatDate(date)).toBe('2026-08-30');
    });
  });

  describe('parseDate', () => {
    it('parses YYYY-MM-DD into a local Date object', () => {
      const date = parseDate('2026-08-30');
      expect(date.getFullYear()).toBe(2026);
      expect(date.getMonth()).toBe(7);
      expect(date.getDate()).toBe(30);
    });
  });

  describe('formatDateDisplay', () => {
    it('formats date into a readable string', () => {
      expect(formatDateDisplay(parseDate('2026-08-30'))).toBe('Sun, Aug 30');
    });
  });

  describe('getWeekdaysBetween', () => {
    it('counts weekdays correctly excluding Sundays', () => {
      const start = new Date(2026, 7, 1);
      const end = new Date(2026, 7, 31);
      const counts = getWeekdaysBetween(start, end, []);

      expect(counts.Sunday).toBeUndefined();
      expect(counts.Monday).toBe(5);
      expect(counts.Tuesday).toBe(4);
      expect(counts.Saturday).toBe(5);
    });

    it('excludes specified date ranges', () => {
      const start = new Date(2026, 7, 1);
      const end = new Date(2026, 7, 31);
      const excludeRanges = [
        { start: new Date(2026, 7, 15), end: new Date(2026, 7, 25) },
      ];

      const counts = getWeekdaysBetween(start, end, excludeRanges);
      expect(counts.Sunday).toBeUndefined();
      expect(counts.Monday).toBe(3);
      expect(counts.Tuesday).toBe(2);
      expect(counts.Saturday).toBe(3);
    });
  });

  describe('semester window & period timing helpers', () => {
    it('computes previous date and effective end date min(today, semesterEnd)', () => {
      expect(getPreviousDateStr('2026-12-01')).toBe('2026-11-30');
      expect(getEffectiveEndDateStr('2026-12-15', '2026-12-16')).toBe('2026-12-15');
      expect(getEffectiveEndDateStr('2026-12-20', '2026-12-16')).toBe('2026-12-16');
      expect(getEffectiveEndDateStr('', '2026-12-16')).toBe('2026-12-16');
    });

    it('builds dates strictly within [start, effectiveEnd] without 365-day truncation', () => {
      const dates = getDatesFromStart('2026-12-09', '2026-12-15', '2026-12-16');
      expect(dates.map(formatDate)).toEqual([
        '2026-12-09',
        '2026-12-10',
        '2026-12-11',
        '2026-12-12',
        '2026-12-13',
        '2026-12-14',
        '2026-12-15',
      ]);
      expect(getDatesFromStart('2026-12-20', '2026-12-25', '2026-12-16')).toEqual([]);
      expect(getDatesFromStart('2025-01-01', '2026-12-16', '2026-12-16').length).toBeGreaterThan(365);
    });

    it('rejects incomplete, out-of-range, reversed, and overlapping period timings', () => {
      expect(parseTimeToMinutes('29:90')).toBeNull();
      expect(parseTimeToMinutes('09:30')).toBe(570);

      expect(validatePeriodTimings([]).valid).toBe(false);
      expect(
        validatePeriodTimings([{ period_num: 1, start_time: '29:90', end_time: '10:00' }]).valid
      ).toBe(false);
      expect(
        validatePeriodTimings([{ period_num: 1, start_time: '11:00', end_time: '10:00' }]).valid
      ).toBe(false);
      expect(
        validatePeriodTimings([
          { period_num: 1, start_time: '09:00', end_time: '10:30' },
          { period_num: 2, start_time: '10:00', end_time: '11:00' },
        ]).valid
      ).toBe(false);
      expect(
        validatePeriodTimings([
          { period_num: 1, start_time: '09:00', end_time: '10:00' },
          { period_num: 2, start_time: '10:00', end_time: '11:00' },
        ]).valid
      ).toBe(true);
    });
  });
});
