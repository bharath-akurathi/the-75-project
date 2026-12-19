/**
 * The 75 Project — AI Import Diff Planner & Atomic Transactional Applier
 * Enforces weekday coverage consistency (Bug 3), historical attendance mark
 * reconciliation (Bug 4), future revision boundary clamping (Bug 5), attendance_units
 * preservation (Bug 6), per-slot effective date reconciliation (Bug 8), duplicate
 * subject disambiguation, and live-DB pre-commit revalidation.
 */

import type { SQLiteDatabase } from 'expo-sqlite';
import type {
  DayCoverageStatus,
  RawTimetableSlot,
  ValidatedTimetableData,
} from '@/utils/jsonValidator';
import {
  dateRangesShareWeekday,
  generateClassId,
  getNextIsoDate,
  getPreviousIsoDate,
  intervalsOverlap,
  normalizeSubjectKey,
  parseClockTimeToMinutes,
  parseLocalIsoDate,
  VALID_WEEKDAYS,
  validateTimeInterval,
  type ValidWeekday,
} from '@/utils/timeHelpers';
import { getDayOfWeek } from '@/utils/dateHelpers';
import {
  doesRevisionOverlapRange,
  splitRevisionForEditRange,
  type ScheduleRevision,
  type ScheduleScopeSpec,
} from './scheduleEngine';
import { detectIntervalConflicts, type IntervalConflict } from './conflictResolver';
import {
  getAllPeriodTimingTemplates,
  getAllSlots,
  getAllSubjects,
  getExceptionsBetween,
  getSubjectAliases,
  type DailyException,
  type PeriodTiming,
  type Subject,
  type SubjectAlias,
  type TimetableSlotWithSubject,
} from '@/database/queries';

export type ImportMode = 'merge' | 'replace';

export type ReconcileMarksMode =
  | 'after_last_mark'
  | 'preserve_occurrences'
  | 'discard_marks';

export type SubjectResolutionChoice =
  | { action: 'reuse'; subjectId: number; saveAlias?: boolean }
  | { action: 'create_new'; name: string; type: 'theory' | 'lab' }
  | { action: 'skip' };

export interface ResolvedIncomingSlot {
  index: number;
  day: string;
  period_number: number;
  end_period_number: number | null;
  start_minute: number | null;
  end_minute: number | null;
  attendance_units?: number;
  subject_raw: string;
  subjectNormalizedKey: string;
  is_lab: boolean;
  effective_from: string | null;
  effective_to: string | null;
}

export interface SubjectReviewItem {
  resolutionKey: string;
  normalizedKey: string;
  incomingType: 'theory' | 'lab';
  rawName: string;
  isLab: boolean;
  reason: 'abbreviation' | 'type_mismatch' | 'duplicate_existing';
  candidates: Subject[];
  conflictingSubject?: Subject;
}

export class PlanStaleError extends Error {
  constructor(
    public readonly freshPlan: ImportPlan,
    message?: string
  ) {
    super(
      message ||
        'The schedule or attendance marks changed while you were reviewing. Please review the updated plan before confirming.'
    );
    this.name = 'PlanStaleError';
  }
}

export interface AmbiguousMeetingItem {
  incomingSlotIndex: number;
  incomingSlot: ResolvedIncomingSlot;
  subjectId: number;
  subjectName: string;
  candidateExistingSlots: TimetableSlotWithSubject[];
}

export interface AffectedMarkPreview {
  exception: DailyException;
  subjectName: string;
  slot: TimetableSlotWithSubject;
}

export interface ImportPlan {
  mode: ImportMode;
  scope: ScheduleScopeSpec;
  supersedeFuture: boolean;
  reconcileMarksMode?: ReconcileMarksMode;
  canConfirm: boolean;
  isNoOp: boolean;
  blockingErrors: string[];
  warnings: string[];
  omittedDays: ValidWeekday[];
  unreadableDays: ValidWeekday[];
  missingTimings: ResolvedIncomingSlot[];
  subjectReviews: SubjectReviewItem[];
  ambiguousMeetings: AmbiguousMeetingItem[];
  conflicts: Array<{ incoming: ResolvedIncomingSlot; conflict: IntervalConflict }>;
  affectedMarks: AffectedMarkPreview[];
  laterPlannedRevisions: TimetableSlotWithSubject[];
  preserveMarkSlices: Array<{ slot: TimetableSlotWithSubject; date: string }>;
  discardExceptionIds: number[];

  // Execution operations
  subjectsToCreate: Array<{ key: string; name: string; type: 'theory' | 'lab' }>;
  aliasesToSave: Array<{ aliasRaw: string; subjectId: number }>;
  meetingsToKeep: Array<{ existing: TimetableSlotWithSubject; incoming: ResolvedIncomingSlot }>;
  meetingsToVersion: Array<{
    existing: TimetableSlotWithSubject;
    incoming: ResolvedIncomingSlot;
    subjectKeyOrId: number | string;
    attendanceUnits: number;
  }>;
  meetingsToAdd: Array<{
    incoming: ResolvedIncomingSlot;
    subjectKeyOrId: number | string;
    attendanceUnits: number;
  }>;
  meetingsToRetire: TimetableSlotWithSubject[];

  summary: {
    reusedSubjectsCount: number;
    newSubjectsCount: number;
    unscheduledExistingSubjectsCount: number;
    keptSessionsCount: number;
    addedSessionsCount: number;
    movedSessionsCount: number;
    retiredSessionsCount: number;
  };
}

export interface PlanTimetableImportParams {
  data: ValidatedTimetableData;
  mode: ImportMode;
  scope: ScheduleScopeSpec;
  supersedeFuture: boolean;
  existingSubjects: Subject[];
  existingAliases: SubjectAlias[];
  existingSlots: TimetableSlotWithSubject[];
  periodTimings: PeriodTiming[];
  exceptions: DailyException[];
  resolvedSubjectsMap?: Record<string, SubjectResolutionChoice>;
  resolvedMeetingsMap?: Record<number, number | 'new'>;
  confirmedFreeDays?: ValidWeekday[];
  reconcileMarksMode?: ReconcileMarksMode;
}

function buildAcronym(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .filter(
      (w) =>
        w.length > 0 && !['and', 'of', 'the', 'for', 'to', 'in'].includes(w.toLowerCase())
    );
  if (words.length <= 1) return '';
  return words.map((w) => w[0].toLowerCase()).join('');
}

