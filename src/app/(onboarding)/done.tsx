/**
 * The 75 Project — Onboarding Done Screen
 */

import React from 'react';
import { Alert, ScrollView, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useSetOnboarding } from '@/hooks/useOnboarding';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { setOnboardingComplete } from '@/database/queries';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing, BorderRadius } from '@/theme/spacing';

export default function DoneScreen() {
  const setComplete = useSetOnboarding();
  const insets = useSafeAreaInsets();
  const db = useSQLiteContext();

  const handleFinish = async () => {
    try {
      await setOnboardingComplete(db);
    } catch {
      Alert.alert('Couldn’t finish setup', 'Please try again.');
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setComplete(true);
  };

  return (
    <ScrollView style={{ backgroundColor: Colors.dark.bg }} contentContainerStyle={[styles.container, { paddingTop: Math.max(insets.top, 20) + Spacing['4xl'] }]}>
      <View style={styles.content}>
        <View style={styles.successIcon}>
          <Ionicons name="checkmark-circle" size={72} color={Colors.success} />
        </View>

        <Text style={styles.title}>You’re ready.</Text>
        <Text style={styles.subtitle}>
          Here’s how to keep your attendance up to date.
        </Text>

        <View style={styles.tips}>
          <View style={styles.tipRow}>
            <View style={[styles.tipIcon, { backgroundColor: Colors.successBg }]}>
              <Ionicons name="checkmark" size={16} color={Colors.success} />
            </View>
            <Text style={styles.tipText}>All classes default to Present</Text>
          </View>
          <View style={styles.tipRow}>
            <View style={[styles.tipIcon, { backgroundColor: Colors.dangerBg }]}>
              <Ionicons name="close" size={16} color={Colors.danger} />
            </View>
            <Text style={styles.tipText}>Tap to mark Absent when you skip</Text>
          </View>
          <View style={styles.tipRow}>
            <View style={[styles.tipIcon, { backgroundColor: Colors.warningBg }]}>
              <Ionicons name="analytics" size={16} color={Colors.amber} />
            </View>
            <Text style={styles.tipText}>Check Insights to see how many you can skip</Text>
          </View>
        </View>
      </View>

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, Spacing.xl) + Spacing.lg }]}>
        <TouchableOpacity style={styles.ctaButton} onPress={handleFinish} activeOpacity={0.8}>
          <Text style={styles.ctaText}>Start Tracking</Text>
          <Ionicons name="arrow-forward" size={20} color={Colors.dark.bg} />
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    backgroundColor: Colors.dark.bg,
    justifyContent: 'space-between',
  },
  content: {
    paddingHorizontal: Spacing['2xl'],
    alignItems: 'center',
  },
  successIcon: {
    marginBottom: Spacing.xl,
  },
  title: {
    fontSize: 40,
    letterSpacing: -1.7,
    fontWeight: Typography.weight.bold,
    color: Colors.dark.text,
    marginBottom: Spacing.sm,
  },
  subtitle: {
    fontSize: Typography.size.base,
    color: Colors.dark.textSecondary,
    textAlign: 'center',
    lineHeight: Typography.size.base * Typography.lineHeight.relaxed,
    marginBottom: Spacing['3xl'],
  },
  tips: {
    width: '100%',
    gap: Spacing.base,
    marginBottom: Spacing['3xl'],
  },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
  },
  tipIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tipText: {
    fontSize: Typography.size.sm,
    color: Colors.dark.textSecondary,
    flex: 1,
  },
  footer: {
    paddingHorizontal: Spacing['2xl'],
    paddingBottom: Spacing['4xl'],
  },
  ctaButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: Colors.brand,
    paddingVertical: Spacing.base,
    borderRadius: BorderRadius.full,
  },
  ctaText: {
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.bg,
  },
});
