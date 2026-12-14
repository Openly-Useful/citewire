// Surface retry guidance without forwarding status text, header values or URLs.
export function retrySeconds(header, now = Date.now()) {
  if (typeof header !== 'string') return null;
  const value = header.trim();
  if (/^\d{1,12}$/.test(value)) return Number(value);
  const time = Date.parse(value);
  if (Number.isFinite(time) && new Date(time).toUTCString() === value) {
    return Math.max(0, Math.ceil((time - now) / 1000));
  }
  return null;
}

export class ProviderError extends Error {
  constructor(response = {}, kind = 'http') {
    super('Provider request failed');
    this.kind = kind;
    this.status = response.status;
    this.retry = retrySeconds(response.headers?.get?.('retry-after'));
  }
}

export function publicProviderError(error) {
  if (!(error instanceof ProviderError)) return null;
  const note = Number.isSafeInteger(error.retry) && error.retry >= 0
    ? ', retry after ' + error.retry + ' seconds' : '';
  if (error.kind === 'busy') return 'provider busy' + note;
  if (error.kind === 'timeout') return 'provider request timed out';
  if (error.kind === 'invalid') return 'invalid provider response';
  if (error.kind === 'unavailable') {
    return (error.status === 202 ? 'provider unavailable (HTTP 202)' : 'provider did not return JSON') + note;
  }
  if (!Number.isInteger(error.status) || error.status < 400 || error.status > 599) return null;
  return 'request failed: ' + error.status + note;
}
