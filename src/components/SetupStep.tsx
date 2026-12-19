import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/theme/colors';

interface SetupStepProps {
  step: 1 | 2 | 3 | 4;
  title: string;
  description: string;
  children: React.ReactNode;
  onContinue: () => void;
}

export function SetupStep({ step, title, description, children, onContinue }: SetupStepProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.page, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16 }]}>
      <View style={styles.top}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={styles.back}
          onPress={() => router.back()}
        >
          <Ionicons name="arrow-back" size={22} color={Colors.dark.text} />
        </TouchableOpacity>
        <View style={styles.track}>
          {[1, 2, 3, 4].map(index => (
            <View key={index} style={[styles.segment, index <= step && styles.complete]} />
          ))}
        </View>
        <Text style={styles.count} accessibilityLabel={`Step ${step} of 4`}>{step} / 4</Text>
      </View>
      <ScrollView
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        <Text accessibilityRole="header" style={styles.title}>{title}</Text>
        <Text style={styles.description}>{description}</Text>
        {children}
      </ScrollView>
      <TouchableOpacity accessibilityRole="button" style={styles.next} onPress={onContinue}>
        <Text style={styles.action}>{step === 4 ? 'Finish setup' : 'Continue'}</Text>
        <Ionicons name={step === 4 ? 'checkmark' : 'arrow-forward'} size={22} color={Colors.dark.bg} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: Colors.dark.bg, width: '100%', maxWidth: 600, alignSelf: 'center' },
  top: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 22, gap: 24 },
  back: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: Colors.dark.bgCard,
    alignItems: 'center', justifyContent: 'center',
  },
  track: { flex: 1, flexDirection: 'row', gap: 5 },
  segment: { height: 4, flex: 1, borderRadius: 4, backgroundColor: Colors.dark.border },
  complete: { backgroundColor: Colors.brand },
  count: { color: Colors.dark.textSecondary, fontVariant: ['tabular-nums'], fontWeight: '600' },
  body: { paddingHorizontal: 22, paddingVertical: 30 },
  title: { color: Colors.dark.text, fontSize: 36, fontWeight: '800', letterSpacing: -1.6 },
  description: { color: Colors.dark.textSecondary, fontSize: 16, lineHeight: 23, marginTop: 10, marginBottom: 28 },
  next: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 22,
    paddingVertical: 16, paddingHorizontal: 24, marginTop: 12, backgroundColor: Colors.brand, borderRadius: 32,
  },
  action: { fontSize: 17, fontWeight: '700', color: Colors.dark.bg },
});
