// An image the user asked for and the model did not draw.
//
// The image engine sees one text and nothing else: not the conversation, not the agent's
// instructions, not an attached reference. The user's own message is rarely enough for it
// ("an image of how X works, in this style" + a file), so the model, which did read all of
// that and has tools to look up what it lacks, is told that nothing was drawn and gets one
// more turn. Only when it still does not draw is the user's text sent as written, without
// its attachment list.

/** Mirrors the marker of @hydraops/llm buildUserMessage. */
const ATTACHMENTS_MARKER = "[ATTACHMENTS]";

/** What the model is told when it answered an explicit image request without calling the tool. */
export const DRAW_NOW_INSTRUCTION = [
  "No image was made: generate_image was not called in your reply, and the user asked for an image.",
  "Call generate_image now. If you first need to know something to draw it right (what the subject is, how it works), use your tools for that, then draw.",
  "The image engine sees only the prompt you pass. It does not see this conversation, your instructions or any attached image, so put into words everything it needs: what the subject is and, when the user gave a reference, how that reference looks.",
].join(" ");

/** The user's message without the list of attached files (paths mean nothing to an image engine). */
export function requestText(prompt: string): string {
  const at = prompt.indexOf(ATTACHMENTS_MARKER);
  return (at < 0 ? prompt : prompt.slice(0, at)).trim();
}
