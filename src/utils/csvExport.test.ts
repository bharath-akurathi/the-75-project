import {
  buildEntireDataCsv,
  buildSingleSubjectCsv,
  buildSubjectsSummaryCsv,
  escapeCsvField,
  toCsvRow,
  type FullAppDataSnapshot,
} from './csvExport';

describe('csvExport', () => {
  describe('escapeCsvField and toCsvRow', () => {
    it('escapes commas, quotes, newlines, and nullish values according to RFC 4180', () => {
      expect(escapeCsvField('Math')).toBe('Math');
      expect(escapeCsvField('Data Structures, Lab')).toBe('"Data Structures, Lab"');
      expect(escapeCsvField('He said "Hi"')).toBe('"He said ""Hi"""');
      expect(escapeCsvField('Line1\nLine2')).toBe('"Line1\nLine2"');
      expect(escapeCsvField(null)).toBe('');
      expect(escapeCsvField(undefined)).toBe('');

      expect(toCsvRow(['CS, 101', 12, true])).toBe('"CS, 101",12,true');
    });
  });

  describe('buildSubjectsSummaryCsv', () => {
    it('formats all subjects summary, overall aggregate row, and complete per-subject attendance log', () => {
      const subjects = [
        { id: 1, name: 'DBMS', type: 'theory' as const, manual_held_offset: 1, manual_attended_offset: 0 },
        { id: 2, name: 'AI, ML Lab', type: 'lab' as const, manual_held_offset: 4, manual_attended_offset: 3 },
      ];
      const stats = [
        {
          subjectId: 1,
          subjectName: 'DBMS',
          held: 10,
          attended: 8,
          percentage: 80,
          displayPercentage: '80.00%',
          isEligible: true,
          safeBunks: 0,
          classesNeeded: 0,
        },
      ];
      const attendanceLog = [
        {
          subjectId: 2,
          subjectName: 'AI, ML Lab',
          date: '2026-12-15',
          dayOfWeek: 'Tuesday',
          periodNum: 3,
          startTime: '14:00',
          endTime: '15:30',
          status: 'attended' as const,
        },
        {
          subjectId: 1,
          subjectName: 'DBMS',
          date: '2026-12-14',
          dayOfWeek: 'Monday',
          periodNum: 1,
          startTime: '10:00',
          endTime: '11:30',
          status: 'absent' as const,
        },
      ];

      const csv = buildSubjectsSummaryCsv(subjects, stats, attendanceLog);
      const lines = csv.split('\r\n');

      expect(lines[0]).toBe('## SUBJECTS SUMMARY');
      expect(lines[1]).toBe(
        'Subject ID,Subject,Type,Held,Attended,Missed,Percentage (%),Safe Bunks,Classes Needed,Manual Held Offset,Manual Attended Offset'
      );
      expect(lines[2]).toBe('1,DBMS,theory,10,8,2,80.00,0,0,1,0');
      expect(lines[3]).toBe('2,"AI, ML Lab",lab,4,3,1,75.00,0,0,4,3');
      expect(lines[4]).toBe(',OVERALL (Aggregate),,14,11,3,78.57,0,0,5,3');
      expect(lines[5]).toBe('');
      expect(lines[6]).toBe('## CLASS ATTENDANCE LOG');
      expect(lines[7]).toBe(
        'Subject ID,Subject,Type,Date,Day of Week,Period Number,Start Time,End Time,Status'
      );
      expect(lines[8]).toBe('2,"AI, ML Lab",lab,2026-12-15,Tuesday,3,14:00,15:30,attended');
      expect(lines[9]).toBe('1,DBMS,theory,2026-12-14,Monday,1,10:00,11:30,absent');
    });

    it('includes dated manual adjustments in both the attendance log and manual adjustments section', () => {
      const subjects = [
        { id: 1, name: 'DBMS', type: 'theory' as const, manual_held_offset: 1, manual_attended_offset: 1 },
      ];
      const stats = [
        {
          subjectId: 1,
          subjectName: 'DBMS',
          held: 5,
          attended: 4,
          percentage: 80,
          displayPercentage: '80.00%',
          isEligible: true,
          safeBunks: 0,
          classesNeeded: 0,
        },
      ];
      const manualAdjustments = [
        {
          id: 7,
          subject_id: 1,
          date: '2026-12-12',
          held_delta: 1,
          attended_delta: 1,
          action_type: 'add_held_attended' as const,
          note: 'Extra session',
        },
      ];
      const attendanceLog = [
        {
          subjectId: 1,
          subjectName: 'DBMS',
          date: '2026-12-12',
          dayOfWeek: 'Saturday',
          periodNum: 0,
          status: 'attended' as const,
          source: 'manual' as const,
          adjustmentId: 7,
          actionLabel: 'Added Held (Attended)',
          note: 'Extra session',
        },
      ];

      const csv = buildSubjectsSummaryCsv(subjects, stats, attendanceLog, manualAdjustments);

      expect(csv).toContain('1,DBMS,theory,2026-12-12,Saturday,Manual,,,Added Held (Attended)');
      expect(csv).toContain('## MANUAL ADJUSTMENTS');
      expect(csv).toContain(
        'Adjustment ID,Subject ID,Subject,Type,Date,Day of Week,Action,Held Delta,Attended Delta,Note'
      );
      expect(csv).toContain('7,1,DBMS,theory,2026-12-12,Saturday,Added Held (Attended),1,1,Extra session');
    });
  });

  describe('buildSingleSubjectCsv', () => {
    it('exports summary and complete history for a single subject', () => {
      const subject = {
        id: 1,
        name: 'Compiler Design',
        type: 'theory' as const,
        manual_held_offset: 0,
        manual_attended_offset: 0,
      };
      const stat = {
        subjectId: 1,
        subjectName: 'Compiler Design',
        held: 2,
        attended: 1,
        percentage: 50,
        displayPercentage: '50.00%',
        isEligible: false,
        safeBunks: -1,
        classesNeeded: 2,
      };
      const entries = [
        {
          date: '2026-12-15',
          dayOfWeek: 'Tuesday',
          periodNum: 2,
          startTime: '11:30',
          endTime: '13:00',
          status: 'attended' as const,
        },
        {
          date: '2026-12-14',
          dayOfWeek: 'Monday',
          periodNum: 1,
          status: 'absent' as const,
        },
      ];

      const csv = buildSingleSubjectCsv(subject, stat, entries);
      const lines = csv.split('\r\n');

      expect(lines[0]).toBe('## SUBJECTS SUMMARY');
      expect(lines[2]).toBe('1,Compiler Design,theory,2,1,1,50.00,-1,2,0,0');
      expect(lines[4]).toBe('## CLASS ATTENDANCE LOG');
      expect(lines[6]).toBe('1,Compiler Design,theory,2026-12-15,Tuesday,2,11:30,13:00,attended');
      expect(lines[7]).toBe('1,Compiler Design,theory,2026-12-14,Monday,1,,,absent');
    });

    it('appends manual adjustments table for a single subject when present', () => {
      const subject = {
        id: 1,
        name: 'Compiler Design',
        type: 'theory' as const,
        manual_held_offset: -1,
        manual_attended_offset: -1,
      };
      const entries = [
        {
          date: '2026-12-11',
          dayOfWeek: 'Friday',
          periodNum: 0,
          status: 'cancelled' as const,
          source: 'manual' as const,
          adjustmentId: 3,
          actionLabel: 'Removed Held (Was Attended)',
        },
      ];
      const adjustments = [
        {
          id: 3,
          subject_id: 1,
          date: '2026-12-11',
          held_delta: -1,
          attended_delta: -1,
          action_type: 'remove_held_attended' as const,
          note: 'Cancelled lecture',
        },
      ];

      const csv = buildSingleSubjectCsv(subject, undefined, entries, adjustments);

      expect(csv).toContain('1,Compiler Design,theory,2026-12-11,Friday,Manual,,,Removed Held (Was Attended)');
      expect(csv).toContain('3,1,Compiler Design,theory,2026-12-11,Friday,Removed Held (Was Attended),-1,-1,Cancelled lecture');
    });
  });

  describe('buildEntireDataCsv', () => {
    it('exports all sections including preferences, subjects, timings, timetable, exams, exceptions, and class log', () => {
      const snapshot: FullAppDataSnapshot = {
        exportedAt: '2026-12-16',
        preferences: {
          id: 1,
          calculation_mode: 'per_subject',
          semester_start: '2026-08-01',
          semester_end: '2026-12-20',
          exam_start: null,
          exam_end: null,
          onboarding_complete: 1,
        },
        subjects: [
          { id: 1, name: 'Operating Systems', type: 'theory', manual_held_offset: 0, manual_attended_offset: 0 },
        ],
        subjectStats: [
          {
            subjectId: 1,
            subjectName: 'Operating Systems',
            held: 5,
            attended: 4,
            percentage: 80,
            displayPercentage: '80.00%',
            isEligible: true,
            safeBunks: 0,
            classesNeeded: 0,
          },
        ],
        periodTimings: [{ id: 1, period_num: 1, start_time: '10:00', end_time: '11:30' }],
        periodTimingTemplates: [
          {
            id: 1,
            day_of_week: null,
            period_num: 1,
            start_time: '10:00',
            end_time: '11:30',
            start_minute: 600,
            end_minute: 690,
          },
          {
            id: 2,
            day_of_week: 'Saturday',
            period_num: 1,
            start_time: '09:00',
            end_time: '10:30',
            start_minute: 540,
            end_minute: 630,
          },
        ],
        subjectAliases: [
          {
            id: 5,
            alias_normalized: 'os',
            subject_id: 1,
            created_at: '2026-08-01T00:00:00.000Z',
          },
        ],
        slots: [
          {
            id: 10,
            class_id: 'cls_os_mon',
            day_of_week: 'Monday',
            period_num: 1,
            end_period_num: null,
            subject_id: 1,
            subject_name: 'Operating Systems',
            subject_type: 'theory',
            effective_from: null,
            effective_to: null,
          },
        ],
        examPeriods: [{ id: 2, name: 'Midterms', start_date: '2026-10-10', end_date: '2026-10-15' }],
        exceptions: [
          {
            id: 3,
            class_id: 'cls_os_mon',
            date: '2026-12-14',
            period_num: 1,
            start_minute: 600,
            end_minute: 690,
            units: 2,
            subject_id: 1,
            status: 'absent',
          },
        ],
        manualAdjustments: [
          {
            id: 4,
            subject_id: 1,
            date: '2026-12-15',
            held_delta: 1,
            attended_delta: 0,
            action_type: 'add_held_absent',
            note: 'Extra tutorial',
          },
        ],
        attendanceLog: [
          {
            date: '2026-12-15',
            dayOfWeek: 'Tuesday',
            periodNum: 0,
            subjectId: 1,
            subjectName: 'Operating Systems',
            status: 'absent',
            source: 'manual',
            adjustmentId: 4,
            actionLabel: 'Added Held (Absent)',
          },
          {
            date: '2026-12-14',
            dayOfWeek: 'Monday',
            periodNum: 1,
            startTime: '10:00',
            endTime: '11:30',
            subjectId: 1,
            subjectName: 'Operating Systems',
            status: 'absent',
          },
        ],
      };

      const csv = buildEntireDataCsv(snapshot);

      expect(csv).toContain('## PREFERENCES');
      expect(csv).toContain('2026-12-16,per_subject,2026-08-01,2026-12-20,yes');
      expect(csv).toContain('## SUBJECTS SUMMARY');
      expect(csv).toContain('1,Operating Systems,theory,5,4,1,80.00,0,0,0,0');
      expect(csv).toContain('## PERIOD TIMINGS');
      expect(csv).toContain('1,10:00,11:30');
      expect(csv).toContain('## PERIOD TIMING TEMPLATES');
      expect(csv).toContain('1,,1,10:00,11:30,600,690');
      expect(csv).toContain('2,Saturday,1,09:00,10:30,540,630');
      expect(csv).toContain('## SUBJECT ALIASES');
      expect(csv).toContain('5,os,1,Operating Systems,theory,2026-08-01T00:00:00.000Z');
      expect(csv).toContain('## TIMETABLE SLOTS');
      expect(csv).toContain('10,Monday,1,,1,Operating Systems,theory,,');
      expect(csv).toContain('## EXAM PERIODS');
      expect(csv).toContain('2,Midterms,2026-10-10,2026-10-15');
      expect(csv).toContain('## DAILY EXCEPTIONS');
      expect(csv).toContain('3,2026-12-14,1,1,Operating Systems,absent');
      expect(csv).toContain('## DAILY EXCEPTION DETAILS');
      expect(csv).toContain('3,cls_os_mon,2026-12-14,1,10:00,11:30,600,690,2,1,Operating Systems,absent');
      expect(csv).toContain('## MANUAL ADJUSTMENTS');
      expect(csv).toContain('4,1,Operating Systems,theory,2026-12-15,Tuesday,Added Held (Absent),1,0,Extra tutorial');
      expect(csv).toContain('## CLASS ATTENDANCE LOG');
      expect(csv).toContain('1,Operating Systems,theory,2026-12-15,Tuesday,Manual,,,Added Held (Absent)');
      expect(csv).toContain('1,Operating Systems,theory,2026-12-14,Monday,1,10:00,11:30,absent');
    });
  });
});
