import { useState } from 'react';
import type { RequestDefinition } from '../../../shared/models';

interface AuthEditorProps {
  request: RequestDefinition;
  onChange: (fn: (r: RequestDefinition) => RequestDefinition) => void;
}

export function AuthEditor({ request, onChange }: AuthEditorProps) {
  const { auth } = request;
  const [showToken, setShowToken] = useState(false);

  return (
    <div className="editor-panel">
      <div className="toolbar">
        <select
          className="select"
          aria-label="Auth type"
          data-testid="auth-type"
          value={auth.type}
          onChange={(e) => {
            const type = e.target.value;
            onChange((r) => ({
              ...r,
              auth:
                type === 'bearer'
                  ? { type: 'bearer', token: '', prefix: 'Bearer' }
                  : { type: 'none' },
            }));
          }}
        >
          <option value="none">None</option>
          <option value="bearer">Bearer Token</option>
        </select>
      </div>
      {auth.type === 'none' && (
        <div className="empty-state">This request does not use authentication.</div>
      )}
      {auth.type === 'bearer' && (
        <div className="form-grid">
          <label htmlFor="auth-token">Token</label>
          <div className="input-with-button">
            <input
              id="auth-token"
              className="input mono"
              type={showToken ? 'text' : 'password'}
              value={auth.token}
              placeholder="Token or {{variable}}"
              data-testid="auth-token"
              onChange={(e) => {
                const token = e.target.value;
                onChange((r) =>
                  r.auth.type === 'bearer' ? { ...r, auth: { ...r.auth, token } } : r,
                );
              }}
            />
            <button
              className="button"
              data-testid="auth-token-toggle"
              onClick={() => {
                setShowToken((v) => !v);
              }}
            >
              {showToken ? 'Hide' : 'Show'}
            </button>
          </div>
          <label htmlFor="auth-prefix">Prefix</label>
          <input
            id="auth-prefix"
            className="input mono"
            value={auth.prefix ?? 'Bearer'}
            data-testid="auth-prefix"
            onChange={(e) => {
              const prefix = e.target.value;
              onChange((r) =>
                r.auth.type === 'bearer' ? { ...r, auth: { ...r.auth, prefix } } : r,
              );
            }}
          />
        </div>
      )}
    </div>
  );
}
