export interface User { id: string; email: string; displayName: string }
export interface Game {
  id: string; title: string; description: string; coverUrl: string | null; author: string; tags: string[];
  publishedAt: string | null; playUrl: string; publishedVersionId: string | null; revision: number; status: string; isOwner?: boolean;
}
export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin' });
  if (!response.ok) {
    const failure = await response.json().catch(() => null);
    throw new ApiError(response.status, failure?.error?.code ?? 'network_error', failure?.error?.message ?? '请求失败，请重试');
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export function post<T>(path: string, body?: unknown) {
  return api<T>(path, { method: 'POST', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
}

export const problem = (error: unknown) => error instanceof Error ? error.message : '服务暂时不可用';
