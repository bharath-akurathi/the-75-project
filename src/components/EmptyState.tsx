/**
 * The 75 Project — Empty State Component
 */

import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/theme/colors';
import { Typography } from '@/theme/typography';
import { Spacing } from '@/theme/spacing';

interface EmptyStateProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle?: string;
}

export function EmptyState({ icon, title, subtitle }: EmptyStateProps) {
  return (
    <View style={styles.container}>
      <Ionicons name={icon} size={42} color={Colors.brand} />
      <Text style={styles.title}>{title}</Text>
      {subtitle && <Text style={styles.subtitle}>{subtitle}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing['4xl'],
    paddingHorizontal: Spacing['2xl'],
  },
  title: {
    fontSize: Typography.size.xl,
    letterSpacing: -0.7,
    fontWeight: Typography.weight.semibold,
    color: Colors.dark.text,
    marginTop: Spacing.base,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: Typography.size.base,
    lineHeight: 22,
    color: Colors.dark.textMuted,
    marginTop: Spacing.sm,
    textAlign: 'center',
  },
});
