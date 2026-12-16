import 'react-native-url-polyfill/auto';
import { Stack, useNavigationContainerRef, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite';
import { AuthProvider, useAuth } from '@/lib/auth/AuthContext';
import { initializeNotifications, setNavigationRef } from '@/lib/notifications/scheduler';
import { flushOutbox } from '@/lib/database/syncWorker';
import { migrateDatabase } from '@/lib/database/migrations';
import { Colors } from '@/theme/colors';
import { ThemeProvider, useTheme } from '@/lib/theme/ThemeContext';
import { checkOnboardingComplete } from '@/lib/database/queries';
import { subscribeAppReset } from '@/lib/database/resetSignal';

function NavigationGuard({ children }: { children: React.ReactNode }) {
  const { mode: authMode, user, localUserId } = useAuth();
  const db = useSQLiteContext();
  const router = useRouter();
  const segments = useSegments();
  const [isReady, setIsReady] = useState(false);
  const [onboardingComplete, setOnboardingComplete] = useState(false);
  const [resetTick, setResetTick] = useState(0);

  useEffect(() => {
    return subscribeAppReset(() => {
      setOnboardingComplete(false);
      setResetTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function checkState() {
      if (authMode === 'loading') return;

      if (authMode === 'unauthenticated') {
        if (!cancelled) {
          setOnboardingComplete(false);
          setIsReady(true);
        }
        return;
      }

      try {
        const isComplete = await checkOnboardingComplete(db, localUserId, user?.id);
        if (!cancelled) {
          setOnboardingComplete(isComplete);
          setIsReady(true);
        }
      } catch (err) {
        console.error('Error checking onboarding:', err);
        if (!cancelled) {
          setOnboardingComplete(false);
          setIsReady(true);
        }
      }
    }

    checkState();

    return () => {
      cancelled = true;
    };
  }, [authMode, db, segments, user, localUserId, resetTick]);

  useEffect(() => {
    if (!isReady || authMode === 'loading') return;

    const inAuthGroup = segments[0] === '(auth)';
    const inOnboardingGroup = segments[0] === '(onboarding)';

    if (authMode === 'unauthenticated') {
      if (!inAuthGroup) {
        router.replace('/(auth)/welcome');
      }
    } else if (!onboardingComplete && !inOnboardingGroup) {
      router.replace('/(onboarding)/welcome');
    } else if (onboardingComplete) {
      if (inOnboardingGroup || (inAuthGroup && authMode === 'authenticated')) {
        router.replace('/(tabs)');
      }
    }
  }, [isReady, authMode, onboardingComplete, segments, router]);

  if (!isReady || authMode === 'loading') {
    return <View style={styles.loading} />;
  }

  return <>{children}</>;
}

function AppContent() {
  const { isDark } = useTheme();
  const navRef = useNavigationContainerRef();

  useEffect(() => {
    setNavigationRef(navRef as any);
  }, [navRef]);

  useEffect(() => {
    initializeNotifications().catch(console.error);

    const syncInterval = setInterval(() => {
      flushOutbox().catch(console.error);
    }, 30000);

    flushOutbox().catch(console.error);

    return () => clearInterval(syncInterval);
  }, []);

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: Colors.dark.bg },
          animation: 'fade',
          gestureEnabled: false,
        }}
      >
        <Stack.Screen name="index" />
        <Stack.Screen name="(auth)" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="(onboarding)" options={{ animation: 'fade', gestureEnabled: false }} />
        <Stack.Screen name="(tabs)" options={{ animation: 'fade', gestureEnabled: false }} />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SQLiteProvider databaseName="the75.db" onInit={migrateDatabase}>
        <ThemeProvider>
          <AuthProvider>
            <NavigationGuard>
              <AppContent />
            </NavigationGuard>
          </AuthProvider>
        </ThemeProvider>
      </SQLiteProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: Colors.dark.bg },
  loading: { flex: 1, backgroundColor: Colors.dark.bg },
});
