import { getDB, withTransaction } from './db';
import { generateUuid } from '../utils/uuid';

export async function markAttendance(
  studentId: string,
  semesterId: string,
  date: string,
  period: number,
  subjectId: string,
  status: 'present' | 'absent',
  evidenceTag: string | null = null,
  evidenceAttachment: string | null = null
): Promise<void> {
  await withTransaction(async (db) => {
    const existing = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM attendance_records
       WHERE student_id = ? AND date = ? AND period = ? AND subject_id = ?;`,
      [studentId, date, period, subjectId]
    );

    const recordId = existing?.id || generateUuid();
    const now = new Date().toISOString();

    if (existing) {
      await db.runAsync(
        `UPDATE attendance_records
         SET status = ?, evidence_tag = ?, evidence_attachment = ?, updated_at = ?
         WHERE id = ?;`,
        [status, evidenceTag, evidenceAttachment, now, recordId]
      );
    } else {
      await db.runAsync(
        `INSERT INTO attendance_records (id, student_id, semester_id, date, period, subject_id, status, evidence_tag, evidence_attachment, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [recordId, studentId, semesterId, date, period, subjectId, status, evidenceTag, evidenceAttachment, now, now]
      );
    }

    const payload = JSON.stringify({
      id: recordId,
      student_id: studentId,
      semester_id: semesterId,
      date,
      period,
      subject_id: subjectId,
      status,
      evidence_tag: evidenceTag,
      evidence_attachment: evidenceAttachment,
      updated_at: now,
    });

    await db.runAsync(
      `INSERT INTO pending_sync (id, student_id, entity_type, operation, payload, sync_status, created_at, updated_at)
       VALUES (?, ?, 'attendance_records', 'update', ?, 'pending', ?, ?);`,
      [generateUuid(), studentId, payload, now, now]
    );
  });
}

export async function updateEvidence(
  recordId: string,
  evidenceTag: string | null = null,
  evidenceAttachment: string | null = null
): Promise<void> {
  const now = new Date().toISOString();

  await withTransaction(async (transactionDb) => {
    await transactionDb.runAsync(
      `UPDATE attendance_records
       SET evidence_tag = ?, evidence_attachment = ?, updated_at = ?
       WHERE id = ?;`,
      [evidenceTag, evidenceAttachment, now, recordId]
    );

    const record = await transactionDb.getFirstAsync<any>(
      'SELECT * FROM attendance_records WHERE id = ?;',
      [recordId]
    );

    if (record?.student_id) {
      const payload = JSON.stringify(record);
      await transactionDb.runAsync(
        `INSERT INTO pending_sync (id, student_id, entity_type, operation, payload, sync_status, created_at, updated_at)
         VALUES (?, ?, 'attendance_records', 'update', ?, 'pending', ?, ?);`,
        [generateUuid(), record.student_id, payload, now, now]
      );
    }
  });
}

export interface SlotData {
  day: string;
  period_number: number;
  start_time: string;
  end_time: string;
  subject_raw: string;
  room: string | null;
  is_lab: boolean;
  period_span: number;
}

