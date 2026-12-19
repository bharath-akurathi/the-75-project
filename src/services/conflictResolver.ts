/**
 * The 75 Project — Time-Interval Conflict Detection & Resolution Engine
 * Half-open interval [start_minute, end_minute) overlap checks with weekday-occurrence
 * intersection and cascading-conflict previews.
 */

import {
  dateRangesShareWeekday,
  formatMinutesRange,
  intervalsOverlap,
  overlapMinutes,
  validateTimeInterval,
} from '../utils/timeHelpers';
import {
  intersectRevisionWithScope,
  type ScheduleRevision,
} from './scheduleEngine';

export type IntervalConflictKind =
  | 'exact'
  | 'contained'
  | 'covering'
  | 'partial'
  | 'missing_timing';

export interface IntervalConflict {
  existingRevision: ScheduleRevision;
  overlapMinutes: number;
  conflictKind: IntervalConflictKind;
  sharedFrom: string | null;
  sharedTo: string | null;
}

export interface ConflictResolutionOption {
  id: string;
  label: string;
  description: string;
  action: 'shorten_incoming' | 'shorten_existing' | 'shift_existing' | 'replace_existing';
  updatedIncoming?: { start_minute: number; end_minute: number };
  updatedExisting?: { slotId: number; start_minute: number; end_minute: number };
  cascadeConflicts: IntervalConflict[];
  isValid: boolean;
}

export interface ShiftAllUpdate {
  revision: ScheduleRevision;
  newStartMinute: number;
  newEndMinute: number;
}

export interface ShiftAllPlan {
  valid: boolean;
  updates: ShiftAllUpdate[];
  boundaryErrors: string[];
  conflicts: Array<{
    movedRevision: ScheduleRevision;
    newStartMinute: number;
    newEndMinute: number;
    conflict: IntervalConflict;
  }>;
}

function intersectDateBounds(
  startA: string | null,
  endA: string | null,
  startB: string | null,
  endB: string | null
): { sharedFrom: string | null; sharedTo: string | null } {
  const sharedFrom =
    startA && startB ? (startA > startB ? startA : startB) : startA || startB || null;
  const sharedTo =
    endA && endB ? (endA < endB ? endA : endB) : endA || endB || null;
  return { sharedFrom, sharedTo };
}

function classifyConflict(
  candStart: number,
  candEnd: number,
  exStart: number,
  exEnd: number
): IntervalConflictKind {
  if (candStart === exStart && candEnd === exEnd) return 'exact';
  if (candStart >= exStart && candEnd <= exEnd) return 'contained';
  if (candStart <= exStart && candEnd >= exEnd) return 'covering';
  return 'partial';
}

export function detectIntervalConflicts(
  candidate: {
    day_of_week: string;
    start_minute: number | null;
    end_minute: number | null;
    effective_from: string | null;
    effective_to: string | null;
  },
  existingRevisions: ScheduleRevision[],
  excludeSlotIds: Set<number> = new Set()
): IntervalConflict[] {
  if (candidate.start_minute === null || candidate.end_minute === null) {
    return [];
  }

  const conflicts: IntervalConflict[] = [];
  for (const existing of existingRevisions) {
    if (excludeSlotIds.has(existing.id)) continue;
    if (existing.day_of_week !== candidate.day_of_week) continue;

    if (
      !dateRangesShareWeekday(
        candidate.day_of_week,
        candidate.effective_from,
        candidate.effective_to,
        existing.effective_from,
        existing.effective_to
      )
    ) {
      continue;
    }

    if (existing.start_minute === null || existing.end_minute === null) {
      continue;
    }

    if (
      !intervalsOverlap(
        candidate.start_minute,
        candidate.end_minute,
        existing.start_minute,
        existing.end_minute
      )
    ) {
      continue;
    }

    const { sharedFrom, sharedTo } = intersectDateBounds(
      candidate.effective_from,
      candidate.effective_to,
      existing.effective_from,
      existing.effective_to
    );

    conflicts.push({
      existingRevision: existing,
      overlapMinutes: overlapMinutes(
        candidate.start_minute,
        candidate.end_minute,
        existing.start_minute,
        existing.end_minute
      ),
      conflictKind: classifyConflict(
        candidate.start_minute,
        candidate.end_minute,
        existing.start_minute,
        existing.end_minute
      ),
      sharedFrom,
      sharedTo,
    });
  }

  return conflicts.sort(
    (a, b) =>
      (a.existingRevision.start_minute ?? 0) - (b.existingRevision.start_minute ?? 0) ||
      a.existingRevision.id - b.existingRevision.id
  );
}

