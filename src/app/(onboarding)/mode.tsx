/**
 * The 75 Project — Mode Selection Screen (Onboarding Step 2)
 */

import React, { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { SetupStep } from '@/components/SetupStep';
import { useSQLiteContext } from 'expo-sqlite';
import * as Haptics from 'expo-haptics';
import { setCalculationMode } from '@/database/queries';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';

type Mode = 'aggregate' | 'per_subject';

export default function ModeScreen() {
  const router = useRouter();
  const db = useSQLiteContext();
  const [selectedMode, setSelectedMode] = useState<Mode>('aggregate');

  const handleSelect = (mode: Mode) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setSelectedMode(mode);
  };

  const handleContinue = async () => {
    await setCalculationMode(db, selectedMode);
    router.push('/(onboarding)/semester');
  };

  return (
    <SetupStep
      step={1}
      title="Attendance rules"
      description="How does your college apply the 75% target?"
      onContinue={handleContinue}
    >
      {/* Aggregate Option */}
      <TouchableOpacity
        style={[styles.optionCard, selectedMode === 'aggregate' && styles.optionCardSelected]}
        accessibilityRole="radio"
        accessibilityState={{ checked: selectedMode === 'aggregate' }}
        onPress={() => handleSelect('aggregate')}
        activeOpacity={0.7}
      >
        <View style={styles.optionHeader}>
          <View style={[styles.radio, selectedMode === 'aggregate' && styles.radioSelected]}>
            {selectedMode === 'aggregate' && <View style={styles.radioInner} />}
          </View>
          <Text style={[styles.optionTitle, selectedMode === 'aggregate' && styles.optionTitleSelected]}>
            Aggregate
          </Text>
        </View>
        <Text style={styles.optionDescription}>
          Reach 75% across all your subjects combined.
        </Text>
      </TouchableOpacity>

      {/* Per-Subject Option */}
      <TouchableOpacity
        style={[styles.optionCard, selectedMode === 'per_subject' && styles.optionCardSelected]}
        accessibilityRole="radio"
        accessibilityState={{ checked: selectedMode === 'per_subject' }}
        onPress={() => handleSelect('per_subject')}
        activeOpacity={0.7}
      >
        <View style={styles.optionHeader}>
          <View style={[styles.radio, selectedMode === 'per_subject' && styles.radioSelected]}>
            {selectedMode === 'per_subject' && <View style={styles.radioInner} />}
          </View>
          <Text style={[styles.optionTitle, selectedMode === 'per_subject' && styles.optionTitleSelected]}>
            Per Subject
          </Text>
        </View>
        <Text style={styles.optionDescription}>
          Reach 75% in each subject separately.
        </Text>
      </TouchableOpacity>
    </SetupStep>
  );
}

const styles = StyleSheet.create({
  optionCard: {
    backgroundColor: Colors.dark.bgCard,
    borderRadius: BorderRadius.lg,
    padding: Spacing.lg,
    marginBottom: Spacing.base,
    borderWidth: 1.5,
    borderColor: Colors.dark.border,
  },
  optionCardSelected: {
    borderColor: Colors.brand,
    backgroundColor: Colors.brandWash,
  },
  optionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: Spacing.sm,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: Colors.dark.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: Spacing.md,
  },
  radioSelected: {
    borderColor: Colors.brand,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: Colors.brand,
  },
  optionTitle: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
  },
  optionTitleSelected: {
    color: Colors.brand,
  },
  optionDescription: {
    fontSize: Typography.size.base,
    color: Colors.dark.textSecondary,
    marginLeft: 34,
    lineHeight: Typography.size.sm * Typography.lineHeight.relaxed,
    marginBottom: Spacing.sm,
  },
});