function findAbbreviationCandidates(
  rawName: string,
  existingSubjects: Subject[]
): Subject[] {
  const norm = normalizeSubjectKey(rawName);
  const compact = norm.replace(/\s+/g, '');
  if (!compact || compact.length > 12) return [];

  const matches: Subject[] = [];
  for (const subj of existingSubjects) {
    const subjNorm = normalizeSubjectKey(subj.name);
    if (subjNorm === norm) continue;
    const acronym = buildAcronym(subj.name);
    const acronymWithLab =
      buildAcronym(subj.name.replace(/\blab\b/gi, '')) +
      (subj.type === 'lab' ? 'lab' : '');
    if (
      (acronym && compact === acronym) ||
      (acronymWithLab && compact === acronymWithLab) ||
      (compact.length >= 2 && subjNorm.startsWith(compact + ' '))
    ) {
      matches.push(subj);
    }
  }
  return matches;
}

function resolveIncomingMinutes(
  slot: RawTimetableSlot,
  periodTimings: PeriodTiming[]
): { startMinute: number | null; endMinute: number | null } {
  if (
    slot.start_minute !== undefined &&
    slot.end_minute !== undefined &&
    validateTimeInterval(slot.start_minute, slot.end_minute).valid
  ) {
    return { startMinute: slot.start_minute, endMinute: slot.end_minute };
  }
  if (slot.start_time && slot.end_time) {
    const s = parseClockTimeToMinutes(slot.start_time, false);
    const e = parseClockTimeToMinutes(slot.end_time, true);
    if (s !== null && e !== null && validateTimeInterval(s, e).valid) {
      return { startMinute: s, endMinute: e };
    }
  }
  if (slot.period_number > 0) {
    const daySpecific = periodTimings.filter((t) => t.day_of_week === slot.day);
    const pool =
      daySpecific.length > 0
        ? daySpecific
        : periodTimings.filter((t) => !t.day_of_week);
    const byNum = new Map(pool.map((t) => [t.period_num, t]));
    const startT = byNum.get(slot.period_number);
    const endP =
      slot.end_period_number && slot.end_period_number > slot.period_number
        ? slot.end_period_number
        : slot.period_number;
    const endT = byNum.get(endP);
    const s =
      startT?.start_minute ??
      (startT ? parseClockTimeToMinutes(startT.start_time, false) : null);
    const e =
      endT?.end_minute ??
      (endT ? parseClockTimeToMinutes(endT.end_time, true) : null);
    if (s !== null && e !== null && validateTimeInterval(s, e).valid) {
      return { startMinute: s, endMinute: e };
    }
  }
  return { startMinute: null, endMinute: null };
}

function intersectSlotDatesWithScope(
  scope: ScheduleScopeSpec,
  slotFrom?: string,
  slotTo?: string
): { effectiveFrom: string | null; effectiveTo: string | null; invalidRange: boolean } {
  const sFrom = slotFrom?.trim() || null;
  const sTo = slotTo?.trim() || null;

  const effectiveFrom =
    scope.effectiveFrom && sFrom
      ? scope.effectiveFrom > sFrom
        ? scope.effectiveFrom
        : sFrom
      : scope.effectiveFrom || sFrom || null;

  const effectiveTo =
    scope.effectiveTo && sTo
      ? scope.effectiveTo < sTo
        ? scope.effectiveTo
        : sTo
      : scope.effectiveTo || sTo || null;

  const invalidRange = Boolean(
    effectiveFrom && effectiveTo && effectiveFrom > effectiveTo
  );
  return { effectiveFrom, effectiveTo, invalidRange };
}

function overlapsProtectedTime(inc: ResolvedIncomingSlot, later: TimetableSlotWithSubject) {
  return later.day_of_week === inc.day &&
    later.start_minute != null && later.end_minute != null &&
    inc.start_minute != null && inc.end_minute != null &&
    intervalsOverlap(inc.start_minute, inc.end_minute, later.start_minute, later.end_minute) &&
    dateRangesShareWeekday(inc.day, inc.effective_from, inc.effective_to, later.effective_from, later.effective_to);
}

