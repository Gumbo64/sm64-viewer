const backoff = [150, 350, 700];
class PermanentError extends Error {}

// A proxy can drop the connection before the headers or partway through
// consuming a successful response. Each retry must start a new request.
export async function retryDownload(download) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await download();
    } catch (error) {
      if (error instanceof PermanentError || attempt === backoff.length) throw error;
      await new Promise(resolve => setTimeout(resolve, backoff[attempt]));
    }
  }
}

export function fetchBytesWithHeaders(url) {
  const path = new URL(url, globalThis.location?.href ?? 'http://localhost/').pathname;
  const live = /\.(m64|st)$|\/(api|m64|st)\//i.test(path);
  return retryDownload(async () => {
    const response = await fetch(url, live ? { cache: 'no-store' } : undefined);
    const { status, headers } = response;
    if (status !== 200) {
      const transient = status >= 500 || [206, 408, 425, 429].includes(status);
      const Failure = transient ? Error : PermanentError;
      throw new Failure(`HTTP ${status} loading ${url}`);
    }
    if (headers.get('X-SM64-State') === 'transition') {
      throw new PermanentError('This frame is between areas. Choose a frame after the level loads.');
    }
    const buffer = await response.arrayBuffer();
    const length = headers.get('Content-Length');
    const encoding = headers.get('Content-Encoding');
    // Fetch decodes compressed responses, while Content-Length counts wire bytes.
    if (length !== null && (!encoding || encoding.toLowerCase() === 'identity') && Number(length) !== buffer.byteLength) {
      throw new Error(`Incomplete download of ${url} (${buffer.byteLength} of ${length} bytes)`);
    }
    return { buffer, headers };
  });
}

export async function fetchBytes(url) {
  const { buffer } = await fetchBytesWithHeaders(url);
  return buffer;
}
