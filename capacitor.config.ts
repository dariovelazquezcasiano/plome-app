import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.local.appplomeria',
  appName: 'App Plomeria',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
};

export default config;
