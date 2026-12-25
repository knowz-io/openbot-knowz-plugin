document.body.classList.add("script");
const side = document.querySelector(".side details");
if (matchMedia("(max-width: 60rem)").matches) side.open = false;
const find = document.getElementById("find");
const found = document.getElementById("found");
const links = new Map([...document.querySelectorAll(".side details nav a")].map((link) => [link.hash.slice(1), link]));
const parts = [...document.querySelectorAll(".part")].map((part) => ({ part, id: part.querySelector("h3").id, text: part.textContent.toLowerCase() }));
const chapters = [...document.querySelectorAll(".side details nav > ol > li")];

find.oninput = () => {
  const words = wordsOf(find.value);
  const hits = words.length > 0 ? parts.filter(({ text }) => hasAll(text, words)) : [];
  for (const { id } of parts) links.get(id).parentElement.hidden = words.length > 0 && !hits.some((hit) => hit.id === id);
  for (const chapter of chapters) {
    const some = chapter.querySelector("li:not([hidden])") !== null;
    chapter.hidden = !some;
    chapter.classList.toggle("open", words.length > 0 && some);
  }
  found.textContent = words.length === 0 ? "" : hits.length === 0 ? "Nothing has all these words. Try fewer of them." : `${hits.length} ${hits.length === 1 ? "section" : "sections"}. Press Return for the first.`;
  markWords(words, hits.map(({ part }) => part));
  if (words.length === 0) follow(true);
};
find.onkeydown = (event) => {
  if (event.key !== "Enter") return;
  const first = chapters.flatMap((chapter) => (chapter.hidden ? [] : [...chapter.querySelectorAll("li li:not([hidden]) > a")]))[0];
  if (find.value.trim()) first?.click();
};
side.addEventListener("click", (event) => {
  if (event.target.closest("nav a") && matchMedia("(max-width: 60rem)").matches) side.open = false;
});

/** Shows in the contents where the reader is. */
const heads = [...document.querySelectorAll("main h2, main h3")];
let current;
function follow(again) {
  const here = heads.findLast((head) => head.getBoundingClientRect().top < innerHeight * 0.3) ?? heads[0];
  if (here === current && !again) return;
  links.get(current?.id)?.removeAttribute("aria-current");
  current = here;
  const link = links.get(here.id);
  link.setAttribute("aria-current", "true");
  if (find.value.trim()) return;
  for (const chapter of chapters) chapter.classList.toggle("open", chapter.contains(link));
  link.scrollIntoView({ block: "nearest" });
}
let waiting = false;
addEventListener("scroll", () => {
  if (waiting) return;
  waiting = true;
  requestAnimationFrame(() => { waiting = false; follow(); });
}, { passive: true });
follow();
