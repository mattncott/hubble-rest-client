import { useEffect, useState, type ReactNode } from 'react';
import {
  DEFAULT_REDIRECT_URI,
  type Auth,
  type OAuth2Auth,
  type RequestDefinition,
} from '../../../shared/models';
import { findRequest } from '../../../shared/tree';
import { api, errorText } from '../../api';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { SingleLineInput } from '../editor/SingleLineInput';
import { useWorkspace } from '../../stores/workspace-store';

interface AuthEditorProps {
  projectId: string;
  request: RequestDefinition;
  onChange: (fn: (r: RequestDefinition) => RequestDefinition) => void;
}

const LABELS: Record<Auth['type'], string> = {
  none: 'None',
  bearer: 'Bearer Token',
  basic: 'Basic Auth',
  apikey: 'API Key',
  oauth2: 'OAuth 2.0',
};

function defaultAuth(type: Auth['type']): Auth {
  switch (type) {
    case 'none':
      return { type };
    case 'bearer':
      return { type, token: '', prefix: 'Bearer' };
    case 'basic':
      return { type, username: '', password: '' };
    case 'apikey':
      return { type, key: '', value: '', addTo: 'header' };
    case 'oauth2':
      return {
        type,
        grantType: 'authorization_code',
        accessTokenUrl: '',
        authUrl: '',
        clientId: '',
        clientSecret: '',
        scope: '',
        redirectUri: DEFAULT_REDIRECT_URI,
        clientAuth: 'header',
        accessToken: '',
        refreshToken: '',
        expiresAt: null,
        headerPrefix: 'Bearer',
      };
  }
}

/**
 * The auth a request had under each type it was switched away from, so switching back in this
 * session restores it (key: `requestId:type`). Memory only, never saved.
 */
const previousAuth = new Map<string, Auth>();