/**
 * Generates non-destructive resolution options for an incoming class overlapping an existing one,
 * checking every option against all other revisions on that weekday for secondary cascades.
 */
export function buildConflictResolutionOptions(
  candidate: {
    day_of_week: string;
    subjectName: string;
    start_minute: number;
    end_minute: number;
    effective_from: string | null;
    effective_to: string | null;
  },
  conflict: IntervalConflict,
  allRevisions: ScheduleRevision[],
  excludeIncomingSlotIds: Set<number> = new Set()
): ConflictResolutionOption[] {
  const existing = conflict.existingRevision;
  if (existing.start_minute === null || existing.end_minute === null) {
    return [
      {
        id: `replace-${existing.id}`,
        label: `Replace ${existing.subject_name ?? 'existing class'}`,
        description: 'Replace the conflicting class in the selected date range.',
        action: 'replace_existing',
        cascadeConflicts: [],
        isValid: true,
      },
    ];
  }

  const options: ConflictResolutionOption[] = [];
  const exName = existing.subject_name || 'Existing class';
  const exStart = existing.start_minute;
  const exEnd = existing.end_minute;
  const exDuration = exEnd - exStart;

  const excludeWithExisting = new Set(excludeIncomingSlotIds);
  excludeWithExisting.add(existing.id);

  // 1. Shorten incoming to end at existing start
  if (candidate.start_minute < exStart) {
    const newEnd = exStart;
    if (validateTimeInterval(candidate.start_minute, newEnd).valid) {
      const cascades = detectIntervalConflicts(
        {
          day_of_week: candidate.day_of_week,
          start_minute: candidate.start_minute,
          end_minute: newEnd,
          effective_from: candidate.effective_from,
          effective_to: candidate.effective_to,
        },
        allRevisions,
        excludeWithExisting
      );
      options.push({
        id: `shorten-in-end-${existing.id}`,
        label: `End ${candidate.subjectName} at ${formatMinutesRange(candidate.start_minute, newEnd).split(' – ')[1]}`,
        description: `${candidate.subjectName}: ${formatMinutesRange(candidate.start_minute, newEnd)}`,
        action: 'shorten_incoming',
        updatedIncoming: { start_minute: candidate.start_minute, end_minute: newEnd },
        cascadeConflicts: cascades,
        isValid: cascades.length === 0,
      });
    }
  }

  // 2. Shorten incoming to start at existing end
  if (candidate.end_minute > exEnd) {
    const newStart = exEnd;
    if (validateTimeInterval(newStart, candidate.end_minute).valid) {
      const cascades = detectIntervalConflicts(
        {
          day_of_week: candidate.day_of_week,
          start_minute: newStart,
          end_minute: candidate.end_minute,
          effective_from: candidate.effective_from,
          effective_to: candidate.effective_to,
        },
        allRevisions,
        excludeWithExisting
      );
      options.push({
        id: `shorten-in-start-${existing.id}`,
        label: `Start ${candidate.subjectName} at ${formatMinutesRange(newStart, candidate.end_minute).split(' – ')[0]}`,
        description: `${candidate.subjectName}: ${formatMinutesRange(newStart, candidate.end_minute)}`,
        action: 'shorten_incoming',
        updatedIncoming: { start_minute: newStart, end_minute: candidate.end_minute },
        cascadeConflicts: cascades,
        isValid: cascades.length === 0,
      });
    }
  }

  // 3. Shorten existing to start at incoming end
  if (exEnd > candidate.end_minute) {
    const newExStart = candidate.end_minute;
    if (validateTimeInterval(newExStart, exEnd).valid) {
      const cascades = detectIntervalConflicts(
        {
          day_of_week: existing.day_of_week,
          start_minute: newExStart,
          end_minute: exEnd,
          effective_from: existing.effective_from,
          effective_to: existing.effective_to,
        },
        allRevisions,
        excludeWithExisting
      );
      options.push({
        id: `shorten-ex-start-${existing.id}`,
        label: `Start ${exName} at ${formatMinutesRange(newExStart, exEnd).split(' – ')[0]}`,
        description: `${exName}: ${formatMinutesRange(newExStart, exEnd)}`,
        action: 'shorten_existing',
        updatedExisting: { slotId: existing.id, start_minute: newExStart, end_minute: exEnd },
        cascadeConflicts: cascades,
        isValid: cascades.length === 0,
      });
    }
  }

  // 4. Shorten existing to end at incoming start
  if (exStart < candidate.start_minute) {
    const newExEnd = candidate.start_minute;
    if (validateTimeInterval(exStart, newExEnd).valid) {
      const cascades = detectIntervalConflicts(
        {
          day_of_week: existing.day_of_week,
          start_minute: exStart,
          end_minute: newExEnd,
          effective_from: existing.effective_from,
          effective_to: existing.effective_to,
        },
        allRevisions,
        excludeWithExisting
      );
      options.push({
        id: `shorten-ex-end-${existing.id}`,
        label: `End ${exName} at ${formatMinutesRange(exStart, newExEnd).split(' – ')[1]}`,
        description: `${exName}: ${formatMinutesRange(exStart, newExEnd)}`,
        action: 'shorten_existing',
        updatedExisting: { slotId: existing.id, start_minute: exStart, end_minute: newExEnd },
        cascadeConflicts: cascades,
        isValid: cascades.length === 0,
      });
    }
  }

  // 5. Shift existing forward after candidate while preserving duration
  {
    const shiftedStart = candidate.end_minute;
    const shiftedEnd = shiftedStart + exDuration;
    if (validateTimeInterval(shiftedStart, shiftedEnd).valid) {
      const cascades = detectIntervalConflicts(
        {
          day_of_week: existing.day_of_week,
          start_minute: shiftedStart,
          end_minute: shiftedEnd,
          effective_from: existing.effective_from,
          effective_to: existing.effective_to,
        },
        allRevisions,
        excludeWithExisting
      );
      options.push({
        id: `shift-ex-after-${existing.id}`,
        label: `Move ${exName} to ${formatMinutesRange(shiftedStart, shiftedEnd)}`,
        description:
          cascades.length > 0
            ? `Conflicts with ${cascades.map((c) => c.existingRevision.subject_name ?? 'another class').join(', ')}`
            : `Preserves ${exDuration} min duration with no conflicts`,
        action: 'shift_existing',
        updatedExisting: { slotId: existing.id, start_minute: shiftedStart, end_minute: shiftedEnd },
        cascadeConflicts: cascades,
        isValid: cascades.length === 0,
      });
    }
  }

  // 6. Shift existing backward before candidate while preserving duration
  {
    const shiftedEnd = candidate.start_minute;
    const shiftedStart = shiftedEnd - exDuration;
    if (validateTimeInterval(shiftedStart, shiftedEnd).valid) {
      const cascades = detectIntervalConflicts(
        {
          day_of_week: existing.day_of_week,
          start_minute: shiftedStart,
          end_minute: shiftedEnd,
          effective_from: existing.effective_from,
          effective_to: existing.effective_to,
        },
        allRevisions,
        excludeWithExisting
      );
      options.push({
        id: `shift-ex-before-${existing.id}`,
        label: `Move ${exName} earlier to ${formatMinutesRange(shiftedStart, shiftedEnd)}`,
        description:
          cascades.length > 0
            ? `Conflicts with ${cascades.map((c) => c.existingRevision.subject_name ?? 'another class').join(', ')}`
            : `Preserves ${exDuration} min duration with no conflicts`,
        action: 'shift_existing',
        updatedExisting: { slotId: existing.id, start_minute: shiftedStart, end_minute: shiftedEnd },
        cascadeConflicts: cascades,
        isValid: cascades.length === 0,
      });
    }
  }

  // 7. Replace existing in target scope
  options.push({
    id: `replace-${existing.id}`,
    label: `Replace ${exName}`,
    description: `Retire ${exName} in the selected date range and save ${candidate.subjectName}.`,
    action: 'replace_existing',
    cascadeConflicts: [],
    isValid: true,
  });

  return options;
}

