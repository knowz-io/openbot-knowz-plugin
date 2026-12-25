const find = document.getElementById("find");
const found = document.getElementById("found");
const answers = [...document.querySelectorAll("details")].map((answer) => ({ answer, text: answer.textContent.toLowerCase(), title: answer.querySelector("h3").textContent.toLowerCase() }));
const FEW = 3;
find.oninput = () => {
  const words = wordsOf(find.value);
  const hits = answers.filter(({ text }) => hasAll(text, words));
  for (const entry of answers) {
    entry.answer.hidden = !hits.includes(entry);
    entry.answer.open = words.length > 0 && (hits.length <= FEW ? hits.includes(entry) : hasAll(entry.title, words) && hits.includes(entry));
  }
  for (const chapter of document.querySelectorAll(".chapter")) chapter.hidden = !chapter.querySelector("details:not([hidden])");
  found.textContent = words.length === 0 ? "" : hits.length === 0 ? "Nothing has all these words. Try fewer of them." : `${hits.length} ${hits.length === 1 ? "answer" : "answers"}`;
  markWords(words, hits.map(({ answer }) => answer));
};
function openPlace() {
  const place = document.getElementById(location.hash.slice(1));
  if (!place) return;
  if (find.value) {
    find.value = "";
    find.oninput();
  }
  if (place.matches("details")) place.open = true;
  place.scrollIntoView();
}
addEventListener("hashchange", openPlace);
openPlace();
