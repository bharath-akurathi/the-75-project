/** Warm paper, graphite and signal orange. */
export const Colors = {
  brand: '#FF7043',
  brandWash: 'rgba(255, 112, 67, 0.10)',
  amber: '#FFC27A',
  accent: '#9ADBD1',

  success: '#9DE5BA',
  successBg: 'rgba(157, 229, 186, 0.12)',
  warning: '#FFC27A',
  warningBg: 'rgba(255, 194, 122, 0.12)',
  danger: '#FF877E',
  dangerBg: 'rgba(255, 135, 126, 0.12)',

  // === Dark Theme (primary) ===
  dark: {
    bg: '#111112',
    bgElevated: '#19191B',
    bgCard: '#202023',
    bgCardHover: '#353538',
    border: '#353538',
    borderLight: '#202023',
    text: '#FAF7F0',
    textSecondary: '#C2C0BC',
    textMuted: '#A19FA1',
    overlay: 'rgba(0, 0, 0, 0.6)',
  },

  // === Light Theme (future-proofing) ===
  light: {
    bg: '#FAF7F0',
    bgElevated: '#F5F5F4',
    bgCard: '#FFFFFF',
    bgCardHover: '#F5F5F4',
    border: '#E7E5E4',
    borderLight: '#F5F5F4',
    text: '#19191B',
    textSecondary: '#57534E',
    textMuted: '#C2C0BC',
    overlay: 'rgba(0, 0, 0, 0.3)',
  },

  // === Status card backgrounds ===
  present: {
    bg: 'rgba(157, 229, 186, 0.08)',
    border: 'rgba(157, 229, 186, 0.3)',
    text: '#9DE5BA',
  },
  absent: {
    bg: 'rgba(255, 135, 126, 0.08)',
    border: 'rgba(255, 135, 126, 0.3)',
    text: '#FF877E',
  },
  cancelled: {
    bg: 'rgba(168, 162, 158, 0.08)',
    border: 'rgba(168, 162, 158, 0.3)',
    text: '#C2C0BC',
  },
} as const;

export type ColorTheme = typeof Colors.dark;
