/**
 * The 75 Project — Shared Period Timings Editor Component
 * Reused in Onboarding and Settings → Period Timings.
 * Supports adding, inserting before, editing with native time pickers or 24h HH:MM,
 * removing with reference checks, weekday-specific templates, and copying across days.
 */

import React, { useState } from 'react';
import {
  Alert,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/theme/colors';
import { BorderRadius, Spacing } from '@/theme/spacing';
import { Typography } from '@/theme/typography';
import { validatePeriodTimings } from '@/utils/dateHelpers';
import {
  minutesToClockTime,
  parseClockTimeToMinutes,
  VALID_WEEKDAYS,
} from '@/utils/timeHelpers';

export interface EditablePeriodRow {
  period_num: number;
  start_time: string;
  end_time: string;
}

interface PeriodTimingsEditorProps {
  periods: EditablePeriodRow[];
  onChange: (next: EditablePeriodRow[]) => void;
  selectedDay?: string | null;
  onSelectDay?: (day: string | null) => void;
  onCopyToWeekdays?: () => void;
  checkDeleteImpact?: (periodNum: number) => Promise<number>;
  showDayTemplates?: boolean;
}

function formatTimeInputText(text: string): string {
  const cleaned = text.replace(/[^0-9:]/g, '');
  if (cleaned.length === 2 && !cleaned.includes(':')) {
    return cleaned + ':';
  }
  return cleaned;
}

function timeStrToPickerDate(timeStr: string): Date {
  const mins = parseClockTimeToMinutes(timeStr, true) ?? 9 * 60;
  const d = new Date();
  d.setHours(Math.floor(mins / 60) % 24, mins % 60, 0, 0);
  return d;
}

export function PeriodTimingsEditor({
  periods,
  onChange,
  selectedDay = null,
  onSelectDay,
  onCopyToWeekdays,
  checkDeleteImpact,
  showDayTemplates = false,
}: PeriodTimingsEditorProps) {
  const [pickerState, setPickerState] = useState<{
    index: number;
    field: 'start_time' | 'end_time';
  } | null>(null);

  const renumber = (rows: EditablePeriodRow[]): EditablePeriodRow[] =>
    rows.map((r, idx) => ({ ...r, period_num: idx + 1 }));

  const updateField = (
    index: number,
    field: 'start_time' | 'end_time',
    value: string
  ) => {
    const next = [...periods];
    next[index] = { ...next[index], [field]: value };
    onChange(next);
  };

  const addPeriodAtEnd = () => {
    const last = periods[periods.length - 1];
    const lastEnd = last ? parseClockTimeToMinutes(last.end_time, true) ?? 9 * 60 : 9 * 60;
    const newStart = Math.min(lastEnd, 22 * 60);
    const newEnd = Math.min(newStart + 60, 23 * 60 + 59);
    onChange([
      ...periods,
      {
        period_num: periods.length + 1,
        start_time: minutesToClockTime(newStart),
        end_time: minutesToClockTime(newEnd),
      },
    ]);
  };

  const insertPeriodBefore = (index: number) => {
    const target = periods[index];
    const prev = index > 0 ? periods[index - 1] : null;
    const targetStart = parseClockTimeToMinutes(target.start_time, false) ?? 10 * 60;
    const prevEnd = prev ? parseClockTimeToMinutes(prev.end_time, true) ?? Math.max(0, targetStart - 60) : Math.max(0, targetStart - 60);
    const newEnd = targetStart;
    const newStart = prevEnd < newEnd ? prevEnd : Math.max(0, newEnd - 50);

    const next = [
      ...periods.slice(0, index),
      {
        period_num: index + 1,
        start_time: minutesToClockTime(newStart),
        end_time: minutesToClockTime(newEnd),
      },
      ...periods.slice(index),
    ];
    onChange(renumber(next));
  };

  const removePeriod = async (index: number) => {
    if (periods.length <= 1) {
      Alert.alert('Minimum 1 Period', 'At least one period timing is required.');
      return;
    }
    const target = periods[index];
    if (checkDeleteImpact) {
      const refCount = await checkDeleteImpact(target.period_num);
      if (refCount > 0) {
        Alert.alert(
          'Referenced Period',
          `Period ${target.period_num} is referenced by ${refCount} scheduled class(es). Removing this template will not delete existing class times, but future period-number imports won't resolve P${target.period_num}. Remove anyway?`,
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: 'Remove',
              style: 'destructive',
              onPress: () => onChange(renumber(periods.filter((_, i) => i !== index))),
            },
          ]
        );
        return;
      }
    }
    onChange(renumber(periods.filter((_, i) => i !== index)));
  };

  const validation = validatePeriodTimings(periods);

  return (
    <View style={styles.container}>
      {showDayTemplates && onSelectDay && (
        <View style={styles.daySection}>
          <Text style={styles.sectionLabel}>TEMPLATE SCOPE</Text>
          <View style={styles.dayChipRow}>
            <TouchableOpacity
              style={[styles.dayChip, selectedDay === null && styles.dayChipActive]}
              onPress={() => onSelectDay(null)}
            >
              <Text style={[styles.dayChipText, selectedDay === null && styles.dayChipTextActive]}>
                Default
              </Text>
            </TouchableOpacity>
            {VALID_WEEKDAYS.map((day) => (
              <TouchableOpacity
                key={day}
                style={[styles.dayChip, selectedDay === day && styles.dayChipActive]}
                onPress={() => onSelectDay(day)}
              >
                <Text
                  style={[styles.dayChipText, selectedDay === day && styles.dayChipTextActive]}
                >
                  {day.slice(0, 3)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          {onCopyToWeekdays && (
            <TouchableOpacity style={styles.copyBtn} onPress={onCopyToWeekdays}>
              <Ionicons name="copy-outline" size={14} color={Colors.accent} />
              <Text style={styles.copyBtnText}>Copy these timings to all Mon–Sat templates</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      {periods.map((period, index) => (
        <View key={`${period.period_num}-${index}`} style={styles.periodRow}>
          <View style={styles.periodBadge}>
            <Text style={styles.periodBadgeText}>P{period.period_num}</Text>
          </View>

          <View style={styles.timeGroup}>
            <View style={styles.timeField}>
              <TextInput
                style={styles.timeInput}
                value={period.start_time}
                onChangeText={(t) => updateField(index, 'start_time', formatTimeInputText(t))}
                placeholder="09:00"
                placeholderTextColor={Colors.dark.textMuted}
                keyboardType="numeric"
                maxLength={5}
              />
              <TouchableOpacity
                style={styles.clockBtn}
                onPress={() => setPickerState({ index, field: 'start_time' })}
                accessibilityLabel={`Pick start time for period ${period.period_num}`}
              >
                <Ionicons name="time-outline" size={16} color={Colors.dark.textSecondary} />
              </TouchableOpacity>
            </View>

            <Text style={styles.dash}>–</Text>

            <View style={styles.timeField}>
              <TextInput
                style={styles.timeInput}
                value={period.end_time}
                onChangeText={(t) => updateField(index, 'end_time', formatTimeInputText(t))}
                placeholder="10:00"
                placeholderTextColor={Colors.dark.textMuted}
                keyboardType="numeric"
                maxLength={5}
              />
              <TouchableOpacity
                style={styles.clockBtn}
                onPress={() => setPickerState({ index, field: 'end_time' })}
                accessibilityLabel={`Pick end time for period ${period.period_num}`}
              >
                <Ionicons name="time-outline" size={16} color={Colors.dark.textSecondary} />
              </TouchableOpacity>
            </View>
          </View>

          <TouchableOpacity
            style={styles.actionIconBtn}
            onPress={() => insertPeriodBefore(index)}
            accessibilityLabel={`Insert period before ${period.period_num}`}
          >
            <Ionicons name="add-outline" size={18} color={Colors.accent} />
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionIconBtn}
            onPress={() => void removePeriod(index)}
            accessibilityLabel={`Remove period ${period.period_num}`}
          >
            <Ionicons name="trash-outline" size={17} color={Colors.danger} />
          </TouchableOpacity>
        </View>
      ))}

      {!validation.valid && validation.error && (
        <View style={styles.errorBanner}>
          <Ionicons name="alert-circle" size={16} color={Colors.danger} />
          <Text style={styles.errorText}>{validation.error}</Text>
        </View>
      )}

      <TouchableOpacity style={styles.addBtn} onPress={addPeriodAtEnd}>
        <Ionicons name="add-circle-outline" size={18} color={Colors.brand} />
        <Text style={styles.addBtnText}>Add Period</Text>
      </TouchableOpacity>

      {pickerState && (
        <DateTimePicker
          value={timeStrToPickerDate(periods[pickerState.index][pickerState.field])}
          mode="time"
          is24Hour
          display={Platform.OS === 'ios' ? 'spinner' : 'default'}
          themeVariant="dark"
          onChange={(event, selectedDate) => {
            const target = pickerState;
            if (Platform.OS === 'android') {
              setPickerState(null);
            }
            if (event.type === 'dismissed' || !selectedDate) {
              setPickerState(null);
              return;
            }
            const mins = selectedDate.getHours() * 60 + selectedDate.getMinutes();
            updateField(target.index, target.field, minutesToClockTime(mins));
            if (Platform.OS === 'ios') {
              setPickerState(null);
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
  daySection: {
    marginBottom: Spacing.sm,
    gap: Spacing.xs,
  },
  sectionLabel: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.textMuted,
    letterSpacing: Typography.letterSpacing.wider,
  },
  dayChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.xs,
  },
  dayChip: {
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.dark.bgCard,
    borderWidth: 1,
    borderColor: Colors.dark.border,
  },
  dayChipActive: {
    backgroundColor: Colors.brandWash,
    borderColor: Colors.brand,
  },
  dayChipText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.textSecondary,
  },
  dayChipTextActive: {
    color: Colors.brand,
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 4,
  },
  copyBtnText: {
    fontSize: Typography.size.xs,
    color: Colors.accent,
    fontWeight: Typography.weight.medium,
  },
  periodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    padding: Spacing.sm,
    gap: Spacing.xs,
  },
  periodBadge: {
    width: 34,
    height: 34,
    borderRadius: BorderRadius.sm,
    backgroundColor: Colors.brandWash,
    alignItems: 'center',
    justifyContent: 'center',
  },
  periodBadgeText: {
    fontSize: Typography.size.xs,
    fontWeight: Typography.weight.bold,
    color: Colors.brand,
  },
  timeGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  timeField: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.dark.bgElevated,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: Colors.dark.border,
    paddingHorizontal: 6,
  },
  timeInput: {
    flex: 1,
    fontFamily: Typography.fontFamily.mono,
    fontSize: Typography.size.sm,
    color: Colors.dark.text,
    paddingVertical: 6,
    textAlign: 'center',
  },
  clockBtn: {
    padding: 4,
  },
  dash: {
    color: Colors.dark.textMuted,
    fontSize: Typography.size.sm,
  },
  actionIconBtn: {
    padding: 6,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    backgroundColor: Colors.dangerBg,
    borderRadius: BorderRadius.sm,
    padding: Spacing.sm,
  },
  errorText: {
    flex: 1,
    fontSize: Typography.size.xs,
    color: Colors.danger,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.md,
    borderWidth: 1,
    borderColor: Colors.brand,
    borderStyle: 'dashed',
  },
  addBtnText: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    color: Colors.brand,
  },
});
