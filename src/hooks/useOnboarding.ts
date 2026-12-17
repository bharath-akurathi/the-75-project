import { createContext, useContext } from 'react';

// Notify the router only after a successful setup or reset transaction.
export const OnboardingContext = createContext<((complete: boolean) => void) | null>(null);

export function useSetOnboarding() {
  const update = useContext(OnboardingContext);
  if (!update) throw new Error('Missing OnboardingContext');
  return update;
}
