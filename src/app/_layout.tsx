import React, { useCallback, useState } from 'react';
import { ActivityIndicator, View, Text, TouchableOpacity, StyleSheet, StatusBar } from 'react-native';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { isRunningInExpoGo } from 'expo';
import * as SplashScreen from 'expo-splash-screen';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SQLiteProvider, type SQLiteDatabase } from 'expo-sqlite';
import { migrateDatabase } from '@/database/migrations';
import { getPreferences } from '@/database/queries';
import { OnboardingContext, useOnboarding } from '@/hooks/useOnboarding';
import { Colors } from '@/theme/colors';

if (!isRunningInExpoGo()) SplashScreen.setOptions({ duration: 0, fade: false });

export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return (
    <View style={[styles.root, styles.error]}>
      <Text style={styles.message}>Couldn’t open The 75 Project.</Text>
      <TouchableOpacity accessibilityRole="button" style={styles.retry} onPress={retry}>
        <Text style={styles.label}>Try again</Text>
      </TouchableOpacity>
    </View>
  );
}

export default function RootLayout() {
  const [complete, setComplete] = useState<boolean | null>(null);
  // SQLiteProvider mounts its children only after this callback finishes.
  const initialize = useCallback(async (db: SQLiteDatabase) => {
    await migrateDatabase(db);
    const prefs = await getPreferences(db);
    setComplete(prefs.onboarding_complete === 1);
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <StatusBar barStyle="light-content" backgroundColor={Colors.dark.bg} />
      {complete === null && (
        <ActivityIndicator
          style={StyleSheet.absoluteFill}
          accessibilityLabel="Opening The 75 Project"
          color={Colors.brand}
          size="large"
        />
      )}
      <OnboardingContext.Provider value={{ complete, setComplete }}>
        <SQLiteProvider databaseName="the75.db" onInit={initialize}>
          <RootNavigator />
        </SQLiteProvider>
      </OnboardingContext.Provider>
    </GestureHandlerRootView>
  );
}

// SQLiteProvider memoizes its initial children. Read live state through context
// so the route guards update after initialization, setup and reset.
function RootNavigator() {
  const { complete } = useOnboarding();
  if (complete === null) return null;

  return (
    <Stack
      screenOptions={{
        headerShown: false,
        contentStyle: { backgroundColor: Colors.dark.bg },
        gestureEnabled: false,
      }}
    >
      <Stack.Protected guard={complete === false}>
        <Stack.Screen name="(onboarding)" options={{ animation: 'none' }} />
      </Stack.Protected>
      <Stack.Protected guard={complete === true}>
        <Stack.Screen name="(tabs)" options={{ animation: 'none' }} />
        <Stack.Screen name="manage-exams" />
        <Stack.Screen name="manage-subjects" />
        <Stack.Screen name="manage-timings" />
        <Stack.Screen name="manage-schedule" />
      </Stack.Protected>
    </Stack>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.dark.bg },
  error: { alignItems: 'center', justifyContent: 'center', gap: 20, padding: 24 },
  message: { fontSize: 20, fontWeight: '600', color: Colors.dark.text, textAlign: 'center' },
  retry: { borderRadius: 24, paddingHorizontal: 28, paddingVertical: 14, backgroundColor: Colors.brand },
  label: { color: Colors.dark.bg, fontWeight: '700', fontSize: 16 },
});
