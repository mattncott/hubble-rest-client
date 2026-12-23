import { useState, type ReactNode } from 'react';
import { DEFAULT_INTEGER_RANGE, GENERATOR_LABELS } from '../../../shared/dynamic';
import {
  GENERATOR_TYPES,
  type GeneratedSource,
  type GeneratorType,
  type Id,
  type MaxAgeUnit,
  type OffsetUnit,
  type ResponseSource,
  type SendPolicy,
  type TreeItem,
  type Variable,
  type VariableSource,
} from '../../../shared/models';
import { SECRET_MASK } from '../../../shared/constants';
import { api, errorText } from '../../api';
import { storeTokens } from '../../stores/tabs-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Modal } from '../Modal';

/**
 * An integer field that keeps what is typed ("-", "") and commits each whole number, clamped
 * to the stored schema's bounds; leaving the field shows the committed value again.
 */
function IntInput({
  id,
  value,
  onCommit,
  max = 1e12,
  min = -max,
}: {
  id: string;
  value: number;
  onCommit: (value: number) => void;
  max?: number;
  min?: number;
}) {
  const [text, setText] = useState(String(value));
  const clamp = (n: number): number => Math.min(max, Math.max(min, n));
  return (
    <input
      className="input"
      inputMode="numeric"
      id={id}
      data-testid={id}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        if (/^\s*-?\d+\s*$/.test(e.target.value)) onCommit(clamp(Number(e.target.value)));
      }}
      onBlur={() => {
        setText(String(value));
      }}
    />
  );
}

