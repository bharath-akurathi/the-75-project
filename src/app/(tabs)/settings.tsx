/**
 * The 75 Project — Settings Screen
 * Timetable editing, mode toggle, semester start, data management
 */

import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Alert,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import { useRouter, useFocusEffect } from 'expo-router';
import DateTimePicker from '@react-native-community/datetimepicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import {
  getPreferences,
  setCalculationMode,
  setSemesterStart as setSemesterStartDB,
  getAllSubjects,
  getAllSlots,
  getAllPeriodTimingTemplates,
  getSubjectAliases,
  getExceptionsBetween,
  resetAllData,
  setSemesterEnd as setSemesterEndDB,
} from '@/database/queries';
import type { Subject, TimetableSlotWithSubject, UserPreferences } from '@/database/queries';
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
import { validateTimetableJson, type ValidatedTimetableData } from '@/utils/jsonValidator';
import { formatDate, formatDateDisplay, parseDate } from '@/utils/dateHelpers';
import { runCsvExportWithFeedback } from '@/utils/exportService';
import { useSetOnboarding } from '@/hooks/useOnboarding';
import { Logo } from '@/components/Logo';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';

export default function SettingsScreen() {
  const db = useSQLiteContext();
  const setComplete = useSetOnboarding();
  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [slots, setSlots] = useState<TimetableSlotWithSubject[]>([]);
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
  const [showDatePicker, setShowDatePicker] = useState(false);
  const router = useRouter();
  const insets = useSafeAreaInsets();

  // Date picker states
  const [showEndPicker, setShowEndPicker] = useState(false);
  const [exportingKind, setExportingKind] = useState<'subjects' | 'entire' | null>(null);

  const loadData = useCallback(async () => {
    const p = await getPreferences(db);
    const s = await getAllSubjects(db);
    const sl = await getAllSlots(db);
    setPrefs(p);
    setSubjects(s);
    setSlots(sl);
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  // ============================================================
  // Handlers
  // ============================================================

  const handleModeToggle = async () => {
    if (!prefs) return;
    const newMode = prefs.calculation_mode === 'aggregate' ? 'per_subject' : 'aggregate';
    await setCalculationMode(db, newMode as 'aggregate' | 'per_subject');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await loadData();
  };

  const handleDateChange = async (_event: unknown, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowDatePicker(false);
    if (selectedDate) {
      if (prefs?.semester_end && formatDate(selectedDate) > prefs.semester_end) {
        Alert.alert('Invalid Date', 'Semester start date cannot be after end date.');
        return;
      }
      await setSemesterStartDB(db, formatDate(selectedDate));
      await loadData();
    }
  };

  const handleEndDateChange = async (_event: unknown, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowEndPicker(false);
    if (selectedDate) {
      if (prefs?.semester_start && formatDate(selectedDate) < prefs.semester_start) {
        Alert.alert('Invalid Date', 'Semester end date cannot be before start date.');
        return;
      }
      await setSemesterEndDB(db, formatDate(selectedDate));
      await loadData();
    }
  };


  const handleJsonImport = async (jsonString: string) => {
    await handlePlannedImportSubmit({
      jsonText: jsonString,
      mode: 'merge',
      effectiveFrom: null,
      supersedeFuture: false,
    });
  };

  const buildImportPlanForDraft = async (
    data: ValidatedTimetableData,
    submit: PlannedImportSubmit,
    resolvedSubjectsMap: Record<string, SubjectResolutionChoice>,
    resolvedMeetingsMap: Record<number, number | 'new'>,
    confirmedFreeDays: ValidWeekday[],
    reconcileMarksMode?: ReconcileMarksMode
  ): Promise<ImportPlan> => {
    const [allSubjs, aliases, allSlots, timings, exceptions] = await Promise.all([
      getAllSubjects(db),
      getSubjectAliases(db),
      getAllSlots(db),
      getAllPeriodTimingTemplates(db),
      getExceptionsBetween(db, '1900-01-01', '2999-12-31'),
    ]);

    return planTimetableImport({
      data,
      mode: submit.mode,
      scope: {
        type: submit.effectiveFrom ? 'from_date' : 'whole_semester',
        effectiveFrom: submit.effectiveFrom,
        effectiveTo: null,
      },
      supersedeFuture: submit.supersedeFuture,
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

  const handlePlannedImportSubmit = async (submit: PlannedImportSubmit) => {
    const result = validateTimetableJson(submit.jsonText);
    if (!result.valid || !result.data) {
      Alert.alert('Invalid JSON', result.error || 'Unknown error');
      return;
    }

    const plan = await buildImportPlanForDraft(result.data, submit, {}, {}, []);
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

  const handleResolveDraftSubject = async (
    normalizedKey: string,
    choice: SubjectResolutionChoice
  ) => {
    if (!importDraft) return;
    const nextMap = { ...importDraft.resolvedSubjectsMap, [normalizedKey]: choice };
    const nextPlan = await buildImportPlanForDraft(
      importDraft.data,
      importDraft.submit,
      nextMap,
      importDraft.resolvedMeetingsMap,
      importDraft.confirmedFreeDays,
      importDraft.reconcileMarksMode
    );
    setImportDraft({ ...importDraft, resolvedSubjectsMap: nextMap, plan: nextPlan });
  };

  const handleResolveDraftMeeting = async (
    incomingIndex: number,
    targetSlotId: number | 'new'
  ) => {
    if (!importDraft) return;
    const nextMap = { ...importDraft.resolvedMeetingsMap, [incomingIndex]: targetSlotId };
    const nextPlan = await buildImportPlanForDraft(
      importDraft.data,
      importDraft.submit,
      importDraft.resolvedSubjectsMap,
      nextMap,
      importDraft.confirmedFreeDays,
      importDraft.reconcileMarksMode
    );
    setImportDraft({ ...importDraft, resolvedMeetingsMap: nextMap, plan: nextPlan });
  };

  const handleConfirmDraftFreeDay = async (day: ValidWeekday) => {
    if (!importDraft) return;
    const nextDays = importDraft.confirmedFreeDays.includes(day)
      ? importDraft.confirmedFreeDays
      : [...importDraft.confirmedFreeDays, day];
    const nextPlan = await buildImportPlanForDraft(
      importDraft.data,
      importDraft.submit,
      importDraft.resolvedSubjectsMap,
      importDraft.resolvedMeetingsMap,
      nextDays,
      importDraft.reconcileMarksMode
    );
    setImportDraft({ ...importDraft, confirmedFreeDays: nextDays, plan: nextPlan });
  };

  const handleSelectReconcileMarks = async (mode: ReconcileMarksMode) => {
    if (!importDraft) return;
    const nextPlan = await buildImportPlanForDraft(
      importDraft.data,
      importDraft.submit,
      importDraft.resolvedSubjectsMap,
      importDraft.resolvedMeetingsMap,
      importDraft.confirmedFreeDays,
      mode
    );
    setImportDraft({ ...importDraft, reconcileMarksMode: mode, plan: nextPlan });
  };

  const handleSwitchDraftToMerge = async () => {
    if (!importDraft) return;
    const nextSubmit: PlannedImportSubmit = { ...importDraft.submit, mode: 'merge' };
    const nextPlan = await buildImportPlanForDraft(
      importDraft.data,
      nextSubmit,
      importDraft.resolvedSubjectsMap,
      importDraft.resolvedMeetingsMap,
      importDraft.confirmedFreeDays,
      importDraft.reconcileMarksMode
    );
    setImportDraft({ ...importDraft, submit: nextSubmit, plan: nextPlan });
  };

  const handleConfirmImportPlan = async () => {
    if (!importDraft) return;
    try {
      const res = await revalidateAndApplyTimetableImport(
        db,
        {
          data: importDraft.data,
          mode: importDraft.submit.mode,
          scope: {
            type: importDraft.submit.effectiveFrom ? 'from_date' : 'whole_semester',
            effectiveFrom: importDraft.submit.effectiveFrom,
            effectiveTo: null,
          },
          supersedeFuture: importDraft.submit.supersedeFuture,
          resolvedSubjectsMap: importDraft.resolvedSubjectsMap,
          resolvedMeetingsMap: importDraft.resolvedMeetingsMap,
          confirmedFreeDays: importDraft.confirmedFreeDays,
          reconcileMarksMode: importDraft.reconcileMarksMode,
        },
        importDraft.plan
      );
      setImportDraft(null);
      await loadData();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        'Timetable Updated',
        `Kept ${res.keptSessions}, added ${res.addedSessions}, moved ${res.movedSessions}, retired ${res.retiredSessions}.`
      );
    } catch (err) {
      if (err instanceof PlanStaleError) {
        setImportDraft({ ...importDraft, plan: err.freshPlan });
        Alert.alert('Plan Changed — Review Updates', err.message);
        return;
      }
      Alert.alert('Import Failed', err instanceof Error ? err.message : 'Unable to save plan.');
    }
  };

  const handleExportCsv = async (kind: 'subjects' | 'entire') => {
    if (exportingKind) return;
    setExportingKind(kind);
    try {
      await runCsvExportWithFeedback(db, kind);
    } finally {
      setExportingKind(null);
    }
  };

  const handleResetAll = () => {
    Alert.alert(
      '⚠️ Reset All Data',
      'This will permanently delete ALL your data — timetable, subjects, and attendance records. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset Everything',
          style: 'destructive',
          onPress: () => {
            Alert.alert(
              'Are you absolutely sure?',
              'Last chance. All data will be permanently lost.',
              [
                { text: 'Keep Data', style: 'cancel' },
                {
                  text: 'Yes, Reset',
                  style: 'destructive',
                  onPress: async () => {
                    try {
                      await resetAllData(db);
                      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
                      setComplete(false);
                    } catch {
                      Alert.alert(
                        'Reset Failed',
                        'Could not reset all data. Your previous data has been kept intact.'
                      );
                    }
                  },
                },
              ]
            );
          },
        },
      ]
    );
  };

  const today = formatDate(new Date());
  const currentActiveSlots = slots.filter(
    (s) => (!s.effective_from || s.effective_from <= today) && (!s.effective_to || s.effective_to >= today)
  );
  const laterPlannedCount = slots.filter((s) => s.effective_from && s.effective_from > today).length;
  const conflictCount = slots.filter((s) => (s.needs_resolution ?? 0) === 1).length;

  return (
    <View style={styles.container}>
      <Text accessibilityRole="header" style={[styles.headerTitle, { paddingTop: insets.top + 16 }]}>
        Settings<Text style={{ color: Colors.brand }}>.</Text>
      </Text>

      <ScrollView
        style={styles.content}
        contentContainerStyle={[styles.contentInner, { paddingBottom: 40 + insets.bottom }]}
        showsVerticalScrollIndicator={false}
      >
        {/* Calculation Mode */}
        <Text style={styles.sectionLabel}>ATTENDANCE</Text>
        <TouchableOpacity style={styles.settingCard} onPress={handleModeToggle}>
          <View style={styles.settingInfo}>
            <Ionicons name="stats-chart-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                {prefs?.calculation_mode === 'aggregate' ? 'Aggregate' : 'Per Subject'}
              </Text>
              <Text style={styles.settingSubtitle}>Switch how attendance is calculated</Text>
            </View>
          </View>
          <Ionicons name="swap-horizontal" size={21} color={Colors.brand} />
        </TouchableOpacity>

        {/* Semester Start */}
        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => setShowDatePicker(!showDatePicker)}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="calendar-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                {prefs?.semester_start
                  ? formatDateDisplay(parseDate(prefs.semester_start))
                  : 'Not set'}
              </Text>
              <Text style={styles.settingSubtitle}>Semester start</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        {showDatePicker && (
          <View style={styles.pickerContainer}>
            <DateTimePicker
              value={prefs?.semester_start ? parseDate(prefs.semester_start) : new Date()}
              mode="date"
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              onValueChange={handleDateChange}
              onDismiss={() => {
                if (Platform.OS === 'android') setShowDatePicker(false);
              }}
              maximumDate={new Date()}
              themeVariant="dark"
            />
          </View>
        )}

        {/* Semester End */}
        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => setShowEndPicker(!showEndPicker)}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="calendar-outline" size={20} color={Colors.brand} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                {prefs?.semester_end
                  ? formatDateDisplay(parseDate(prefs.semester_end))
                  : 'Not set'}
              </Text>
              <Text style={styles.settingSubtitle}>Semester end</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        {showEndPicker && (
          <View style={styles.pickerContainer}>
            <DateTimePicker
              value={prefs?.semester_end ? parseDate(prefs.semester_end) : new Date()}
              mode="date"
              display={Platform.OS === 'ios' ? 'spinner' : 'default'}
              onValueChange={handleEndDateChange}
              onDismiss={() => {
                if (Platform.OS === 'android') setShowEndPicker(false);
              }}
              minimumDate={prefs?.semester_start ? parseDate(prefs.semester_start) : undefined}
              themeVariant="dark"
            />
          </View>
        )}

        {/* Navigation Section */}
        <Text style={styles.sectionLabel}>MANAGEMENT</Text>
        
        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => router.push('/manage-exams')}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="alert-circle-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Exam Phases</Text>
              <Text style={styles.settingSubtitle}>Pause attendance during exams</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.settingCard, { marginTop: Spacing.sm }]}
          onPress={() => router.push('/manage-subjects')}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="book-outline" size={20} color={Colors.brand} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Manage Subjects</Text>
              <Text style={styles.settingSubtitle}>Edit class counts and view history</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        {/* Timetable */}
        <Text style={styles.sectionLabel}>
          TIMETABLE ({currentActiveSlots.length} active{laterPlannedCount > 0 ? `, ${laterPlannedCount} future` : ''})
        </Text>

        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => router.push('/manage-timings')}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="time-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Period Timings & Shift All</Text>
              <Text style={styles.settingSubtitle}>Edit period clock times, templates & bulk shifts</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => router.push('/manage-schedule')}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="grid-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Weekly Schedule</Text>
              <Text style={styles.settingSubtitle}>
                Add, move, edit times, resolve overlaps & view history ({subjects.length} subjects)
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        {conflictCount > 0 && (
          <TouchableOpacity
            style={styles.conflictBanner}
            onPress={() => router.push('/manage-schedule')}
          >
            <Ionicons name="warning-outline" size={18} color={Colors.amber} />
            <Text style={styles.conflictBannerText}>
              {conflictCount} schedule revision(s) need timing/overlap resolution in Weekly Schedule.
            </Text>
            <Ionicons name="chevron-forward" size={16} color={Colors.amber} />
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.importButton}
          onPress={() => setShowJsonModal(true)}
        >
          <Ionicons name="sparkles" size={18} color={Colors.amber} />
          <Text style={styles.importButtonText}>Import timetable JSON</Text>
        </TouchableOpacity>

        {/* Data Export */}
        <Text style={styles.sectionLabel}>DATA EXPORT</Text>

        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => handleExportCsv('subjects')}
          disabled={exportingKind !== null}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="document-text-outline" size={20} color={Colors.accent} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                {exportingKind === 'subjects' ? 'Exporting Subjects...' : 'Export All Subjects (CSV)'}
              </Text>
              <Text style={styles.settingSubtitle}>
                Summary stats & complete daily class log for all subjects
              </Text>
            </View>
          </View>
          <Ionicons name="share-outline" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => handleExportCsv('entire')}
          disabled={exportingKind !== null}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="download-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                {exportingKind === 'entire' ? 'Exporting Entire Data...' : 'Export Entire Data (CSV)'}
              </Text>
              <Text style={styles.settingSubtitle}>
                Preferences, timetable, exams, exceptions & full class log
              </Text>
            </View>
          </View>
          <Ionicons name="share-outline" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        {/* Danger Zone */}
        <Text style={[styles.sectionLabel, { color: Colors.danger, marginTop: Spacing['2xl'] }]}>
          DANGER ZONE
        </Text>
        <TouchableOpacity style={styles.dangerButton} onPress={handleResetAll}>
          <Ionicons name="nuclear-outline" size={20} color={Colors.danger} />
          <Text style={styles.dangerButtonText}>Reset All Data</Text>
        </TouchableOpacity>

        <View style={styles.versionInfo}>
          <Logo size={24} />
          <Text style={styles.versionText}>The 75 Project v2</Text>
          <Text style={styles.versionSubtext}>MIT License • Built for JNTUH students</Text>
        </View>
      </ScrollView>

      <JsonPasteModal
        visible={showJsonModal}
        onClose={() => setShowJsonModal(false)}
        onImport={handleJsonImport}
        allowReplace
        semesterStart={prefs?.semester_start}
        semesterEnd={prefs?.semester_end}
        laterPlannedCount={laterPlannedCount}
        onImportPlanned={(payload) => void handlePlannedImportSubmit(payload)}
      />

      <ImportReviewModal
        visible={importDraft !== null}
        plan={importDraft?.plan ?? null}
        onResolveSubject={(k, c) => void handleResolveDraftSubject(k, c)}
        onResolveMeeting={(idx, t) => void handleResolveDraftMeeting(idx, t)}
        onConfirmFreeDay={(d) => void handleConfirmDraftFreeDay(d)}
        onSelectReconcileMarks={(m) => void handleSelectReconcileMarks(m)}
        onSwitchToMerge={() => void handleSwitchDraftToMerge()}
        onConfirm={() => void handleConfirmImportPlan()}
        onCancel={() => setImportDraft(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.dark.bg,
  },
  headerTitle: {
    paddingHorizontal: 20, paddingBottom: 12,
    color: Colors.dark.text, fontSize: 42, fontWeight: '800', letterSpacing: -2,
  },
  content: {
    flex: 1,
  },
  contentInner: {
    paddingHorizontal: Spacing.lg,
  },
  sectionLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.brand,
    letterSpacing: Typography.letterSpacing.widest,
    marginBottom: Spacing.md,
    marginTop: Spacing.xl,
  },
  settingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.base,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    marginBottom: Spacing.sm,
  },
  settingInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    flex: 1,
  },
  settingTextContainer: {
    flex: 1,
  },
  settingTitle: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  settingSubtitle: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 1,
  },
  pickerContainer: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    marginBottom: Spacing.md,
    overflow: 'hidden',
  },
  subjectCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    paddingHorizontal: Spacing.base,
    paddingVertical: Spacing.md,
    marginBottom: Spacing.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  subjectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  subjectName: {
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    flex: 1,
  },
  subjectActions: {
    flexDirection: 'row',
    gap: Spacing.base,
    alignItems: 'center',
  },
  manualAdjustments: {
    flexDirection: 'row',
    gap: Spacing.md,
    marginTop: 4,
  },
  manualStat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  manualStatLabel: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
  },
  manualStatValue: {
    fontSize: Typography.size.sm,
    color: Colors.dark.text,
    fontWeight: Typography.weight.semibold,
    minWidth: 20,
    textAlign: 'center',
  },
  editRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  editInput: {
    flex: 1,
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    paddingVertical: 4,
    paddingHorizontal: Spacing.sm,
  },
  addSubjectRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
    marginBottom: Spacing.base,
  },
  addSubjectInput: {
    flex: 1,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.base,
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  addSubjectButton: {
    width: 44,
    height: 44,
    borderRadius: BorderRadius.md,
    backgroundColor: Colors.amber,
    alignItems: 'center',
    justifyContent: 'center',
  },
  importButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: Spacing.md,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.amber,
    marginBottom: Spacing.sm,
  },
  importButtonText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.medium,
    color: Colors.amber,
  },
  conflictBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderWidth: 1,
    borderColor: Colors.amber,
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    marginBottom: Spacing.sm,
  },
  conflictBannerText: {
    flex: 1,
    fontSize: Typography.size.xs,
    color: Colors.amber,
  },
  dangerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: Spacing.base,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.danger,
    backgroundColor: Colors.dangerBg,
  },
  dangerButtonText: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.medium,
    color: Colors.danger,
  },
  versionInfo: {
    alignItems: 'center',
    gap: 6,
    marginTop: Spacing['3xl'],
    paddingTop: Spacing.xl,
  },
  versionText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.medium,
    color: Colors.dark.textMuted,
  },
  versionSubtext: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
  },
});
