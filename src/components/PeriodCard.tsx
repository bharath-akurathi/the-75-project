/**
 * The 75 Project — Period Card Component
 * Shows subject info (including LAB badge) with 3 one-tap status buttons
 */

import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { Colors } from '@/theme/colors';
import { formatTime } from '@/utils/dateHelpers';

export type PeriodStatus = 'present' | 'absent' | 'cancelled';

interface PeriodCardProps {
  periodNum: number;
  endPeriodNum?: number | null;
  subjectName: string;
  subjectType: string;
  startTime?: string;
  endTime?: string;
  status: PeriodStatus;
  disabled?: boolean;
  onStatusChange: (status: PeriodStatus) => void;
}

const STATUS_BUTTONS: Array<{
  key: PeriodStatus;
  label: string;
  activeIcon: keyof typeof Ionicons.glyphMap;
  color: string;
}> = [
  {
    key: 'present',
    label: 'Present',
    activeIcon: 'checkmark-circle',
    color: Colors.success,
  },
  {
    key: 'absent',
    label: 'Absent',
    activeIcon: 'close-circle',
    color: Colors.absent.text,
  },
  {
    key: 'cancelled',
    label: 'Cancelled',
    activeIcon: 'ban',
    color: Colors.cancelled.text,
  },
];

/**
 * Displays a scheduled class period with one-tap Present, Absent, and Cancelled controls.
 */
export function PeriodCard({
  periodNum,
  endPeriodNum,
  subjectName,
  subjectType,
  startTime,
  endTime,
  status,
  disabled = false,
  onStatusChange,
}: PeriodCardProps) {
  const isLab = subjectType === 'lab';
  const hasSpannedPeriods = Boolean(endPeriodNum && endPeriodNum > periodNum);

  const handleStatusPress = (newStatus: PeriodStatus) => {
    if (disabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onStatusChange(newStatus);
  };

  const period = hasSpannedPeriods ? `P${periodNum}–${endPeriodNum}` : `P${periodNum}`;
  const time = startTime && endTime ? `${formatTime(startTime)} – ${formatTime(endTime)}` : null;

  return (
    <View style={styles.card}>
      <View style={styles.meta}>
        <Text style={styles.period}>{period}</Text>
        {time && <Text style={styles.time}>{time}</Text>}
        {isLab && <Text style={styles.lab}>LAB</Text>}
      </View>
      <Text style={styles.subject}>{subjectName}</Text>
      <View style={styles.controls}>
        {STATUS_BUTTONS.map(button => {
          const active = button.key === status;
          return (
            <TouchableOpacity
              key={button.key}
              disabled={disabled}
              accessibilityRole="radio"
              accessibilityLabel={`${subjectName}, ${period}, ${button.label}`}
              accessibilityState={{ checked: active, disabled }}
              onPress={() => handleStatusPress(button.key)}
              style={[styles.button, active && { backgroundColor: button.color }]}
            >
              {active && <Ionicons name={button.activeIcon} size={15} color={Colors.dark.bg} />}
              <Text style={[styles.label, active && styles.active]}>{button.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: Colors.dark.bgCard, borderRadius: 22, borderWidth: 1, borderColor: Colors.dark.border,
    padding: 16, marginBottom: 12, marginHorizontal: 20,
  },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  period: { fontWeight: '700', fontSize: 13, color: Colors.brand },
  time: { fontSize: 13, color: Colors.dark.textSecondary, fontVariant: ['tabular-nums'] },
  lab: {
    color: Colors.amber, fontSize: 11, letterSpacing: 0.8, fontWeight: '700', marginLeft: 'auto',
    backgroundColor: Colors.warningBg, borderRadius: 6, paddingHorizontal: 7, paddingVertical: 3,
  },
  subject: {
    fontWeight: '700', fontSize: 22, letterSpacing: -0.6, color: Colors.dark.text,
    marginTop: 6, marginBottom: 16,
  },
  controls: { flexDirection: 'row', borderRadius: 16, backgroundColor: Colors.dark.bg, padding: 4 },
  button: {
    flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 4, minHeight: 44,
    alignItems: 'center', justifyContent: 'center', alignContent: 'center',
    paddingVertical: 6, paddingHorizontal: 2, borderRadius: 13,
  },
  label: { color: Colors.dark.textSecondary, fontWeight: '500', fontSize: 13, textAlign: 'center', flexShrink: 1 },
  active: { color: Colors.dark.bg, fontWeight: '700' },
});