/** Text input with a label; secrets are masked until shown. Ids double as test ids. */
function Field({
  projectId,
  name,
  label,
  value,
  secret = false,
  placeholder,
  onChange,
}: {
  projectId: string;
  name: string;
  label: string;
  value: string;
  secret?: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const [shown, setShown] = useState(false);
  const id = `auth-${name}`;
  const input = (
    <SingleLineInput
      projectId={projectId}
      id={id}
      labelledBy={`${id}-label`}
      className="input mono"
      masked={secret && !shown}
      value={value}
      placeholder={placeholder ?? 'Value or {{variable}}'}
      testId={id}
      onChange={onChange}
    />
  );
  return (
    <>
      <label id={`${id}-label`} onClick={() => document.getElementById(id)?.focus()}>
        {label}
      </label>
      {secret ? (
        <div className="input-with-button">
          {input}
          <button
            className="button"
            data-testid={`${id}-toggle`}
            onClick={() => {
              setShown((v) => !v);
            }}
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        </div>
      ) : (
        input
      )}
    </>
  );
}

export function AuthEditor({ projectId, request, onChange }: AuthEditorProps) {
  const { auth } = request;
  /** Patches the auth, unless its type changed before the edit applies. */
  const set = (patch: Partial<Auth>): void => {
    onChange((r) =>
      r.auth.type === auth.type ? { ...r, auth: { ...r.auth, ...patch } as Auth } : r,
    );
  };
  const field = (name: string, label: string, value: string, secret = false) => (
    <Field
      projectId={projectId}
      name={name}
      label={label}
      value={value}
      secret={secret}
      onChange={(v) => {
        set({ [name]: v });
      }}
    />
  );

  return (
    <div className="editor-panel">
      <div className="toolbar">
        <select
          className="select"
          aria-label="Auth type"
          data-testid="auth-type"
          value={auth.type}
          onChange={(e) => {
            const type = e.target.value as Auth['type'];
            // None is an explicit clear: forget every type's credentials for this request.
            if (type === 'none') {
              for (const t of Object.keys(LABELS)) previousAuth.delete(`${request.id}:${t}`);
            } else previousAuth.set(`${request.id}:${auth.type}`, auth);
            const next = previousAuth.get(`${request.id}:${type}`) ?? defaultAuth(type);
            onChange((r) => ({ ...r, auth: next }));
          }}
        >
          {(Object.keys(LABELS) as Auth['type'][]).map((t) => (
            <option key={t} value={t}>
              {LABELS[t]}
            </option>
          ))}
        </select>
      </div>
      {auth.type === 'none' && (
        <div className="empty-state">This request does not use authentication.</div>
      )}
      {auth.type === 'bearer' && (
        <div className="form-grid">
          {field('token', 'Token', auth.token, true)}
          {field('prefix', 'Prefix', auth.prefix ?? 'Bearer')}
        </div>
      )}
      {auth.type === 'basic' && (
        <div className="form-grid">
          {field('username', 'Username', auth.username)}
          {field('password', 'Password', auth.password, true)}
        </div>
      )}
      {auth.type === 'apikey' && (
        <div className="form-grid">
          {field('key', 'Key', auth.key)}
          {field('value', 'Value', auth.value, true)}
          <label htmlFor="auth-addTo">Add to</label>
          <select
            id="auth-addTo"
            className="select"
            data-testid="auth-addTo"
            value={auth.addTo}
            onChange={(e) => {
              set({ addTo: e.target.value as 'header' | 'query' });
            }}
          >
            <option value="header">Header</option>
            <option value="query">Query params</option>
          </select>
        </div>
      )}
      {auth.type === 'oauth2' && (
        <OAuth2Form projectId={projectId} request={request} auth={auth} set={set} field={field} />
      )}
    </div>
  );
}

function OAuth2Form({
  projectId,
  request,
  auth,
  set,
  field,
}: {
  projectId: string;
  request: RequestDefinition;
  auth: OAuth2Auth;
  set: (patch: Partial<OAuth2Auth>) => void;
  field: (name: string, label: string, value: string, secret?: boolean) => ReactNode;
}) {
  // In a store, not component state: the flow outlives this editor when the tab is switched.
  const busy = useTabs((s) => s.authorizing[request.id] === true);
  const [now, setNow] = useState(Date.now);
  const code = auth.grantType === 'authorization_code';
  const { expiresAt } = auth;
  // Re-render when the token expires so "Expires" turns into "Expired".
  useEffect(() => {
    if (expiresAt === null || expiresAt <= now) return;
    const timer = setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.min(Math.max(expiresAt - Date.now(), 0) + 1, 2 ** 31 - 1),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [expiresAt, now]);

  const getToken = async (): Promise<void> => {
    const tabs = useTabs.getState();
    if (tabs.authorizing[request.id]) return;
    tabs.setAuthorizing(request.id, true);
    try {
      await useWorkspace.getState().flush(); // Variables are read from disk.
      const tokens = await api().oauth.getToken({ projectId, request });
      // The user may have switched the auth type (or deleted the request) while logging in.
      const project = useWorkspace.getState().projects.find((p) => p.id === projectId);
      const current = project && findRequest(project.items, request.id);
      if (current?.auth.type !== 'oauth2') {
        useUi
          .getState()
          .toast('info', 'Got a token, but the request no longer uses OAuth 2.0: it was not saved');
        return;
      }
      set(tokens);
      useUi.getState().toast('success', 'Got a new access token');
    } catch (err) {
      useUi.getState().toast('error', `Could not get a token: ${errorText(err)}`);
    } finally {
      useTabs.getState().setAuthorizing(request.id, false);
    }
  };

  const status =
    auth.accessToken === ''
      ? 'No token yet'
      : auth.expiresAt === null
        ? 'Token has no known expiry'
        : auth.expiresAt <= now
          ? `Expired ${new Date(auth.expiresAt).toLocaleString()}${auth.refreshToken ? ' (refreshed on send)' : ''}`
          : `Expires ${new Date(auth.expiresAt).toLocaleString()}`;

  return (
    <div className="form-grid">
      <label htmlFor="auth-grantType">Grant type</label>
      <select
        id="auth-grantType"
        className="select"
        data-testid="auth-grantType"
        value={auth.grantType}
        onChange={(e) => {
          set({ grantType: e.target.value as OAuth2Auth['grantType'] });
        }}
      >
        <option value="authorization_code">Authorization code (PKCE)</option>
        <option value="client_credentials">Client credentials</option>
      </select>
      {code && field('authUrl', 'Auth URL', auth.authUrl)}
      {field('accessTokenUrl', 'Access token URL', auth.accessTokenUrl)}
      {field('clientId', 'Client ID', auth.clientId)}
      {field('clientSecret', 'Client secret', auth.clientSecret, true)}
      {field('scope', 'Scope', auth.scope)}
      {code && field('redirectUri', 'Redirect URI', auth.redirectUri)}
      <label htmlFor="auth-clientAuth">Client authentication</label>
      <select
        id="auth-clientAuth"
        className="select"
        data-testid="auth-clientAuth"
        value={auth.clientAuth}
        onChange={(e) => {
          set({ clientAuth: e.target.value as OAuth2Auth['clientAuth'] });
        }}
      >
        <option value="header">Basic auth header</option>
        <option value="body">In the request body</option>
      </select>
      {field('headerPrefix', 'Header prefix', auth.headerPrefix)}
      <span />
      <div className="row-inline">
        {busy ? (
          <button
            className="button"
            data-testid="auth-oauth-cancel"
            onClick={() => void api().oauth.cancel(request.id)}
          >
            Cancel
          </button>
        ) : (
          <button
            className="button primary"
            data-testid="auth-get-token"
            onClick={() => void getToken()}
          >
            Get new token
          </button>
        )}
        <span className="muted" data-testid="auth-token-status">
          {busy ? (code ? 'Waiting for the browser login…' : 'Requesting a token…') : status}
        </span>
      </div>
      {field('accessToken', 'Access token', auth.accessToken, true)}
      {field('refreshToken', 'Refresh token', auth.refreshToken, true)}
    </div>
  );
}
