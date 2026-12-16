export function isAllowedWsOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  publicOrigin: string
): boolean {
  if (!originHeader) {
    return true;
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  if (hostHeader && parsedOrigin.host.toLowerCase() === hostHeader.toLowerCase()) {
    return true;
  }

  try {
    const allowedOrigin = new URL(publicOrigin);
    if (parsedOrigin.origin.toLowerCase() === allowedOrigin.origin.toLowerCase()) {
      return true;
    }
  } catch {
    // ignore malformed configured publicOrigin
  }

  return false;
}
