import {
  escapeCsvField,
  toCsvRow,
  buildSubjectsSummaryCsv,
  buildSingleSubjectCsv,
  buildEntireDataCsv,
  type FullAppDataSnapshot,
} from './csvExport';
import type { Subject } from '@/lib/database/queries';
import type { SubjectClassEntry, SubjectResult } from '@/lib/database/calculations';

describe('csvExport', () => {
  describe('escapeCsvField & toCsvRow', () => {
    it('escapes commas, quotes, and newlines per RFC 4180', () => {
      expect(escapeCsvField('plain')).toBe('plain');
      expect(escapeCsvField('a, b')).toBe('"a, b"');
      expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
      expect(escapeCsvField(null)).toBe('');
      expect(toCsvRow(['ID-1', 'Data, Structures', 75])).toBe('ID-1,"Data, Structures",75');
    });
  });

  it('builds all-subjects summary CSV and single-subject CSV with logs and manual edits', () => {
    const subjects: Subject[] = [
      { id: 'sub-1', name: 'DBMS', type: 'theory', manual_held_offset: 0, manual_attended_offset: 0 },
      { id: 'sub-2', name: 'DBMS Lab', type: 'lab', manual_held_offset: 1, manual_attended_offset: 1 },
    ];
    const stats: SubjectResult[] = [
      {
        subjectId: 'sub-1',
        subjectName: 'DBMS',
        held: 4,
        attended: 3,
        percentage: 75,
        displayPercentage: '75.00%',
        isEligible: true,
        safeBunks: 0,
        classesNeeded: 0,
        datedHeldDelta: 0,
        datedAttendedDelta: 0,
        legacyHeldOffset: 0,
        legacyAttendedOffset: 0,
      },
      {
        subjectId: 'sub-2',
        subjectName: 'DBMS Lab',
        held: 2,
        attended: 1,
        percentage: 50,
        displayPercentage: '50.00%',
        isEligible: false,
        safeBunks: -1,
        classesNeeded: 2,
        datedHeldDelta: 0,
        datedAttendedDelta: 0,
        legacyHeldOffset: 1,
        legacyAttendedOffset: 1,
      },
    ];
    const entries: SubjectClassEntry[] = [
      {
        date: '2026-12-10',
        dayOfWeek: 'Thursday',
        periodNum: 1,
        status: 'attended',
        source: 'scheduled',
        countsAsClassSession: true,
      },
    ];

    const allCsv = buildSubjectsSummaryCsv(subjects, stats, [
      { ...entries[0], subjectId: 'sub-1', subjectName: 'DBMS', subjectType: 'theory' },
    ]);
    expect(allCsv).toContain('sub-1,DBMS,theory,4,3,1,75.00,0,0,0,0');
    expect(allCsv).toContain(',OVERALL (Aggregate),,6,4,2,66.67,-1,2,1,1');

    const singleCsv = buildSingleSubjectCsv(subjects[0], stats[0], entries);
    expect(singleCsv).toContain('## SUBJECTS SUMMARY');
    expect(singleCsv).toContain('sub-1,DBMS,theory,4,3,1,75.00,0,0,0,0');
    expect(singleCsv).not.toContain('OVERALL (Aggregate)');
    expect(singleCsv).toContain('sub-1,DBMS,theory,2026-12-10,Thursday,P1,,,attended,scheduled,');
  });

  it('builds complete entire-data backup CSV with versioned timetable fields', () => {
    const snapshot: FullAppDataSnapshot = {
      exportedAt: '2026-12-16',
      preferences: {
        id: 'stu-1',
        calculation_mode: 'per_subject',
        semester_start: '2026-12-09',
        semester_end: '2026-12-31',
        exam_start: null,
        exam_end: null,
        onboarding_complete: 1,
      },
      subjects: [
        { id: 'sub-1', name: 'OS', type: 'theory', manual_held_offset: 0, manual_attended_offset: 0 },
      ],
      subjectStats: [],
      periodTimings: [{ id: 'pt-1', period_num: 1, start_time: '09:00', end_time: '10:00' }],
      slots: [
        {
          id: 'slot-1',
          day_of_week: 'Monday',
          period_num: 1,
          end_period_num: null,
          subject_id: 'sub-1',
          subject_name: 'OS',
          subject_type: 'theory',
          effective_from: null,
          effective_to: '2026-12-15',
        },
      ],
      examPeriods: [{ id: 'ex-1', name: 'Midterms', start_date: '2026-12-12', end_date: '2026-12-14' }],
      exceptions: [{ id: 'att-1', date: '2026-12-10', period_num: 1, subject_id: 'sub-1', status: 'absent' }],
      manualAdjustments: [],
      attendanceLog: [],
    };

    const csv = buildEntireDataCsv(snapshot);
    expect(csv).toContain('## PREFERENCES');
    expect(csv).toContain('2026-12-16,per_subject,2026-12-09,2026-12-31,yes');
    expect(csv).toContain('slot-1,Monday,1,,sub-1,OS,theory,,2026-12-15');
    expect(csv).toContain('ex-1,Midterms,2026-12-12,2026-12-14');
    expect(csv).toContain('att-1,2026-12-10,1,sub-1,OS,absent');
  });
});
