/** Setup for renderer tests (jsdom). */
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// CodeMirror measures text with Range rects, which jsdom does not implement.
const emptyRects = (): DOMRectList => {
  const list: DOMRect[] = [];
  return Object.assign(list, { item: () => null });
};
Range.prototype.getClientRects = emptyRects;
Range.prototype.getBoundingClientRect = () => new DOMRect();

afterEach(() => {
  cleanup();
});
