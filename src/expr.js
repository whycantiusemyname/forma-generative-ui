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
const higher = new Set(["count", "filter", "some", "every", "find"]);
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
      if (
        callee.type === "MemberExpression" &&
        !callee.computed &&
        callee.object.type === "Identifier" &&
        callee.object.name === "Math" &&
        functions[callee.property.name] &&
        Object.hasOwn(Math, callee.property.name)
      )
        return functions[callee.property.name](...args.map(next));
      if (callee.type !== "Identifier") break;
      const name = callee.name;
      if (name === "uid" && ctx.phase === "event" && args.length <= 1)
        return (
          String(args.length ? next(args[0]) : "id") + "-" + crypto.randomUUID()
        );
      if (higher.has(name)) {
        const rows = next(args[0]),
          arrow = args[1];
        if (!Array.isArray(rows)) throw Error("集合函数需要数组");
        if (name === "count" && args.length === 1) return rows.length;
        if (args.length !== 2 || arrow?.type !== "ArrowFunctionExpression")
          break;
        const predicate = (row, i) => {
          const scope = { ...env, [arrow.params[0].name]: row };
          if (arrow.params[1]) scope[arrow.params[1].name] = i;
          return evaluate(arrow.body, scope, ctx, depth + 1);
        };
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
