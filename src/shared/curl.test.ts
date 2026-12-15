import { describe, expect, it } from 'vitest';
import { shellQuote, toCurl } from './curl';

describe('shellQuote', () => {
  it('single-quotes and escapes embedded quotes', () => {
    expect(shellQuote("it's $HOME `x`")).toBe(`'it'\\''s $HOME \`x\`'`);
  });
});

describe('toCurl', () => {
  it('writes method, url and headers on continuation lines', () => {
    expect(
      toCurl({ method: 'GET', url: 'https://a.test/?q=1', headers: [['accept', 'x/y']] }),
    ).toBe(`curl --globoff \\\n  -X 'GET' \\\n  'https://a.test/?q=1' \\\n  -H 'accept: x/y'`);
  });

  it('uses --head for HEAD', () => {
    expect(toCurl({ method: 'HEAD', url: 'http://a', headers: [] })).toBe(
      `curl --globoff \\\n  --head \\\n  'http://a'`,
    );
  });

  it('sends text bodies with --data-raw so a leading @ is not a file', () => {
    const out = toCurl({
      method: 'POST',
      url: 'http://a',
      headers: [],
      body: { kind: 'text', text: "@/etc/passwd 'x'" },
    });
    expect(out).toContain(`--data-raw '@/etc/passwd '\\''x'\\'''`);
  });

  it('sends a binary file with --data-binary', () => {
    const out = toCurl({
      method: 'PUT',
      url: 'http://a',
      headers: [],
      body: { kind: 'file', path: '/tmp/a b.bin' },
    });
    expect(out).toContain(`--data-binary '@/tmp/a b.bin'`);
  });

  it('uses --form-string for text fields and -F only for files', () => {
    const out = toCurl({
      method: 'POST',
      url: 'http://a',
      headers: [],
      body: {
        kind: 'multipart',
        fields: [
          { name: 'note', value: '@not-a-file;type=x', file: false },
          { name: 'doc', value: 'C:\\dir\\"q".txt', file: true },
        ],
      },
    });
    expect(out).toContain(`--form-string 'note=@not-a-file;type=x'`);
    expect(out).toContain(`-F 'doc=@"C:\\\\dir\\\\\\"q\\".txt"'`);
  });

  it('always turns off URL globbing so [] and {} are sent as typed', () => {
    for (const url of ['http://a/?ids[]=1', 'http://a/{x}']) {
      expect(toCurl({ method: 'GET', url, headers: [] })).toMatch(/^curl --globoff /);
    }
  });

  it.each(['x=@/etc/passwd', 'a;type=x', 'q"', 'line\nbreak', 'nul\u0000'])(
    'refuses multipart field name %j (file or text) that curl -F would misparse',
    (name) => {
      for (const file of [true, false]) {
        expect(() =>
          toCurl({
            method: 'POST',
            url: 'http://a',
            headers: [],
            body: { kind: 'multipart', fields: [{ name, value: '/p.png', file }] },
          }),
        ).toThrow("field name can't be expressed in curl -F");
      }
    },
  );
});
