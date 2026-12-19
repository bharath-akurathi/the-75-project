import React from 'react';
import { Text } from 'react-native';
import { act } from '@testing-library/react-native';
import { renderRouter, fireEvent } from 'expo-router/testing-library';
import Root from './app/_layout';
import Setup from './app/(onboarding)/_layout';
import Welcome from './app/(onboarding)/welcome';
import Done from './app/(onboarding)/done';
import { useSetOnboarding } from './hooks/useOnboarding';
import { getPreferences, setOnboardingComplete } from './database/queries';

// Exercise the real SQLiteProvider, including its memoization of children.
jest.mock('../node_modules/expo-sqlite/build/ExpoSQLite', () => ({}));
jest.mock('../node_modules/expo-sqlite/build/SQLiteDatabase', () => ({
  openDatabaseAsync: async () => ({ closeAsync: async () => {} }),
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
  '(onboarding)/welcome': Welcome,
  '(onboarding)/mode': () => null,
  '(onboarding)/semester': () => null,
  '(onboarding)/periods': () => null,
  '(onboarding)/timetable': () => null,
  '(onboarding)/done': Done,
  '(tabs)/index': Home,
  'manage-exams': () => null,
  'manage-subjects': () => null,
  'manage-timings': () => null,
  'manage-schedule': () => null,
};

beforeEach(() => jest.clearAllMocks());

test('shows progress while preferences load, then opens the correct route', async () => {
  let finish!: (prefs: { onboarding_complete: number }) => void;
  (getPreferences as jest.Mock).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const ui = await renderRouter(routes);
  expect(ui.getByLabelText('Opening The 75 Project')).toBeTruthy();
  expect(ui.queryByText('Home')).toBeNull();
  expect(ui.queryByText('Set up my timetable')).toBeNull();

  await act(async () => { finish({ onboarding_complete: 1 }); });
  await ui.findByText('Home');
  expect(ui.queryByLabelText('Opening The 75 Project')).toBeNull();
});

test('new installation opens welcome', async () => {
  (getPreferences as jest.Mock).mockResolvedValue({ onboarding_complete: 0 });
  const ui = await renderRouter(routes);
  await ui.findByText('Set up my timetable');
  expect(ui.queryByText('Home')).toBeNull();
});

test('existing setup opens home, reset immediately shows welcome', async () => {
  (getPreferences as jest.Mock).mockResolvedValue({ onboarding_complete: 1 });
  const ui = await renderRouter(routes);
  await fireEvent.press(await ui.findByText('Home'));
  await ui.findByText('Set up my timetable');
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
