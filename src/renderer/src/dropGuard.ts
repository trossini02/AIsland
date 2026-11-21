/**
 * A file dragged onto the window never opens in it (final review I1): a drag no part of the page takes is refused, and a
 * drop is never left to the browser. The main process refuses such a navigation too; this keeps the cursor honest.
 * A drag the page handles itself (the blind ranking's list) has already been taken when it gets here.
 */
export function guardDrops(target: EventTarget): void {
  target.addEventListener('dragover', (e) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    const transfer = (e as Partial<DragEvent>).dataTransfer;
    if (transfer) transfer.dropEffect = 'none';
  });
  target.addEventListener('drop', (e) => e.preventDefault());
}
