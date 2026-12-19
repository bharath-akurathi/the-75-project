/**
 * The 75 Project — Weekly Schedule Screen
 * Date navigation, chronological P1/P2/P3 labels, time intervals, units,
 * add/edit/move/duplicate/retire/history, and interval conflict resolution.
 */

import React, { useCallback, useState } from 'react';
import {
  Alert,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import DateTimePicker from '@react-native-community/datetimepicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import {
  addSlot,
  getAllPeriodTimings,
  getAllSlots,
  getAllSubjects,
  getPreferences,
  getSlotsForDay,
  ReconciliationRequiredError,
  resolveScheduleConflictAtomic,
  resolveSlotConflict,
  retireSlotInScope,
  updateSlotRevision,
  type DailyException,
  type PeriodTiming,
  type Subject,
  type TimetableSlotWithSubject,
} from '@/database/queries';
import type { ReconcileMarksMode } from '@/services/timetableImport';
import { DateScopePicker } from '@/components/DateScopePicker';
import { ConflictResolutionModal } from '@/components/ConflictResolutionModal';
import {
  buildConflictResolutionOptions,
  detectIntervalConflicts,
  type ConflictResolutionOption,
  type IntervalConflict,
} from '@/services/conflictResolver';
import {
  clampScopeToRevision,
  resolveScopeDates,
  sortAndNumberDayRevisions,
  type EditScopeType,
  type ScheduleRevision,
} from '@/services/scheduleEngine';
import { formatDate, formatDateDisplay, getDayOfWeek, parseDate } from '@/utils/dateHelpers';
import {
  formatMinutesRange,
  minutesToClockTime,
  parseClockTimeToMinutes,
  VALID_WEEKDAYS,
  validateTimeInterval,
} from '@/utils/timeHelpers';
import { Colors } from '@/theme/colors';
import { BorderRadius, Spacing } from '@/theme/spacing';
import { Typography } from '@/theme/typography';