/**
 * Validates shifting all eligible classes on selected weekdays by deltaMinutes within a scope.
 */
export function validateShiftAllPeriods(params: {
  weekdays: string[];
  effectiveFrom: string | null;
  effectiveTo: string | null;
  deltaMinutes: number;
  allRevisions: ScheduleRevision[];
}): ShiftAllPlan {
  const { weekdays, effectiveFrom, effectiveTo, deltaMinutes, allRevisions } = params;
  if (!Number.isInteger(deltaMinutes) || deltaMinutes === 0) {
    return {
      valid: false,
      updates: [],
      boundaryErrors: ['Enter a non-zero whole number of minutes to shift.'],
      conflicts: [],
    };
  }

  const weekdaySet = new Set(weekdays);
  const targetRevisions = allRevisions.filter(
    (rev) =>
      weekdaySet.has(rev.day_of_week) &&
      dateRangesShareWeekday(
        rev.day_of_week,
        effectiveFrom,
        effectiveTo,
        rev.effective_from,
        rev.effective_to
      )
  );

  if (targetRevisions.length === 0) {
    return {
      valid: false,
      updates: [],
      boundaryErrors: ['No scheduled classes match the selected weekdays and date range.'],
      conflicts: [],
    };
  }

  const targetIds = new Set(targetRevisions.map((r) => r.id));
  const boundaryErrors: string[] = [];
  const updates: ShiftAllUpdate[] = [];
  const conflicts: ShiftAllPlan['conflicts'] = [];

  for (const rev of targetRevisions) {
    if (rev.start_minute === null || rev.end_minute === null) {
      boundaryErrors.push(
        `${rev.day_of_week} ${rev.subject_name ?? 'Class'} has missing clock times and cannot be shifted.`
      );
      continue;
    }

    const newStart = rev.start_minute + deltaMinutes;
    const newEnd = rev.end_minute + deltaMinutes;
    const check = validateTimeInterval(newStart, newEnd);
    if (!check.valid) {
      boundaryErrors.push(
        `${rev.day_of_week} ${rev.subject_name ?? 'Class'} (${formatMinutesRange(rev.start_minute, rev.end_minute)}): ${check.error}`
      );
      continue;
    }

    const inter = intersectRevisionWithScope(
      rev.effective_from,
      rev.effective_to,
      effectiveFrom,
      effectiveTo
    );
    if (!inter.hasOverlap) continue;

    const movedConflicts = detectIntervalConflicts(
      {
        day_of_week: rev.day_of_week,
        start_minute: newStart,
        end_minute: newEnd,
        effective_from: inter.effectiveFrom,
        effective_to: inter.effectiveTo,
      },
      allRevisions,
      targetIds
    );
    for (const c of movedConflicts) {
      conflicts.push({
        movedRevision: rev,
        newStartMinute: newStart,
        newEndMinute: newEnd,
        conflict: c,
      });
    }

    updates.push({
      revision: rev,
      newStartMinute: newStart,
      newEndMinute: newEnd,
    });
  }

  return {
    valid: boundaryErrors.length === 0 && conflicts.length === 0 && updates.length > 0,
    updates,
    boundaryErrors,
    conflicts,
  };
}
