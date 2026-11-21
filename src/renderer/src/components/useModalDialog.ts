import { useEffect, useRef, type RefObject } from 'react';

/**
 * The app's modal dialog (ConfirmDialog, ReplayModal, the inbox, the message dialog): the browser's own `<dialog>`, opened
 * with `showModal` when the component mounts, so focus stays inside and Escape fires its `cancel`, and closed when it
 * goes. `focus`, if given, takes focus at once (the safe choice, or the box to type in). An opener that knows where focus
 * should go once the dialog is gone puts it there itself; otherwise (review M3: the replay's Close and Escape left focus
 * on the page itself) it goes back to what had it when the dialog opened, if that is still on the page and nothing else
 * has taken focus meanwhile.
 */
export function useModalDialog(focus?: RefObject<HTMLElement | null>): RefObject<HTMLDialogElement | null> {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    const had = document.activeElement;
    const opener = had instanceof HTMLElement && had !== document.body ? had : null;
    if (!d.open) d.showModal();
    focus?.current?.focus();
    return () => {
      if (d.open) d.close();
      requestAnimationFrame(() => {
        const lost = document.activeElement === null || document.activeElement === document.body;
        if (lost && opener?.isConnected) opener.focus();
      });
    };
  }, []);                                                     // once, on mount: the refs never change
  return ref;
}
