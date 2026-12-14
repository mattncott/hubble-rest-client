import hubbleDark from './hubble-dark.json';
import { TOKENS, type Theme, type Token } from './tokens';

/** Available themes, keyed by `settings.themeId`. Add a JSON file here to add a theme. */
export const THEMES: Record<string, { name: string; tokens: Theme }> = {
  'hubble-dark': { name: 'Hubble Dark', tokens: hubbleDark },
};

export const DEFAULT_THEME_ID = 'hubble-dark';

/** Writes every token as a CSS custom property (`--<token>`) on the root element. */
export function applyTheme(themeId: string, root: HTMLElement = document.documentElement): void {
  const theme = (THEMES[themeId] ?? THEMES[DEFAULT_THEME_ID])?.tokens;
  if (!theme) return;
  for (const token of TOKENS) root.style.setProperty(`--${token}`, theme[token]);
}

/** Current value of a theme token, for APIs that need a literal colour (e.g. `<input type="color">`). */
export function tokenValue(token: Token, root: HTMLElement = document.documentElement): string {
  return root.style.getPropertyValue(`--${token}`).trim();
}
