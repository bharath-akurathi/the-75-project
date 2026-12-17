import React from 'react';
import { Text } from 'react-native';
import { renderRouter, fireEvent } from 'expo-router/testing-library';
import Root from './app/_layout';
import Setup from './app/(onboarding)/_layout';
import Done from './app/(onboarding)/done';
import { useSetOnboarding } from './hooks/useOnboarding';
import { getPreferences, setOnboardingComplete } from './database/queries';

jest.mock('expo-sqlite', () => ({
  SQLiteProvider: ({ children, onInit }: {
    children: React.ReactNode;
    onInit: (db: object) => Promise<void>;
  }) => {
    const React = require('react');
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => { onInit({}).then(() => setReady(true)); }, [onInit]);
    return ready ? children : null;
  },
  useSQLiteContext: () => ({}),
}));
jest.mock('./database/migrations', () => ({ migrateDatabase: jest.fn() }));
jest.mock('./database/queries', () => ({
  getPreferences: jest.fn(),
  setOnboardingComplete: jest.fn(),
}));
jest.mock('@expo/vector-icons/Ionicons', () => () => null);

function Home() {
  const setComplete = useSetOnboarding();
  return <Text onPress={() => setComplete(false)}>Home</Text>;
}

const routes = {
  _layout: Root,
  '(onboarding)/_layout': Setup,
  '(onboarding)/welcome': () => <Text>Welcome</Text>,
  '(onboarding)/mode': () => null,
  '(onboarding)/semester': () => null,
  '(onboarding)/periods': () => null,
  '(onboarding)/timetable': () => null,
  '(onboarding)/done': Done,
  '(tabs)/index': Home,
  'manage-exams': () => null,
  'manage-subjects': () => null,
};

beforeEach(() => jest.clearAllMocks());

test('new installation opens welcome', async () => {
  (getPreferences as jest.Mock).mockResolvedValue({ onboarding_complete: 0 });
  const ui = await renderRouter(routes);
  await ui.findByText('Welcome');
  expect(ui.queryByText('Home')).toBeNull();
});

test('existing setup opens home, reset immediately shows welcome', async () => {
  (getPreferences as jest.Mock).mockResolvedValue({ onboarding_complete: 1 });
  const ui = await renderRouter(routes);
  await fireEvent.press(await ui.findByText('Home'));
  await ui.findByText('Welcome');
  expect(getPreferences).toHaveBeenCalledTimes(1);
});

test('finishing setup enters home without another preferences lookup', async () => {
  (getPreferences as jest.Mock).mockResolvedValue({ onboarding_complete: 0 });
  const ui = await renderRouter(routes, { initialUrl: '/done' });
  await fireEvent.press(await ui.findByText('Start Tracking'));
  await ui.findByText('Home');
  expect(setOnboardingComplete).toHaveBeenCalledTimes(1);
  expect(getPreferences).toHaveBeenCalledTimes(1);
});
