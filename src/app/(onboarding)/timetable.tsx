/**
 * The 75 Project — Timetable Setup Screen (Onboarding Step 4)
 * Two paths: Paste JSON or Manual Entry
 */

import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  TextInput,
  Alert,
} from 'react-native';
import { useRouter } from 'expo-router';
import { SetupStep } from '@/components/SetupStep';
import { useSQLiteContext } from 'expo-sqlite';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import {
  addSubject,
  addSlot,
  getAllSubjects,
  getActiveSlots,
  getAllSlots,
  getAllPeriodTimingTemplates,
  getSubjectAliases,
  getExceptionsBetween,
  SlotConflictError,
} from '@/database/queries';
import { validateTimetableJson, type ValidatedTimetableData } from '@/utils/jsonValidator';
import { JsonPasteModal, type PlannedImportSubmit } from '@/components/JsonPasteModal';
import { ImportReviewModal } from '@/components/ImportReviewModal';
import {
  PlanStaleError,
  planTimetableImport,
  revalidateAndApplyTimetableImport,
  type ImportPlan,
  type ReconcileMarksMode,
  type SubjectResolutionChoice,
} from '@/services/timetableImport';
import type { ValidWeekday } from '@/utils/timeHelpers';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';
import type { Subject, TimetableSlotWithSubject } from '@/database/queries';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export default function TimetableScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const [showJsonModal, setShowJsonModal] = useState(false);
  const [importDraft, setImportDraft] = useState<{
    data: ValidatedTimetableData;
    submit: PlannedImportSubmit;
    resolvedSubjectsMap: Record<string, SubjectResolutionChoice>;
    resolvedMeetingsMap: Record<number, number | 'new'>;
    confirmedFreeDays: ValidWeekday[];
    reconcileMarksMode?: ReconcileMarksMode;
    plan: ImportPlan;
  } | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [slots, setSlots] = useState<TimetableSlotWithSubject[]>([]);
  const [showManual, setShowManual] = useState(false);
  const [newDay, setNewDay] = useState('Monday');
  const [newPeriod, setNewPeriod] = useState('');
  const [newSubject, setNewSubject] = useState('');
  const [showDayPicker, setShowDayPicker] = useState(false);

  const refreshData = useCallback(async () => {
    const s = await getAllSubjects(db);
    const sl = await getActiveSlots(db);
    setSubjects(s);
    setSlots(sl);
  }, [db]);

  const handleJsonImport = async (jsonString: string) => {
    await handleOnboardingPlannedImport({
      jsonText: jsonString,
      mode: 'merge',
      effectiveFrom: null,
      supersedeFuture: false,
    });
  };

  const buildOnboardingPlan = async (
    data: ValidatedTimetableData,
    resolvedSubjectsMap: Record<string, SubjectResolutionChoice>,
    resolvedMeetingsMap: Record<number, number | 'new'>,
    confirmedFreeDays: ValidWeekday[],
    reconcileMarksMode?: ReconcileMarksMode
  ) => {
    const [allSubjs, aliases, allSlots, timings, exceptions] = await Promise.all([
      getAllSubjects(db),
      getSubjectAliases(db),
      getAllSlots(db),
      getAllPeriodTimingTemplates(db),
      getExceptionsBetween(db, '1900-01-01', '2999-12-31'),
    ]);

    return planTimetableImport({
      data,
      mode: 'merge',
      scope: { type: 'whole_semester', effectiveFrom: null, effectiveTo: null },
      supersedeFuture: false,
      existingSubjects: allSubjs,
      existingAliases: aliases,
      existingSlots: allSlots,
      periodTimings: timings,
      exceptions,
      resolvedSubjectsMap,
      resolvedMeetingsMap,
      confirmedFreeDays,
      reconcileMarksMode,
    });
  };

  const handleOnboardingPlannedImport = async (submit: PlannedImportSubmit) => {
    const result = validateTimetableJson(submit.jsonText);
    if (!result.valid || !result.data) {
      Alert.alert('Invalid JSON', result.error || 'Unknown error');
      return;
    }
    const plan = await buildOnboardingPlan(result.data, {}, {}, []);
    setShowJsonModal(false);
    setImportDraft({
      data: result.data,
      submit,
      resolvedSubjectsMap: {},
      resolvedMeetingsMap: {},
      confirmedFreeDays: [],
      reconcileMarksMode: undefined,
      plan,
    });
  };

  const handleConfirmOnboardingPlan = async () => {
    if (!importDraft) return;
    try {
      const res = await revalidateAndApplyTimetableImport(
        db,
        {
          data: importDraft.data,
          mode: 'merge',
          scope: { type: 'whole_semester', effectiveFrom: null, effectiveTo: null },
          supersedeFuture: false,
          resolvedSubjectsMap: importDraft.resolvedSubjectsMap,
          resolvedMeetingsMap: importDraft.resolvedMeetingsMap,
          confirmedFreeDays: importDraft.confirmedFreeDays,
          reconcileMarksMode: importDraft.reconcileMarksMode,
        },
        importDraft.plan
      );
      setImportDraft(null);
      await refreshData();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        'Success!',
        `Created ${res.createdSubjects} subject(s) and added ${res.addedSessions} class(es).`
      );
    } catch (error) {
      if (error instanceof PlanStaleError) {
        setImportDraft({ ...importDraft, plan: error.freshPlan });
        Alert.alert('Plan Changed — Review Updates', error.message);
        return;
      }
      const message =
        error instanceof Error ? error.message : 'Failed to import timetable. Please try again.';
      Alert.alert('Import Error', message);
    }
  };

  const handleManualAdd = async () => {
    const trimmedPeriod = newPeriod.trim();
    const trimmedSubject = newSubject.trim();
    if (!trimmedSubject || !trimmedPeriod) {
      Alert.alert('Incomplete', 'Please fill in subject name and period number.');
      return;
    }

    if (!/^\d+$/.test(trimmedPeriod)) {
      Alert.alert('Invalid Period', 'Period must be a positive whole number.');
      return;
    }

    const periodNum = Number(trimmedPeriod);
    if (!Number.isInteger(periodNum) || periodNum < 1) {
      Alert.alert('Invalid Period', 'Period must be a positive whole number.');
      return;
    }

    const timings = await getAllPeriodTimingTemplates(db);
    const matchingTiming =
      timings.find((t) => t.day_of_week === newDay && t.period_num === periodNum) ??
      timings.find((t) => t.day_of_week == null && t.period_num === periodNum);
    if (timings.length > 0 && !matchingTiming) {
      Alert.alert(
        'Period Not Configured',
        `Period ${periodNum} is not configured in Period Timings. Add it in Period Timings first.`
      );
      return;
    }

    let createdNewSubjectId: number | null = null;
    try {
      let subjectId: number;
      const existing = subjects.find(
        s => s.name.toLowerCase() === trimmedSubject.toLowerCase()
      );
      if (existing) {
        subjectId = existing.id;
      } else {
        subjectId = await addSubject(db, trimmedSubject);
        createdNewSubjectId = subjectId;
      }

      await addSlot(db, newDay, periodNum, subjectId);
      await refreshData();
      setNewSubject('');
      setNewPeriod('');
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (error) {
      if (createdNewSubjectId !== null) {
        await db.runAsync('DELETE FROM Subjects WHERE id = ?;', [createdNewSubjectId]).catch(() => {});
      }
      if (error instanceof SlotConflictError) {
        Alert.alert(
          'Period Already Occupied',
          `${error.day} Period ${error.periodNum} is currently assigned to ${error.existingSubjectName}. Replace it?`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Replace',
              onPress: async () => {
                try {
                  const refreshedSubjects = await getAllSubjects(db);
                  const target = refreshedSubjects.find(
                    (s) => s.name.toLowerCase() === trimmedSubject.toLowerCase()
                  );
                  const subjectId = target ? target.id : await addSubject(db, trimmedSubject);
                  await addSlot(db, newDay, periodNum, subjectId, {
                    onConflict: 'replace_retrospective',
                  });
                  await refreshData();
                  setNewSubject('');
                  setNewPeriod('');
                } catch (replaceErr) {
                  Alert.alert(
                    'Error',
                    replaceErr instanceof Error ? replaceErr.message : 'Failed to replace slot.'
                  );
                }
              },
            },
          ]
        );
        return;
      }
      Alert.alert('Error', error instanceof Error ? error.message : 'Failed to add slot.');
    }
  };

  const handleContinue = () => {
    if (slots.length === 0) {
      Alert.alert(
        'No Timetable',
        'You haven\'t added any classes yet. Continue anyway?',
        [
          { text: 'Go Back', style: 'cancel' },
          { text: 'Continue', onPress: () => router.push('/(onboarding)/done') },
        ]
      );
      return;
    }
    router.push('/(onboarding)/done');
  };

  // Group slots by day
  const slotsByDay: Record<string, TimetableSlotWithSubject[]> = {};
  for (const slot of slots) {
    if (!slotsByDay[slot.day_of_week]) slotsByDay[slot.day_of_week] = [];
    slotsByDay[slot.day_of_week].push(slot);
  }

  return (
    <SetupStep
      step={4}
      title="Weekly schedule"
      description="Paste a timetable as JSON or add each class yourself."
      onContinue={handleContinue}
    >
      {/* Import Options */}
      <View style={styles.optionsRow}>
        <TouchableOpacity
          style={styles.optionButton}
          onPress={() => setShowJsonModal(true)}
        >
          <Ionicons name="sparkles" size={22} color={Colors.amber} />
          <Text style={styles.optionButtonTitle}>AI Import</Text>
          <Text style={styles.optionButtonSub}>Paste JSON</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.optionButton, showManual && styles.optionButtonActive]}
          onPress={() => setShowManual(!showManual)}
        >
          <Ionicons name="create-outline" size={22} color={Colors.brand} />
          <Text style={styles.optionButtonTitle}>Manual</Text>
          <Text style={styles.optionButtonSub}>Add one-by-one</Text>
        </TouchableOpacity>
      </View>

      {/* Manual Entry Form */}
      {showManual && (
        <View style={styles.manualForm}>
          {/* Day Selector */}
          <TouchableOpacity
            style={styles.daySelector}
            onPress={() => setShowDayPicker(!showDayPicker)}
          >
            <Text style={styles.daySelectorLabel}>Day</Text>
            <View style={styles.daySelectorValue}>
              <Text style={styles.daySelectorText}>{newDay}</Text>
              <Ionicons name="chevron-down" size={16} color={Colors.dark.textMuted} />
            </View>
          </TouchableOpacity>

          {showDayPicker && (
            <View style={styles.dayPickerContainer}>
              {DAYS.map((day) => (
                <TouchableOpacity
                  key={day}
                  style={[styles.dayOption, newDay === day && styles.dayOptionActive]}
                  onPress={() => { setNewDay(day); setShowDayPicker(false); }}
                >
                  <Text style={[styles.dayOptionText, newDay === day && styles.dayOptionTextActive]}>
                    {day}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>
          )}

          <View style={styles.inputRow}>
            <TextInput
              style={[styles.input, { flex: 0.3 }]}
              value={newPeriod}
              onChangeText={setNewPeriod}
              placeholder="Period #"
              placeholderTextColor={Colors.dark.textMuted}
              keyboardType="numeric"
            />
            <TextInput
              style={[styles.input, { flex: 0.7 }]}
              value={newSubject}
              onChangeText={setNewSubject}
              placeholder="Subject Name"
              placeholderTextColor={Colors.dark.textMuted}
            />
          </View>

          <TouchableOpacity style={styles.addButton} onPress={handleManualAdd}>
            <Ionicons name="add" size={18} color={Colors.dark.bg} />
            <Text style={styles.addButtonText}>Add Slot</Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Current Timetable Preview */}
      {slots.length > 0 && (
        <View style={styles.previewSection}>
          <Text style={styles.previewTitle}>
            {slots.length} class{slots.length !== 1 ? 'es' : ''} added
          </Text>

          {DAYS.filter(d => slotsByDay[d]).map((day) => (
            <View key={day} style={styles.dayGroup}>
              <Text style={styles.dayLabel}>{day}</Text>
              <View style={styles.daySlots}>
                {slotsByDay[day]
                  .sort((a, b) => (a.start_minute ?? 9999) - (b.start_minute ?? 9999) || a.period_num - b.period_num)
                  .map((slot, idx) => (
                    <View key={slot.id} style={styles.slotChip}>
                      <Text style={styles.slotChipPeriod}>
                        P{slot.start_minute != null || slot.period_num <= 0 ? idx + 1 : slot.period_num}
                      </Text>
                      <Text style={styles.slotChipName} numberOfLines={1}>{slot.subject_name}</Text>
                    </View>
                  ))}
              </View>
            </View>
          ))}
        </View>
      )}

      <JsonPasteModal
        visible={showJsonModal}
        onClose={() => setShowJsonModal(false)}
        onImport={handleJsonImport}
        onImportPlanned={(payload) => void handleOnboardingPlannedImport(payload)}
      />

      <ImportReviewModal
        visible={importDraft !== null}
        plan={importDraft?.plan ?? null}
        onResolveSubject={async (k, c) => {
          if (!importDraft) return;
          const nextMap = { ...importDraft.resolvedSubjectsMap, [k]: c };
          const nextPlan = await buildOnboardingPlan(
            importDraft.data,
            nextMap,
            importDraft.resolvedMeetingsMap,
            importDraft.confirmedFreeDays,
            importDraft.reconcileMarksMode
          );
          setImportDraft({ ...importDraft, resolvedSubjectsMap: nextMap, plan: nextPlan });
        }}
        onResolveMeeting={async (idx, target) => {
          if (!importDraft) return;
          const nextMap = { ...importDraft.resolvedMeetingsMap, [idx]: target };
          const nextPlan = await buildOnboardingPlan(
            importDraft.data,
            importDraft.resolvedSubjectsMap,
            nextMap,
            importDraft.confirmedFreeDays,
            importDraft.reconcileMarksMode
          );
          setImportDraft({ ...importDraft, resolvedMeetingsMap: nextMap, plan: nextPlan });
        }}
        onConfirmFreeDay={async (day) => {
          if (!importDraft) return;
          const nextDays = importDraft.confirmedFreeDays.includes(day)
            ? importDraft.confirmedFreeDays
            : [...importDraft.confirmedFreeDays, day];
          const nextPlan = await buildOnboardingPlan(
            importDraft.data,
            importDraft.resolvedSubjectsMap,
            importDraft.resolvedMeetingsMap,
            nextDays,
            importDraft.reconcileMarksMode
          );
          setImportDraft({ ...importDraft, confirmedFreeDays: nextDays, plan: nextPlan });
        }}
        onSelectReconcileMarks={async (mode) => {
          if (!importDraft) return;
          const nextPlan = await buildOnboardingPlan(
            importDraft.data,
            importDraft.resolvedSubjectsMap,
            importDraft.resolvedMeetingsMap,
            importDraft.confirmedFreeDays,
            mode
          );
          setImportDraft({ ...importDraft, reconcileMarksMode: mode, plan: nextPlan });
        }}
        onSwitchToMerge={() => {}}
        onConfirm={() => void handleConfirmOnboardingPlan()}
        onCancel={() => setImportDraft(null)}
      />
    </SetupStep>
  );
}

const styles = StyleSheet.create({
  optionsRow: {
    flexDirection: 'row',
    gap: Spacing.md,
    marginBottom: Spacing.xl,
  },
  optionButton: {
    flex: 1,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.lg,
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  optionButtonActive: {
    borderColor: Colors.brand,
    backgroundColor: Colors.brandWash,
  },
  optionButtonTitle: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  optionButtonSub: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
  },
  manualForm: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.base,
    marginBottom: Spacing.xl,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  daySelector: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: Spacing.md,
  },
  daySelectorLabel: {
    fontSize: Typography.size.sm,
    color: Colors.dark.textMuted,
  },
  daySelectorValue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  daySelectorText: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.medium,
    color: Colors.dark.text,
  },
  dayPickerContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
    marginBottom: Spacing.md,
  },
  dayOption: {
    paddingVertical: 6,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
  },
  dayOptionActive: {
    backgroundColor: Colors.brand,
  },
  dayOptionText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textSecondary,
  },
  dayOptionTextActive: {
    color: Colors.dark.bg,
    fontWeight: Typography.weight.semibold,
  },
  inputRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginBottom: Spacing.md,
  },
  input: {
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: Colors.amber,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.sm,
  },
  addButtonText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.bg,
  },
  previewSection: {
    marginTop: Spacing.sm,
  },
  previewTitle: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.textSecondary,
    marginBottom: Spacing.base,
  },
  dayGroup: {
    marginBottom: Spacing.base,
  },
  dayLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.amber,
    letterSpacing: Typography.letterSpacing.wide,
    marginBottom: Spacing.sm,
    textTransform: 'uppercase',
  },
  daySlots: {
    gap: Spacing.xs,
  },
  slotChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.dark.bgCard,
    paddingVertical: 6,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  slotChipPeriod: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.brand,
    width: 24,
  },
  slotChipName: {
    fontSize: Typography.size.sm,
    color: Colors.dark.text,
    flex: 1,
  },
});
