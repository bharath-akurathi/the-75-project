/**
 * The 75 Project — Period Timings & Shift All Screen
 * Settings → Period Timings: edit/insert/remove period templates, copy across days,
 * optionally apply template changes to existing classes, or shift all periods by +/- minutes.
 */

import React, { useCallback, useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import {
  applyShiftAllPeriods,
  copyPeriodTimingsToDays,
  countSlotsReferencingPeriod,
  getAllPeriodTimings,
  getAllSlots,
  getPreferences,
  savePeriodTimingsTemplate,
  type TimetableSlotWithSubject,
} from '@/database/queries';
import {
  PeriodTimingsEditor,
  type EditablePeriodRow,
} from '@/components/PeriodTimingsEditor';
import { DateScopePicker } from '@/components/DateScopePicker';
import { validateShiftAllPeriods } from '@/services/conflictResolver';
import { resolveScopeDates, type EditScopeType, type ScheduleRevision } from '@/services/scheduleEngine';
import { formatDate, validatePeriodTimings } from '@/utils/dateHelpers';
import { formatMinutesRange, VALID_WEEKDAYS } from '@/utils/timeHelpers';
import { Colors } from '@/theme/colors';
import { BorderRadius, Spacing } from '@/theme/spacing';
import { Typography } from '@/theme/typography';

const FALLBACK_TIMINGS: EditablePeriodRow[] = [
  { period_num: 1, start_time: '10:00', end_time: '11:30' },
  { period_num: 2, start_time: '11:30', end_time: '13:00' },
  { period_num: 3, start_time: '14:00', end_time: '15:30' },
  { period_num: 4, start_time: '15:30', end_time: '17:00' },
];

export default function ManageTimingsScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();

  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [periods, setPeriods] = useState<EditablePeriodRow[]>(FALLBACK_TIMINGS);
  const [applyToClasses, setApplyToClasses] = useState(false);
  const [scopeType, setScopeType] = useState<EditScopeType>('from_today');
  const [customStart, setCustomStart] = useState(() => formatDate(new Date()));
  const [customEnd, setCustomEnd] = useState(() => formatDate(new Date()));
  const [semesterStart, setSemesterStart] = useState('');
  const [semesterEnd, setSemesterEnd] = useState('');
  const [allSlots, setAllSlots] = useState<TimetableSlotWithSubject[]>([]);
  const [saving, setSaving] = useState(false);

  // Shift All state
  const [shiftDays, setShiftDays] = useState<string[]>([...VALID_WEEKDAYS]);
  const [shiftDeltaText, setShiftDeltaText] = useState('30');
  const [shiftScopeType, setShiftScopeType] = useState<EditScopeType>('from_today');
  const [shiftStart, setShiftStart] = useState(() => formatDate(new Date()));
  const [shiftEnd, setShiftEnd] = useState(() => formatDate(new Date()));

  const loadTimings = useCallback(
    async (day: string | null) => {
      const [timings, slots, prefs] = await Promise.all([
        getAllPeriodTimings(db, day),
        getAllSlots(db),
        getPreferences(db),
      ]);
      setAllSlots(slots);
      setSemesterStart(prefs.semester_start);
      setSemesterEnd(prefs.semester_end);
      if (timings.length > 0) {
        setPeriods(
          timings.map((t) => ({
            period_num: t.period_num,
            start_time: t.start_time,
            end_time: t.end_time,
          }))
        );
      } else {
        setPeriods(FALLBACK_TIMINGS);
      }
    },
    [db]
  );

  useFocusEffect(
    useCallback(() => {
      void loadTimings(selectedDay);
    }, [loadTimings, selectedDay])
  );

  const handleSelectDay = (day: string | null) => {
    setSelectedDay(day);
    void loadTimings(day);
  };

  const handleSaveTemplate = async () => {
    const check = validatePeriodTimings(periods);
    if (!check.valid) {
      Alert.alert('Invalid Timings', check.error || 'Fix timing errors before saving.');
      return;
    }

    let scope = { effectiveFrom: null as string | null, effectiveTo: null as string | null };
    if (applyToClasses) {
      try {
        scope = resolveScopeDates(scopeType, formatDate(new Date()), customStart, customEnd);
      } catch (err: unknown) {
        Alert.alert('Invalid Scope', err instanceof Error ? err.message : 'Check scope dates.');
        return;
      }
    }

    setSaving(true);
    try {
      const res = await savePeriodTimingsTemplate(db, periods, selectedDay, {
        applyToExistingClasses: applyToClasses,
        effectiveFrom: scope.effectiveFrom,
        effectiveTo: scope.effectiveTo,
      });
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await loadTimings(selectedDay);
      Alert.alert(
        'Saved',
        applyToClasses
          ? `Period timings saved and applied to ${res.updatedClasses} class(es).`
          : 'Period timing template saved.'
      );
    } catch (error) {
      Alert.alert('Could not save timings', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleCopyToWeekdays = async () => {
    const check = validatePeriodTimings(periods);
    if (!check.valid) {
      Alert.alert('Invalid Timings', check.error || 'Fix timing errors before copying.');
      return;
    }
    Alert.alert(
      'Copy to All Weekdays',
      'Overwrite Monday–Saturday period templates with these timings?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Copy',
          onPress: async () => {
            await copyPeriodTimingsToDays(db, periods, [...VALID_WEEKDAYS]);
            await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            Alert.alert('Copied', 'Templates updated for Monday through Saturday.');
          },
        },
      ]
    );
  };

  const parsedDelta = Number(shiftDeltaText.trim());
  const { shiftScope, shiftScopeError } = (() => {
    try {
      return {
        shiftScope: resolveScopeDates(shiftScopeType, formatDate(new Date()), shiftStart, shiftEnd),
        shiftScopeError: null as string | null,
      };
    } catch (err: unknown) {
      return {
        shiftScope: null,
        shiftScopeError: err instanceof Error ? err.message : 'Invalid shift date scope.',
      };
    }
  })();

  const asRevisions: ScheduleRevision[] = allSlots.map((s) => ({
    ...s,
    class_id: s.class_id || `legacy_${s.id}`,
    subject_type: s.subject_type === 'lab' ? 'lab' : 'theory',
    start_minute: s.start_minute ?? null,
    end_minute: s.end_minute ?? null,
    attendance_units: s.attendance_units ?? 1,
    needs_resolution: s.needs_resolution ?? 0,
  }));

  const shiftPlan =
    !shiftScopeError && shiftScope && Number.isInteger(parsedDelta) && parsedDelta !== 0
      ? validateShiftAllPeriods({
          weekdays: shiftDays,
          effectiveFrom: shiftScope.effectiveFrom,
          effectiveTo: shiftScope.effectiveTo,
          deltaMinutes: parsedDelta,
          allRevisions: asRevisions,
        })
      : null;

  const toggleShiftDay = (day: string) => {
    setShiftDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]
    );
  };

  const handleApplyShift = async () => {
    if (shiftScopeError || !shiftScope || !shiftPlan || !shiftPlan.valid) {
      Alert.alert(
        'Cannot Shift',
        shiftScopeError ||
          shiftPlan?.boundaryErrors[0] ||
          (shiftPlan?.conflicts.length ? 'Resolve overlapping conflicts first.' : 'Enter a valid non-zero minute offset.')
      );
      return;
    }

    Alert.alert(
      'Confirm Shift All Periods',
      `Shift ${shiftPlan.updates.length} class(es) by ${parsedDelta > 0 ? `+${parsedDelta}` : parsedDelta} minutes?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Apply Shift',
          onPress: async () => {
            try {
              const count = await applyShiftAllPeriods(db, shiftPlan, shiftScope);
              await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              await loadTimings(selectedDay);
              Alert.alert('Shifted', `Updated ${count} scheduled class(es).`);
            } catch (err: unknown) {
              Alert.alert('Shift Failed', err instanceof Error ? err.message : 'Unable to apply shift.');
            }
          },
        },
      ]
    );
  };

  return (
    <View style={[styles.container, { paddingTop: Math.max(insets.top, 20) }]}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn}>
          <Ionicons name="chevron-back" size={24} color={Colors.dark.text} />
        </TouchableOpacity>
        <Text style={styles.title}>Period Timings</Text>
        <TouchableOpacity onPress={() => void loadTimings(selectedDay)} style={styles.discardBtn}>
          <Text style={styles.discardText}>Reset</Text>
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Template Schedule</Text>
          <Text style={styles.cardDesc}>
            Configure default or weekday-specific periods. Removing a template will not delete existing class times.
          </Text>

          <PeriodTimingsEditor
            periods={periods}
            onChange={setPeriods}
            selectedDay={selectedDay}
            onSelectDay={handleSelectDay}
            onCopyToWeekdays={() => void handleCopyToWeekdays()}
            checkDeleteImpact={(pNum) => countSlotsReferencingPeriod(db, pNum, selectedDay)}
            showDayTemplates
          />

          <TouchableOpacity
            style={styles.toggleRow}
            onPress={() => setApplyToClasses((v) => !v)}
          >
            <Ionicons
              name={applyToClasses ? 'checkbox' : 'square-outline'}
              size={20}
              color={applyToClasses ? Colors.brand : Colors.dark.textMuted}
            />
            <Text style={styles.toggleText}>
              Also update existing classes using matching period numbers
            </Text>
          </TouchableOpacity>

          {applyToClasses && (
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
          )}

          <TouchableOpacity
            style={[styles.primaryBtn, saving && { opacity: 0.5 }]}
            disabled={saving}
            onPress={() => void handleSaveTemplate()}
          >
            <Text style={styles.primaryBtnText}>
              {saving ? 'Saving...' : 'Save Period Timings'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Shift All Periods */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Shift All Periods</Text>
          <Text style={styles.cardDesc}>
            Move scheduled classes earlier or later by a signed number of minutes while preserving durations and gaps.
          </Text>

          <Text style={styles.subLabel}>WEEKDAYS</Text>
          <View style={styles.dayChipRow}>
            {VALID_WEEKDAYS.map((day) => {
              const active = shiftDays.includes(day);
              return (
                <TouchableOpacity
                  key={day}
                  style={[styles.dayChip, active && styles.dayChipActive]}
                  onPress={() => toggleShiftDay(day)}
                >
                  <Text style={[styles.dayChipText, active && styles.dayChipTextActive]}>
                    {day.slice(0, 3)}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <DateScopePicker
            scopeType={shiftScopeType}
            customStart={shiftStart}
            customEnd={shiftEnd}
            onChangeScopeType={setShiftScopeType}
            onChangeCustomStart={setShiftStart}
            onChangeCustomEnd={setShiftEnd}
            semesterStart={semesterStart}
            semesterEnd={semesterEnd}
          />

          <Text style={styles.subLabel}>SIGNED OFFSET (MINUTES)</Text>
          <View style={styles.offsetRow}>
            {['-30', '-15', '+15', '+30'].map((preset) => (
              <TouchableOpacity
                key={preset}
                style={styles.presetChip}
                onPress={() => setShiftDeltaText(preset.replace('+', ''))}
              >
                <Text style={styles.presetText}>{preset}m</Text>
              </TouchableOpacity>
            ))}
            <TextInput
              style={styles.offsetInput}
              value={shiftDeltaText}
              onChangeText={setShiftDeltaText}
              keyboardType="numbers-and-punctuation"
              placeholder="30"
              placeholderTextColor={Colors.dark.textMuted}
            />
          </View>

          {shiftScopeError && (
            <View style={styles.warnBox}>
              <Text style={styles.warnText}>• {shiftScopeError}</Text>
            </View>
          )}

          {shiftPlan && shiftPlan.boundaryErrors.length > 0 && (
            <View style={styles.warnBox}>
              {shiftPlan.boundaryErrors.map((err, i) => (
                <Text key={i} style={styles.warnText}>
                  • {err}
                </Text>
              ))}
            </View>
          )}

          {shiftPlan && shiftPlan.conflicts.length > 0 && (
            <View style={styles.warnBox}>
              {shiftPlan.conflicts.map((c, i) => (
                <Text key={i} style={styles.warnText}>
                  • {c.movedRevision.day_of_week} {c.movedRevision.subject_name} ({formatMinutesRange(c.newStartMinute, c.newEndMinute)}) overlaps {c.conflict.existingRevision.subject_name}
                </Text>
              ))}
            </View>
          )}

          {shiftPlan && shiftPlan.valid && (
            <View style={styles.previewBox}>
              <Text style={styles.previewTitle}>
                Preview: {shiftPlan.updates.length} class(es) will shift
              </Text>
              {shiftPlan.updates.slice(0, 4).map((u) => (
                <Text key={u.revision.id} style={styles.previewLine}>
                  {u.revision.day_of_week.slice(0, 3)} · {u.revision.subject_name}:{' '}
                  {formatMinutesRange(u.revision.start_minute, u.revision.end_minute)} →{' '}
                  {formatMinutesRange(u.newStartMinute, u.newEndMinute)}
                </Text>
              ))}
              {shiftPlan.updates.length > 4 && (
                <Text style={styles.previewMore}>+{shiftPlan.updates.length - 4} more...</Text>
              )}
            </View>
          )}

          <TouchableOpacity
            style={[styles.secondaryBtn, (!shiftPlan || !shiftPlan.valid) && { opacity: 0.45 }]}
            disabled={!shiftPlan || !shiftPlan.valid}
            onPress={() => void handleApplyShift()}
          >
            <Text style={styles.secondaryBtnText}>Apply Time Shift</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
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
  discardBtn: { padding: 4 },
  discardText: { fontSize: Typography.size.sm, color: Colors.dark.textSecondary },
  scroll: { flex: 1 },
  scrollContent: { padding: Spacing.lg, gap: Spacing.lg, paddingBottom: 48 },
  card: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.lg,
    gap: Spacing.md,
  },
  cardTitle: { fontSize: Typography.size.md, fontWeight: Typography.weight.bold, color: Colors.dark.text },
  cardDesc: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary, lineHeight: 18 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingTop: 4 },
  toggleText: { flex: 1, fontSize: Typography.size.xs, color: Colors.dark.text },
  primaryBtn: {
    backgroundColor: Colors.brand,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    alignItems: 'center',
  },
  primaryBtnText: { fontSize: Typography.size.base, fontWeight: Typography.weight.bold, color: '#FFFFFF' },
  subLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.textMuted,
    letterSpacing: Typography.letterSpacing.wider,
  },
  dayChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  dayChip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  dayChipActive: { backgroundColor: Colors.brandWash, borderColor: Colors.brand },
  dayChipText: { fontSize: Typography.size.xs, color: Colors.dark.textSecondary, fontWeight: Typography.weight.semibold },
  dayChipTextActive: { color: Colors.brand },
  offsetRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  presetChip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 8,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  presetText: { fontSize: Typography.size.xs, color: Colors.dark.text, fontWeight: Typography.weight.semibold },
  offsetInput: {
    flex: 1,
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 7,
    color: Colors.dark.text,
    fontFamily: Typography.fontFamily.mono,
    textAlign: 'center',
  },
  warnBox: {
    backgroundColor: Colors.dangerBg,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
    gap: 4,
  },
  warnText: { fontSize: Typography.size.xs, color: Colors.danger },
  previewBox: {
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
    gap: 4,
  },
  previewTitle: { fontSize: Typography.size.xs, fontWeight: Typography.weight.bold, color: Colors.accent },
  previewLine: { fontSize: 11, color: Colors.dark.textSecondary },
  previewMore: { fontSize: 11, color: Colors.dark.textMuted },
  secondaryBtn: {
    backgroundColor: Colors.brandWash,
    borderWidth: 1,
    borderColor: Colors.brand,
    borderRadius: BorderRadius.md,
    paddingVertical: Spacing.md,
    alignItems: 'center',
  },
  secondaryBtnText: { fontSize: Typography.size.base, fontWeight: Typography.weight.bold, color: Colors.brand },
});