export default function ManageScheduleScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();

  const [selectedDate, setSelectedDate] = useState<string>(() => formatDate(new Date()));
  const [selectedDay, setSelectedDay] = useState<string>(() => {
    const d = getDayOfWeek(new Date());
    return d === 'Sunday' ? 'Monday' : d;
  });
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showAllRevisions, setShowAllRevisions] = useState(false);

  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [allSlots, setAllSlots] = useState<TimetableSlotWithSubject[]>([]);
  const [daySlots, setDaySlots] = useState<TimetableSlotWithSubject[]>([]);
  const [timings, setTimings] = useState<PeriodTiming[]>([]);
  const [semesterStart, setSemesterStart] = useState('');
  const [semesterEnd, setSemesterEnd] = useState('');

  // Editor modal state (add / edit / duplicate)
  const [editorVisible, setEditorVisible] = useState(false);
  const [editingSlot, setEditingSlot] = useState<TimetableSlotWithSubject | null>(null);
  const [formDay, setFormDay] = useState('Monday');
  const [formSubjectId, setFormSubjectId] = useState<number | null>(null);
  const [formStartTime, setFormStartTime] = useState('09:00');
  const [formEndTime, setFormEndTime] = useState('10:00');
  const [formUnits, setFormUnits] = useState('1');
  const [scopeType, setScopeType] = useState<EditScopeType>('from_today');
  const [customStart, setCustomStart] = useState(() => formatDate(new Date()));
  const [customEnd, setCustomEnd] = useState(() => formatDate(new Date()));

  // Conflict modal state
  const [conflictModal, setConflictModal] = useState<{
    conflict: IntervalConflict;
    options: ConflictResolutionOption[];
    candidate: {
      dayOfWeek: string;
      subjectId: number;
      startMinute: number;
      endMinute: number;
      units: number;
      scope: ReturnType<typeof resolveScopeDates>;
      editingSlotId: number | null;
    };
  } | null>(null);

  // Reconciliation modal state (Bug 4)
  const [reconcilePrompt, setReconcilePrompt] = useState<{
    affectedMarks: DailyException[];
    actionLabel: string;
    onApply: (mode: ReconcileMarksMode) => Promise<void>;
  } | null>(null);

  const loadSchedule = useCallback(async () => {
    const [subjs, all, dayEligible, tRows, prefs] = await Promise.all([
      getAllSubjects(db),
      getAllSlots(db),
      getSlotsForDay(db, selectedDay, selectedDate),
      getAllPeriodTimings(db, selectedDay),
      getPreferences(db),
    ]);
    setSubjects(subjs);
    setAllSlots(all);
    setDaySlots(dayEligible);
    setTimings(tRows);
    setSemesterStart(prefs.semester_start);
    setSemesterEnd(prefs.semester_end);
  }, [db, selectedDay, selectedDate]);

  useFocusEffect(
    useCallback(() => {
      void loadSchedule();
    }, [loadSchedule])
  );

  const openAddModal = () => {
    if (subjects.length === 0) {
      Alert.alert('No Subjects', 'Add at least one subject first.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Manage Subjects', onPress: () => router.push('/manage-subjects') },
      ]);
      return;
    }
    setEditingSlot(null);
    setFormDay(selectedDay);
    setFormSubjectId(subjects[0].id);
    const firstT = timings[0];
    setFormStartTime(firstT?.start_time || '09:00');
    setFormEndTime(firstT?.end_time || '10:00');
    setFormUnits('1');
    setScopeType('from_today');
    setCustomStart(selectedDate);
    setCustomEnd(selectedDate);
    setEditorVisible(true);
  };

  const openEditModal = (slot: TimetableSlotWithSubject, asDuplicate = false) => {
    setEditingSlot(asDuplicate ? null : slot);
    setFormDay(slot.day_of_week);
    setFormSubjectId(slot.subject_id);
    setFormStartTime(
      slot.start_minute != null ? minutesToClockTime(slot.start_minute) : slot.start_time || '09:00'
    );
    setFormEndTime(
      slot.end_minute != null ? minutesToClockTime(slot.end_minute) : slot.end_time || '10:00'
    );
    setFormUnits(String(slot.attendance_units ?? 1));
    setScopeType('from_today');
    setCustomStart(selectedDate);
    setCustomEnd(selectedDate);
    setEditorVisible(true);
  };

  const asRevisions: ScheduleRevision[] = allSlots.map((s) => ({
    ...s,
    class_id: s.class_id || `legacy_${s.id}`,
    subject_type: s.subject_type === 'lab' ? 'lab' : 'theory',
    start_minute: s.start_minute ?? null,
    end_minute: s.end_minute ?? null,
    attendance_units: s.attendance_units ?? 1,
    needs_resolution: s.needs_resolution ?? 0,
  }));

  const handleSaveClass = async () => {
    if (!formSubjectId) return;
    const startMin = parseClockTimeToMinutes(formStartTime, false);
    const endMin = parseClockTimeToMinutes(formEndTime, true);
    if (startMin === null || endMin === null) {
      Alert.alert('Invalid Time', 'Enter valid 24-hour HH:MM start and end times.');
      return;
    }
    const check = validateTimeInterval(startMin, endMin);
    if (!check.valid) {
      Alert.alert('Invalid Interval', check.error || 'Check start and end times.');
      return;
    }
    const units = Number(formUnits);
    if (!Number.isInteger(units) || units < 1) {
      Alert.alert('Invalid Units', 'Attendance units must be a positive integer.');
      return;
    }

    let scope: ReturnType<typeof resolveScopeDates>;
    try {
      scope = resolveScopeDates(scopeType, formatDate(new Date()), customStart, customEnd);
    } catch (err: unknown) {
      Alert.alert('Invalid Scope', err instanceof Error ? err.message : 'Check scope dates.');
      return;
    }

    let effectiveScope = scope;
    if (editingSlot) {
      try {
        effectiveScope = clampScopeToRevision(scope, editingSlot);
      } catch (err: unknown) {
        Alert.alert(
          'Invalid Scope',
          err instanceof Error ? err.message : 'Selected date range does not overlap this class revision.'
        );
        return;
      }
    }

    const excludeSet = new Set<number>(editingSlot ? [editingSlot.id] : []);
    const conflicts = detectIntervalConflicts(
      {
        day_of_week: formDay,
        start_minute: startMin,
        end_minute: endMin,
        effective_from: effectiveScope.effectiveFrom,
        effective_to: effectiveScope.effectiveTo,
      },
      asRevisions,
      excludeSet
    );

    if (conflicts.length > 0) {
      const firstConflict = conflicts[0];
      const subjName = subjects.find((s) => s.id === formSubjectId)?.name || 'New Class';
      const options = buildConflictResolutionOptions(
        {
          day_of_week: formDay,
          subjectName: subjName,
          start_minute: startMin,
          end_minute: endMin,
          effective_from: effectiveScope.effectiveFrom,
          effective_to: effectiveScope.effectiveTo,
        },
        firstConflict,
        asRevisions,
        excludeSet
      );
      setConflictModal({
        conflict: firstConflict,
        options,
        candidate: {
          dayOfWeek: formDay,
          subjectId: formSubjectId,
          startMinute: startMin,
          endMinute: endMin,
          units,
          scope: effectiveScope,
          editingSlotId: editingSlot?.id ?? null,
        },
      });
      return;
    }

    await commitSlotSave({
      dayOfWeek: formDay,
      subjectId: formSubjectId,
      startMinute: startMin,
      endMinute: endMin,
      units,
      scope: effectiveScope,
      editingSlotId: editingSlot?.id ?? null,
      replaceConflicts: false,
    });
  };

  const commitSlotSave = async (
    params: {
      dayOfWeek: string;
      subjectId: number;
      startMinute: number;
      endMinute: number;
      units: number;
      scope: ReturnType<typeof resolveScopeDates>;
      editingSlotId: number | null;
      replaceConflicts: boolean;
    },
    reconcileMode?: ReconcileMarksMode
  ) => {
    try {
      if (params.editingSlotId !== null) {
        await updateSlotRevision(
          db,
          params.editingSlotId,
          {
            dayOfWeek: params.dayOfWeek,
            subjectId: params.subjectId,
            startMinute: params.startMinute,
            endMinute: params.endMinute,
            attendanceUnits: params.units,
          },
          params.scope,
          {
            requireReconciliation: true,
            reconcileMode,
          }
        );
      } else {
        await addSlot(db, params.dayOfWeek, 0, params.subjectId, {
          effectiveFrom: params.scope.effectiveFrom,
          effectiveTo: params.scope.effectiveTo,
          startMinute: params.startMinute,
          endMinute: params.endMinute,
          attendanceUnits: params.units,
          onConflict: params.replaceConflicts
            ? params.scope.type === 'whole_semester'
              ? 'replace_retrospective'
              : 'replace_prospective'
            : 'fail',
        });
      }
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setReconcilePrompt(null);
      setEditorVisible(false);
      setConflictModal(null);
      await loadSchedule();
    } catch (err: unknown) {
      if (err instanceof ReconciliationRequiredError) {
        setReconcilePrompt({
          affectedMarks: err.affectedMarks,
          actionLabel: 'Save Schedule Change',
          onApply: (mode) => commitSlotSave(params, mode),
        });
        return;
      }
      Alert.alert('Save Failed', err instanceof Error ? err.message : 'Unable to save schedule.');
    }
  };

  const handleSelectConflictOption = async (
    option: ConflictResolutionOption,
    reconcileMode?: ReconcileMarksMode
  ) => {
    if (!conflictModal) return;
    const { candidate, conflict } = conflictModal;

    try {
      const nextCandStart =
        option.action === 'shorten_incoming' && option.updatedIncoming
          ? option.updatedIncoming.start_minute
          : candidate.startMinute;
      const nextCandEnd =
        option.action === 'shorten_incoming' && option.updatedIncoming
          ? option.updatedIncoming.end_minute
          : candidate.endMinute;

      await resolveScheduleConflictAtomic(db, {
        action: option.action,
        candidate: {
          editingSlotId: candidate.editingSlotId,
          dayOfWeek: candidate.dayOfWeek,
          subjectId: candidate.subjectId,
          startMinute: nextCandStart,
          endMinute: nextCandEnd,
          units: candidate.units,
          scope: candidate.scope,
        },
        conflictingSlotId: conflict.existingRevision.id,
        updatedExistingTimes: option.updatedExisting
          ? {
              start_minute: option.updatedExisting.start_minute,
              end_minute: option.updatedExisting.end_minute,
            }
          : undefined,
        requireReconciliation: true,
        reconcileMode,
      });

      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setReconcilePrompt(null);
      setEditorVisible(false);
      setConflictModal(null);
      await loadSchedule();
    } catch (err: unknown) {
      if (err instanceof ReconciliationRequiredError) {
        setReconcilePrompt({
          affectedMarks: err.affectedMarks,
          actionLabel: 'Apply Conflict Resolution',
          onApply: (mode) => handleSelectConflictOption(option, mode),
        });
        return;
      }
      Alert.alert(
        'Conflict Resolution Rolled Back',
        err instanceof Error ? err.message : 'Unable to resolve schedule conflict cleanly.'
      );
    }
  };

  const executeRetireSlot = async (
    slot: TimetableSlotWithSubject,
    wholeSemester: boolean,
    reconcileMode?: ReconcileMarksMode
  ) => {
    try {
      await retireSlotInScope(
        db,
        slot.id,
        wholeSemester
          ? { type: 'whole_semester', effectiveFrom: null, effectiveTo: null }
          : { type: 'from_date', effectiveFrom: selectedDate, effectiveTo: null },
        {
          wholeSemesterDelete: wholeSemester,
          requireReconciliation: true,
          reconcileMode,
        }
      );
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setReconcilePrompt(null);
      await loadSchedule();
    } catch (err: unknown) {
      if (err instanceof ReconciliationRequiredError) {
        setReconcilePrompt({
          affectedMarks: err.affectedMarks,
          actionLabel: wholeSemester ? 'Delete Whole Semester' : 'Retire Class',
          onApply: (mode) => executeRetireSlot(slot, wholeSemester, mode),
        });
        return;
      }
      Alert.alert('Remove Failed', err instanceof Error ? err.message : 'Unable to remove class.');
    }
  };

  const handleRetireSlot = (slot: TimetableSlotWithSubject) => {
    Alert.alert(
      `Remove ${slot.subject_name}`,
      'Choose whether to retire this class from today onward or delete it for the whole semester.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'From Selected Date',
          onPress: () => void executeRetireSlot(slot, false),
        },
        {
          text: 'Whole Semester',
          style: 'destructive',
          onPress: () => void executeRetireSlot(slot, true),
        },
      ]
    );
  };

  const numberedActive = sortAndNumberDayRevisions(
    daySlots.map((s) => ({
      ...s,
      class_id: s.class_id || `legacy_${s.id}`,
      subject_type: s.subject_type === 'lab' ? 'lab' : 'theory',
      start_minute: s.start_minute ?? null,
      end_minute: s.end_minute ?? null,
      attendance_units: s.attendance_units ?? 1,
      needs_resolution: s.needs_resolution ?? 0,
    }))
  );

  const dayAllRevisions = allSlots.filter((s) => s.day_of_week === selectedDay);

  return (
    <View style={[styles.container, { paddingTop: Math.max(insets.top, 20) }]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={24} color={Colors.dark.text} />
        </TouchableOpacity>
        <Text style={styles.title}>Weekly Schedule</Text>
        <TouchableOpacity onPress={openAddModal} style={styles.addHeaderBtn}>
          <Ionicons name="add" size={24} color={Colors.brand} />
        </TouchableOpacity>
      </View>

      {/* Date & Weekday Strip */}
      <View style={styles.controlsBar}>
        <TouchableOpacity style={styles.dateBar} onPress={() => setShowDatePicker(true)}>
          <Ionicons name="calendar-outline" size={16} color={Colors.brand} />
          <Text style={styles.dateBarText}>
            Viewing {formatDateDisplay(parseDate(selectedDate))} ({selectedDate})
          </Text>
        </TouchableOpacity>

        <View style={styles.dayTabs}>
          {VALID_WEEKDAYS.map((day) => {
            const active = selectedDay === day;
            return (
              <TouchableOpacity
                key={day}
                style={[styles.dayTab, active && styles.dayTabActive]}
                onPress={() => setSelectedDay(day)}
              >
                <Text style={[styles.dayTabText, active && styles.dayTabTextActive]}>
                  {day.slice(0, 3)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <TouchableOpacity
          style={styles.historyToggle}
          onPress={() => setShowAllRevisions((v) => !v)}
        >
          <Ionicons
            name={showAllRevisions ? 'layers' : 'layers-outline'}
            size={15}
            color={Colors.accent}
          />
          <Text style={styles.historyToggleText}>
            {showAllRevisions ? 'Showing all historical/future revisions' : 'Showing active classes on selected date'}
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {!showAllRevisions ? (
          numberedActive.length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>No classes scheduled on {selectedDay} for {selectedDate}.</Text>
              <TouchableOpacity style={styles.emptyBtn} onPress={openAddModal}>
                <Text style={styles.emptyBtnText}>+ Add Class</Text>
              </TouchableOpacity>
            </View>
          ) : (
            numberedActive.map((revision) => (
              <View
                key={revision.id}
                style={[
                  styles.slotCard,
                  revision.needs_resolution === 1 && styles.slotCardConflict,
                ]}
              >
                <View style={styles.slotTop}>
                  <View style={styles.periodPill}>
                    <Text style={styles.periodPillText}>P{revision.displayPeriodNum}</Text>
                  </View>
                  <View style={styles.slotMain}>
                    <View style={styles.nameRow}>
                      <Text style={styles.subjName}>{revision.subject_name}</Text>
                      {revision.subject_type === 'lab' && (
                        <View style={styles.labBadge}>
                          <Text style={styles.labBadgeText}>LAB</Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.timeText}>
                      {formatMinutesRange(revision.start_minute, revision.end_minute)} · {revision.attendance_units} unit(s)
                    </Text>
                    <Text style={styles.scopeText}>
                      {revision.effective_from || revision.effective_to
                        ? `${revision.effective_from ?? 'Start'} → ${revision.effective_to ?? 'End'}`
                        : 'Whole Semester'}
                    </Text>
                  </View>
                </View>

                <View style={styles.slotActions}>
                  {revision.needs_resolution === 1 && (
                    <TouchableOpacity
                      style={styles.resolveBtn}
                      onPress={() =>
                        void resolveSlotConflict(db, revision.id, 'prospective', selectedDate).then(
                          loadSchedule
                        )
                      }
                    >
                      <Text style={styles.resolveBtnText}>Keep Here</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    style={styles.iconBtn}
                    onPress={() => openEditModal(revision as TimetableSlotWithSubject, false)}
                  >
                    <Ionicons name="create-outline" size={18} color={Colors.dark.textSecondary} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.iconBtn}
                    onPress={() => openEditModal(revision as TimetableSlotWithSubject, true)}
                  >
                    <Ionicons name="copy-outline" size={17} color={Colors.accent} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.iconBtn}
                    onPress={() => handleRetireSlot(revision as TimetableSlotWithSubject)}
                  >
                    <Ionicons name="trash-outline" size={18} color={Colors.danger} />
                  </TouchableOpacity>
                </View>
              </View>
            ))
          )
        ) : (
          dayAllRevisions.map((rev) => (
            <View key={rev.id} style={styles.slotCard}>
              <Text style={styles.subjName}>{rev.subject_name}</Text>
              <Text style={styles.timeText}>
                {formatMinutesRange(rev.start_minute, rev.end_minute)} · {rev.attendance_units ?? 1} unit(s)
              </Text>
              <Text style={styles.scopeText}>
                Class {rev.class_id} · {rev.effective_from ?? 'Start'} → {rev.effective_to ?? 'Open'}
              </Text>
            </View>
          ))
        )}
      </ScrollView>

      {/* Add / Edit Class Modal */}
      <Modal
        visible={editorVisible && conflictModal === null && reconcilePrompt === null}
        transparent
        animationType="slide"
        onRequestClose={() => setEditorVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {editingSlot ? 'Edit Class Revision' : 'Add Class'}
              </Text>
              <TouchableOpacity onPress={() => setEditorVisible(false)}>
                <Ionicons name="close" size={22} color={Colors.dark.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalBody} showsVerticalScrollIndicator={false}>
              <Text style={styles.formLabel}>DAY</Text>
              <View style={styles.chipRow}>
                {VALID_WEEKDAYS.map((d) => (
                  <TouchableOpacity
                    key={d}
                    style={[styles.chip, formDay === d && styles.chipActive]}
                    onPress={() => setFormDay(d)}
                  >
                    <Text style={[styles.chipText, formDay === d && styles.chipTextActive]}>
                      {d.slice(0, 3)}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={styles.formLabel}>SUBJECT</Text>
              <View style={styles.chipRow}>
                {subjects.map((s) => (
                  <TouchableOpacity
                    key={s.id}
                    style={[styles.chip, formSubjectId === s.id && styles.chipActive]}
                    onPress={() => setFormSubjectId(s.id)}
                  >
                    <Text style={[styles.chipText, formSubjectId === s.id && styles.chipTextActive]}>
                      {s.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {timings.length > 0 && (
                <>
                  <Text style={styles.formLabel}>PREFILL FROM TEMPLATE</Text>
                  <View style={styles.chipRow}>
                    {timings.map((t) => (
                      <TouchableOpacity
                        key={t.period_num}
                        style={styles.chip}
                        onPress={() => {
                          setFormStartTime(t.start_time);
                          setFormEndTime(t.end_time);
                        }}
                      >
                        <Text style={styles.chipText}>
                          P{t.period_num} ({t.start_time})
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </>
              )}

              <View style={styles.timeInputRow}>
                <View style={styles.timeCol}>
                  <Text style={styles.formLabel}>START (HH:MM)</Text>
                  <TextInput
                    style={styles.input}
                    value={formStartTime}
                    onChangeText={setFormStartTime}
                    placeholder="09:00"
                    placeholderTextColor={Colors.dark.textMuted}
                    maxLength={5}
                  />
                </View>
                <View style={styles.timeCol}>
                  <Text style={styles.formLabel}>END (HH:MM)</Text>
                  <TextInput
                    style={styles.input}
                    value={formEndTime}
                    onChangeText={setFormEndTime}
                    placeholder="10:00"
                    placeholderTextColor={Colors.dark.textMuted}
                    maxLength={5}
                  />
                </View>
                <View style={[styles.timeCol, { flex: 0.6 }]}>
                  <Text style={styles.formLabel}>UNITS</Text>
                  <TextInput
                    style={styles.input}
                    value={formUnits}
                    onChangeText={setFormUnits}
                    keyboardType="number-pad"
                    maxLength={2}
                  />
                </View>
              </View>

              <DateScopePicker
                scopeType={scopeType}
                customStart={customStart}
                customEnd={customEnd}
                onChangeScopeType={setScopeType}
                onChangeCustomStart={setCustomStart}
                onChangeCustomEnd={setCustomEnd}
                semesterStart={semesterStart}
                semesterEnd={semesterEnd}
              />
            </ScrollView>

            <TouchableOpacity style={styles.saveModalBtn} onPress={() => void handleSaveClass()}>
              <Text style={styles.saveModalBtnText}>Save Class</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {showDatePicker && (
        <DateTimePicker
          value={parseDate(selectedDate)}
          mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          themeVariant="dark"
          onChange={(event, picked) => {
            if (Platform.OS === 'android') setShowDatePicker(false);
            if (event.type === 'dismissed' || !picked) {
              setShowDatePicker(false);
              return;
            }
            setSelectedDate(formatDate(picked));
            const dayName = getDayOfWeek(picked);
            if (dayName !== 'Sunday') setSelectedDay(dayName);
            if (Platform.OS === 'ios') setShowDatePicker(false);
          }}
        />
      )}

      <ConflictResolutionModal
        visible={conflictModal !== null && reconcilePrompt === null}
        incomingLabel={
          subjects.find((s) => s.id === conflictModal?.candidate.subjectId)?.name || 'Class'
        }
        incomingTimeRange={
          conflictModal
            ? formatMinutesRange(
                conflictModal.candidate.startMinute,
                conflictModal.candidate.endMinute
              )
            : ''
        }
        conflict={conflictModal?.conflict ?? null}
        options={conflictModal?.options ?? []}
        onSelectOption={(opt) => void handleSelectConflictOption(opt)}
        onCancel={() => setConflictModal(null)}
      />

      <Modal
        visible={reconcilePrompt !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setReconcilePrompt(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Recorded Attendance Found</Text>
              <TouchableOpacity onPress={() => setReconcilePrompt(null)}>
                <Ionicons name="close" size={22} color={Colors.dark.textSecondary} />
              </TouchableOpacity>
            </View>
            <Text style={styles.reconcileDesc}>
              {reconcilePrompt?.affectedMarks.length ?? 0} attendance mark(s) exist inside this edit window (
              {reconcilePrompt?.affectedMarks
                .slice(0, 3)
                .map((m) => `${m.date} ${m.status}`)
                .join(', ')}
              {(reconcilePrompt?.affectedMarks.length ?? 0) > 3 ? '...' : ''}). Choose how to reconcile before running {reconcilePrompt?.actionLabel}:
            </Text>

            <View style={styles.reconcileActions}>
              <TouchableOpacity
                style={styles.reconcileOption}
                onPress={() => void reconcilePrompt?.onApply('preserve_occurrences')}
              >
                <Text style={styles.reconcileOptionTitle}>Preserve Recorded Dates</Text>
                <Text style={styles.reconcileOptionSub}>
                  Keep past marked dates under the original class and apply this change to other dates.
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.reconcileOption}
                onPress={() => void reconcilePrompt?.onApply('after_last_mark')}
              >
                <Text style={styles.reconcileOptionTitle}>Start After Last Mark</Text>
                <Text style={styles.reconcileOptionSub}>
                  Apply changes strictly after the latest recorded mark so past counts stay untouched.
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.reconcileOption, styles.reconcileDangerOption]}
                onPress={() => void reconcilePrompt?.onApply('discard_marks')}
              >
                <Text style={[styles.reconcileOptionTitle, { color: Colors.danger }]}>
                  Discard Affected Marks
                </Text>
                <Text style={styles.reconcileOptionSub}>
                  Delete the recorded mark(s) inside this edit range and apply the change.
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.reconcileCancelBtn}
                onPress={() => setReconcilePrompt(null)}
              >
                <Text style={styles.reconcileCancelText}>Cancel Edit</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.dark.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: Colors.dark.border,
  },
  backBtn: { padding: 4 },
  title: { fontSize: Typography.size.lg, fontWeight: Typography.weight.bold, color: Colors.dark.text },
  addHeaderBtn: { padding: 4 },
  controlsBar: { padding: Spacing.md, gap: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.dark.borderLight },
  dateBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    backgroundColor: Colors.dark.bgCard,
    padding: Spacing.sm,
    borderRadius: BorderRadius.md,
  },
  dateBarText: { fontSize: Typography.size.xs, fontWeight: Typography.weight.semibold, color: Colors.dark.text },
  dayTabs: { flexDirection: 'row', gap: 6 },
  dayTab: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgCard,
    alignItems: 'center',
  },
  dayTabActive: { backgroundColor: Colors.brandWash, borderWidth: 1, borderColor: Colors.brand },
  dayTabText: { fontSize: Typography.size.xs, fontWeight: Typography.weight.semibold, color: Colors.dark.textSecondary },
  dayTabTextActive: { color: Colors.brand },
  historyToggle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  historyToggleText: { fontSize: 11, color: Colors.accent },
  scroll: { flex: 1 },
  scrollContent: { padding: Spacing.lg, gap: Spacing.sm, paddingBottom: 48 },
  emptyCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.xl,
    alignItems: 'center',
    gap: Spacing.md,
  },
  emptyText: { fontSize: Typography.size.sm, color: Colors.dark.textSecondary, textAlign: 'center' },
  emptyBtn: {
    backgroundColor: Colors.brand,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.md,
  },
  emptyBtnText: { fontSize: Typography.size.sm, fontWeight: Typography.weight.bold, color: '#FFFFFF' },
  slotCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.md,
    gap: Spacing.xs,
  },
  slotCardConflict: { borderColor: Colors.warning },
  slotTop: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm },
  periodPill: {
    backgroundColor: Colors.brandWash,
    borderRadius: BorderRadius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  periodPillText: { fontSize: Typography.size.xs, fontWeight: Typography.weight.bold, color: Colors.brand },
  slotMain: { flex: 1 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  subjName: { fontSize: Typography.size.base, fontWeight: Typography.weight.bold, color: Colors.dark.text },
  labBadge: { backgroundColor: Colors.brandWash, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  labBadgeText: { fontSize: 10, fontWeight: Typography.weight.bold, color: Colors.brand },
  timeText: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary, marginTop: 2 },
  scopeText: { fontSize: 11, color: Colors.dark.textMuted, marginTop: 2 },
  slotActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: Spacing.sm, marginTop: 4 },
  resolveBtn: { backgroundColor: Colors.warningBg, paddingHorizontal: 10, paddingVertical: 4, borderRadius: BorderRadius.sm },
  resolveBtnText: { fontSize: 11, fontWeight: Typography.weight.bold, color: Colors.warning },
  iconBtn: { padding: 4 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  modalSheet: {
    backgroundColor: Colors.dark.bgElevated,
    borderTopLeftRadius: BorderRadius.xl,
    borderTopRightRadius: BorderRadius.xl,
    padding: Spacing.lg,
    maxHeight: '88%',
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.md },
  modalTitle: { fontSize: Typography.size.lg, fontWeight: Typography.weight.bold, color: Colors.dark.text },
  modalBody: { maxHeight: 460 },
  formLabel: {
    fontSize: 11,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.textMuted,
    letterSpacing: Typography.letterSpacing.wider,
    marginTop: Spacing.sm,
    marginBottom: 6,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgCard,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  chipActive: { backgroundColor: Colors.brandWash, borderColor: Colors.brand },
  chipText: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary },
  chipTextActive: { color: Colors.brand, fontWeight: Typography.weight.bold },
  timeInputRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.xs, marginBottom: Spacing.md },
  timeCol: { flex: 1 },
  input: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 8,
    color: Colors.dark.text,
    fontFamily: Typography.fontFamily.mono,
    textAlign: 'center',
  },
  saveModalBtn: {
    marginTop: Spacing.md,
    backgroundColor: Colors.brand,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    alignItems: 'center',
  },
  saveModalBtnText: { fontSize: Typography.size.base, fontWeight: Typography.weight.bold, color: '#FFFFFF' },
  reconcileDesc: {
    fontSize: Typography.size.sm,
    color: Colors.dark.textSecondary,
    lineHeight: 20,
    marginBottom: Spacing.md,
  },
  reconcileActions: { gap: Spacing.sm },
  reconcileOption: {
    backgroundColor: Colors.dark.bgCard,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    gap: 4,
  },
  reconcileDangerOption: {
    borderColor: Colors.danger,
  },
  reconcileOptionTitle: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  reconcileOptionSub: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    lineHeight: 16,
  },
  reconcileCancelBtn: {
    marginTop: Spacing.xs,
    paddingVertical: Spacing.sm,
    alignItems: 'center',
  },
  reconcileCancelText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.textSecondary,
  },
});
