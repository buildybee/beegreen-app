/**
 * Parse a JSON payload and return the payload as an Array
 * Handles both: {"payload": [...]} and {"payload": "[...]"}
 * @param {string} jsonString - JSON string with payload
 * @returns {Array} - The unwrapped payload array
 */
export const parseArrayPayload = jsonString => {
  let parsed = JSON.parse(jsonString);
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    Object.prototype.hasOwnProperty.call(parsed, 'payload')
  ) {
    parsed = parsed.payload;
  }

  if (typeof parsed === 'string') parsed = JSON.parse(parsed);
  if (!Array.isArray(parsed)) {
    throw new Error('Schedule response payload must be a JSON array.');
  }
  return parsed;
};

/**
 * Parse a JSON payload and return the payload as a String
 * @param {string} jsonString - JSON string in format {"payload": string, "timestamp": string}
 * @returns {string} - The payload as a string, or empty string if parsing fails
 */
export const parseStringPayload = jsonString => {
  try {
    const parsed = JSON.parse(jsonString);
    if (parsed && typeof parsed.payload === 'string') {
      return parsed.payload;
    }
    return '';
  } catch (e) {
    console.error('Error parsing string payload:', e);
    return '';
  }
};