export async function saveTimetable(
  studentId: string,
  semesterId: string,
  slots: SlotData[]
): Promise<void> {
  await withTransaction(async (db) => {
    const now = new Date().toISOString();

    const uniqueSubjects = new Set<string>();
    slots.forEach((s) => {
      if (s.subject_raw && s.subject_raw.trim() !== '') {
        uniqueSubjects.add(s.subject_raw.trim());
      }
    });

    const subjectMap = new Map<string, string>();
    for (const subName of Array.from(uniqueSubjects)) {
      const existing = await db.getFirstAsync<{ id: string }>(
        `SELECT id FROM subjects WHERE student_id = ? AND semester_id = ? AND LOWER(TRIM(name)) = LOWER(?);`,
        [studentId, semesterId, subName]
      );

      let subId = existing?.id;
      if (!subId) {
        subId = generateUuid();
        const isLab = slots.some(
          (sl) => sl.subject_raw.trim().toLowerCase() === subName.toLowerCase() && sl.is_lab
        );
        await db.runAsync(
          `INSERT INTO subjects (id, student_id, semester_id, name, type, is_lab, manual_held_offset, manual_attended_offset, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?);`,
          [subId, studentId, semesterId, subName, isLab ? 'lab' : 'theory', isLab ? 1 : 0, now, now]
        );
      }
      subjectMap.set(subName, subId);
    }

    await db.runAsync(
      `DELETE FROM timetable_slots WHERE student_id = ? AND semester_id = ?;`,
      [studentId, semesterId]
    );

    for (const slot of slots) {
      if (!slot.subject_raw || slot.subject_raw.trim() === '') continue;
      const subjectId = subjectMap.get(slot.subject_raw.trim());
      if (!subjectId) continue;

      const span = Math.max(1, slot.period_span || 1);
      const endPeriodNum = span > 1 ? slot.period_number + span - 1 : null;
      const slotId = generateUuid();
      await db.runAsync(
        `INSERT INTO timetable_slots (
           id, student_id, semester_id, day_or_day_order, period, end_period_num,
           start_time, end_time, subject_id, room, is_lab, period_span, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          slotId,
          studentId,
          semesterId,
          slot.day,
          slot.period_number,
          endPeriodNum,
          slot.start_time,
          slot.end_time,
          subjectId,
          slot.room,
          slot.is_lab ? 1 : 0,
          span,
          now,
          now,
        ]
      );
    }
  });
}

export async function addDaySwapOverride(
  studentId: string,
  semesterId: string,
  date: string,
  sourceDayKey: string
): Promise<void> {
  const db = await getDB();
  const id = generateUuid();
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO daily_overrides (id, student_id, semester_id, date, status, source_day_key, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'day_template_swap', ?, 'personal', ?, ?);`,
    [id, studentId, semesterId, date, sourceDayKey, now, now]
  );
  await db.runAsync(
    `INSERT INTO pending_sync (id, student_id, entity_type, operation, payload, sync_status, created_at, updated_at)
     VALUES (?, ?, 'daily_overrides', 'insert', ?, 'pending', ?, ?);`,
    [
      generateUuid(),
      studentId,
      JSON.stringify({
        id,
        student_id: studentId,
        semester_id: semesterId,
        date,
        status: 'day_template_swap',
        source_day_key: sourceDayKey,
        source: 'personal',
      }),
      now,
      now,
    ]
  );
}

/**
 * Adds a one-off extra class on a specific date via daily_overrides (status='extra')
 * so it integrates seamlessly with Supabase, window checks, and attendance calculations.
 */
export async function addExtraClass(
  studentId: string,
  semesterId: string,
  date: string,
  subjectId: string,
  period: number,
  _span: number = 1
): Promise<void> {
  const db = await getDB();
  const id = generateUuid();
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO daily_overrides (id, student_id, semester_id, date, period, status, original_subject_id, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'extra', ?, 'personal', ?, ?);`,
    [id, studentId, semesterId, date, period, subjectId, now, now]
  );
  await db.runAsync(
    `INSERT INTO pending_sync (id, student_id, entity_type, operation, payload, sync_status, created_at, updated_at)
     VALUES (?, ?, 'daily_overrides', 'insert', ?, 'pending', ?, ?);`,
    [
      generateUuid(),
      studentId,
      JSON.stringify({
        id,
        student_id: studentId,
        semester_id: semesterId,
        date,
        period,
        status: 'extra',
        original_subject_id: subjectId,
        source: 'personal',
      }),
      now,
      now,
    ]
  );
}

export async function setupStudentProfile(
  authId: string | null,
  localUserId: string,
  programType: string,
  year: number,
  branch: string
): Promise<{ studentId: string; semesterId: string }> {
  const now = new Date().toISOString();
  const startStr = now.slice(0, 10);
  const endStr = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  let regulationId = 'd6b412b1-6a27-4a0b-9df2-51a8bc2e9d29';
  const lowerProgram = programType.toLowerCase();
  if (lowerProgram.includes('m.tech') || lowerProgram.includes('mtech')) {
    regulationId = 'c8d48e1a-9f44-4b95-a226-7bc2b8813a34';
  } else if (lowerProgram.includes('idp')) {
    regulationId =
      year <= 3
        ? 'b9f36a4b-8d54-4a2a-89a1-7c9c0c3b1e3e'
        : 'a2f57b6c-3e2a-4c8d-9b1b-8c8a1d2e5f3c';
  }

  const studentId = authId || localUserId;
  const semesterId = generateUuid();

  await withTransaction(async (transactionDb) => {
    await transactionDb.runAsync(
      `INSERT INTO students (id, auth_id, local_user_id, year, program_type, branch, regulation_profile_id, current_semester_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         year = excluded.year, program_type = excluded.program_type, branch = excluded.branch,
         regulation_profile_id = excluded.regulation_profile_id, current_semester_id = excluded.current_semester_id,
         updated_at = excluded.updated_at;`,
      [studentId, authId, localUserId, year, programType, branch, regulationId, semesterId, now, now]
    );

    await transactionDb.runAsync(
      `INSERT INTO semesters (id, student_id, semester_number, start_date, end_date, is_active, regulation_profile_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?);`,
      [semesterId, studentId, year * 2 - 1, startStr, endStr, regulationId, now, now]
    );
  });

  return { studentId, semesterId };
}
