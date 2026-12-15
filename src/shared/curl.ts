/** Turns a resolved request into a bash/POSIX curl command (Copy as cURL). Pure. */

/** A request body before files are read: what the engine sends, and what curl is told to send. */
export type PreparedBody =
  | { kind: 'text'; text: string }
  | { kind: 'multipart'; fields: { name: string; value: string; file: boolean }[] }
  | { kind: 'file'; path: string };

export interface CurlInput {
  method: string;
  url: string;
  headers: [string, string][];
  body?: PreparedBody;
}

/** Single-quotes for a POSIX shell: nothing inside is interpreted; `'` becomes `'\''`. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** curl's -F reads `name=@"path"`; inside the double quotes only `\` and `"` need escaping. */
function formFile(path: string): string {
  return `@"${path.replace(/[\\"]/g, '\\$&')}"`;
}

/** curl -F parses `=`, `;` and `"` in a field name, so such a name could point at another file. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is rejected
const UNSAFE_FORM_NAME = /[=;"\x00-\x1f\x7f]/;

/** Throws (user-facing) when the request cannot be expressed safely as a curl command. */
export function toCurl({ method, url, headers, body }: CurlInput): string {
  // --globoff: curl would otherwise expand `[]` and `{}` in the URL into several requests.
  const args: string[] = [
    '--globoff',
    method === 'HEAD' ? '--head' : `-X ${shellQuote(method)}`,
    shellQuote(url),
    ...headers.map(([name, value]) => `-H ${shellQuote(`${name}: ${value}`)}`),
  ];
  if (body?.kind === 'text') args.push(`--data-raw ${shellQuote(body.text)}`);
  if (body?.kind === 'file') args.push(`--data-binary ${shellQuote(`@${body.path}`)}`);
  if (body?.kind === 'multipart') {
    for (const f of body.fields) {
      if (UNSAFE_FORM_NAME.test(f.name)) {
        throw new Error(
          `Multipart field ${JSON.stringify(f.name)}: field name can't be expressed in curl -F`,
        );
      }
      args.push(
        f.file
          ? `-F ${shellQuote(`${f.name}=${formFile(f.value)}`)}`
          : `--form-string ${shellQuote(`${f.name}=${f.value}`)}`,
      );
    }
  }
  return `curl ${args.join(' \\\n  ')}`;
}
