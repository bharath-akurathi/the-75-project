import React, { useCallback, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, StatusBar } from 'react-native';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { isRunningInExpoGo } from 'expo';
import * as SplashScreen from 'expo-splash-screen';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SQLiteProvider, type SQLiteDatabase } from 'expo-sqlite';
import { migrateDatabase } from '@/database/migrations';
import { getPreferences } from '@/database/queries';
import { OnboardingContext } from '@/hooks/useOnboarding';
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
      <SQLiteProvider databaseName="the75.db" onInit={initialize}>
        <OnboardingContext.Provider value={setComplete}>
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
            </Stack.Protected>
          </Stack>
        </OnboardingContext.Provider>
      </SQLiteProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.dark.bg },
  error: { alignItems: 'center', justifyContent: 'center', gap: 20, padding: 24 },
  message: { fontSize: 20, fontWeight: '600', color: Colors.dark.text, textAlign: 'center' },
  retry: { borderRadius: 24, paddingHorizontal: 28, paddingVertical: 14, backgroundColor: Colors.brand },
  label: { color: Colors.dark.bg, fontWeight: '700', fontSize: 16 },
});