function planSinglePass(params: PlanTimetableImportParams): ImportPlan {
  const {
    data,
    mode,
    scope,
    supersedeFuture,
    existingSubjects,
    existingAliases,
    existingSlots,
    periodTimings,
    exceptions,
    resolvedSubjectsMap = {},
    resolvedMeetingsMap = {},
    confirmedFreeDays = [],
    reconcileMarksMode,
  } = params;

  const blockingErrors: string[] = [];
  const warnings: string[] = [];

  // 1. Validate weekday coverage consistency (Bug 3)
  const effectiveCoverage = { ...(data.dayCoverage ?? {}) } as Record<
    ValidWeekday,
    DayCoverageStatus
  >;
  for (const d of confirmedFreeDays) {
    if (effectiveCoverage[d] === 'omitted') {
      effectiveCoverage[d] = 'free';
    }
  }

  const omittedDays: ValidWeekday[] = [];
  const unreadableDays: ValidWeekday[] = [];

  for (const d of VALID_WEEKDAYS) {
    const status = effectiveCoverage[d] ?? 'omitted';
    const dayClassCount = data.slots.filter((s) => s.day === d).length;
    if (status === 'classes' && dayClassCount === 0) {
      blockingErrors.push(
        `${d} is marked as having classes, but contains 0 extracted rows.`
      );
    }
    if (status === 'free' && dayClassCount > 0) {
      blockingErrors.push(
        `${d} is marked free, but contains ${dayClassCount} class(es).`
      );
    }
    if (status === 'unreadable') {
      unreadableDays.push(d);
    }
    if (status === 'omitted') {
      omittedDays.push(d);
    }
  }

  if (mode === 'replace') {
    if (data.slots.length === 0) {
      blockingErrors.push(
        'Full replacement cannot be empty. Use Merge or include at least one class.'
      );
    }
    if (unreadableDays.length > 0) {
      blockingErrors.push(
        `Unreadable days (${unreadableDays.join(', ')}) block full replacement. Use Merge for partial images.`
      );
    }
    if (omittedDays.length > 0) {
      blockingErrors.push(
        `Confirm whether omitted day(s) (${omittedDays.join(', ')}) are free before replacing.`
      );
    }
  } else if (unreadableDays.length > 0) {
    warnings.push(
      `Skipped unreadable day(s) (${unreadableDays.join(', ')}) — existing classes on those days remain untouched.`
    );
  }

  // 2. Protected later planned revisions (Bug 5)
  const laterPlannedRevisions = existingSlots.filter(
    (s) =>
      scope.effectiveFrom !== null &&
      s.effective_from !== null &&
      s.effective_from > scope.effectiveFrom
  );
  const protectedFuture = !supersedeFuture ? laterPlannedRevisions : [];

  // 3. Resolve clock times & reconcile per-slot effective dates (Bugs 6 & 8)
  const resolvedIncoming: ResolvedIncomingSlot[] = [];
  const missingTimings: ResolvedIncomingSlot[] = [];

  data.slots.forEach((raw, index) => {
    const { startMinute, endMinute } = resolveIncomingMinutes(raw, periodTimings);
    const reconciledDates = intersectSlotDatesWithScope(
      scope,
      raw.effective_from,
      raw.effective_to
    );

    if (reconciledDates.invalidRange) {
      blockingErrors.push(
        `"${raw.subject_raw}" on ${raw.day} (${raw.effective_from ?? 'start'} → ${raw.effective_to ?? 'end'}) falls outside the selected scope.`
      );
    }

    const entry: ResolvedIncomingSlot = {
      index,
      day: raw.day,
      period_number: raw.period_number,
      end_period_number: raw.end_period_number ?? null,
      start_minute: startMinute,
      end_minute: endMinute,
      ...(raw.attendance_units !== undefined
        ? { attendance_units: raw.attendance_units }
        : {}),
      subject_raw: raw.subject_raw.trim(),
      subjectNormalizedKey: normalizeSubjectKey(raw.subject_raw),
      is_lab: raw.is_lab,
      effective_from: reconciledDates.effectiveFrom,
      effective_to: reconciledDates.effectiveTo,
    };

    if (startMinute === null || endMinute === null) {
      missingTimings.push(entry);
    }
    resolvedIncoming.push(entry);
  });

  if (missingTimings.length > 0) {
    blockingErrors.push(
      `${missingTimings.length} imported class(es) have missing clock times. Configure period timings or enter times before saving.`
    );
  }

  // Intra-payload interval overlap check (across shared dates)
  for (let i = 0; i < resolvedIncoming.length; i++) {
    for (let j = i + 1; j < resolvedIncoming.length; j++) {
      const a = resolvedIncoming[i];
      const b = resolvedIncoming[j];
      if (a.day !== b.day) continue;
      if (!doesRevisionOverlapRange(a, b.effective_from, b.effective_to)) continue;
      if (
        a.start_minute !== null &&
        a.end_minute !== null &&
        b.start_minute !== null &&
        b.end_minute !== null &&
        a.start_minute < b.end_minute &&
        a.end_minute > b.start_minute
      ) {
        blockingErrors.push(
          `Imported timetable has overlapping classes on ${a.day}: "${a.subject_raw}" and "${b.subject_raw}".`
        );
      }
    }
  }

  // 4. Subject matching & duplicate-subject ambiguity detection
  const subjectById = new Map(existingSubjects.map((s) => [s.id, s]));
  const subjectsByNorm = new Map<string, Subject[]>();
  for (const s of existingSubjects) {
    const k = normalizeSubjectKey(s.name);
    if (!subjectsByNorm.has(k)) subjectsByNorm.set(k, []);
    subjectsByNorm.get(k)!.push(s);
  }
  const aliasMap = new Map(existingAliases.map((a) => [a.alias_normalized, a.subject_id]));

  const subjectReviews: SubjectReviewItem[] = [];
  const reviewedKeysSeen = new Set<string>();
  const subjectsToCreate: Array<{ key: string; name: string; type: 'theory' | 'lab' }> = [];
  const aliasesToSave: Array<{ aliasRaw: string; subjectId: number }> = [];
  const resolvedSubjectTargetByIncomingIndex = new Map<number, number | string>();
  const reusedSubjectIds = new Set<number>();

  const uniqueNewSubjectKeys = new Map<
    string,
    { key: string; name: string; type: 'theory' | 'lab' }
  >();

  for (const inc of resolvedIncoming) {
    const key = inc.subjectNormalizedKey;
    const incomingType: 'theory' | 'lab' = inc.is_lab ? 'lab' : 'theory';
    const resolutionKey = `${key}::${incomingType}`;
    const userChoice = resolvedSubjectsMap[resolutionKey] ?? resolvedSubjectsMap[key];

    if (userChoice) {
      if (userChoice.action === 'skip') continue;
      if (userChoice.action === 'reuse') {
        const target = subjectById.get(userChoice.subjectId);
        if (target) {
          resolvedSubjectTargetByIncomingIndex.set(inc.index, target.id);
          reusedSubjectIds.add(target.id);
          if (userChoice.saveAlias && normalizeSubjectKey(target.name) !== key) {
            if (!aliasesToSave.some((a) => normalizeSubjectKey(a.aliasRaw) === key)) {
              aliasesToSave.push({ aliasRaw: inc.subject_raw, subjectId: target.id });
            }
          }
          continue;
        }
      } else if (userChoice.action === 'create_new') {
        const customKey = `new:${normalizeSubjectKey(userChoice.name)}:${userChoice.type}`;
        if (!uniqueNewSubjectKeys.has(customKey)) {
          uniqueNewSubjectKeys.set(customKey, {
            key: customKey,
            name: userChoice.name.trim(),
            type: userChoice.type,
          });
        }
        resolvedSubjectTargetByIncomingIndex.set(inc.index, customKey);
        continue;
      }
    }

    const aliasedId = aliasMap.get(key);
    if (aliasedId !== undefined && subjectById.has(aliasedId)) {
      const target = subjectById.get(aliasedId)!;
      if (target.type === incomingType) {
        resolvedSubjectTargetByIncomingIndex.set(inc.index, target.id);
        reusedSubjectIds.add(target.id);
        continue;
      }
    }

    const exactMatches = subjectsByNorm.get(key) ?? [];
    if (exactMatches.length > 1) {
      const sameTypeMatches = exactMatches.filter((m) => m.type === incomingType);
      if (!reviewedKeysSeen.has(resolutionKey)) {
        reviewedKeysSeen.add(resolutionKey);
        subjectReviews.push({
          resolutionKey,
          normalizedKey: key,
          incomingType,
          rawName: inc.subject_raw,
          isLab: inc.is_lab,
          reason: 'duplicate_existing',
          candidates: sameTypeMatches.length > 0 ? sameTypeMatches : exactMatches,
        });
      }
      continue;
    }

    if (exactMatches.length === 1) {
      const exact = exactMatches[0];
      if (exact.type === incomingType) {
        resolvedSubjectTargetByIncomingIndex.set(inc.index, exact.id);
        reusedSubjectIds.add(exact.id);
        continue;
      }
      if (!reviewedKeysSeen.has(resolutionKey)) {
        reviewedKeysSeen.add(resolutionKey);
        subjectReviews.push({
          resolutionKey,
          normalizedKey: key,
          incomingType,
          rawName: inc.subject_raw,
          isLab: inc.is_lab,
          reason: 'type_mismatch',
          candidates: [exact],
          conflictingSubject: exact,
        });
      }
      continue;
    }

    const candidates = findAbbreviationCandidates(inc.subject_raw, existingSubjects);
    if (candidates.length > 0) {
      if (!reviewedKeysSeen.has(resolutionKey)) {
        reviewedKeysSeen.add(resolutionKey);
        subjectReviews.push({
          resolutionKey,
          normalizedKey: key,
          incomingType,
          rawName: inc.subject_raw,
          isLab: inc.is_lab,
          reason: 'abbreviation',
          candidates,
        });
      }
      continue;
    }

    const newKey = `new:${key}:${incomingType}`;
    if (!uniqueNewSubjectKeys.has(newKey)) {
      uniqueNewSubjectKeys.set(newKey, {
        key: newKey,
        name: inc.subject_raw,
        type: incomingType,
      });
    }
    resolvedSubjectTargetByIncomingIndex.set(inc.index, newKey);
  }

  for (const item of uniqueNewSubjectKeys.values()) {
    subjectsToCreate.push(item);
  }

  if (subjectReviews.length > 0) {
    blockingErrors.push(
      `${subjectReviews.length} subject(s) require confirmation before importing.`
    );
  }

  // Protect individual meetings. A Friday change cannot end the Monday schedule.
  const meetingsToKeep: ImportPlan['meetingsToKeep'] = [];
  for (const inc of resolvedIncoming) {
    const subject = resolvedSubjectTargetByIncomingIndex.get(inc.index);
    if (subject === undefined) continue;
    const collisions = protectedFuture.filter(later => overlapsProtectedTime(inc, later));
    const match = collisions[0];
    if (collisions.length === 1 && match.subject_id === subject &&
        match.start_minute === inc.start_minute && match.end_minute === inc.end_minute &&
        match.effective_from === inc.effective_from && match.effective_to === inc.effective_to &&
        (inc.attendance_units == null || inc.attendance_units === match.attendance_units)) {
      // Re-importing a previously scheduled, explicitly dated meeting is a no-op.
      meetingsToKeep.push({ existing: match, incoming: inc });
      resolvedSubjectTargetByIncomingIndex.delete(inc.index);
      continue;
    }
    for (const later of collisions) {
      if (!later.effective_from) continue;
      if (inc.effective_from && later.effective_from <= inc.effective_from) {
        blockingErrors.push(`${inc.subject_raw} conflicts with protected ${later.subject_name} on ${inc.day}.`);
        break;
      }
      const end = getPreviousIsoDate(later.effective_from);
      if (!inc.effective_to || end < inc.effective_to) inc.effective_to = end;
    }
    if (collisions.length && !blockingErrors.length) {
      if (!dateRangesShareWeekday(inc.day, inc.effective_from, inc.effective_to, null, null)) {
        blockingErrors.push(`No ${inc.day} remains for ${inc.subject_raw} before the protected change.`);
      } else {
        warnings.push(`${inc.subject_raw} on ${inc.day} ends on ${inc.effective_to} to preserve a future class.`);
      }
    }
  }

  const slotsInScope = existingSlots.filter((s) => {
    if (!doesRevisionOverlapRange(s, scope.effectiveFrom, scope.effectiveTo)) return false;
    if (
      !supersedeFuture &&
      scope.effectiveFrom !== null &&
      s.effective_from &&
      s.effective_from > scope.effectiveFrom
    ) {
      return false;
    }
    return true;
  });

  const meetingsToVersion: ImportPlan['meetingsToVersion'] = [];
  const meetingsToAdd: ImportPlan['meetingsToAdd'] = [];
  const meetingsToRetire: TimetableSlotWithSubject[] = [];
  const conflicts: ImportPlan['conflicts'] = [];
  const ambiguousMeetings: AmbiguousMeetingItem[] = [];

  if (mode === 'merge') {
    const asRevisions: ScheduleRevision[] = existingSlots
      .filter((s) => {
        if (!supersedeFuture && scope.effectiveFrom && s.effective_from && s.effective_from > scope.effectiveFrom) {
          return false;
        }
        return true;
      })
      .map((s) => ({
        ...s,
        class_id: s.class_id || `legacy_${s.id}`,
        subject_type: s.subject_type === 'lab' ? 'lab' : 'theory',
        start_minute: s.start_minute ?? null,
        end_minute: s.end_minute ?? null,
        attendance_units: s.attendance_units ?? 1,
        needs_resolution: s.needs_resolution ?? 0,
      }));

    for (const inc of resolvedIncoming) {
      const targetSubj = resolvedSubjectTargetByIncomingIndex.get(inc.index);
      if (targetSubj === undefined) continue;

      const slotConflicts = detectIntervalConflicts(
        {
          day_of_week: inc.day,
          start_minute: inc.start_minute,
          end_minute: inc.end_minute,
          effective_from: inc.effective_from,
          effective_to: inc.effective_to,
        },
        asRevisions
      );

      if (
        slotConflicts.length === 1 &&
        typeof targetSubj === 'number' &&
        slotConflicts[0].existingRevision.subject_id === targetSubj &&
        slotConflicts[0].existingRevision.start_minute === inc.start_minute &&
        slotConflicts[0].existingRevision.end_minute === inc.end_minute &&
        (inc.attendance_units === undefined ||
          inc.attendance_units === slotConflicts[0].existingRevision.attendance_units) &&
        (slotConflicts[0].existingRevision.needs_resolution ?? 0) === 0 &&
        (!slotConflicts[0].existingRevision.effective_from ||
          (inc.effective_from && slotConflicts[0].existingRevision.effective_from <= inc.effective_from)) &&
        (!slotConflicts[0].existingRevision.effective_to ||
          (inc.effective_to && slotConflicts[0].existingRevision.effective_to >= inc.effective_to))
      ) {
        const matched = existingSlots.find(
          (s) => s.id === slotConflicts[0].existingRevision.id
        )!;
        meetingsToKeep.push({ existing: matched, incoming: inc });
        continue;
      }

      if (slotConflicts.length > 0) {
        for (const c of slotConflicts) {
          conflicts.push({ incoming: inc, conflict: c });
        }
      } else {
        meetingsToAdd.push({
          incoming: inc,
          subjectKeyOrId: targetSubj,
          attendanceUnits: inc.attendance_units ?? 1,
        });
      }
    }

    if (conflicts.length > 0) {
      blockingErrors.push(
        `${conflicts.length} time-interval conflict(s) detected in Merge mode.`
      );
    }
  } else {
    const matchedExistingIds = new Set<number>();
    const matchedIncomingIndices = new Set<number>();

    // Pass 1: exact (day, start_minute, end_minute, subject_id)
    for (const inc of resolvedIncoming) {
      const targetSubj = resolvedSubjectTargetByIncomingIndex.get(inc.index);
      if (typeof targetSubj !== 'number') continue;

      const exact = slotsInScope.find(
        (ex) =>
          !matchedExistingIds.has(ex.id) &&
          ex.subject_id === targetSubj &&
          ex.day_of_week === inc.day &&
          ex.start_minute === inc.start_minute &&
          ex.end_minute === inc.end_minute &&
          (ex.needs_resolution ?? 0) === 0
      );
      if (exact) {
        matchedExistingIds.add(exact.id);
        matchedIncomingIndices.add(inc.index);
        const current = intersectSlotDatesWithScope(
          scope, exact.effective_from ?? undefined, exact.effective_to ?? undefined
        );
        const units = inc.attendance_units ?? exact.attendance_units ?? 1;
        if (current.effectiveFrom !== inc.effective_from ||
            current.effectiveTo !== inc.effective_to ||
            units !== (exact.attendance_units ?? 1)) {
          meetingsToVersion.push({
            existing: exact,
            incoming: inc,
            subjectKeyOrId: targetSubj,
            attendanceUnits: units,
          });
        } else {
          meetingsToKeep.push({ existing: exact, incoming: inc });
        }
      }
    }

    // Pass 2: user-mapped or 1-to-1 moved same-subject meetings (preserve class_id & attendance_units!)
    for (const inc of resolvedIncoming) {
      if (matchedIncomingIndices.has(inc.index)) continue;
      const targetSubj = resolvedSubjectTargetByIncomingIndex.get(inc.index);
      if (typeof targetSubj !== 'number') {
        if (targetSubj !== undefined) {
          meetingsToAdd.push({
            incoming: inc,
            subjectKeyOrId: targetSubj,
            attendanceUnits: inc.attendance_units ?? 1,
          });
          matchedIncomingIndices.add(inc.index);
        }
        continue;
      }

      const explicitChoice = resolvedMeetingsMap[inc.index];
      if (explicitChoice === 'new') {
        meetingsToAdd.push({
          incoming: inc,
          subjectKeyOrId: targetSubj,
          attendanceUnits: inc.attendance_units ?? 1,
        });
        matchedIncomingIndices.add(inc.index);
        continue;
      }
      if (typeof explicitChoice === 'number') {
        const chosen = slotsInScope.find(
          (ex) => ex.id === explicitChoice && !matchedExistingIds.has(ex.id)
        );
        if (chosen) {
          matchedExistingIds.add(chosen.id);
          matchedIncomingIndices.add(inc.index);
          meetingsToVersion.push({
            existing: chosen,
            incoming: inc,
            subjectKeyOrId: targetSubj,
            attendanceUnits: inc.attendance_units ?? chosen.attendance_units ?? 1,
          });
          continue;
        }
      }

      const unmatchedExistingForSubj = slotsInScope.filter(
        (ex) => !matchedExistingIds.has(ex.id) && ex.subject_id === targetSubj
      );
      const unmatchedIncomingForSubj = resolvedIncoming.filter(
        (other) =>
          !matchedIncomingIndices.has(other.index) &&
          resolvedSubjectTargetByIncomingIndex.get(other.index) === targetSubj
      );

      if (unmatchedExistingForSubj.length === 1 && unmatchedIncomingForSubj.length === 1) {
        const onlyExisting = unmatchedExistingForSubj[0];
        matchedExistingIds.add(onlyExisting.id);
        matchedIncomingIndices.add(inc.index);
        meetingsToVersion.push({
          existing: onlyExisting,
          incoming: inc,
          subjectKeyOrId: targetSubj,
          attendanceUnits: inc.attendance_units ?? onlyExisting.attendance_units ?? 1,
        });
      } else if (unmatchedExistingForSubj.length > 0) {
        ambiguousMeetings.push({
          incomingSlotIndex: inc.index,
          incomingSlot: inc,
          subjectId: targetSubj,
          subjectName: subjectById.get(targetSubj)?.name ?? inc.subject_raw,
          candidateExistingSlots: unmatchedExistingForSubj,
        });
      } else {
        meetingsToAdd.push({
          incoming: inc,
          subjectKeyOrId: targetSubj,
          attendanceUnits: inc.attendance_units ?? 1,
        });
        matchedIncomingIndices.add(inc.index);
      }
    }

    for (const ex of slotsInScope) {
      if (!matchedExistingIds.has(ex.id)) {
        meetingsToRetire.push(ex);
      }
    }

    if (ambiguousMeetings.length > 0) {
      blockingErrors.push(
        `${ambiguousMeetings.length} moved class(es) need confirmation to map to existing meetings.`
      );
    }
  }

  // Protect a later revision of the same meeting even if its time or day changed.
  for (const { existing, incoming } of meetingsToVersion) {
    if (!existing.class_id) continue;
    for (const later of protectedFuture) {
      if (later.class_id !== existing.class_id || !later.effective_from ||
          !doesRevisionOverlapRange(later, incoming.effective_from, incoming.effective_to)) continue;
      const end = getPreviousIsoDate(later.effective_from);
      if (!dateRangesShareWeekday(incoming.day, incoming.effective_from, end, null, null)) {
        blockingErrors.push(`${incoming.subject_raw} conflicts with a future revision of this class.`);
      } else {
        incoming.effective_to = end;
        warnings.push(`${incoming.subject_raw} ends on ${end} before its next revision.`);
      }
    }
  }

  // Reconciliation must use the final per-meeting date ranges.
  const affectedMarks: AffectedMarkPreview[] = [];
  const changedSlots = [...meetingsToRetire, ...meetingsToVersion.map(m => m.existing)];
  for (const ex of exceptions) {
    if (scope.effectiveFrom && ex.date < scope.effectiveFrom) {
      continue;
    }
    if (scope.effectiveTo && ex.date > scope.effectiveTo) {
      continue;
    }
    const parsed = parseLocalIsoDate(ex.date);
    if (isNaN(parsed.getTime())) continue;
    const exWeekday = getDayOfWeek(parsed);

    const matchingSlot = changedSlots.find(
      (sl) =>
        sl.day_of_week === exWeekday &&
        doesRevisionOverlapRange(sl, ex.date, ex.date) &&
        ((ex.class_id && sl.class_id === ex.class_id) ||
          (!ex.class_id &&
            sl.subject_id === ex.subject_id &&
            sl.period_num === ex.period_num))
    );
    if (matchingSlot) {
      // A new clock time on the same date retains the original class/date mark.
      // Creating an extra single-day slice here would count that mark twice.
      const remains = meetingsToVersion.some(({ existing, incoming }) =>
        existing.id === matchingSlot.id && incoming.day === exWeekday &&
        doesRevisionOverlapRange(incoming, ex.date, ex.date)
      );
      if (remains) continue;
      affectedMarks.push({
        exception: ex,
        subjectName: matchingSlot.subject_name,
        slot: matchingSlot,
      });
    }
  }

  const preserveMarkSlices: Array<{ slot: TimetableSlotWithSubject; date: string }> = [];
  const discardExceptionIds: number[] = [];

  if (affectedMarks.length > 0) {
    if (!reconcileMarksMode) {
      blockingErrors.push(
        `${affectedMarks.length} marked attendance record(s) fall on dates whose class is retired or moved. Choose how to reconcile them before saving.`
      );
    } else if (reconcileMarksMode === 'preserve_occurrences') {
      for (const am of affectedMarks) {
        // Check if an incoming class occupies the exact same weekday & time on that date
        const conflictsWithIncoming = resolvedIncoming.some(
          (inc) =>
            inc.day === am.slot.day_of_week &&
            (!inc.effective_from || am.exception.date >= inc.effective_from) &&
            (!inc.effective_to || am.exception.date <= inc.effective_to) &&
            inc.start_minute != null &&
            inc.end_minute != null &&
            am.slot.start_minute != null &&
            am.slot.end_minute != null &&
            intervalsOverlap(
              inc.start_minute,
              inc.end_minute,
              am.slot.start_minute,
              am.slot.end_minute
            )
        );
        if (conflictsWithIncoming) {
          blockingErrors.push(
            `Cannot keep ${am.subjectName} on ${am.exception.date} because the new timetable replaces that time slot. Choose "Start after last mark" or "Discard mark".`
          );
        } else if (
          !preserveMarkSlices.some(
            (p) => p.slot.id === am.slot.id && p.date === am.exception.date
          )
        ) {
          preserveMarkSlices.push({ slot: am.slot, date: am.exception.date });
        }
      }
    } else if (reconcileMarksMode === 'discard_marks') {
      for (const am of affectedMarks) {
        discardExceptionIds.push(am.exception.id);
      }
    }
  }

  const unscheduledExistingSubjects = existingSubjects.filter(
    (s) => !reusedSubjectIds.has(s.id)
  );

  const isNoOp =
    blockingErrors.length === 0 &&
    subjectsToCreate.length === 0 &&
    aliasesToSave.length === 0 &&
    meetingsToAdd.length === 0 &&
    meetingsToVersion.length === 0 &&
    meetingsToRetire.length === 0 &&
    discardExceptionIds.length === 0;

  return {
    mode,
    scope,
    supersedeFuture,
    reconcileMarksMode,
    canConfirm: blockingErrors.length === 0,
    isNoOp,
    blockingErrors,
    warnings,
    omittedDays,
    unreadableDays,
    missingTimings,
    subjectReviews,
    ambiguousMeetings,
    conflicts,
    affectedMarks,
    laterPlannedRevisions,
    preserveMarkSlices,
    discardExceptionIds,
    subjectsToCreate,
    aliasesToSave,
    meetingsToKeep,
    meetingsToVersion,
    meetingsToAdd,
    meetingsToRetire,
    summary: {
      reusedSubjectsCount: reusedSubjectIds.size,
      newSubjectsCount: subjectsToCreate.length,
      unscheduledExistingSubjectsCount: unscheduledExistingSubjects.length,
      keptSessionsCount: meetingsToKeep.length,
      addedSessionsCount: meetingsToAdd.length,
      movedSessionsCount: meetingsToVersion.length,
      retiredSessionsCount: meetingsToRetire.length,
    },
  };
}

