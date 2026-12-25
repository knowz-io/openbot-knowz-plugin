/** Marks the words in the text without changing the page. An older browser shows the same results without the marks. */
function markWords(words, places) {
  if (!globalThis.CSS?.highlights) return;
  CSS.highlights.delete("found");
  if (words.length === 0) return;
  const ranges = [];
  for (const place of places) {
    const walk = document.createTreeWalker(place, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const text = walk.currentNode.data.toLowerCase();
      for (const word of words) {
        for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
          const range = new Range();
          range.setStart(walk.currentNode, at);
          range.setEnd(walk.currentNode, at + word.length);
          ranges.push(range);
        }
      }
    }
  }
  CSS.highlights.set("found", new Highlight(...ranges));
}
const wordsOf = (text) => text.toLowerCase().split(/\s+/).filter((word) => word.length > 1);
const hasAll = (text, words) => words.every((word) => text.includes(word));
