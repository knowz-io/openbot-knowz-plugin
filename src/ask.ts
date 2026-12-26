import { MemoryError, UNCHANGED } from "./errors.ts";
import { COMMAND_MS, run } from "./npm.ts";

/** How long the window waits. Many agents stop a command after two minutes, and the setup needs a part of that. */
const SECONDS = 90;

/** Without a default button, a Return that was meant for a chat agrees to nothing. */
const QUESTION = `on run {plan}
  activate
  set answer to display dialog plan with title "Knowz Memory" buttons {"Not now", "Go on"} cancel button "Not now" giving up after ${SECONDS}
  if gave up of answer then return "late"
  return button returned of answer
end run`;

/**
 * Asks the user in a window of macOS, and returns only after a yes. This is not left to the agent that runs the
 * command: one that is small, or misled, goes on without an answer.
 */
export async function askOnScreen(plan: string): Promise<void> {
  const { out } = await run("osascript", ["-e", QUESTION, `An agent wants to set up Knowz as the memory of your OpenBot agents.\n\n${plan}`], process.env, COMMAND_MS);
  if (out === "Go on") return;
  if (out === "late") throw new MemoryError("invalid", `A window on the screen of this Mac showed what happens, and nobody answered it. ${UNCHANGED} Ask the user to come to the Mac, and to say so. Then do the same again.`);
  if (out.includes("-128")) throw new MemoryError("invalid", `The user read what happens and pressed Not now. ${UNCHANGED} Ask the user what should be different, and do not try again before the user has replied.`);
  throw new MemoryError("config", `This Mac could not show the window with the question. ${UNCHANGED} The user can run this in the Terminal app instead: knowz-openbot start\n${out}`);
}