export function planTimetableImport(params: PlanTimetableImportParams): ImportPlan {
  const initial = planSinglePass(params);

  // If user chose 'after_last_mark' and affected marks exist, re-plan shifted to maxAffectedDate + 1
  if (
    params.reconcileMarksMode === 'after_last_mark' &&
    initial.affectedMarks.length > 0
  ) {
    const maxDate = initial.affectedMarks
      .map((m) => m.exception.date)
      .sort()
      .pop()!;
    const shiftedStart = getNextIsoDate(maxDate);
    if (params.scope.effectiveTo && shiftedStart > params.scope.effectiveTo) {
      return {
        ...initial,
        canConfirm: false,
        blockingErrors: [
          `Shifting start date past ${maxDate} exceeds range end (${params.scope.effectiveTo}).`,
        ],
      };
    }
    return planSinglePass({
      ...params,
      scope: {
        type: 'from_date',
        effectiveFrom: shiftedStart,
        effectiveTo: params.scope.effectiveTo,
      },
    });
  }

  return initial;
}

async function executeTimetableImportPlanWrites(
  db: SQLiteDatabase,
  plan: ImportPlan
): Promise<{
  createdSubjects: number;
  addedSessions: number;
  movedSessions: number;
  retiredSessions: number;
  keptSessions: number;
}> {
  if (plan.isNoOp) {
    return {
      createdSubjects: 0,
      addedSessions: 0,
      movedSessions: 0,
      retiredSessions: 0,
      keptSessions: plan.meetingsToKeep.length,
    };
  }

  const nowIso = new Date().toISOString();
  const createdSubjectIdByKey = new Map<string, number>();

  for (const s of plan.subjectsToCreate) {
    const existing = await db.getFirstAsync<{ id: number }>(
      'SELECT id FROM Subjects WHERE LOWER(TRIM(name)) = ? AND type = ? LIMIT 1;',
      [normalizeSubjectKey(s.name), s.type]
    );
    if (existing) {
      createdSubjectIdByKey.set(s.key, existing.id);
    } else {
      const res = await db.runAsync('INSERT INTO Subjects (name, type) VALUES (?, ?);', [
        s.name,
        s.type,
      ]);
      createdSubjectIdByKey.set(s.key, res.lastInsertRowId);
    }
  }

  for (const alias of plan.aliasesToSave) {
    const norm = normalizeSubjectKey(alias.aliasRaw);
    if (!norm) continue;
    await db.runAsync(
      `INSERT INTO SubjectAliases (alias_normalized, subject_id, created_at)
       VALUES (?, ?, ?)
       ON CONFLICT(alias_normalized) DO UPDATE SET subject_id = excluded.subject_id;`,
      [norm, alias.subjectId, nowIso]
    );
  }

  for (const exId of plan.discardExceptionIds) {
    await db.runAsync('DELETE FROM DailyExceptions WHERE id = ?;', [exId]);
  }

  const resolveSubjectId = (keyOrId: number | string): number => {
    if (typeof keyOrId === 'number') return keyOrId;
    const id = createdSubjectIdByKey.get(keyOrId);
    if (!id) throw new Error(`Resolved subject missing for key ${keyOrId}`);
    return id;
  };

  const applyCutout = async (slot: TimetableSlotWithSubject) => {
    const split = splitRevisionForEditRange(
      { effective_from: slot.effective_from, effective_to: slot.effective_to },
      plan.scope.effectiveFrom,
      plan.scope.effectiveTo
    );
    if (!split.before && !split.after) {
      await db.runAsync('DELETE FROM TimetableSlots WHERE id = ?;', [slot.id]);
    } else if (split.before && !split.after) {
      await db.runAsync(
        'UPDATE TimetableSlots SET effective_from = ?, effective_to = ?, updated_at = ? WHERE id = ?;',
        [split.before.effective_from, split.before.effective_to, nowIso, slot.id]
      );
    } else if (!split.before && split.after) {
      await db.runAsync(
        'UPDATE TimetableSlots SET effective_from = ?, effective_to = ?, updated_at = ? WHERE id = ?;',
        [split.after.effective_from, split.after.effective_to, nowIso, slot.id]
      );
    } else {
      await db.runAsync(
        'UPDATE TimetableSlots SET effective_from = ?, effective_to = ?, updated_at = ? WHERE id = ?;',
        [split.before!.effective_from, split.before!.effective_to, nowIso, slot.id]
      );
      await db.runAsync(
        `INSERT INTO TimetableSlots (
           class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
           subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
        [
          slot.class_id || generateClassId(),
          slot.day_of_week,
          slot.period_num,
          slot.end_period_num ?? null,
          slot.start_minute ?? null,
          slot.end_minute ?? null,
          slot.subject_id,
          split.after!.effective_from,
          split.after!.effective_to,
          slot.attendance_units ?? 1,
          slot.needs_resolution ?? 0,
          slot.created_at || nowIso,
          nowIso,
        ]
      );
    }
  };

  for (const retired of plan.meetingsToRetire) {
    await applyCutout(retired);
  }

  for (const move of plan.meetingsToVersion) {
    await applyCutout(move.existing);
    const subjectId = resolveSubjectId(move.subjectKeyOrId);
    const preservedClassId = move.existing.class_id || generateClassId();
    await db.runAsync(
      `INSERT INTO TimetableSlots (
         class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
         subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
      [
        preservedClassId,
        move.incoming.day,
        move.incoming.period_number,
        move.incoming.end_period_number,
        move.incoming.start_minute,
        move.incoming.end_minute,
        subjectId,
        move.incoming.effective_from,
        move.incoming.effective_to,
        move.attendanceUnits,
        nowIso,
        nowIso,
      ]
    );
  }

  // Preserve explicitly reconciled single-date slices so marked historical occurrences stay in totals
  for (const slice of plan.preserveMarkSlices) {
    await db.runAsync(
      `INSERT INTO TimetableSlots (
         class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
         subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
      [
        slice.slot.class_id || generateClassId(),
        slice.slot.day_of_week,
        slice.slot.period_num,
        slice.slot.end_period_num ?? null,
        slice.slot.start_minute ?? null,
        slice.slot.end_minute ?? null,
        slice.slot.subject_id,
        slice.date,
        slice.date,
        slice.slot.attendance_units ?? 1,
        slice.slot.created_at || nowIso,
        nowIso,
      ]
    );
  }

  for (const add of plan.meetingsToAdd) {
    const subjectId = resolveSubjectId(add.subjectKeyOrId);
    await db.runAsync(
      `INSERT INTO TimetableSlots (
         class_id, day_of_week, period_num, end_period_num, start_minute, end_minute,
         subject_id, effective_from, effective_to, attendance_units, needs_resolution, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?);`,
      [
        generateClassId(),
        add.incoming.day,
        add.incoming.period_number,
        add.incoming.end_period_number,
        add.incoming.start_minute,
        add.incoming.end_minute,
        subjectId,
        add.incoming.effective_from,
        add.incoming.effective_to,
        add.attendanceUnits,
        nowIso,
        nowIso,
      ]
    );
  }

  return {
    createdSubjects: plan.subjectsToCreate.length,
    addedSessions: plan.meetingsToAdd.length,
    movedSessions: plan.meetingsToVersion.length,
    retiredSessions: plan.meetingsToRetire.length,
    keptSessions: plan.meetingsToKeep.length,
  };
}

export async function applyTimetableImportPlan(
  db: SQLiteDatabase,
  plan: ImportPlan
): Promise<{
  createdSubjects: number;
  addedSessions: number;
  movedSessions: number;
  retiredSessions: number;
  keptSessions: number;
}> {
  if (!plan.canConfirm) {
    throw new Error(plan.blockingErrors[0] || 'Import plan is not valid for confirmation.');
  }
  if (plan.isNoOp) {
    return {
      createdSubjects: 0,
      addedSessions: 0,
      movedSessions: 0,
      retiredSessions: 0,
      keptSessions: plan.meetingsToKeep.length,
    };
  }

  let result = {
    createdSubjects: 0,
    addedSessions: 0,
    movedSessions: 0,
    retiredSessions: 0,
    keptSessions: 0,
  };
  await db.withTransactionAsync(async () => {
    result = await executeTimetableImportPlanWrites(db, plan);
  });
  return result;
}

function slotRevisionFingerprint(r: {
  id: number;
  class_id?: string | null;
  subject_id: number;
  day_of_week: string;
  start_minute?: number | null;
  end_minute?: number | null;
  attendance_units?: number | null;
  effective_from?: string | null;
  effective_to?: string | null;
}): string {
  return [
    r.id,
    r.class_id ?? '',
    r.subject_id,
    r.day_of_week,
    r.start_minute ?? '',
    r.end_minute ?? '',
    r.attendance_units ?? 1,
    r.effective_from ?? '',
    r.effective_to ?? '',
  ].join(':');
}

export function getImportPlanFingerprint(plan: ImportPlan): string {
  return JSON.stringify({
    mode: plan.mode,
    scope: [plan.scope.effectiveFrom, plan.scope.effectiveTo],
    supersedeFuture: plan.supersedeFuture,
    reconcileMarksMode: plan.reconcileMarksMode ?? '',
    omittedDays: [...plan.omittedDays].sort(),
    unreadableDays: [...plan.unreadableDays].sort(),
    blockingErrors: [...plan.blockingErrors].sort(),
    subjectsToCreate: plan.subjectsToCreate.map((s) => `${s.key}:${s.name}:${s.type}`).sort(),
    aliasesToSave: plan.aliasesToSave.map((a) => `${a.aliasRaw}->${a.subjectId}`).sort(),
    keeps: plan.meetingsToKeep
      .map(
        (k) =>
          `${slotRevisionFingerprint(k.existing)}->${k.incoming.day}|${k.incoming.start_minute}-${k.incoming.end_minute}`
      )
      .sort(),
    adds: plan.meetingsToAdd
      .map(
        (a) =>
          `${a.incoming.day}|${a.incoming.start_minute}-${a.incoming.end_minute}|${a.subjectKeyOrId}|${a.attendanceUnits}|${a.incoming.effective_from ?? ''}-${a.incoming.effective_to ?? ''}`
      )
      .sort(),
    versions: plan.meetingsToVersion
      .map(
        (m) =>
          `${slotRevisionFingerprint(m.existing)}->${m.incoming.day}|${m.incoming.start_minute}-${m.incoming.end_minute}|${m.subjectKeyOrId}|${m.attendanceUnits}|${m.incoming.effective_from ?? ''}-${m.incoming.effective_to ?? ''}`
      )
      .sort(),
    retires: plan.meetingsToRetire.map(slotRevisionFingerprint).sort(),
    laterPlannedRevisions: plan.laterPlannedRevisions.map(slotRevisionFingerprint).sort(),
    conflicts: plan.conflicts
      .map(
        (c) =>
          `${c.incoming.index}:${c.incoming.day}:${c.incoming.start_minute}-${c.incoming.end_minute}:${slotRevisionFingerprint(c.conflict.existingRevision)}`
      )
      .sort(),
    affectedMarks: plan.affectedMarks
      .map(
        (m) =>
          `${m.exception.id}:${m.exception.date}:${m.exception.class_id ?? ''}:${m.exception.subject_id}:${m.exception.period_num}:${m.exception.units ?? 1}:${m.exception.start_minute ?? ''}-${m.exception.end_minute ?? ''}:${m.exception.status}`
      )
      .sort(),
    preserveMarkSlices: plan.preserveMarkSlices
      .map((p) => `${slotRevisionFingerprint(p.slot)}:${p.date}`)
      .sort(),
    discardExceptionIds: [...plan.discardExceptionIds].sort((a, b) => a - b),
  });
}

/**
 * Revalidates the draft against live database state and executes all writes
 * inside one atomic SQLite transaction, rejecting stale plans on any drift.
 */
export async function revalidateAndApplyTimetableImport(
  db: SQLiteDatabase,
  draftParams: Omit<
    PlanTimetableImportParams,
    'existingSubjects' | 'existingAliases' | 'existingSlots' | 'periodTimings' | 'exceptions'
  >,
  approvedPlan?: ImportPlan
): Promise<{
  createdSubjects: number;
  addedSessions: number;
  movedSessions: number;
  retiredSessions: number;
  keptSessions: number;
}> {
  let result = {
    createdSubjects: 0,
    addedSessions: 0,
    movedSessions: 0,
    retiredSessions: 0,
    keptSessions: 0,
  };

  await db.withTransactionAsync(async () => {
    const [existingSubjects, existingAliases, existingSlots, periodTimings, exceptions] =
      await Promise.all([
        getAllSubjects(db),
        getSubjectAliases(db),
        getAllSlots(db),
        getAllPeriodTimingTemplates(db),
        getExceptionsBetween(db, '1900-01-01', '2999-12-31'),
      ]);

    const freshPlan = planTimetableImport({
      ...draftParams,
      existingSubjects,
      existingAliases,
      existingSlots,
      periodTimings,
      exceptions,
    });

    if (!freshPlan.canConfirm) {
      throw new Error(
        freshPlan.blockingErrors[0] ||
          'Schedule changed while reviewing. Re-review the import before saving.'
      );
    }

    if (
      approvedPlan &&
      getImportPlanFingerprint(freshPlan) !== getImportPlanFingerprint(approvedPlan)
    ) {
      throw new PlanStaleError(freshPlan);
    }

    result = await executeTimetableImportPlanWrites(db, freshPlan);
  });

  return result;
}
