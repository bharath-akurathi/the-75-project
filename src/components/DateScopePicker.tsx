/**
 * The 75 Project — Date Scope Picker Component
 * Supports From Today, From Specific Date, Whole Semester, and Custom Date Range.
 */

import React, { useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Colors } from '@/theme/colors';
import { BorderRadius, Spacing } from '@/theme/spacing';
import { Typography } from '@/theme/typography';
import { formatDate, formatDateDisplay, parseDate } from '@/utils/dateHelpers';
import type { EditScopeType } from '@/services/scheduleEngine';

interface DateScopePickerProps {
  scopeType: EditScopeType;
  customStart: string;
  customEnd: string;
  onChangeScopeType: (type: EditScopeType) => void;
  onChangeCustomStart: (dateStr: string) => void;
  onChangeCustomEnd: (dateStr: string) => void;
  semesterStart?: string;
  semesterEnd?: string;
}

const SCOPE_OPTIONS: Array<{ type: EditScopeType; label: string }> = [
  { type: 'from_today', label: 'From Today' },
  { type: 'from_date', label: 'From Date' },
  { type: 'whole_semester', label: 'Whole Semester' },
  { type: 'custom_range', label: 'Custom Range' },
];

export function DateScopePicker({
  scopeType,
  customStart,
  customEnd,
  onChangeScopeType,
  onChangeCustomStart,
  onChangeCustomEnd,
  semesterStart,
  semesterEnd,
}: DateScopePickerProps) {
  const [pickerTarget, setPickerTarget] = useState<'start' | 'end' | null>(null);

  const safeDate = (iso: string) => {
    if (!iso) return new Date();
    const d = parseDate(iso);
    return isNaN(d.getTime()) ? new Date() : d;
  };

  return (
    <View style={styles.container}>
      <Text style={styles.label}>EFFECTIVE SCOPE</Text>
      <View style={styles.chipGrid}>
        {SCOPE_OPTIONS.map((opt) => {
          const active = scopeType === opt.type;
          return (
            <TouchableOpacity
              key={opt.type}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => onChangeScopeType(opt.type)}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {opt.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {(scopeType === 'from_date' || scopeType === 'custom_range') && (
        <View style={styles.dateRow}>
          <TouchableOpacity
            style={styles.dateBtn}
            onPress={() => setPickerTarget('start')}
          >
            <Text style={styles.dateBtnLabel}>Start Date</Text>
            <Text style={styles.dateBtnValue}>
              {customStart ? formatDateDisplay(safeDate(customStart)) : 'Select date'}
            </Text>
          </TouchableOpacity>

          {scopeType === 'custom_range' && (
            <TouchableOpacity
              style={styles.dateBtn}
              onPress={() => setPickerTarget('end')}
            >
              <Text style={styles.dateBtnLabel}>End Date</Text>
              <Text style={styles.dateBtnValue}>
                {customEnd ? formatDateDisplay(safeDate(customEnd)) : 'Select date'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {scopeType === 'custom_range' && (
        <Text style={styles.helperText}>
          Original classes are automatically restored after the end date.
        </Text>
      )}

      {(semesterStart || semesterEnd) && (
        <Text style={styles.boundsText}>
          Semester: {semesterStart || 'Unset'} → {semesterEnd || 'Open-ended'}
        </Text>
      )}

      {pickerTarget && (
        <DateTimePicker
          value={safeDate(pickerTarget === 'start' ? customStart : customEnd)}
          mode="date"
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          themeVariant="dark"
          onChange={(event, selectedDate) => {
            if (Platform.OS === 'android') {
              setPickerTarget(null);
            }
            if (event.type === 'dismissed' || !selectedDate) {
              setPickerTarget(null);
              return;
            }
            const formatted = formatDate(selectedDate);
            if (pickerTarget === 'start') {
              onChangeCustomStart(formatted);
            } else {
              onChangeCustomEnd(formatted);
            }
            if (Platform.OS === 'ios') {
              setPickerTarget(null);
            }
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: Spacing.sm,
  },
  label: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.textMuted,
    letterSpacing: Typography.letterSpacing.wider,
  },
  chipGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  chip: {
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.md,
    backgroundColor: Colors.dark.bgElevated,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  chipActive: {
    backgroundColor: Colors.brandWash,
    borderColor: Colors.brand,
  },
  chipText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.textSecondary,
  },
  chipTextActive: {
    color: Colors.brand,
  },
  dateRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  dateBtn: {
    flex: 1,
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.sm,
  },
  dateBtnLabel: {
    fontSize: 11,
    color: Colors.dark.textMuted,
  },
  dateBtnValue: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    marginTop: 2,
  },
  helperText: {
    fontSize: Typography.size.xs,
    color: Colors.accent,
  },
  boundsText: {
    fontSize: 11,
    color: Colors.dark.textMuted,
  },
});
