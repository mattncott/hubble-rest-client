import { useEffect, useState } from 'react';
import type { CookieInfo } from '../../../shared/models';
import { api, errorText } from '../../api';
import { useUi } from '../../stores/ui-store';
import { Modal } from '../Modal';

/** The cookie jar by domain: delete one cookie or clear them all. Values never reach the renderer. */
export function CookiesModal() {
  const close = useUi((s) => s.closeModal);
  const [cookies, setCookies] = useState<CookieInfo[] | null>(null);

  const run = async (action: () => Promise<unknown>): Promise<void> => {
    try {
      await action();
      setCookies(await api().cookies.list());
    } catch (err) {
      useUi.getState().toast('error', `Cookies: ${errorText(err)}`);
    }
  };

  useEffect(() => {
    api()
      .cookies.list()
      .then(setCookies, (err: unknown) => {
        useUi.getState().toast('error', `Cookies: ${errorText(err)}`);
      });
  }, []);

  const domains = [...new Set((cookies ?? []).map((c) => c.domain))].sort();

  return (
    <Modal
      title="Cookies"
      wide
      onClose={close}
      testId="cookies-modal"
      footer={
        <button
          className="button danger"
          data-testid="cookies-clear"
          disabled={!cookies?.length}
          onClick={() => void run(() => api().cookies.clear())}
        >
          Clear all
        </button>
      }
    >
      {cookies === null ? (
        <p className="muted">Loading…</p>
      ) : cookies.length === 0 ? (
        <p className="muted" data-testid="cookies-empty">
          No cookies stored.
        </p>
      ) : (
        domains.map((domain) => (
          <section key={domain} className="cookie-domain" data-testid={`cookies-domain-${domain}`}>
            <h3 className="mono">{domain}</h3>
            <table className="headers-table">
              <tbody>
                {cookies
                  .filter((c) => c.domain === domain)
                  .map((c) => (
                    <tr key={`${c.path} ${c.name}`}>
                      <th scope="row" className="mono">
                        {c.name}
                      </th>
                      <td className="mono">{c.path}</td>
                      <td>{c.expires ? new Date(c.expires).toLocaleString() : 'Session'}</td>
                      <td>
                        {[c.secure && 'Secure', c.httpOnly && 'HttpOnly']
                          .filter(Boolean)
                          .join(', ')}
                      </td>
                      <td className="kv-delete">
                        <button
                          className="icon-button"
                          aria-label={`Delete cookie ${c.name}`}
                          data-testid={`cookie-delete-${domain}-${c.name}`}
                          onClick={() => void run(() => api().cookies.delete(c))}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </section>
        ))
      )}
    </Modal>
  );
}
