import { useMemo, useState } from 'react';
import { friendlyText } from '../../../shared/inline';
import { findRequest, forEachRequest } from '../../../shared/tree';
import { useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { MethodBadge } from '../MethodBadge';
import { Modal } from '../Modal';

interface Hit {
  projectId: string;
  requestId: string;
  name: string;
  method: string;
  path: string;
}

const MAX_RESULTS = 50;

/** Ctrl+P: fuzzy-ish search across every request name, URL and folder path. */
export function QuickSearch() {
  const projects = useWorkspace((s) => s.projects);
  const close = useUi((s) => s.closeModal);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  const all = useMemo(() => {
    const hits: (Hit & { haystack: string })[] = [];
    for (const project of projects) {
      forEachRequest(project.items, (r, folders) => {
        const path = [project.name, ...folders.map((f) => f.name)].join(' / ');
        const url = friendlyText(r.url, (id) => findRequest(project.items, id)?.name);
        hits.push({
          projectId: project.id,
          requestId: r.id,
          name: r.name,
          method: r.method,
          path,
          haystack: `${r.name} ${url} ${path}`.toLowerCase(),
        });
      });
    }
    return hits;
  }, [projects]);

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = all
    .filter((h) => terms.every((t) => h.haystack.includes(t)))
    .slice(0, MAX_RESULTS);
  const current = Math.min(index, Math.max(0, results.length - 1));

  const open = (hit: Hit | undefined): void => {
    if (!hit) return;
    useTabs.getState().open(hit.projectId, hit.requestId, true);
    useUi.getState().select({ projectId: hit.projectId, itemId: hit.requestId });
    close();
  };

  return (
    <Modal title="Search requests" onClose={close} testId="quick-search">
      <input
        className="input search-input"
        placeholder="Search by name, URL or folder…"
        aria-label="Search requests"
        aria-controls="quick-search-results"
        data-testid="quick-search-input"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setIndex(Math.min(current + 1, results.length - 1));
          else if (e.key === 'ArrowUp') setIndex(Math.max(current - 1, 0));
          else if (e.key === 'Enter') open(results[current]);
          else return;
          e.preventDefault();
        }}
      />
      <ul className="search-results" id="quick-search-results" role="listbox" aria-label="Results">
        {results.map((hit, i) => (
          <li
            key={hit.requestId}
            role="option"
            aria-selected={i === current}
            className={i === current ? 'active' : undefined}
            data-testid={`quick-search-result-${hit.requestId}`}
            onMouseEnter={() => {
              setIndex(i);
            }}
            onClick={() => {
              open(hit);
            }}
          >
            <MethodBadge method={hit.method} short />
            <span className="result-name">{hit.name}</span>
            <small>{hit.path}</small>
          </li>
        ))}
        {results.length === 0 && <li className="muted">No matching requests.</li>}
      </ul>
    </Modal>
  );
}
