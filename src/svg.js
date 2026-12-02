// SVG markup is always displayed as an image document, separate from the chat DOM.
const svgNamespace = "http://www.w3.org/2000/svg";
const rootAttributes = [
  "viewBox",
  "width",
  "height",
  "preserveAspectRatio",
  "color",
  "fill",
  "stroke",
  "strokeWidth",
  "strokeLinecap",
  "strokeLinejoin",
];
export const svgDataUrl =
  /^data:image\/svg\+xml(?:;charset=[\w-]+)?(?:;utf8)?(?:;base64)?,/i;

export function svgPicture(source, props = {}) {
  if (
    typeof source !== "string" ||
    !source.trim() ||
    source.length > 240000 ||
    /<!DOCTYPE\b/i.test(source)
  )
    return null;
  const text = source.trim();
  const fragment =
    !/^(?:<\?xml\b[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s/>]/i.test(text);
  if (fragment && source !== props.children) return null;
  const xml = new DOMParser().parseFromString(
    fragment ? '<svg xmlns="' + svgNamespace + '">' + text + "</svg>" : text,
    "image/svg+xml",
  );
  const root = xml.documentElement;
  if (
    root.localName !== "svg" ||
    (root.namespaceURI && root.namespaceURI !== svgNamespace) ||
    xml.getElementsByTagName("parsererror").length
  )
    return null;
  for (const name of rootAttributes) {
    const attr = name.replace(
      /^stroke([A-Z])/,
      (_, c) => "stroke-" + c.toLowerCase(),
    );
    const value = props[name];
    if (
      !root.hasAttribute(attr) &&
      (typeof value === "string" || typeof value === "number")
    )
      root.setAttribute(attr, String(value));
  }
  // Model-authored snippets often omit xmlns, which standalone image/svg+xml requires.
  let markup = new XMLSerializer().serializeToString(root);
  if (
    props.theme !== "light" &&
    !root.hasAttribute("color") &&
    /\bcurrentColor\b/i.test(markup)
  ) {
    root.setAttribute("color", "#ededed");
    markup = new XMLSerializer().serializeToString(root);
  }
  if (!root.namespaceURI && !root.hasAttribute("xmlns"))
    markup = markup.replace(/^<svg\b/, '<svg xmlns="' + svgNamespace + '"');
  return {
    src: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup),
    label:
      root.querySelector("title")?.textContent || props.label || "SVG 图形",
  };
}

// Find where one SVG image ends, including nested <svg> and quoted attribute values.
function imageEnd(source, offset) {
  const tags =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?[\w:.-]+(?:[^<>"']|"[^"]*"|'[^']*')*>/g;
  tags.lastIndex = offset;
  let depth = 0;
  for (let tag; (tag = tags.exec(source)); ) {
    if (/^<svg[\s/>]/.test(tag[0])) {
      if (!tag[0].endsWith("/>")) depth++;
    } else if (/^<\/svg\s*>/.test(tag[0])) depth--;
    if (!depth) return tags.lastIndex;
  }
  return null;
}

// Locate SVGs only in Markdown HTML tokens. Code fences, inline code and math stay intact.
export function remarkSvgImages() {
  const parser = this;
  return (tree, file) => {
    const source = String(file);
    if (!/<svg[\s/>]/.test(source)) return;
    const replacements = [];
    let consumed = 0;
    function scan(node) {
      if (node.type === "html") {
        const start = node.position.start.offset;
        const matches = node.value.matchAll(/<svg(?=[\s/>])/g);
        for (const m of matches) {
          const offset = start + m.index;
          if (offset < consumed || !source.startsWith("<svg", offset)) continue;
          const end = imageEnd(source, offset);
          if (!end) continue;
          const pic = svgPicture(source.slice(offset, end));
          if (!pic) continue;
          replacements.push([offset, end, pic]);
          consumed = end;
        }
      } else if (node.children) node.children.forEach(scan);
    }
    scan(tree);
    if (!replacements.length) return;
    let cursor = 0,
      result = "";
    for (const [start, end, image] of replacements) {
      const alt = image.label.replace(/[\\[\]\r\n]/g, " ");
      result +=
        source.slice(cursor, start) + "![" + alt + "](<" + image.src + ">)";
      cursor = end;
    }
    return parser.parse(result + source.slice(cursor));
  };
}
