const NEXT = { none: "read", read: "write", write: "none" };
const SAYS = { none: "cannot see", read: "can read", write: "can read and change" };
const line = document.getElementById("says");
const label = (button) => button.setAttribute("aria-label", `${button.dataset.agent} ${SAYS[button.dataset.level]} ${button.dataset.vault}. Change it`);
for (const button of document.querySelectorAll(".lock td button")) {
  if (button.dataset.level !== "main") label(button);
  button.onclick = () => {
    const { agent, vault, level, shut } = button.dataset;
    if (level === "main") return (line.textContent = `${agent} saves new memories in ${vault}. That is its main vault.`);
    const next = shut && level === "read" ? "none" : NEXT[level];
    button.dataset.level = next;
    button.firstElementChild.className = `mark ${next}`;
    label(button);
    line.textContent = shut && next === "read" ? `${agent} can read ${vault}. It is protected, so no agent can change it.` : `${agent} ${SAYS[next]} ${vault}.`;
  };
}
