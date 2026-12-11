// One line per event, written to stdout: a timestamp, the event name, then key=value fields.
// Log counts, timings, ids and the error text Google returns. Never log document text, questions, answers, emails,
// passwords or the Gemini key.

type Field = string | number | boolean | null | undefined;

// Long text is cut so one failed call cannot flood the terminal. Google's quota message is about 450 characters.
const MAX_TEXT = 700;

export function log(event: string, fields: Record<string, Field> = {}): void {
  const parts = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${format(value)}`);
  console.log([new Date().toISOString(), event, ...parts].join(' '));
}

function format(value: Field): string {
  if (typeof value !== 'string') return String(value);
  const text = redactKey(value).replace(/\s+/g, ' ');
  return JSON.stringify(text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}...` : text);
}

// Removes the Gemini key if it appears in text that is about to be logged.
function redactKey(text: string): string {
  const key = process.env.GEMINI_API_KEY;
  return key ? text.split(key).join('[key]') : text;
}
