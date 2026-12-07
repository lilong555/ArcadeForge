export function appOrigin(value: string) {
  const origin = new URL(value);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== value) throw new Error('服务 Origin 必须是规范 HTTP(S) Origin');
  return origin.origin;
}

export function runtimeHeaders(versionBase: string, hostOrigin: string, contentType: string, cacheControl: string) {
  const base = new URL(versionBase);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash
    || !base.pathname.endsWith('/') || /[;\s]/.test(versionBase)) throw new Error('非法 Runtime 版本 URL');
  return {
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Content-Security-Policy': [
      "default-src 'none'", `script-src ${base.href}`, `style-src ${base.href}`, `img-src ${base.href}`,
      "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'",
      "form-action 'none'", `frame-ancestors ${appOrigin(hostOrigin)}`, 'sandbox allow-scripts',
    ].join('; '),
  };
}
