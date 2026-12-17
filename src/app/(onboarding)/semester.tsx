/**
 * The 75 Project — Semester Start Date Screen (Onboarding Step 3)
 */

import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Platform, Alert } from 'react-native';
import { useRouter } from 'expo-router';
import { SetupStep } from '@/components/SetupStep';
import { useSQLiteContext } from 'expo-sqlite';
import DateTimePicker from '@react-native-community/datetimepicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import { setSemesterStart, setSemesterEnd } from '@/database/queries';
import { formatDate, formatDateDisplay } from '@/utils/dateHelpers';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';

export default function SemesterScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const [startDate, setStartDate] = useState(new Date());
  const [endDate, setEndDate] = useState(new Date(new Date().setMonth(new Date().getMonth() + 6)));
  const [showStartPicker, setShowStartPicker] = useState(Platform.OS === 'ios');
  const [showEndPicker, setShowEndPicker] = useState(Platform.OS === 'ios');

  const handleStartDateChange = (_event: unknown, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowStartPicker(false);
    if (selectedDate) setStartDate(selectedDate);
  };

  const handleEndDateChange = (_event: unknown, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowEndPicker(false);
    if (selectedDate) setEndDate(selectedDate);
  };

  const handleContinue = async () => {
    const startStr = formatDate(startDate);
    const endStr = formatDate(endDate);
    if (startStr > endStr) {
      Alert.alert('Invalid Dates', 'Semester start date cannot be after the semester end date.');
      return;
    }
    await setSemesterStart(db, startStr);
    await setSemesterEnd(db, endStr);
    router.push('/(onboarding)/periods');
  };

  return (
    <SetupStep
      step={2}
      title="Semester dates"
      description="Choose the first and last day of classes."
      onContinue={handleContinue}
    >
      {/* Start Date Display */}
      <TouchableOpacity
        style={styles.dateCard}
        onPress={() => setShowStartPicker(true)}
        activeOpacity={0.7}
      >
        <Ionicons name="calendar-outline" size={24} color={Colors.amber} />
        <View style={styles.dateInfo}>
          <Text style={styles.dateLabel}>Start Date</Text>
          <Text style={styles.dateValue}>{formatDateDisplay(startDate)}, {startDate.getFullYear()}</Text>
        </View>
        <Ionicons name="chevron-down" size={20} color={Colors.dark.textMuted} />
      </TouchableOpacity>

      {showStartPicker && (
        <View style={styles.pickerContainer}>
          <DateTimePicker
            value={startDate}
            mode="date"
            display={Platform.OS === 'ios' ? 'spinner' : 'default'}
            onValueChange={handleStartDateChange}
            onDismiss={() => {
              if (Platform.OS === 'android') setShowStartPicker(false);
            }}
            maximumDate={new Date()}
            themeVariant="dark"
          />
        </View>
      )}

      {/* End Date Display */}
      <TouchableOpacity
        style={styles.dateCard}
        onPress={() => setShowEndPicker(true)}
        activeOpacity={0.7}
      >
        <Ionicons name="calendar-outline" size={24} color={Colors.brand} />
        <View style={styles.dateInfo}>
          <Text style={styles.dateLabel}>End Date</Text>
          <Text style={styles.dateValue}>{formatDateDisplay(endDate)}, {endDate.getFullYear()}</Text>
        </View>
        <Ionicons name="chevron-down" size={20} color={Colors.dark.textMuted} />
      </TouchableOpacity>

      {showEndPicker && (
        <View style={styles.pickerContainer}>
          <DateTimePicker
            value={endDate}
            mode="date"
            display={Platform.OS === 'ios' ? 'spinner' : 'default'}
            onValueChange={handleEndDateChange}
            onDismiss={() => {
              if (Platform.OS === 'android') setShowEndPicker(false);
            }}
            minimumDate={startDate}
            themeVariant="dark"
          />
        </View>
      )}
    </SetupStep>
  );
}

const styles = StyleSheet.create({
  dateCard: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.lg,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    gap: Spacing.base,
  },
  dateInfo: {
    flex: 1,
  },
  dateLabel: {
    fontSize: Typography.size.xs,
    color: Colors.dark.textMuted,
    marginBottom: 2,
  },
  dateValue: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  pickerContainer: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    marginTop: Spacing.base,
    overflow: 'hidden',
  },
});
