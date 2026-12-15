export function Mark() {
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-ink"
    >
      <svg
        viewBox="0 0 32 32"
        className="size-6"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
      >
        <path d="M8 13v6M13.3 9v14M18.6 12v8M24 14.5v3" />
      </svg>
    </span>
  );
}
