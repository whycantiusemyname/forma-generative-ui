import jsep from "jsep";
const cache = new Map();
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const byte = (n) => clamp(Math.round(Number(n) || 0), 0, 255);
const channel = (r, g, b) => [r, g, b].map(byte);
function rgbFromHex(value) {
  const s = String(value).trim().replace(/^#/, "");
  const hex =
    s.length === 3
      ? s
          .split("")
          .map((c) => c + c)
          .join("")
      : s;
  if (!/^[a-f0-9]{6}$/i.test(hex)) return [0, 0, 0];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function luminance(value) {
  const c = rgbFromHex(value)
    .map((i) => i / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const functions = Object.assign(Object.create(null), {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  sqrt: Math.sqrt,
  pow: Math.pow,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log,
  log10: Math.log10,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  red: (v) => rgbFromHex(v)[0],
  green: (v) => rgbFromHex(v)[1],
  blue: (v) => rgbFromHex(v)[2],
  luminance,
  contrast: (a, b) => {
    const x = luminance(a),
      y = luminance(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  },
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  clamp,
  fixed: (value, digits = 0) =>
    Number(value).toFixed(clamp(Number(digits) || 0, 0, 7)),
  trim: (value) => String(value ?? "").trim(),
  rgb: (r, g, b) => "rgb(" + channel(r, g, b).join(",") + ")",
  hex: (r, g, b) =>
    "#" +
    channel(r, g, b)
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase(),
  wave: (shape, angle) => {
    if (shape === "square") return Math.sin(angle) >= 0 ? 1 : -1;
    if (shape === "triangle") return (2 * Math.asin(Math.sin(angle))) / Math.PI;
    if (shape === "saw") {
      const cycle = angle / (2 * Math.PI);
      return 2 * (cycle - Math.floor(cycle + 0.5));
    }
    return Math.sin(angle);
  },
});
const ops = Object.assign(Object.create(null), {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  "%": (a, b) => a % b,
  "**": (a, b) => a ** b,
  "^": (a, b) => a ** b,
  ">": (a, b) => a > b,
  "<": (a, b) => a < b,
  ">=": (a, b) => a >= b,
  "<=": (a, b) => a <= b,
  "==": (a, b) => a == b,
  "!=": (a, b) => a != b,
  "===": (a, b) => a === b,
  "!==": (a, b) => a !== b,
});
const reserved = new Set(["__proto__", "constructor", "prototype"]);
jsep.addBinaryOp("^", 11, true);

export { reserved };
export class BudgetError extends Error {}
export const newBudget = () => ({
  steps: 0,
  maxSteps: 20000,
  maxOutputChars: 64000,
});
export function charge(budget, chars = 0) {
  budget.outputChars = (budget.outputChars || 0) + chars;
  if (
    ++budget.steps > budget.maxSteps ||
    budget.outputChars > budget.maxOutputChars
  )
    throw new BudgetError("超出运行时求值预算");
}

// Consume the arrow after jsep parses its identifier or parameter group.
// Parsing its body as a fresh expression preserves ternary precedence.
jsep.hooks.add("after-expression", function (entry) {
  this.gobbleSpaces();
  if (!this.expr.startsWith("=>", this.index)) return;
  const params =
    entry.node?.type === "SequenceExpression"
      ? entry.node.expressions
      : [entry.node];
  if (
    params.length > 2 ||
    params.some((p) => p?.type !== "Identifier" || reserved.has(p.name)) ||
    new Set(params.map((p) => p.name)).size !== params.length
  )
    throw Error("无效的函数形参");
  this.index += 2;
  const body = this.gobbleExpression();
  if (!body) throw Error("函数缺少表达式");
  entry.node = {
    type: "ArrowFunctionExpression",
    params,
    body,
  };
});
export function parse(source) {
  if (typeof source !== "string" || source.length > 1100)
    throw Error("表达式过长或格式不正确");
  if (!cache.has(source)) {
    if (cache.size >= 400) cache.clear();
    cache.set(source, jsep(source));
  }
  return cache.get(source);
}

Object.assign(functions, {
  len: (x) => (typeof x === "string" || Array.isArray(x) ? x.length : 0),
  includes: (x, v) =>
    (Array.isArray(x) || typeof x === "string") && x.includes(v),
  lower: (x) => String(x ?? "").toLowerCase(),
  upper: (x) => String(x ?? "").toUpperCase(),
  contains: (s, q) => String(s ?? "").includes(String(q)),
  coalesce: (...args) => args.find((v) => v != null),
  number: (x, fallback = 0) =>
    Number.isFinite(Number(x)) ? Number(x) : fallback,
  string: (x) => String(x ?? ""),
  bool: Boolean,
});
const higher = new Set(["count", "filter", "some", "every", "find", "map", "sum", "sortBy"]);
export function arrowScope(arrow, env, row, index) {
  const bindings = Object.getOwnPropertyDescriptors(env);
  arrow.params.forEach((param, i) => {
    bindings[param.name] = { value: i === 0 ? row : index, enumerable: true };
  });
  return Object.defineProperties(Object.create(null), bindings);
}
function checkArray(rows) {
  if (!Array.isArray(rows) || rows.length > 500) throw Error("需要最多 500 项的数组");
}
function sequence(name, args, budget) {
  const [a, b, c] = args;
  if (name === "slice" && [2, 3].includes(args.length)) {
    if (typeof a !== "string") checkArray(a);
    if (!Number.isSafeInteger(b) || (args.length === 3 && !Number.isSafeInteger(c)))
      throw Error("切片下标需要整数");
    const result = a.slice(b, c);
    charge(budget, result.length);
    return result;
  }
  if (name === "at" && args.length === 2 && Number.isSafeInteger(b)) {
    checkArray(a);
    return a.at(b);
  }
  if (name === "concat" && args.length === 2) {
    if (typeof a === "string" && typeof b === "string") {
      charge(budget, a.length + b.length);
      return a + b;
    }
    checkArray(a);
    checkArray(b);
    if (a.length + b.length > 500) throw Error("拼接超过 500 项");
    charge(budget, a.length + b.length);
    return [...a, ...b];
  }
  if (name === "join" && [1, 2].includes(args.length)) {
    checkArray(a);
    const sep = args.length === 1 ? "," : b;
    if (typeof sep !== "string") throw Error("分隔符需要字符串");
    charge(budget, Math.max(0, a.length - 1) * sep.length);
    return a.map(item => {
      if (item != null && typeof item === "object") throw Error("join 需要标量元素");
      const text = String(item ?? "");
      charge(budget, text.length);
      return text;
    }).join(sep);
  }
  throw Error("集合函数参数无效");
}
function member(object, key) {
  if (!["string", "number"].includes(typeof key) || reserved.has(String(key)))
    throw Error("不允许的属性");
  if (object == null) return undefined;
  if (
    (typeof object === "string" || Array.isArray(object)) &&
    key !== "length" &&
    !/^(0|[1-9]\d*)$/.test(String(key))
  )
    return undefined;
  return Object.hasOwn(object, key) ? object[key] : undefined;
}
export function evaluate(ast, env, ctx = { budget: newBudget() }, depth = 0) {
  charge(ctx.budget);
  if (!ast || depth > 36) throw Error("表达式层级过深");
  const next = (part) => evaluate(part, env, ctx, depth + 1);
  switch (ast.type) {
    case "Literal":
      return ast.value;
    case "Identifier":
      if (!Object.hasOwn(env, ast.name) || reserved.has(ast.name))
        throw Error("未知变量 " + ast.name);
      return env[ast.name];
    case "UnaryExpression": {
      const a = next(ast.argument);
      if (ast.operator === "!") return !a;
      if (ast.operator === "-") return -a;
      if (ast.operator === "+") return +a;
      break;
    }
    case "BinaryExpression": {
      const a = next(ast.left);
      if (ast.operator === "&&") return a && next(ast.right);
      if (ast.operator === "||") return a || next(ast.right);
      if (ops[ast.operator]) {
        const value = ops[ast.operator](a, next(ast.right));
        if (typeof value === "string") charge(ctx.budget, value.length);
        return value;
      }
      break;
    }
    case "ConditionalExpression":
      return next(ast.test) ? next(ast.consequent) : next(ast.alternate);
    case "MemberExpression":
      return member(
        next(ast.object),
        ast.computed ? next(ast.property) : ast.property.name,
      );
    case "ArrayExpression":
      return ast.elements.map(next);
    case "CallExpression": {
      const { callee, arguments: args } = ast;
      if (args.length > 12) break;
      if (callee.type === "MemberExpression" && !callee.computed) {
        const method = callee.property.name;
        if (
          callee.object.type === "Identifier" &&
          callee.object.name === "Math" &&
          functions[method] &&
          Object.hasOwn(Math, method)
        )
          return functions[method](...args.map(next));
        const receiver = next(callee.object);
        if (Array.isArray(receiver)) {
          if (["at", "slice", "join", "concat"].includes(method))
            return sequence(method, [receiver, ...args.map(next)], ctx.budget);
          if (method === "includes" && args.length === 1)
            return functions.includes(receiver, next(args[0]));
          if (
            ["filter", "map", "find", "some", "every"].includes(method) &&
            args.length === 1 &&
            args[0]?.type === "ArrowFunctionExpression"
          ) {
            if (method === "map") checkArray(receiver);
            const arrow = args[0];
            const predicate = (row, i) =>
              evaluate(arrow.body, arrowScope(arrow, env, row, i), ctx, depth + 1);
            if (method === "map")
              return receiver.map((row, i) => {
                const value = predicate(row, i);
                chargeResult(value, ctx.budget);
                return value;
              });
            return receiver[method](predicate);
          }
        } else if (typeof receiver === "string") {
          if (method === "toLowerCase" && args.length === 0) {
            charge(ctx.budget, receiver.length);
            return receiver.toLowerCase();
          }
          if (method === "toUpperCase" && args.length === 0) {
            charge(ctx.budget, receiver.length);
            return receiver.toUpperCase();
          }
          if (method === "trim" && args.length === 0) {
            charge(ctx.budget, receiver.length);
            return receiver.trim();
          }
          if (method === "includes" && args.length === 1)
            return functions.includes(receiver, next(args[0]));
          if (method === "startsWith" && args.length === 1)
            return receiver.startsWith(String(next(args[0]) ?? ""));
          if (method === "endsWith" && args.length === 1)
            return receiver.endsWith(String(next(args[0]) ?? ""));
          if (method === "slice" && args.length >= 1 && args.length <= 2)
            return sequence("slice", [receiver, ...args.map(next)], ctx.budget);
        }
        break;
      }
      if (callee.type !== "Identifier") break;
      const name = callee.name;
      if (name === "uid" && ctx.phase === "event" && args.length <= 1)
        return (
          String(args.length ? next(args[0]) : "id") + "-" + crypto.randomUUID()
        );
      if (["at", "slice", "join", "concat"].includes(name))
        return sequence(name, args.map(next), ctx.budget);
      if (higher.has(name)) {
        const rows = next(args[0]),
          arrow = args[1];
        if (!Array.isArray(rows)) throw Error("集合函数需要数组");
        if (name === "count" && args.length === 1) return rows.length;
        if (["map", "sum", "sortBy"].includes(name)) checkArray(rows);
        const add = (total, v) => {
          charge(ctx.budget);
          return total + (Number.isFinite(v) ? v : 0);
        };
        if (name === "sum" && args.length === 1) return rows.reduce(add, 0);
        if ((args.length !== 2 && !(name === "sortBy" && args.length === 3)) ||
            arrow?.type !== "ArrowFunctionExpression") break;
        const predicate = (row, i) =>
          evaluate(arrow.body, arrowScope(arrow, env, row, i), ctx, depth + 1);
        if (name === "sum")
          return rows.reduce((total, row, i) => add(total, predicate(row, i)), 0);
        if (name === "map") return rows.map((row, i) => {
          const value = predicate(row, i);
          chargeResult(value, ctx.budget);
          return value;
        });
        if (name === "sortBy") {
          const sign = args[2] && next(args[2]) === "desc" ? -1 : 1;
          const keyed = rows.map((row, i) => {
            const key = predicate(row, i);
            if (!Number.isFinite(key) && typeof key !== "string") throw Error("排序键需要数字或字符串");
            return { row, key };
          });
          keyed.sort(({key: a}, {key: b}) => {
            charge(ctx.budget);
            if (typeof a !== typeof b) return typeof a === "number" ? -sign : sign;
            return a < b ? -sign : a > b ? sign : 0;
          });
          return keyed.map(entry => entry.row);
        }
        return name === "count"
          ? rows.filter(predicate).length
          : rows[name](predicate);
      }
      if (functions[name]) return functions[name](...args.map(next));
      break;
    }
  }
  throw Error("表达式使用了不支持的操作");
}
// An exact interpolation can emit an entire JSON collection, including
// repeated references to the same value. Meter its expanded representation.
function chargeResult(value, budget) {
  if (Array.isArray(value)) {
    charge(budget, 2 + value.length);
    for (const item of value) chargeResult(item, budget);
  } else if (value !== null && typeof value === "object") {
    charge(budget, 2);
    for (const [key, item] of Object.entries(value)) {
      charge(budget, key.length + 3);
      chargeResult(item, budget);
    }
  } else {
    charge(budget, String(value).length);
  }
}
export function resolveTemplate(
  value,
  scope,
  ctx = { budget: newBudget() },
  depth = 0,
) {
  charge(ctx.budget);
  if (depth > 18) throw Error("模板层级过深");
  if (typeof value === "string") {
    const run = (source) => {
      try {
        const result = evaluate(parse(source), scope, ctx);
        if (typeof result === "number" && !Number.isFinite(result)) {
          if (ctx.phase === "event") throw Error("状态值必须是有限数字");
          return null;
        }
        return result;
      } catch (e) {
        if (!ctx.warn || e instanceof BudgetError) throw e;
        ctx.warn(e.message);
        return null;
      }
    };
    const exact = /^\{\{([^{}]+)\}\}$/.exec(value);
    if (exact && exact[0] === value) {
      const result = run(exact[1]);
      chargeResult(result, ctx.budget);
      return result;
    }
    charge(ctx.budget, value.length);
    return value.replace(/\{\{([^{}]+)\}\}/g, (_, expr) => {
      const result = String(run(expr) ?? "—");
      charge(ctx.budget, result.length);
      return result;
    });
  }
  if (Array.isArray(value))
    return value.map((v) => resolveTemplate(v, scope, ctx, depth + 1));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !reserved.has(k))
        .map(([k, v]) => [k, resolveTemplate(v, scope, ctx, depth + 1)]),
    );
  return value;
}
