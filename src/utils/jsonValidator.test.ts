import { validateTimetableJson, extractUniqueSubjects } from './jsonValidator';

describe('jsonValidator', () => {
  describe('validateTimetableJson', () => {
    it('parses valid timetable JSON, normalizes day names, trims subjects, supports spans, and filters free periods', () => {
      const input = JSON.stringify({
        slots: [
          { day: 'mONDAY', period_number: 1, subject_raw: '  DBMS  ', is_lab: false },
          { day: 'Monday', period_number: 2, subject_raw: '---', is_lab: false },
          { day: 'tuesday', period_number: 3, subject_raw: 'Free Period', is_lab: false },
          { day: 'wednesday', period_number: 4, end_period_number: 5, subject_raw: 'OS LAB', is_lab: false },
          { day: 'thursday', period_number: 2, period_span: 2, subject_raw: 'Networks', is_lab: true },
        ],
      });

      const result = validateTimetableJson(input);
      expect(result.valid).toBe(true);
      expect(result.data?.slots).toEqual([
        { day: 'Monday', period_number: 1, subject_raw: 'DBMS', is_lab: false },
        { day: 'Wednesday', period_number: 4, end_period_number: 5, subject_raw: 'OS LAB', is_lab: true },
        { day: 'Thursday', period_number: 2, end_period_number: 3, subject_raw: 'Networks', is_lab: true },
      ]);
    });

    it('rejects malformed JSON, null/array slots, and invalid period entries cleanly', () => {
      expect(validateTimetableJson('{bad json').valid).toBe(false);
      expect(validateTimetableJson('null').valid).toBe(false);
      expect(validateTimetableJson('{}').error).toContain('"slots"');
      expect(validateTimetableJson('{"slots": []}').error).toContain('empty');
      expect(validateTimetableJson('{"slots": [null]}').error).toContain('must be an object');
      expect(validateTimetableJson('{"slots": [[]]}').error).toContain('must be an object');
      expect(
        validateTimetableJson(
          JSON.stringify({ slots: [{ day: 'Sunday', period_number: 1, subject_raw: 'DBMS' }] })
        ).error
      ).toContain('Monday-Saturday');
      expect(
        validateTimetableJson(
          JSON.stringify({ slots: [{ day: 'Monday', period_number: 0, subject_raw: 'DBMS' }] })
        ).error
      ).toContain('positive whole number');
      expect(
        validateTimetableJson(
          JSON.stringify({ slots: [{ day: 'Monday', period_number: 1.5, subject_raw: 'DBMS' }] })
        ).error
      ).toContain('positive whole number');
      expect(
        validateTimetableJson(
          JSON.stringify({
            slots: [{ day: 'Monday', period_number: 2, end_period_number: 1, subject_raw: 'DBMS' }],
          })
        ).error
      ).toContain('end_period_number');
      expect(
        validateTimetableJson(
          JSON.stringify({
            slots: [{ day: 'Monday', period_number: 1, period_span: 0, subject_raw: 'DBMS' }],
          })
        ).error
      ).toContain('period_span');
      expect(
        validateTimetableJson(
          JSON.stringify({ slots: [{ day: 'Monday', period_number: 1, subject_raw: 123 }] })
        ).error
      ).toContain('subject_raw');
    });

    it('returns error when every slot is a free period', () => {
      const result = validateTimetableJson(
        JSON.stringify({
          slots: [
            { day: 'Monday', period_number: 1, subject_raw: 'lunch' },
            { day: 'Tuesday', period_number: 2, subject_raw: '...' },
          ],
        })
      );
      expect(result.valid).toBe(false);
      expect(result.error).toContain('free periods');
    });
  });

  describe('extractUniqueSubjects', () => {
    it('deduplicates subjects, preserves lab flag if any slot is a lab, and sorts alphabetically', () => {
      const unique = extractUniqueSubjects({
        slots: [
          { day: 'Monday', period_number: 1, subject_raw: 'Zoology', is_lab: false },
          { day: 'Tuesday', period_number: 2, subject_raw: 'AI', is_lab: false },
          { day: 'Wednesday', period_number: 3, subject_raw: 'AI', is_lab: true },
        ],
      });

      expect(unique).toEqual([
        { name: 'AI', isLab: true },
        { name: 'Zoology', isLab: false },
      ]);
    });
  });
});
