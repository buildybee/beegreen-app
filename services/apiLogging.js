const SENSITIVE_KEY_PATTERN =
  /authorization|password|token|secret|credential|username|setup[_-]?id|^p$/i;
const REDACTED = '[REDACTED]';
const SENSITIVE_KEYS = 'authorization|password|token|secret|credential|username|setup[_-]?id|p';

const redactRawText = text => {
  const keyValuePattern = new RegExp(
    `(["']?(?:${SENSITIVE_KEYS})["']?\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^,\\s&}]+)`,
    'gi'
  );
  return String(text)
    .replace(keyValuePattern, `$1${REDACTED}`)
    .replace(/(Bearer\s+)[^\s"',}]+/gi, `$1${REDACTED}`);
};

const sanitizeValue = (value, key = '') => {
  if (SENSITIVE_KEY_PATTERN.test(key)) return REDACTED;
  if (Array.isArray(value)) return value.map(item => sanitizeValue(item));
  if (typeof value === 'string') return redactRawText(value);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        sanitizeValue(entryValue, entryKey),
      ])
    );
  }
  return value;
};

const sanitizeUrl = url =>
  String(url)
    .replace(/([?&](?:access_token|token|password|setup_id)=)[^&]*/gi, `$1${REDACTED}`)
    .replace(/(Bearer\s+)[^\s]+/gi, `$1${REDACTED}`);

const decodeFormPart = value => {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
};

const sanitizeRawText = text => {
  const formFields = {};
  const parts = text.split('&');
  if (
    !/[<>]/.test(text) &&
    parts.length &&
    parts.every(part => part.includes('='))
  ) {
    parts.forEach(part => {
      const separator = part.indexOf('=');
      const key = decodeFormPart(part.slice(0, separator));
      formFields[key] = decodeFormPart(part.slice(separator + 1));
    });
    return sanitizeValue(formFields);
  }

  return redactRawText(text);
};

export const sanitizeApiBody = body => {
  if (body === undefined || body === null) return body;

  if (typeof body === 'string') {
    try {
      return sanitizeValue(JSON.parse(body));
    } catch {
      return sanitizeRawText(body);
    }
  }

  if (typeof FormData !== 'undefined' && body instanceof FormData) {
    const formFields = {};
    body.forEach((value, key) => {
      formFields[key] = typeof value === 'string' ? value : '[file]';
    });
    return sanitizeValue(formFields);
  }

  return sanitizeValue(body);
};

const sanitizeHeaders = headers => {
  if (!headers) return undefined;
  if (typeof headers.forEach === 'function') {
    const result = {};
    headers.forEach((value, key) => {
      result[key] = value;
    });
    return sanitizeValue(result);
  }
  return sanitizeValue(headers);
};

export const logApiRequest = (scope, url, options = {}) => {
  console.log(`[${scope} API] Request`, {
    method: String(options.method || 'GET').toUpperCase(),
    url: sanitizeUrl(url),
    headers: sanitizeHeaders(options.headers),
    body: sanitizeApiBody(options.body),
  });
};

export const logApiResponse = async (scope, url, response, responseText) => {
  let body = responseText;
  if (body === undefined && typeof response.clone === 'function') {
    try {
      body = await response.clone().text();
    } catch (error) {
      console.warn(`[${scope} API] Could not read response body for logging`, error.message);
    }
  }

  console.log(`[${scope} API] Response`, {
    url: sanitizeUrl(url),
    status: response.status,
    ok: response.ok,
    body: sanitizeApiBody(body),
  });
};

export const logApiFailure = (scope, url, error) => {
  console.error(`[${scope} API] Request failed`, {
    url: sanitizeUrl(url),
    error: error?.message || String(error),
  });
};