/** Settings of a generated or from-response variable, edited in place, with a Test button. */
export function DynamicVariableEditor({
  variable,
  projectId,
  inline = false,
  onChange,
  onClose,
}: {
  variable: Variable & { source: VariableSource };
  /** Project variables use requests of this project only; null: any project (environments). */
  projectId: Id | null;
  /** A tag inside a request, not a variable. */
  inline?: boolean;
  onChange: (source: VariableSource) => void;
  onClose: () => void;
}) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const { source } = variable;

  const test = async (): Promise<void> => {
    setTesting(true);
    setResult(null);
    try {
      await useWorkspace.getState().flush(); // A source request is read from disk.
      const { value, sourceTokens } = await api().vars.test({ projectId, variable });
      for (const tokens of sourceTokens) storeTokens(tokens);
      setResult({ ok: true, text: variable.secret ? SECRET_MASK : value || '(empty)' });
    } catch (err) {
      setResult({ ok: false, text: errorText(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal
      title={`${source.kind === 'generated' ? 'Generated' : 'From response'}: ${variable.key || (inline ? 'inline value' : 'variable')}`}
      onClose={onClose}
      testId="dynamic-editor"
      footer={
        <>
          {result && (
            <output
              className={`dynamic-result mono${result.ok ? '' : ' warning-text'}`}
              data-testid="dynamic-test-result"
            >
              {result.text}
            </output>
          )}
          <button
            className="button"
            data-testid="dynamic-test"
            disabled={testing}
            onClick={() => void test()}
          >
            {testing ? 'Testing…' : 'Test'}
          </button>
          <button className="button primary" data-testid="dynamic-done" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {source.kind === 'generated' ? (
        <GeneratedFields source={source} inline={inline} onChange={onChange} />
      ) : (
        <ResponseFields source={source} projectId={projectId} onChange={onChange} />
      )}
    </Modal>
  );
}

/** One label/control row of the form grid; `htmlFor` is the id of the main control. */
function Row({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <>
      <label htmlFor={htmlFor}>{label}</label>
      <div className="row-inline">{children}</div>
    </>
  );
}

function GeneratedFields({
  source,
  inline,
  onChange,
}: {
  source: GeneratedSource;
  inline: boolean;
  onChange: (source: GeneratedSource) => void;
}) {
  const set = (patch: Partial<GeneratedSource>): void => {
    onChange({ ...source, ...patch });
  };
  return (
    <div className="form-grid">
      <Row label="Generator" htmlFor="dynamic-generator">
        <select
          className="select"
          id="dynamic-generator"
          data-testid="dynamic-generator"
          value={source.generator}
          onChange={(e) => {
            onChange({ kind: 'generated', generator: e.target.value as GeneratorType });
          }}
        >
          {GENERATOR_TYPES.map((g) => (
            <option key={g} value={g}>
              {GENERATOR_LABELS[g]}
            </option>
          ))}
        </select>
      </Row>
      {source.generator === 'datetime' && (
        <>
          <Row label="Format" htmlFor="dynamic-format">
            <input
              className="input mono"
              id="dynamic-format"
              data-testid="dynamic-format"
              placeholder="ISO 8601"
              maxLength={200}
              value={source.format ?? ''}
              onChange={(e) => {
                set({ format: e.target.value });
              }}
            />
          </Row>
          <p className="hint span-all">
            Tokens: yyyy yy MM M dd d HH H hh mm ss SSS a. Other text is kept; put letters in
            &apos;quotes&apos; to keep them as they are. Empty: ISO 8601.
          </p>
          <Row label="Time zone" htmlFor="dynamic-utc">
            <select
              className="select"
              id="dynamic-utc"
              data-testid="dynamic-utc"
              value={source.utc === false ? 'local' : 'utc'}
              onChange={(e) => {
                set({ utc: e.target.value === 'utc' });
              }}
            >
              <option value="utc">UTC</option>
              <option value="local">Local</option>
            </select>
          </Row>
          <Row label="Offset from now" htmlFor="dynamic-offset">
            <IntInput
              id="dynamic-offset"
              value={source.offset ?? 0}
              onCommit={(n) => {
                set({ offset: n });
              }}
            />
            <select
              className="select"
              aria-label="Offset unit"
              data-testid="dynamic-offset-unit"
              value={source.offsetUnit ?? 'seconds'}
              onChange={(e) => {
                set({ offsetUnit: e.target.value as OffsetUnit });
              }}
            >
              <option value="seconds">seconds</option>
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </Row>
        </>
      )}
      {source.generator === 'integer' && (
        <>
          <Row label="Minimum" htmlFor="dynamic-min">
            <IntInput
              id="dynamic-min"
              value={source.min ?? DEFAULT_INTEGER_RANGE.min}
              onCommit={(n) => {
                set({ min: n });
              }}
            />
          </Row>
          <Row label="Maximum" htmlFor="dynamic-max">
            <IntInput
              id="dynamic-max"
              value={source.max ?? DEFAULT_INTEGER_RANGE.max}
              onCommit={(n) => {
                set({ max: n });
              }}
            />
          </Row>
        </>
      )}
      <p className="hint span-all">
        {inline
          ? 'A new value is generated for every use. To use the same value twice in one send, define an environment or project variable instead.'
          : 'A new value is generated for every send; each use in one send gets the same value.'}
      </p>
    </div>
  );
}

/** Every request of the tree, labelled with its folder path. */
function requestOptions(items: TreeItem[], prefix = ''): { id: Id; label: string }[] {
  return items.flatMap((item) =>
    item.kind === 'folder'
      ? requestOptions(item.items, `${prefix}${item.name} / `)
      : [{ id: item.id, label: `${prefix}${item.name}` }],
  );
}

function ResponseFields({
  source,
  projectId,
  onChange,
}: {
  source: ResponseSource;
  projectId: Id | null;
  onChange: (source: ResponseSource) => void;
}) {
  const allProjects = useWorkspace((s) => s.projects);
  const saveHistory = useWorkspace((s) => s.settings.saveHistory);
  const projects = projectId === null ? allProjects : allProjects.filter((p) => p.id === projectId);
  const set = (patch: Partial<ResponseSource>): void => {
    onChange({ ...source, ...patch });
  };
  return (
    <div className="form-grid">
      <Row label="Source request" htmlFor="dynamic-request">
        <select
          className="select"
          id="dynamic-request"
          data-testid="dynamic-request"
          value={source.requestId}
          onChange={(e) => {
            set({ requestId: e.target.value });
          }}
        >
          <option value="">Choose a request…</option>
          {projects.map((p) => (
            <optgroup key={p.id} label={p.name}>
              {requestOptions(p.items).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Row>
      <Row label="Take the value from" htmlFor="dynamic-from">
        <select
          className="select"
          id="dynamic-from"
          data-testid="dynamic-from"
          value={source.from}
          onChange={(e) => {
            set({ from: e.target.value as ResponseSource['from'] });
          }}
        >
          <option value="body">Body (JSONPath)</option>
          <option value="header">Header</option>
        </select>
      </Row>
      <Row label={source.from === 'body' ? 'JSONPath' : 'Header name'} htmlFor="dynamic-path">
        <input
          className="input mono"
          id="dynamic-path"
          data-testid="dynamic-path"
          placeholder={source.from === 'body' ? '$.id' : 'X-Request-Id'}
          maxLength={1000}
          value={source.path}
          onChange={(e) => {
            set({ path: e.target.value });
          }}
        />
      </Row>
      {source.from === 'body' && (
        <p className="hint span-all" data-testid="dynamic-jsonpath-help">
          Supported JSONPath: <code>$</code> (the whole body), <code>.name</code>,{' '}
          <code>[&apos;name&apos;]</code>, <code>[0]</code> and <code>[-1]</code> (from the end),{' '}
          <code>[*]</code> or <code>.*</code> (every item) and <code>..name</code> (anywhere below).
          No filters or expressions. The first match is used; anything but a string is used as JSON.
        </p>
      )}
      <Row label="Send the source request" htmlFor="dynamic-policy">
        <select
          className="select"
          id="dynamic-policy"
          data-testid="dynamic-policy"
          value={source.policy}
          onChange={(e) => {
            set({ policy: e.target.value as SendPolicy });
          }}
        >
          <option value="always">Always (before every use)</option>
          <option value="expired">When the last response has expired</option>
          <option value="never">Never (use the last response; send once if there is none)</option>
        </select>
      </Row>
      {source.policy === 'expired' && (
        <Row label="Maximum age" htmlFor="dynamic-max-age">
          <IntInput
            id="dynamic-max-age"
            value={source.maxAge}
            max={1_000_000}
            min={0}
            onCommit={(n) => {
              set({ maxAge: n });
            }}
          />
          <select
            className="select"
            aria-label="Maximum age unit"
            data-testid="dynamic-max-age-unit"
            value={source.maxAgeUnit}
            onChange={(e) => {
              set({ maxAgeUnit: e.target.value as MaxAgeUnit });
            }}
          >
            <option value="seconds">seconds</option>
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
          </select>
        </Row>
      )}
      <p className="hint span-all">
        The last response is the newest entry in the source request&apos;s response history, reused
        only under the environment it was sent with. A response that is not 2xx, or over 1 MB
        (history keeps only the first 1 MB), is never reused: it is sent again.
      </p>
      {!saveHistory && (
        <p className="warning-text span-all" data-testid="dynamic-history-off">
          Response history is off in Settings, so the source request is sent every time (as with
          Always).
        </p>
      )}
    </div>
  );
}
