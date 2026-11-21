/** The AIsland mark: a stepped island of blocks over a line of sea. Decorative. */
export function IslandMark({ size = 1, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={22 * size} height={17 * size} viewBox="0 0 22 17" aria-hidden="true" focusable="false">
      <rect className="isle__top" x="9" y="1" width="4" height="4" />
      <rect className="isle__top" x="5" y="5" width="12" height="4" />
      <rect className="isle__base" x="1" y="9" width="20" height="4" />
      <rect className="isle__sea" x="0" y="15" width="22" height="2" />
    </svg>
  );
}
