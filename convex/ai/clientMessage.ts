// The client's text inside a prompt (architecture.md §4.2, §5.3 "Prompt Injection").
// It always goes in <client_message> tags, and the system prompt defines it as data.

/** The client's text as data. Wrapper tags inside the text are removed, so it cannot close the wrapper. */
export function clientMessage(text: string): string {
  const inner = text.replace(/<\s*\/?\s*client_message\s*>/gi, "");
  return `<client_message>\n${inner}\n</client_message>`;
}
