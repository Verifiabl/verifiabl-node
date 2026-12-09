/**
 * Parse response text as JSON. Undefined when the text is empty or not JSON.
 *
 * The parser's own error is dropped on purpose: V8 quotes the text around the
 * fault, and a response body can hold decrypted employee details.
 */
export function parseJsonText(text: string): { value: unknown } | undefined {
  if (text.trim().length === 0) {
    return undefined;
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}
