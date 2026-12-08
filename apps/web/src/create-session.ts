const prefix = 'arcadeforge:create';
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const entryKey = (userId: string) => `${prefix}:${userId}:entry`;
export const draftKey = (userId: string, gameId?: string) => `${prefix}:${userId}:draft:${gameId ?? 'new'}`;

export function readSession<T>(key: string): T | undefined {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? undefined; }
  catch { return undefined; }
}

export function writeSession(key: string, value: unknown) {
  try { sessionStorage.setItem(key, JSON.stringify(value)); }
  catch { /* The server still retains submitted work when browser storage is unavailable. */ }
}

export function readCreateEntry(userId: string) {
  const entry = readSession<{ gameId: string; jobId?: string } | 'new'>(entryKey(userId));
  if (entry === 'new') return '/create?new=1';
  if (entry && id.test(entry.gameId) && (entry.jobId === undefined || id.test(entry.jobId))) {
    return createJobPath(entry.gameId, entry.jobId);
  }
}

export function createJobPath(gameId: string, jobId?: string) {
  return `/create/${gameId}${jobId ? `?job=${jobId}` : ''}`;
}

export function rememberCreateEntry(userId: string, gameId?: string, jobId?: string) {
  writeSession(entryKey(userId), gameId ? { gameId, jobId } : 'new');
}
