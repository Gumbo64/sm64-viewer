import { installSubtleDigestFallback } from './sha1Fallback.js';

export function installStateConverter(convert) {
  installSubtleDigestFallback();
  self.onmessage = async ({ data }) => {
    try {
      if (!convert) throw new Error('This worker has no native Mupen64 converter.');
      const result = await convert(data);
      self.postMessage({ result });
    } catch (error) {
      self.postMessage({ error: String(error.message ?? error) });
    }
  };
}
