import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { evaluateTree, executeAction, resolveTurnSubmission } from "../src/runtime-core.js";

function flatten(roots) {
  return roots.flatMap(n => n.props.visible === false ? [] : [n, ...flatten(n.children)]);
}

function grade(task, nodes) {
  let state = {};
  let tree;
  const checks = { render: true };
  function render() {
    tree = evaluateTree({ nodes, state });
    checks.render &&= !tree.diagnostics.some(d => d.level === "error");
    return flatten(tree.roots);
  }
  function act(n, event, value, submitterId) {
    if (!n) return;
    const result = executeAction({ nodes, state, instanceId: n.id, keyChain: n.keyChain,
      event, value, submitterId });
    if (result.ok) {
      state = result.nextState;
      return result;
    }
  }
  const initial = render();
  if (task === "card" || task === "revise") {
    const hasText = (ns, text) => ns.some(n => n.type === "text" && n.props.text === text);
    checks.original_card = initial.some(n => n.type === "card" && n.props.title === "Weather"
      && hasText(flatten(n.children), "Sunny"));
    if (task === "revise") {
      checks.state = tree.defaults.details === false;
      const button = initial.find(n => n.type === "button" && n.props.on?.click);
      const hidden = !hasText(initial, "Forecast");
      const clicked = act(button, "click");
      const opened = render();
      checks.conditional = hidden && !!clicked && hasText(opened, "Forecast")
        && !!act(opened.find(n => n.id === button.id), "click") && !hasText(render(), "Forecast");
    }
  } else if (task === "form") {
    checks.state = tree.defaults.extra === false && Object.hasOwn(tree.defaults, "note");
    const form = initial.find(n => n.type === "form");
    const fields = ns => flatten(ns.find(n => n.id === form?.id)?.children ?? []);
    const initialFields = fields(initial);
    const toggle = initialFields.find(n => n.type === "toggle");
    const opened = act(toggle, "change", true);
    const expanded = fields(render());
    const input = expanded.find(n => n.type === "input" && !initialFields.some(old => old.id === n.id));
    checks.conditional_edit = !!act(input, "change", "urgent note")
      && fields(render()).some(n => n.id === input.id && n.props.value === "urgent note");
    const submitter = fields(render()).find(n => n.type === "button" && n.props.submit === true);
    const submission = form?.props.on?.submit
      ? act(form, "submit", undefined, submitter?.id)?.hostOps.find(op => op.op === "send")?.message
      : resolveTurnSubmission({ nodes, state, sourceId: form?.id, submitterId: submitter?.id }).text;
    checks.submission = !!submitter && !!submission?.includes("urgent note");
    checks.toggle = !!opened && !!input && !!act(toggle, "change", false)
      && !fields(render()).some(n => n.id === input.id);
  } else if (task === "list") {
    const rows = tree.defaults.rows;
    checks.state = Array.isArray(rows) && Object.hasOwn(tree.defaults, "q");
    const editors = ns => ns.filter(n => n.type === "input" && n.keyChain.length);
    const target = Array.isArray(rows) && rows.find(r => r?.name === "Beta");
    const matchesRow = (n, r) => n.keyChain.at(-1) === String(r.id) && n.props.value === r.name;
    checks.initial_rows = Array.isArray(rows) && rows.length > 1 && rows.every(r =>
      r && editors(initial).some(n => matchesRow(n, r)));
    const search = initial.find(n => n.type === "input" && !n.keyChain.length);
    const searched = act(search, "change", "Beta");
    const visible = render().filter(n => n.keyChain.length);
    checks.filter = !!searched && isDeepStrictEqual(state.rows ?? rows, rows) && !!target && visible.length > 0 &&
      visible.every(n => n.keyChain.at(-1) === String(target.id));
    const editor = editors(visible).find(n => target && matchesRow(n, target));
    checks.keyed_edit = !!act(editor, "change", "Beta Updated") && isDeepStrictEqual(state.rows,
      rows.map(r => r?.id === target.id ? { ...r, name: "Beta Updated" } : r))
      && editors(render()).some(n => n.id === editor.id && n.props.value === "Beta Updated");
  } else throw new Error("unknown task");
  return checks;
}

const { task, nodes } = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify(grade(task, nodes)));
