const pages = [...document.querySelectorAll("main > section")];
const links = new Map([...document.querySelectorAll(".rail li a")].map((link) => [link.hash.slice(1), link]));
const [back, next] = [document.getElementById("back"), document.getElementById("next")];
const keep = {
  get: () => { try { return JSON.parse(localStorage.getItem("knowz-guide")) ?? {}; } catch { return {}; } },
  set: (value) => { try { localStorage.setItem("knowz-guide", JSON.stringify(value)); } catch { /* Then it forgets. */ } },
};
const way = () => document.querySelector("[name=who]:checked").value;
/** The steps of the chosen way. "If something is wrong" is not one of them. */
const steps = () => pages.filter((page) => page.id !== "help" && (!page.dataset.way || page.dataset.way === way()));
let last = "who";

function show(id, focus) {
  const page = pages.find((entry) => entry.id === id && (entry.id === "help" || steps().includes(entry))) ?? pages[0];
  for (const entry of pages) entry.hidden = entry !== page;
  if (page.id !== "help") last = page.id;
  const list = steps();
  const now = list.findIndex((entry) => entry.id === last);
  for (const [index, entry] of list.entries()) links.get(entry.id).firstElementChild.className = `mark ${index < now ? "write" : index === now ? "read" : "none"}`;
  for (const [name, link] of links) link.toggleAttribute("aria-current", name === page.id);
  const helping = page.id === "help";
  const after = list[now + 1];
  back.hidden = !helping && now === 0;
  back.textContent = helping ? "Back to the step" : "Back";
  next.hidden = helping || !after;
  if (after) next.textContent = `Next: ${links.get(after.id).textContent}`;
  back.onclick = () => (location.hash = helping ? last : list[now - 1].id);
  next.onclick = () => (location.hash = after.id);
  keep.set({ way: way(), step: last });
  if (focus) {
    page.focus({ preventScroll: true });
    scrollTo(0, 0);
  }
}

const before = keep.get();
if (before.way) document.getElementById(`who-${before.way}`).checked = true;
for (const box of document.querySelectorAll("[name=who]")) box.onchange = () => show(location.hash.slice(1));
document.querySelector(".go").hidden = false;
addEventListener("hashchange", () => show(location.hash.slice(1), true));
show(location.hash.slice(1) || before.step);
