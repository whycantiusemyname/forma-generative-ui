import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, parse, newBudget } from "../src/expr.js";
import { executeAction, evaluateTree } from "../src/runtime-core.js";

const rows = [{id: "a", n: 2}, {id: "b", n: 1}, {id: "c", n: 2}];
const run = (code, env = {rows}) => evaluate(parse(code), env);

test("collection callbacks use item and index and preserve stable order", () => {
  assert.deepEqual(run("map(rows, (r,i) => r.n+i)"), [2,2,4]);
  assert.equal(run("sum(rows, (r,i) => r.n+i)"), 8);
  assert.equal(run("sum([1,2,1/0,'3'])"), 3);
  assert.deepEqual(run("sortBy(rows,r => r.n)"), [rows[1], rows[0], rows[2]]);
  assert.deepEqual(run("sortBy(rows,r => r.n,'desc')"), [rows[0], rows[2], rows[1]]);
  assert.deepEqual(run("sortBy(['b','a'],s => s)"), ["a","b"]);
  assert.deepEqual(rows.map(r => r.id), ["a","b","c"]);
});
test("bounded array and string operations", () => {
  assert.deepEqual(run("slice(rows,1,2)"), [rows[1]]);
  assert.equal(run("slice('abc',-2)"), "bc");
  assert.equal(run("join([1,2])"), "1,2");
  assert.equal(run("join([1,2],'-')"), "1-2");
  assert.deepEqual(run("concat([1],[2])"), [1,2]);
  assert.equal(run("concat('a','b')"), "ab");
  assert.deepEqual(run("at(rows,-1)"), rows[2]);
  assert.equal(run("at(rows,3)"), undefined);
  assert.throws(() => run("map(rows,r => r)", {rows:Array(501).fill(0)}), /500/);
  assert.throws(() => run("concat(rows,rows)", {rows:Array(251).fill(0)}), /500/);
  assert.throws(() => evaluate(parse("sortBy(rows,r => r.n)"), {rows}, {
    budget: {...newBudget(), maxSteps: 8},
  }), /预算/);
});
function act(actions, state = {}) {
  const nodes = [
    {type:"state", id:"s", props:{values:{rows, threshold:4}}},
    {type:"button", id:"go", props:{on:{click:actions}}},
  ];
  return executeAction({nodes, templateId:"go", state});
}
test("where updates matching rows using latest scope and removes every match", () => {
  const update = act([
    {op:"set",target:"threshold",value:1},
    {op:"update",target:"rows",where:"(t,i) => t.n > threshold",patch:{done:true,index:"{{i}}",n:"{{t.n+1}}"}},
  ]);
  assert.deepEqual(update.patch.rows, [
    {...rows[0], done:true,index:0,n:3},rows[1],{...rows[2],done:true,index:2,n:3},
  ]);
  const remove = act({op:"remove",target:"rows",where:"t => t.done"}, update.nextState);
  assert.deepEqual(remove.patch.rows, [rows[1]]);
});
test("selector, JSON and collection budget errors roll back the transaction", () => {
  for (const [tail, error] of [
    [{op:"remove",target:"rows"}, /byId.*where/],
    [{op:"update",target:"rows",where:"t => true",patch:{n:"{{t.missing}}"}}, /JSON/],
    [{op:"set",target:"threshold",value:"{{join(map(rows,t => t.id), sep)}}"}, /预算/],
  ]) {
    const state = {sep:"x".repeat(33000)};
    const result = act([{op:"set",target:"threshold",value:1},{op:"toast",text:"ok"},tail],state);
    assert.match(result.error, error);
    assert.equal(result.patch, null);
    assert.deepEqual(result.hostOps, []);
    assert.deepEqual(result.nextState, state);
  }
});
test("plot bindings register defaults and publish the selected point to sibling and overlay", () => {
  const plot = {type:"plot-surface",id:"plot",props:{xBind:"px",yBind:"py",bind:"point"}};
  const legacy = evaluateTree({nodes:[plot]});
  assert.equal(legacy.version,1);
  assert.deepEqual({...legacy.defaults},{px:50,py:50,point:{x:50,y:50}});
  const nodes = [
    {type:"state",id:"s",props:{values:{selected:null}}},
    {...plot,props:{...plot.props,on:{change:{op:"set",target:"selected",value:"{{$value}}"}}}},
    {type:"plot-overlay",id:"mark",parent:"plot",props:{x:"{{px}}",y:"{{py}}"}},
    {type:"text",id:"read",props:{text:"{{selected.x}} / {{selected.y}}"}},
  ];
  const point = {x:17.2,y:80};
  const result = executeAction({nodes,templateId:"plot",event:"change",value:point});
  assert.deepEqual(result.patch,{point,px:17.2,py:80,selected:point});
  const view = evaluateTree({nodes,state:result.nextState});
  assert.deepEqual(view.writableKeys.sort(),["point","px","py","selected"]);
  assert.deepEqual(view.roots[0].children[0].props, point);
  assert.equal(view.roots[1].props.text,"17.2 / 80");
});
test("pure read-only array and string methods work while mutating and object methods stay blocked", () => {
  const env = {
    rows: [
      { id: "a", name: "Alpha" },
      { id: "b", name: "Beta" },
    ],
    q: "  bet ",
    obj: { x: 1 },
  };
  assert.deepEqual(
    run("rows.filter(r => r.name.toLowerCase().includes(q.trim().toLowerCase())).map(r => r.id)", env),
    ["b"],
  );
  assert.equal(run("rows.map(r => r.name.toUpperCase()).join(' | ')", env), "ALPHA | BETA");
  assert.equal(run("'hello'.startsWith('he') && 'hello'.endsWith('lo')", env), true);
  assert.deepEqual(run("rows.slice(0, 1).concat([obj]).at(1)", env), { x: 1 });
  for (const blocked of [
    "rows.push(1)",
    "rows.pop()",
    "rows.splice(0, 1)",
    "rows.sort()",
    "rows.constructor()",
    "obj.toString()",
    "obj.hasOwnProperty('x')",
    "'abc'.replace('a', 'b')",
  ]) {
    assert.throws(() => run(blocked, env), `Expected blocked method to throw: ${blocked}`);
  }
});
test("svg markup decodes XML comparison entities inside {{...}} without warnings", () => {
  const nodes = [
    { type: "protocol", id: "p", props: { version: 2 } },
    { type: "state", id: "s", props: { values: { wind: -3 } } },
    {
      type: "svg",
      id: "art",
      props: {
        label: "风向",
        markup:
          "<svg viewBox='0 0 100 40'><text>{{wind &gt; 0 ? '→' : wind &lt; 0 &amp;&amp; wind &gt;= -10 ? '←' : '·'}}</text></svg>",
      },
    },
  ];
  const view = evaluateTree({ nodes, state: { wind: -3 } });
  assert.deepEqual(view.warnings, []);
  assert.equal(view.roots[0].props.markup, "<svg viewBox='0 0 100 40'><text>←</text></svg>");
});
test("state and computed may declare t for physics/time models without breaking default t", () => {
  const nodes = [
    { type: "protocol", id: "p", props: { version: 2 } },
    { type: "state", id: "s", props: { values: { progress: 0.5, flight: 4 } } },
    { type: "computed", id: "c", props: { items: [{ name: "t", expr: "{{progress * flight}}" }] } },
    { type: "text", id: "read", props: { text: "{{fixed(t, 2)}} s" } },
  ];
  const view = evaluateTree({ nodes });
  assert.deepEqual(view.warnings, []);
  assert.equal(view.roots[0].props.text, "2.00 s");
});
