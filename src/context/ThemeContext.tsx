import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  ReactNode
} from 'react';

/**
 * Supported application theme options.
 *
 * light  - Always use the light appearance.
 * dark   - Always use the dark appearance.
 * system - Follow the operating system preference.
 */
export type Theme = 'light' | 'dark' | 'system';

/**
 * Theme Context Interface.
 *
 * Defines the theme information and functions
 * that are accessible throughout the application.
 */
interface ThemeContextType {
  theme: Theme;
  isDark: boolean;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

/**
 * Create the Theme Context.
 *
 * The initial value remains undefined until
 * the application is wrapped with ThemeProvider.
 */
const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

/**
 * Read the previously saved theme preference.
 *
 * Retrieves the selected theme from localStorage.
 * If the browser environment or stored value is unavailable,
 * the application falls back to the system preference.
 */
function readSavedTheme(): Theme {

  // Handle environments where the browser window is unavailable.
  if (typeof window === 'undefined') {
    return 'system';
  }

  try {
    // Retrieve the previously selected theme.
    const saved = localStorage.getItem('diu_theme');

    // Accept only supported theme values.
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved;
    }

  } catch {
    // Ignore storage errors and use the default theme.
  }

  // Use the operating system theme as the default.
  return 'system';
}

/**
 * Theme Provider Component.
 *
 * Manages the selected application theme,
 * detects system appearance preferences,
 * and provides theme controls to child components.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {

  // Initialize the theme using the saved user preference.
  const [theme, setThemeState] = useState<Theme>(readSavedTheme);

  /**
   * Tracks whether the currently active appearance is dark.
   *
   * The initial value is determined from the saved preference.
   * When the selected theme is system, the browser preference
   * is used to determine the initial appearance.
   */
  const [isDark, setIsDark] = useState<boolean>(() => {

    // Use a safe default when the browser is unavailable.
    if (typeof window === 'undefined') {
      return false;
    }

    // Read the user's previously selected theme.
    const saved = readSavedTheme();

    // Explicit dark preference.
    if (saved === 'dark') {
      return true;
    }

    // Explicit light preference.
    if (saved === 'light') {
      return false;
    }

    // Follow the operating system preference.
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  /**
   * Theme Synchronization Effect.
   *
   * Applies the active theme to the document root
   * and listens for operating system appearance changes.
   */
  useEffect(() => {

    // Reference to the document root element.
    const root = document.documentElement;

    // Detect the operating system's dark mode preference.
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

    /**
     * Determines and applies the active theme.
     *
     * The selected theme takes priority when light or dark
     * is explicitly selected. Otherwise, system preference
     * determines the active appearance.
     */
    const applyTheme = () => {

      let activeIsDark = false;

      // Apply explicitly selected dark mode.
      if (theme === 'dark') {
        activeIsDark = true;

      // Apply explicitly selected light mode.
      } else if (theme === 'light') {
        activeIsDark = false;

      // Follow the system appearance preference.
      } else {
        activeIsDark = mediaQuery.matches;
      }

      // Synchronize the React state with the active appearance.
      setIsDark(activeIsDark);

      // Update the document root class for theme styling.
      if (activeIsDark) {
        root.classList.add('dark');
      } else {
        root.classList.remove('dark');
      }
    };

    // Apply the selected theme when the effect runs.
    applyTheme();

    /**
     * Handles operating system theme preference changes.
     *
     * System changes are applied only when the application
     * is configured to follow the system theme.
     */
    const handleChange = () => {
      if (theme === 'system') {
        applyTheme();
      }
    };

    // Subscribe to system appearance changes.
    mediaQuery.addEventListener('change', handleChange);

    // Remove the event listener when the effect is cleaned up.
    return () => mediaQuery.removeEventListener('change', handleChange);

  }, [theme]);

  /**
   * Update the selected application theme.
   *
   * Updates React state and attempts to save
   * the user's preference in localStorage.
   */
  const setTheme = useCallback((newTheme: Theme) => {

    // Update the selected theme state.
    setThemeState(newTheme);

    try {
      // Persist the selected theme for future visits.
      localStorage.setItem('diu_theme', newTheme);

    } catch {
      // Ignore storage errors without interrupting the application.
    }

  }, []);

  /**
   * Toggle between light and dark appearance.
   *
   * The next theme is determined from the current
   * active appearance rather than the selected preference.
   */
  const toggleTheme = useCallback(() => {

    // Switch to the opposite of the currently active appearance.
    setTheme(isDark ? 'light' : 'dark');

  }, [isDark, setTheme]);

  /**
   * Memoized Theme Context Value.
   *
   * Keeps the context object stable unless one of its
   * provided values or functions changes.
   */
  const contextValue = useMemo(
    () => ({
      theme,
      isDark,
      setTheme,
      toggleTheme
    }),
    [theme, isDark, setTheme, toggleTheme]
  );

  return (
    <ThemeContext.Provider value={contextValue}>

      {/* Render all child components with theme access. */}
      {children}

    </ThemeContext.Provider>
  );
}

/**
 * useTheme Custom Hook.
 *
 * Provides access to the current theme state
 * and theme control functions from any component
 * rendered inside ThemeProvider.
 */
export function useTheme(): ThemeContextType {

  // Retrieve the current theme context.
  const context = useContext(ThemeContext);

  // Prevent using the hook outside its provider.
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }

  // Return the available theme information and controls.
  return context;
}
