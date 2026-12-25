for (const pre of document.querySelectorAll("pre")) {
  const text = pre.textContent;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Copy";
  button.onclick = async () => {
    let done = await navigator.clipboard?.writeText(text).then(() => true, () => false);
    if (!done) {
      // Some browsers have no clipboard for a page that is a file.
      const area = Object.assign(document.createElement("textarea"), { value: text });
      document.body.append(area);
      area.select();
      done = document.execCommand("copy");
      area.remove();
    }
    button.textContent = done ? "Copied" : "Select it, then copy";
    setTimeout(() => (button.textContent = "Copy"), 2000);
  };
  pre.append(button);
}
