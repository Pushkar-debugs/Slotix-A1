/**
 * Camera entry/exit designation.
 *
 * Configuration lives in the server environment so it works on the current
 * database schema. A camera can be listed by numeric id or by name:
 *
 *   ANPR_ENTRY_CAMERAS="1,Gate Entry Cam"
 *   ANPR_EXIT_CAMERAS="2,Gate Exit Cam"
 *
 * A camera in both lists is treated as bidirectional.
 */
export type CameraDirection = 'entry' | 'exit' | 'both';

function parseList(value: string | undefined): string[] {
  return (value || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export function getCameraDirection(camera: { id: number; name: string }): CameraDirection {
  const entry = parseList(process.env.ANPR_ENTRY_CAMERAS);
  const exit = parseList(process.env.ANPR_EXIT_CAMERAS);
  if (entry.length === 0 && exit.length === 0) return 'both';

  const keys = [String(camera.id), camera.name.trim().toLowerCase()];
  const isEntry = entry.some((value) => keys.includes(value));
  const isExit = exit.some((value) => keys.includes(value));

  if (isEntry && isExit) return 'both';
  if (isEntry) return 'entry';
  if (isExit) return 'exit';
  return 'both';
}

export function resolveEventTypeForDirection(direction: CameraDirection): {
  eventType: 'vehicle_entry' | 'vehicle_exit' | 'plate_read';
  deterministic: boolean;
} {
  if (direction === 'entry') return { eventType: 'vehicle_entry', deterministic: true };
  if (direction === 'exit') return { eventType: 'vehicle_exit', deterministic: true };
  // Without a designated direction a single camera cannot prove movement, so
  // the observation is stored as a plate read for operator review.
  return { eventType: 'plate_read', deterministic: false };
}
