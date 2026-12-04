import * as SecureStore from 'expo-secure-store';
import {
  Appearance, Platform, useColorScheme,
} from 'react-native';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode,
} from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ColorScheme = Exclude<ThemePreference, 'system'>;

export type AppColors = {
  background: string;
  surface: string;
  surfaceAlt: string;
  text: string;
  muted: string;
  border: string;
  inputBackground: string;
  brand: string;
  brandAccent: string;
  brandText: string;
  brandSoft: string;
  brandSoftText: string;
  onBrandMuted: string;
  danger: string;
  dangerSoft: string;
  subtleButton: string;
  subtleButtonText: string;
  disabledBackground: string;
  disabledText: string;
  progressTrack: string;
  progressFill: string;
  overlay: string;
};

const palettes: Record<ColorScheme, AppColors> = {
  light: {
    background: '#F7F1E9',
    surface: '#FFFCF8',
    surfaceAlt: '#F1E7DC',
    text: '#2B2024',
    muted: '#74666A',
    border: '#E1D2C7',
    inputBackground: '#FFFCF8',
    brand: '#5A3043',
    brandAccent: '#51283B',
    brandText: '#FFFFFF',
    brandSoft: '#F0E2E8',
    brandSoftText: '#51283B',
    onBrandMuted: '#E8D6DE',
    danger: '#A12A24',
    dangerSoft: '#FCEBE9',
    subtleButton: '#EFE4DA',
    subtleButtonText: '#4C343D',
    disabledBackground: '#EEE8E2',
    disabledText: '#7D7370',
    progressTrack: '#73545C',
    progressFill: '#E9BD77',
    overlay: 'rgba(0, 0, 0, 0.48)',
  },
  dark: {
    background: '#171216',
    surface: '#241B20',
    surfaceAlt: '#30242B',
    text: '#F7F0EA',
    muted: '#C4B4B5',
    border: '#493740',
    inputBackground: '#20181D',
    brand: '#704053',
    brandAccent: '#E9B977',
    brandText: '#FFFFFF',
    brandSoft: '#3A2932',
    brandSoftText: '#F0D8E1',
    onBrandMuted: '#E9DCE0',
    danger: '#FF8D83',
    dangerSoft: '#3B211E',
    subtleButton: '#3A2D33',
    subtleButtonText: '#F2E7E1',
    disabledBackground: '#362C30',
    disabledText: '#ADA0A1',
    progressTrack: '#654A53',
    progressFill: '#E9B977',
    overlay: 'rgba(0, 0, 0, 0.72)',
  },
};

const PREFERENCE_KEY = 'green-fork-theme-preference';

type ThemeContextValue = {
  colors: AppColors;
  scheme: ColorScheme;
  preference: ThemePreference;
  preferenceReady: boolean;
  preferenceSaving: boolean;
  preferenceError: string;
  setPreference: (preference: ThemePreference) => Promise<void>;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

async function readPreference(): Promise<ThemePreference | null> {
  const value = Platform.OS === 'web'
    ? globalThis.localStorage.getItem(PREFERENCE_KEY)
    : await SecureStore.getItemAsync(PREFERENCE_KEY);
  if (value === null) return null;
  if (!isThemePreference(value)) throw new Error('Stored appearance preference is invalid.');
  return value;
}

async function writePreference(preference: ThemePreference): Promise<void> {
  if (Platform.OS === 'web') {
    globalThis.localStorage.setItem(PREFERENCE_KEY, preference);
    return;
  }
  await SecureStore.setItemAsync(PREFERENCE_KEY, preference);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();
  const [preference, setPreferenceState] = useState<ThemePreference>('system');
  const [preferenceReady, setPreferenceReady] = useState(false);
  const [preferenceSaving, setPreferenceSaving] = useState(false);
  const [preferenceError, setPreferenceError] = useState('');
  const scheme: ColorScheme = preference === 'system' ? systemScheme ?? 'light' : preference;
  const colors = palettes[scheme];

  useEffect(() => {
    let active = true;
    readPreference()
      .then(saved => { if (active && saved) setPreferenceState(saved); })
      .catch(error => {
        console.error('Unable to load the saved appearance preference.', error);
        if (active) setPreferenceError('We could not load your saved appearance preference.');
      })
      .finally(() => { if (active) setPreferenceReady(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web') Appearance.setColorScheme(preference === 'system' ? 'auto' : preference);
  }, [preference]);

  const setPreference = useCallback(async (nextPreference: ThemePreference) => {
    setPreferenceSaving(true);
    setPreferenceError('');
    try {
      await writePreference(nextPreference);
      setPreferenceState(nextPreference);
    } catch (error) {
      console.error('Unable to save the appearance preference.', error);
      setPreferenceError('We could not save your appearance preference. Your current mode is unchanged.');
    } finally {
      setPreferenceSaving(false);
    }
  }, []);

  const value = useMemo<ThemeContextValue>(() => ({
    colors,
    scheme,
    preference,
    preferenceReady,
    preferenceSaving,
    preferenceError,
    setPreference,
  }), [colors, scheme, preference, preferenceReady, preferenceSaving, preferenceError, setPreference]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useAppTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useAppTheme must be used within a ThemeProvider.');
  return context;
}
