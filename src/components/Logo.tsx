import React from 'react';
import { Image } from 'react-native';

/** The same stacked 75 used on the launcher, with transparent margins. */
export function Logo({ size = 80 }: { size?: number }) {
  return (
    <Image
      source={require('../../assets/images/splash-icon.png')}
      style={{ width: size, height: size }}
      fadeDuration={0}
      accessible={false}
    />
  );
}
