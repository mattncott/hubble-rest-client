import { afterEach, describe, expect, it } from 'vitest';
import { applyTheme, DEFAULT_THEME_ID, THEMES, tokenValue } from './apply-theme';
import { TOKENS } from './tokens';

const defaultTheme = THEMES[DEFAULT_THEME_ID];

afterEach(() => {
  if (defaultTheme) THEMES[DEFAULT_THEME_ID] = defaultTheme;
  document.documentElement.removeAttribute('style');
});

describe('applyTheme', () => {
  it('writes every token as a CSS variable on the root element', () => {
    applyTheme(DEFAULT_THEME_ID);
    for (const token of TOKENS) {
      expect(tokenValue(token)).toBe(defaultTheme?.tokens[token]);
    }
  });

  it('can target another element', () => {
    const el = document.createElement('div');
    applyTheme(DEFAULT_THEME_ID, el);
    expect(tokenValue('text', el)).toBe(defaultTheme?.tokens.text);
    expect(tokenValue('text')).toBe('');
  });

  it('falls back to the default theme for an unknown id', () => {
    applyTheme('no-such-theme');
    expect(tokenValue('text')).toBe(defaultTheme?.tokens.text);
  });

  it('does nothing when no theme is registered at all', () => {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- restored in afterEach.
    delete THEMES[DEFAULT_THEME_ID];
    applyTheme('no-such-theme');
    expect(tokenValue('text')).toBe('');
  });
});
