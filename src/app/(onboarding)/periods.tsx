/**
 * The 75 Project — Period Timings Screen (Onboarding Step 3.5)
 * Lets user define start/end times for each period
 */

import React, { useState } from 'react';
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
import { bulkInsertPeriodTimings } from '@/database/queries';
import { validatePeriodTimings } from '@/utils/dateHelpers';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';

interface PeriodEntry {
  period_num: number;
  start_time: string;
  end_time: string;
}

const DEFAULT_TIMINGS: PeriodEntry[] = [
  { period_num: 1, start_time: '10:00', end_time: '11:30' },
  { period_num: 2, start_time: '11:30', end_time: '13:00' },
  { period_num: 3, start_time: '14:00', end_time: '15:30' },
  { period_num: 4, start_time: '15:30', end_time: '17:00' },
];

export default function PeriodsScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const [periods, setPeriods] = useState<PeriodEntry[]>(DEFAULT_TIMINGS);

  const handleAddPeriod = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const nextNum = periods.length > 0 ? periods[periods.length - 1].period_num + 1 : 1;
    setPeriods([...periods, { period_num: nextNum, start_time: '', end_time: '' }]);
  };

  const handleRemovePeriod = (index: number) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const updated = [...periods];
    updated.splice(index, 1);
    setPeriods(updated);
  };

  const handleTimeChange = (index: number, field: 'start_time' | 'end_time', value: string) => {
    // Auto-format: add colon after 2 digits
    let formatted = value.replace(/[^0-9]/g, '');
    if (formatted.length > 2) {
      formatted = formatted.slice(0, 2) + ':' + formatted.slice(2, 4);
    }
    if (formatted.length > 5) formatted = formatted.slice(0, 5);

    const updated = [...periods];
    updated[index] = { ...updated[index], [field]: formatted };
    setPeriods(updated);
  };

  const handleContinue = async () => {
    const validation = validatePeriodTimings(periods);
    if (!validation.valid) {
      Alert.alert('Invalid Period Timing', validation.error || 'Please check period times.');
      return;
    }

    await bulkInsertPeriodTimings(db, periods);
    router.push('/(onboarding)/timetable');
  };

  return (
    <SetupStep
      step={3}
      title="Class times"
      description="Use 24-hour time. Adjust the suggested periods to match your day."
      onContinue={handleContinue}
    >
      {periods.map((period, index) => (
        <View key={index} style={styles.periodRow}>
          <View style={styles.periodBadge}>
            <Text style={styles.periodBadgeText}>P{period.period_num}</Text>
          </View>

          <View style={styles.timeInputs}>
            <TextInput
              style={styles.timeInput}
              value={period.start_time}
              onChangeText={(v) => handleTimeChange(index, 'start_time', v)}
              placeholder="09:00"
              placeholderTextColor={Colors.dark.textMuted}
              keyboardType="numeric"
              maxLength={5}
            />
            <Text style={styles.timeSeparator}>to</Text>
            <TextInput
              style={styles.timeInput}
              value={period.end_time}
              onChangeText={(v) => handleTimeChange(index, 'end_time', v)}
              placeholder="09:50"
              placeholderTextColor={Colors.dark.textMuted}
              keyboardType="numeric"
              maxLength={5}
            />
          </View>

          <TouchableOpacity
            style={styles.removeButton}
            onPress={() => handleRemovePeriod(index)}
            hitSlop={8}
          >
            <Ionicons name="close-circle" size={20} color={Colors.dark.textMuted} />
          </TouchableOpacity>
        </View>
      ))}

      <TouchableOpacity style={styles.addButton} onPress={handleAddPeriod}>
        <Ionicons name="add-circle-outline" size={20} color={Colors.amber} />
        <Text style={styles.addButtonText}>Add Period</Text>
      </TouchableOpacity>
    </SetupStep>
  );
}

const styles = StyleSheet.create({
  periodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: Spacing.md,
    gap: Spacing.md,
  },
  periodBadge: {
    width: 36,
    height: 36,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgCard,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  periodBadgeText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.bold,
    color: Colors.amber,
  },
  timeInputs: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
  },
  timeInput: {
    minHeight: 48,
    flex: 1,
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.sm,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.xs,
    fontSize: Typography.size.base,
    color: Colors.dark.text,
    textAlign: 'center',
    borderWidth: 1,
    borderColor: Colors.dark.border,
    fontFamily: Typography.fontFamily.mono,
  },
  timeSeparator: {
    fontSize: Typography.size.sm,
    color: Colors.dark.textMuted,
  },
  removeButton: {
    padding: Spacing.xs,
  },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: Spacing.base,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    borderStyle: 'dashed',
    marginTop: Spacing.sm,
  },
  addButtonText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.medium,
    color: Colors.amber,
  },
});
