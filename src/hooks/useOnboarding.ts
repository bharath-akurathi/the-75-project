import { createContext, useContext } from 'react';

type OnboardingState = {
  complete: boolean | null;
  setComplete: (complete: boolean) => void;
};

export const OnboardingContext = createContext<OnboardingState | null>(null);

export function useOnboarding() {
  const state = useContext(OnboardingContext);
  if (!state) throw new Error('Missing OnboardingContext');
  return state;
}

// Notify the router only after a successful setup or reset transaction.
export function useSetOnboarding() {
  return useOnboarding().setComplete;
}
