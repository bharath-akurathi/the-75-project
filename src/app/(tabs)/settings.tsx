/**
 * The 75 Project — Settings Screen (v3)
 * Account/Guest controls, Class Groups & Evidence links, Appearance toggle,
 * Calculation Mode, Semester Dates, Versioned Schedule Management, CSV Exports, & Reset.
 */

import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Alert,
  TextInput,
  Platform,
} from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';
import { useRouter, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import DateTimePicker from '@react-native-community/datetimepicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@/lib/auth/AuthContext';
import { useTheme } from '@/lib/theme/ThemeContext';
import {
  getPreferences,
  setCalculationMode,
  setSemesterStart as setSemesterStartDB,
  getAllSubjects,
  getActiveSlots,
  addSubject,
  addSlot,
  deleteSlotWholeSemester,
  deleteSlotProspective,
  resolveSlotConflict,
  importTimetableData,
  SlotConflictError,
  resetAllData,
  setSemesterEnd as setSemesterEndDB,
  type Subject,
  type TimetableSlotWithSubject,
  type UserPreferences,
} from '@/lib/database/queries';
import { JsonPasteModal } from '@/components/JsonPasteModal';
import { validateTimetableJson } from '@/utils/jsonValidator';
import { formatDate, formatDateDisplay, parseDate } from '@/utils/dateHelpers';
import { runCsvExportWithFeedback } from '@/utils/exportService';
import { Logo } from '@/components/Logo';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export default function SettingsScreen() {
  const { user, signOut } = useAuth();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const db = useSQLiteContext();
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const [prefs, setPrefs] = useState<UserPreferences | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [slots, setSlots] = useState<TimetableSlotWithSubject[]>([]);
  const [showJsonModal, setShowJsonModal] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showEndPicker, setShowEndPicker] = useState(false);

  // Timetable editing & scope state
  const [showAddSlot, setShowAddSlot] = useState(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [scheduleEditScope, setScheduleEditScope] = useState<'prospective' | 'retrospective'>('prospective');
  const [addSlotDay, setAddSlotDay] = useState('Monday');
  const [addSlotPeriod, setAddSlotPeriod] = useState('');
  const [addSlotSubjectName, setAddSlotSubjectName] = useState('');
  const [exportingKind, setExportingKind] = useState<'subjects' | 'entire' | null>(null);

  const loadData = useCallback(async () => {
    const [p, s, sl] = await Promise.all([
      getPreferences(db),
      getAllSubjects(db),
      getActiveSlots(db),
    ]);
    setPrefs(p);
    setSubjects(s);
    setSlots(sl);
  }, [db]);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  const formatPeriodRangeLabel = (periodNum: number, endPeriodNum?: number | null) =>
    endPeriodNum && endPeriodNum > periodNum ? `P${periodNum}-${endPeriodNum}` : `P${periodNum}`;

  const handleModeToggle = async () => {
    if (!prefs) return;
    const newMode = prefs.calculation_mode === 'aggregate' ? 'per_subject' : 'aggregate';
    await setCalculationMode(db, newMode);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await loadData();
  };

  const handleThemeCycle = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const next = themeMode === 'dark' ? 'light' : themeMode === 'light' ? 'system' : 'dark';
    setThemeMode(next);
  };

  const handleSignOut = () => {
    Alert.alert('Sign Out', 'Sign out of your account on this device?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: async () => {
          await signOut();
          router.replace('/(auth)/welcome');
        },
      },
    ]);
  };

  const handleDateChange = async (_event: unknown, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowDatePicker(false);
    if (selectedDate) {
      const nextStart = formatDate(selectedDate);
      if (prefs?.semester_end && nextStart > prefs.semester_end) {
        Alert.alert('Invalid Date', 'Semester start date cannot be after end date.');
        return;
      }
      await setSemesterStartDB(db, nextStart);
      await loadData();
    }
  };

  const handleEndDateChange = async (_event: unknown, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowEndPicker(false);
    if (selectedDate) {
      const nextEnd = formatDate(selectedDate);
      if (prefs?.semester_start && nextEnd < prefs.semester_start) {
        Alert.alert('Invalid Date', 'Semester end date cannot be before start date.');
        return;
      }
      await setSemesterEndDB(db, nextEnd);
      await loadData();
    }
  };

  const handleResolveConflict = (slot: TimetableSlotWithSubject) => {
    const periodLabel = formatPeriodRangeLabel(slot.period_num, slot.end_period_num);
    Alert.alert(
      'Resolve Schedule Conflict',
      `Keep ${slot.subject_name} on ${slot.day_of_week} ${periodLabel} and remove overlapping conflicting subject(s)?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'From Today Onward',
          onPress: async () => {
            await resolveSlotConflict(db, slot.id, 'prospective', formatDate(new Date()));
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            await loadData();
          },
        },
        {
          text: 'Whole Semester',
          style: 'destructive',
          onPress: async () => {
            await resolveSlotConflict(db, slot.id, 'retrospective');
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            await loadData();
          },
        },
      ]
    );
  };

  const handleDeleteSlot = (slot: TimetableSlotWithSubject) => {
    const periodLabel = formatPeriodRangeLabel(slot.period_num, slot.end_period_num);
    Alert.alert(
      'Remove Weekly Slot',
      `Remove ${slot.subject_name} (${slot.day_of_week} ${periodLabel}) from your schedule?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'From Today Onward',
          onPress: async () => {
            await deleteSlotProspective(db, slot.id, formatDate(new Date()));
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            await loadData();
          },
        },
        {
          text: 'Whole Semester',
          style: 'destructive',
          onPress: async () => {
            await deleteSlotWholeSemester(db, slot.id);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            await loadData();
          },
        },
      ]
    );
  };

  const handleAddSlot = async () => {
    const trimmedName = addSlotSubjectName.trim();
    const trimmedPeriod = addSlotPeriod.trim();
    if (!trimmedName || !trimmedPeriod) {
      Alert.alert('Incomplete', 'Select or enter a subject and a period number.');
      return;
    }
    if (!/^\d+$/.test(trimmedPeriod)) {
      Alert.alert('Invalid', 'Period must be a positive whole number.');
      return;
    }
    const periodNum = Number(trimmedPeriod);
    if (!Number.isInteger(periodNum) || periodNum < 1) {
      Alert.alert('Invalid', 'Period must be a positive whole number.');
      return;
    }

    const resolveOrCreateSubject = async (): Promise<string> => {
      const latestSubjects = await getAllSubjects(db);
      const existing = latestSubjects.find(
        (s) => s.name.toLowerCase() === trimmedName.toLowerCase()
      );
      if (existing) return existing.id;
      const isLab = trimmedName.toLowerCase().includes('lab');
      return addSubject(db, trimmedName, isLab ? 'lab' : 'theory');
    };

    const today = formatDate(new Date());
    const effectiveFrom = scheduleEditScope === 'prospective' ? today : null;

    try {
      const subjectId = await resolveOrCreateSubject();
      await addSlot(db, addSlotDay, periodNum, subjectId, { effectiveFrom });
      setAddSlotPeriod('');
      setAddSlotSubjectName('');
      setShowSchedule(true);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      await loadData();
    } catch (error) {
      if (error instanceof SlotConflictError) {
        const conflictLabel = formatPeriodRangeLabel(error.periodNum, error.endPeriodNum);
        Alert.alert(
          'Period Conflict',
          `${error.day} ${conflictLabel} overlaps with ${error.existingSubjectName}. Replace it?`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'From Today Onward',
              onPress: async () => {
                const sid = await resolveOrCreateSubject();
                await addSlot(db, addSlotDay, periodNum, sid, {
                  effectiveFrom: today,
                  onConflict: 'replace_prospective',
                });
                setAddSlotPeriod('');
                setAddSlotSubjectName('');
                setShowSchedule(true);
                await loadData();
              },
            },
            {
              text: 'Whole Semester',
              style: 'destructive',
              onPress: async () => {
                const sid = await resolveOrCreateSubject();
                await addSlot(db, addSlotDay, periodNum, sid, {
                  effectiveFrom: null,
                  onConflict: 'replace_retrospective',
                });
                setAddSlotPeriod('');
                setAddSlotSubjectName('');
                setShowSchedule(true);
                await loadData();
              },
            },
          ]
        );
        return;
      }
      Alert.alert('Error', 'Failed to add slot.');
    }
  };

  const handleJsonImport = async (jsonString: string) => {
    const result = validateTimetableJson(jsonString);
    if (!result.valid || !result.data) {
      Alert.alert('Invalid JSON', result.error || 'Unknown error');
      return;
    }

    const parsedData = result.data;
    const today = formatDate(new Date());
    const effectiveFrom = scheduleEditScope === 'prospective' ? today : null;

    const finishImport = async (res: Awaited<ReturnType<typeof importTimetableData>>) => {
      setShowJsonModal(false);
      setShowSchedule(true);
      await loadData();
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      Alert.alert(
        'Success!',
        `Added ${res.addedSlots} slot(s) (${res.replacedSlots} replaced, ${res.skippedDuplicates} unchanged).`
      );
    };

    try {
      const importRes = await importTimetableData(db, parsedData, {
        effectiveFrom,
        onConflict: 'fail',
      });

      if (importRes.conflicts.length > 0) {
        const preview = importRes.conflicts
          .slice(0, 3)
          .map((c) => {
            const incomingLabel = formatPeriodRangeLabel(c.periodNum, c.endPeriodNum);
            return `${c.day} ${incomingLabel}: ${c.existingSubjectName} -> ${c.incomingSubjectName}`;
          })
          .join('\n');
        Alert.alert(
          'Schedule Conflict',
          `Some periods overlap with existing subjects:\n${preview}`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'From Today Onward',
              onPress: async () => {
                const resolved = await importTimetableData(db, parsedData, {
                  effectiveFrom: today,
                  onConflict: 'replace_prospective',
                });
                await finishImport(resolved);
              },
            },
            {
              text: 'Whole Semester',
              style: 'destructive',
              onPress: async () => {
                const resolved = await importTimetableData(db, parsedData, {
                  effectiveFrom: null,
                  onConflict: 'replace_retrospective',
                });
                await finishImport(resolved);
              },
            },
          ]
        );
        return;
      }

      await finishImport(importRes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import timetable.';
      Alert.alert('Error', msg);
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
      'Reset All Data',
      'This will permanently delete ALL your local data — timetable, subjects, and attendance records. This cannot be undone.',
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
                      router.dismissAll();
                      router.replace('/(onboarding)/welcome');
                    } catch {
                      Alert.alert(
                        'Reset Failed',
                        'Could not clear your local database. Existing data was preserved.'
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

  const slotsByDay: Record<string, TimetableSlotWithSubject[]> = {};
  for (const slot of slots) {
    if (!slotsByDay[slot.day_of_week]) slotsByDay[slot.day_of_week] = [];
    slotsByDay[slot.day_of_week].push(slot);
  }

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: Math.max(insets.top, 20) + Spacing.sm }]}>
        <View style={styles.headerRow}>
          <Logo size={28} />
          <Text style={styles.headerTitle}>Settings</Text>
        </View>
      </View>

      <ScrollView
        style={styles.content}
        contentContainerStyle={[
          styles.contentInner,
          { paddingBottom: 40 + insets.bottom },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Account Status / Guest Mode */}
        {!user ? (
          <View style={styles.authUpgradeCard}>
            <View style={styles.authUpgradeIcon}>
              <Ionicons name="cloud-offline" size={24} color={Colors.amber} />
            </View>
            <View style={styles.authUpgradeText}>
              <Text style={styles.authUpgradeTitle}>Guest Mode Active</Text>
              <Text style={styles.authUpgradeSubtitle}>
                Sign in to back up your data and join class groups.
              </Text>
            </View>
            <TouchableOpacity
              style={styles.authUpgradeButton}
              onPress={() => router.push('/(auth)/welcome')}
            >
              <Text style={styles.authUpgradeButtonText}>Sign In</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.settingCard}>
            <View style={styles.settingInfo}>
              <Ionicons name="cloud-done-outline" size={20} color={Colors.success} />
              <View style={styles.settingTextContainer}>
                <Text style={styles.settingTitle} numberOfLines={1}>
                  {user.email || 'Signed In'}
                </Text>
                <Text style={styles.settingSubtitle}>Cloud sync enabled</Text>
              </View>
            </View>
            <TouchableOpacity onPress={handleSignOut}>
              <Text style={{ color: Colors.rose, fontSize: Typography.size.xs, fontWeight: Typography.weight.semibold }}>
                Sign Out
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Calculation Mode */}
        <Text style={styles.sectionLabel}>CALCULATION MODE</Text>
        <TouchableOpacity style={styles.settingCard} onPress={handleModeToggle}>
          <View style={styles.settingInfo}>
            <Ionicons name="swap-horizontal-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                {prefs?.calculation_mode === 'aggregate' ? 'Aggregate' : 'Per Subject'}
              </Text>
              <Text style={styles.settingSubtitle}>Tap to switch mode</Text>
            </View>
          </View>
          <View
            style={[
              styles.modeBadge,
              {
                backgroundColor:
                  prefs?.calculation_mode === 'aggregate'
                    ? 'rgba(245, 158, 11, 0.15)'
                    : 'rgba(225, 29, 72, 0.15)',
              },
            ]}
          >
            <Text
              style={[
                styles.modeBadgeText,
                {
                  color:
                    prefs?.calculation_mode === 'aggregate' ? Colors.amber : Colors.rose,
                },
              ]}
            >
              {prefs?.calculation_mode === 'aggregate' ? 'AGG' : 'SUB'}
            </Text>
          </View>
        </TouchableOpacity>

        {/* Appearance */}
        <Text style={styles.sectionLabel}>APPEARANCE</Text>
        <TouchableOpacity style={styles.settingCard} onPress={handleThemeCycle}>
          <View style={styles.settingInfo}>
            <Ionicons name="contrast-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                Theme: {themeMode.charAt(0).toUpperCase() + themeMode.slice(1)}
              </Text>
              <Text style={styles.settingSubtitle}>Tap to cycle Dark / Light / System</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        {/* Semester Dates */}
        <Text style={styles.sectionLabel}>SEMESTER START</Text>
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
              <Text style={styles.settingSubtitle}>Tap to change</Text>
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

        <Text style={styles.sectionLabel}>SEMESTER END</Text>
        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => setShowEndPicker(!showEndPicker)}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="calendar-outline" size={20} color={Colors.rose} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>
                {prefs?.semester_end
                  ? formatDateDisplay(parseDate(prefs.semester_end))
                  : 'Not set'}
              </Text>
              <Text style={styles.settingSubtitle}>Tap to change</Text>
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

        {/* Configuration & v3 Collaboration Links */}
        <Text style={styles.sectionLabel}>CONFIGURATION & COMMUNITY</Text>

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
          style={styles.settingCard}
          onPress={() => router.push('/manage-subjects')}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="book-outline" size={20} color={Colors.rose} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Manage Subjects</Text>
              <Text style={styles.settingSubtitle}>Edit subjects, dated adjustments & class log</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => router.push('/class-groups')}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="people-outline" size={20} color={Colors.success} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Class Groups</Text>
              <Text style={styles.settingSubtitle}>Join or share section timetables</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => router.push('/evidence')}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="document-attach-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Evidence Log</Text>
              <Text style={styles.settingSubtitle}>Attach medical/OD notes to absences</Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.dark.textMuted} />
        </TouchableOpacity>

        {/* Timetable */}
        <Text style={styles.sectionLabel}>TIMETABLE ({slots.length} slots)</Text>

        <View style={styles.scopeRow}>
          <Text style={styles.scopeLabel}>Apply new additions:</Text>
          <View style={styles.scopePills}>
            <TouchableOpacity
              style={[
                styles.dayChip,
                scheduleEditScope === 'prospective' && styles.dayChipActive,
              ]}
              onPress={() => setScheduleEditScope('prospective')}
            >
              <Text
                style={[
                  styles.dayChipText,
                  scheduleEditScope === 'prospective' && styles.dayChipTextActive,
                ]}
              >
                From Today
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.dayChip,
                scheduleEditScope === 'retrospective' && styles.dayChipActive,
              ]}
              onPress={() => setScheduleEditScope('retrospective')}
            >
              <Text
                style={[
                  styles.dayChipText,
                  scheduleEditScope === 'retrospective' && styles.dayChipTextActive,
                ]}
              >
                Whole Semester
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {slots.some((s) => (s.needs_resolution ?? 0) === 1) && (
          <TouchableOpacity
            style={styles.conflictBanner}
            onPress={() => setShowSchedule(true)}
          >
            <Ionicons name="warning-outline" size={18} color={Colors.amber} />
            <Text style={styles.conflictBannerText}>
              Overlapping legacy slots need resolution in Weekly Schedule.
            </Text>
          </TouchableOpacity>
        )}

        <TouchableOpacity
          style={styles.importButton}
          onPress={() => setShowJsonModal(true)}
        >
          <Ionicons name="sparkles" size={18} color={Colors.amber} />
          <Text style={styles.importButtonText}>Import from AI</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.importButton, { borderColor: Colors.rose }]}
          onPress={() => setShowAddSlot(!showAddSlot)}
        >
          <Ionicons name="add-circle-outline" size={18} color={Colors.rose} />
          <Text style={[styles.importButtonText, { color: Colors.rose }]}>
            Add Slot Manually
          </Text>
        </TouchableOpacity>

        {showAddSlot && (
          <View style={styles.addSlotForm}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.dayChips}>
              {DAYS.map((day) => (
                <TouchableOpacity
                  key={day}
                  style={[styles.dayChip, addSlotDay === day && styles.dayChipActive]}
                  onPress={() => setAddSlotDay(day)}
                >
                  <Text
                    style={[styles.dayChipText, addSlotDay === day && styles.dayChipTextActive]}
                  >
                    {day.slice(0, 3)}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <View style={{ flexDirection: 'row', gap: Spacing.md }}>
              <TextInput
                style={[styles.slotInput, { flex: 0.3 }]}
                value={addSlotPeriod}
                onChangeText={setAddSlotPeriod}
                placeholder="Period #"
                placeholderTextColor={Colors.dark.textMuted}
                keyboardType="numeric"
              />
              <TextInput
                style={[styles.slotInput, { flex: 0.7 }]}
                value={addSlotSubjectName}
                onChangeText={setAddSlotSubjectName}
                placeholder="Subject Name"
                placeholderTextColor={Colors.dark.textMuted}
              />
            </View>

            {subjects.length > 0 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.subjectChips}
              >
                {subjects.map((s) => (
                  <TouchableOpacity
                    key={s.id}
                    style={[
                      styles.subjectChip,
                      addSlotSubjectName.trim().toLowerCase() === s.name.toLowerCase() &&
                        styles.subjectChipActive,
                    ]}
                    onPress={() => setAddSlotSubjectName(s.name)}
                  >
                    <Text
                      style={[
                        styles.subjectChipText,
                        addSlotSubjectName.trim().toLowerCase() === s.name.toLowerCase() &&
                          styles.subjectChipTextActive,
                      ]}
                    >
                      {s.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            )}

            <TouchableOpacity style={styles.addSlotButton} onPress={handleAddSlot}>
              <Text style={styles.addSlotButtonText}>Add Slot</Text>
            </TouchableOpacity>
          </View>
        )}

        {slots.length > 0 && (
          <>
            <TouchableOpacity
              style={styles.settingCard}
              onPress={() => setShowSchedule((prev) => !prev)}
            >
              <View style={styles.settingInfo}>
                <Ionicons name="grid-outline" size={20} color={Colors.amber} />
                <View style={styles.settingTextContainer}>
                  <Text style={styles.settingTitle}>Weekly Schedule</Text>
                  <Text style={styles.settingSubtitle}>
                    {showSchedule ? 'Tap to collapse' : `View & edit ${slots.length} scheduled slots`}
                  </Text>
                </View>
              </View>
              <Ionicons
                name={showSchedule ? 'chevron-up' : 'chevron-down'}
                size={18}
                color={Colors.dark.textMuted}
              />
            </TouchableOpacity>

            {showSchedule && (
              <View style={styles.scheduleContainer}>
                {DAYS.filter((d) => slotsByDay[d]).map((day) => (
                  <View key={day} style={styles.timetableDay}>
                    <Text style={styles.timetableDayLabel}>{day}</Text>
                    {slotsByDay[day]
                      .sort((a, b) => a.period_num - b.period_num)
                      .map((slot) => (
                        <View
                          key={slot.id}
                          style={[
                            styles.timetableSlot,
                            (slot.needs_resolution ?? 0) === 1 && styles.timetableSlotConflict,
                          ]}
                        >
                          <Text style={styles.timetableSlotPeriod}>
                            {formatPeriodRangeLabel(slot.period_num, slot.end_period_num)}
                          </Text>
                          <Text style={styles.timetableSlotName} numberOfLines={1}>
                            {slot.subject_name}
                          </Text>
                          {(slot.needs_resolution ?? 0) === 1 && (
                            <TouchableOpacity
                              style={styles.resolveButton}
                              onPress={() => handleResolveConflict(slot)}
                            >
                              <Text style={styles.resolveButtonText}>Resolve</Text>
                            </TouchableOpacity>
                          )}
                          <TouchableOpacity onPress={() => handleDeleteSlot(slot)} hitSlop={8}>
                            <Ionicons name="close" size={16} color={Colors.dark.textMuted} />
                          </TouchableOpacity>
                        </View>
                      ))}
                  </View>
                ))}
              </View>
            )}
          </>
        )}

        {/* Data Export */}
        <Text style={styles.sectionLabel}>DATA EXPORT</Text>

        <TouchableOpacity
          style={styles.settingCard}
          onPress={() => handleExportCsv('subjects')}
          disabled={exportingKind !== null}
        >
          <View style={styles.settingInfo}>
            <Ionicons name="document-text-outline" size={20} color={Colors.amber} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Export All Subjects (CSV)</Text>
              <Text style={styles.settingSubtitle}>
                {exportingKind === 'subjects'
                  ? 'Preparing CSV...'
                  : 'Summary stats & complete daily class log'}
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
            <Ionicons name="archive-outline" size={20} color={Colors.rose} />
            <View style={styles.settingTextContainer}>
              <Text style={styles.settingTitle}>Export Entire Data (CSV)</Text>
              <Text style={styles.settingSubtitle}>
                {exportingKind === 'entire'
                  ? 'Preparing backup CSV...'
                  : 'Full SQLite backup + full attendance logs'}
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
          <Text style={styles.versionText}>The 75 Project v3.0</Text>
          <Text style={styles.versionSubtext}>MIT License • Built for JNTUH students</Text>
        </View>
      </ScrollView>

      <JsonPasteModal
        visible={showJsonModal}
        onClose={() => setShowJsonModal(false)}
        onImport={handleJsonImport}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.dark.bg,
  },
  header: {
    paddingBottom: Spacing.base,
    paddingHorizontal: Spacing.xl,
    backgroundColor: Colors.dark.bgElevated,
    borderBottomWidth: 1,
    borderBottomColor: Colors.dark.border,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
  headerTitle: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
  },
  content: {
    flex: 1,
  },
  contentInner: {
    padding: Spacing.xl,
    paddingBottom: 120,
  },
  authUpgradeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderRadius: BorderRadius.lg,
    padding: Spacing.lg,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.2)',
    marginBottom: Spacing.lg,
  },
  authUpgradeIcon: {
    marginRight: Spacing.md,
  },
  authUpgradeText: {
    flex: 1,
  },
  authUpgradeTitle: {
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.bold,
    color: Colors.amber,
  },
  authUpgradeSubtitle: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 2,
    marginRight: Spacing.sm,
  },
  authUpgradeButton: {
    backgroundColor: Colors.amber,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: BorderRadius.md,
  },
  authUpgradeButtonText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.bg,
  },
  sectionLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.textMuted,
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
    fontSize: Typography.size.base,
    fontWeight: Typography.weight.medium,
    color: Colors.dark.text,
  },
  settingSubtitle: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginTop: 1,
  },
  modeBadge: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: BorderRadius.sm,
  },
  modeBadgeText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    letterSpacing: Typography.letterSpacing.wide,
  },
  pickerContainer: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    marginBottom: Spacing.md,
    overflow: 'hidden',
  },
  scopeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: Spacing.sm,
    gap: Spacing.sm,
  },
  scopeLabel: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
  },
  scopePills: {
    flexDirection: 'row',
    gap: Spacing.xs,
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
    fontWeight: Typography.weight.semibold,
    color: Colors.amber,
  },
  addSlotForm: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.base,
    marginBottom: Spacing.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    gap: Spacing.md,
  },
  dayChips: {
    flexDirection: 'row',
  },
  dayChip: {
    paddingVertical: 6,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    marginRight: Spacing.sm,
  },
  dayChipActive: {
    backgroundColor: Colors.rose,
  },
  dayChipText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textSecondary,
  },
  dayChipTextActive: {
    color: '#fff',
    fontWeight: Typography.weight.semibold,
  },
  slotInput: {
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  subjectChips: {
    flexDirection: 'row',
  },
  subjectChip: {
    paddingVertical: 6,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgElevated,
    marginRight: Spacing.sm,
  },
  subjectChipActive: {
    backgroundColor: Colors.amber,
  },
  subjectChipText: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textSecondary,
  },
  subjectChipTextActive: {
    color: '#fff',
    fontWeight: Typography.weight.semibold,
  },
  addSlotButton: {
    backgroundColor: Colors.rose,
    paddingVertical: Spacing.md,
    borderRadius: BorderRadius.sm,
    alignItems: 'center',
  },
  addSlotButtonText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: '#fff',
  },
  scheduleContainer: {
    marginTop: Spacing.sm,
  },
  timetableDay: {
    marginBottom: Spacing.base,
  },
  timetableDayLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.amber,
    letterSpacing: Typography.letterSpacing.wide,
    marginBottom: Spacing.sm,
    textTransform: 'uppercase',
  },
  timetableSlot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    backgroundColor: Colors.dark.bgCard,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    borderRadius: BorderRadius.sm,
    marginBottom: 4,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  timetableSlotConflict: {
    borderColor: Colors.amber,
  },
  timetableSlotPeriod: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.rose,
    minWidth: 38,
  },
  timetableSlotName: {
    fontSize: Typography.size.sm,
    color: Colors.dark.text,
    flex: 1,
  },
  resolveButton: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 3,
    borderRadius: BorderRadius.sm,
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderWidth: 1,
    borderColor: Colors.amber,
  },
  resolveButtonText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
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
