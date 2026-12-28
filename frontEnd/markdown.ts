// Shows the docs page. It understands only the Markdown that the docs use.
import { h } from "./dom.ts";

function inline(text: string): Node[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part) => {
    if (part.startsWith("`") && part.length > 2) return h("code", {}, part.slice(1, -1));
    if (part.startsWith("**") && part.length > 4) return h("strong", {}, part.slice(2, -2));
    return document.createTextNode(part);
  });
}

export function renderMarkdown(text: string): HTMLElement {
  const root = h("article", { class: "docs" });
  const lines = text.split("\n");
  let i = 0;
  const take = (matches: (line: string) => boolean): string[] => {
    const start = i;
    while (i < lines.length && matches(lines[i] as string)) i++;
    return lines.slice(start, i);
  };
  while (i < lines.length) {
    const line = lines[i] as string;
    if (line.trim() === "") i++;
    else if (line.startsWith("```")) {
      i++;
      const code = take((next) => !next.startsWith("```"));
      i++;
      root.append(h("pre", { tabindex: 0 }, h("code", {}, code.join("\n"))));
    } else if (line.startsWith("#")) {
      const level = line.startsWith("## ") ? "h2" : "h1";
      root.append(h(level, {}, ...inline(line.replace(/^#+ /, ""))));
      i++;
    } else if (line.startsWith("|")) {
      const [head = [], , ...rows] = take((next) => next.startsWith("|")).map((row) => row.slice(1, -1).split("|").map((cell) => cell.trim()));
      root.append(
        h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, ...head.map((cell) => h("th", { scope: "col" }, ...inline(cell))))),
          h("tbody", {}, ...rows.map((row) => h("tr", {}, ...row.map((cell) => h("td", {}, ...inline(cell)))))))),
      );
    } else if (/^(- |\d+\. )/.test(line)) {
      const items = take((next) => /^(- |\d+\. )/.test(next));
      root.append(h(line.startsWith("- ") ? "ul" : "ol", {}, ...items.map((item) => h("li", {}, ...inline(item.replace(/^(- |\d+\. )/, ""))))));
    } else {
      root.append(h("p", {}, ...inline(line)));
      i++;
    }
  }
  return root;
}
