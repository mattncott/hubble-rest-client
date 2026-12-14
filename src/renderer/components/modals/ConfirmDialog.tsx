import { useUi } from '../../stores/ui-store';
import { Modal } from '../Modal';

export function ConfirmDialog() {
  const state = useUi((s) => s.confirmState);
  const resolve = useUi((s) => s.resolveConfirm);
  if (!state) return null;
  return (
    <Modal
      title="Confirm"
      testId="confirm-dialog"
      onClose={() => {
        resolve(false);
      }}
      footer={
        <>
          <button
            className="button"
            data-testid="confirm-cancel"
            onClick={() => {
              resolve(false);
            }}
          >
            Cancel
          </button>
          <button
            className="button danger"
            data-testid="confirm-ok"
            onClick={() => {
              resolve(true);
            }}
          >
            {state.confirmLabel}
          </button>
        </>
      }
    >
      <p>{state.message}</p>
    </Modal>
  );
}
