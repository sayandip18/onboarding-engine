const IST = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** Admin timestamps are IST (DESIGN s9). */
export function ist(iso: string | null | undefined): string {
  return iso ? `${IST.format(new Date(iso))} IST` : '-';
}
