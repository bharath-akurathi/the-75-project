import {
  formatDate,
  parseDate,
  formatDateDisplay,
  formatTime,
  getDayOfWeek,
  getDatesFromStart,
  getWeekdaysBetween,
  isToday,
  validatePeriodTimings,
} from './dateHelpers';

describe('dateHelpers', () => {
  describe('formatDate', () => {
    it('formats date as YYYY-MM-DD', () => {
      const date = new Date(2026, 7, 30); // August 30, 2026
      expect(formatDate(date)).toBe('2026-08-30');
    });
  });

  describe('parseDate', () => {
    it('parses YYYY-MM-DD into a local Date object', () => {
      const dateStr = '2026-08-30';
      const date = parseDate(dateStr);
      expect(date.getFullYear()).toBe(2026);
      expect(date.getMonth()).toBe(7);
      expect(date.getDate()).toBe(30);
    });
  });

  describe('formatDateDisplay', () => {
    it('formats date into a readable string', () => {
      const dateStr = '2026-08-30';
      expect(formatDateDisplay(parseDate(dateStr))).toBe('Sun, Aug 30');
    });
  });

  describe('getWeekdaysBetween', () => {
    it('counts weekdays correctly excluding Sundays', () => {
      const start = new Date(2026, 7, 1); // Aug 1, 2026 (Saturday)
      const end = new Date(2026, 7, 31); // Aug 31, 2026 (Monday)
      const counts = getWeekdaysBetween(start, end, []);
      
      expect(counts.Sunday).toBeUndefined();
      expect(counts.Monday).toBe(5);
      expect(counts.Tuesday).toBe(4);
      expect(counts.Saturday).toBe(5);
    });

    it('excludes specified date ranges', () => {
      const start = new Date(2026, 7, 1);
      const end = new Date(2026, 7, 31);
      
      // Exclude Aug 15 to Aug 25
      const excludeRanges = [
        { start: new Date(2026, 7, 15), end: new Date(2026, 7, 25) }
      ];

      const counts = getWeekdaysBetween(start, end, excludeRanges);
      
      expect(counts.Sunday).toBeUndefined();
      expect(counts.Monday).toBe(3); // Drops from 5 to 3
      expect(counts.Tuesday).toBe(2); // Drops from 4 to 2
      expect(counts.Saturday).toBe(3); // Drops from 5 to 3
    });
  });

  describe('getDayOfWeek, formatTime, isToday, getDatesFromStart', () => {
    it('returns exact day of week', () => {
      expect(getDayOfWeek(new Date(2026, 11, 16))).toBe('Wednesday');
    });

    it('formats 24-hour times into 12-hour AM/PM labels', () => {
      expect(formatTime('')).toBe('');
      expect(formatTime('00:05')).toBe('12:05 AM');
      expect(formatTime('09:30')).toBe('9:30 AM');
      expect(formatTime('12:00')).toBe('12:00 PM');
      expect(formatTime('15:45')).toBe('3:45 PM');
    });

    it('detects whether a Date matches today', () => {
      expect(isToday(new Date())).toBe(true);
      expect(isToday(new Date(2020, 0, 1))).toBe(false);
    });

    it('builds inclusive date list capped at semesterEnd and beyond 365 days', () => {
      expect(getDatesFromStart('')).toEqual([]);

      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const dates = getDatesFromStart(formatDate(yesterday));
      expect(dates).toHaveLength(2);
      expect(formatDate(dates[0])).toBe(formatDate(yesterday));
      expect(isToday(dates[1])).toBe(true);

      const capped = getDatesFromStart('2026-12-09', '2026-12-15', '2026-12-16');
      expect(capped.map(formatDate)).toEqual([
        '2026-12-09',
        '2026-12-10',
        '2026-12-11',
        '2026-12-12',
        '2026-12-13',
        '2026-12-14',
        '2026-12-15',
      ]);

      const multiYear = getDatesFromStart('2025-01-01', '', '2026-12-16');
      expect(multiYear.length).toBeGreaterThan(700);
    });

    it('validates period timings rejecting invalid times, reversed bounds, and overlaps', () => {
      expect(validatePeriodTimings([]).valid).toBe(false);
      expect(
        validatePeriodTimings([{ period_num: 1, start_time: '09:', end_time: '10:00' }]).valid
      ).toBe(false);
      expect(
        validatePeriodTimings([{ period_num: 1, start_time: '29:90', end_time: '10:00' }]).valid
      ).toBe(false);
      expect(
        validatePeriodTimings([{ period_num: 1, start_time: '11:00', end_time: '10:00' }]).valid
      ).toBe(false);
      expect(
        validatePeriodTimings([
          { period_num: 1, start_time: '10:00', end_time: '11:30' },
          { period_num: 2, start_time: '11:00', end_time: '12:00' },
        ]).error
      ).toContain('overlap');
      expect(
        validatePeriodTimings([
          { period_num: 1, start_time: '10:00', end_time: '11:30' },
          { period_num: 2, start_time: '11:30', end_time: '13:00' },
        ]).valid
      ).toBe(true);
    });
  });
});
