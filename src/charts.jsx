import React, { useId } from "react";
import { Play, Pause, Activity } from "lucide-react";
import { palette, toneColor } from "./icons";
import { svgPicture } from "./svg";
import { surface } from "./variants";
import { validUrl } from "./more-widgets";

const hues = Object.values(palette);
const fmt = (n) =>
  Math.abs(n) >= 1000
    ? Number(n.toPrecision(3)).toLocaleString("zh-CN")
    : String(Number(n.toFixed(2)));
const itemsOf = (p) =>
  (Array.isArray(p.items) ? p.items : [])
    .slice(0, 24)
    .filter((x) => x && typeof x === "object")
    .map((x, i) => ({
      ...x,
      value: Number(x.value) || 0,
      color: toneColor(x.color, hues[i % hues.length]),
    }));

export function Plot({ p, id, playing, play }) {
  const uid = useId().replace(/[^a-z0-9]/gi, "");
  const W = 760,
    H = 154,
    xb = (n) => ((n - p.xMin) / (p.xMax - p.xMin)) * W,
    yb = (n) => ((p.yMax - n) / (p.yMax - p.yMin)) * H;
  const series = p.series || [],
    dark = p.theme !== "light";
  const axes = [p.yMax, (p.yMax + p.yMin) / 2, p.yMin];
  const base = Math.max(0, Math.min(H, yb(0)));
  return (
    <figure
      className={"scope " + (dark ? "scope-dark" : "scope-light")}
      data-kind="plot"
    >
      <figcaption>
        <span className="scope-title">
          <Activity size={15} />
          {p.title || "函数图像"}
        </span>
        <div className="scope-tools">
          {series.length > 1 &&
            series.map((s, i) => (
              <span key={i} className="legend-item">
                <i style={{ background: toneColor(s.color, hues[i]) }} />
                {s.label}
              </span>
            ))}
          {p.animate && (
            <button
              type="button"
              className="scope-play"
              onClick={() => play(playing === id ? null : id)}
              aria-label={playing === id ? "暂停波形" : "播放波形"}
            >
              {playing === id ? (
                <Pause size={12} fill="currentColor" />
              ) : (
                <Play size={12} fill="currentColor" />
              )}
              {playing === id ? "暂停" : "播放"}
            </button>
          )}
        </div>
      </figcaption>
      <div className="plot-axis-y">
        {axes.map((v, i) => (
          <span key={i}>
            {fmt(v)}
            {p.yUnit ? " " + p.yUnit : ""}
          </span>
        ))}
      </div>
      <div className="plot-grid">
        <svg
          viewBox={"0 0 " + W + " " + H}
          preserveAspectRatio="none"
          role="img"
          aria-label={p.title || "曲线图"}
        >
          <defs>
            {series.map((s, i) => (
              <linearGradient
                id={uid + "area" + i}
                key={i}
                x1="0"
                x2="0"
                y1="0"
                y2="1"
              >
                <stop
                  offset="0%"
                  stopColor={toneColor(s.color, hues[i])}
                  stopOpacity=".34"
                />
                <stop
                  offset="100%"
                  stopColor={toneColor(s.color, hues[i])}
                  stopOpacity=".045"
                />
              </linearGradient>
            ))}
            <clipPath id={uid + "clip"}>
              <rect width={W} height={H} />
            </clipPath>
          </defs>
          <line
            x1="0"
            x2={W}
            y1={base}
            y2={base}
            className="zero-line"
            vectorEffect="non-scaling-stroke"
          />
          <g clipPath={"url(#" + uid + "clip)"}>
            {series.map((s, i) => {
              const segments = [];
              let group = [];
              for (const point of s.points) {
                if (point[1] === null) {
                  if (group.length) segments.push(group);
                  group = [];
                } else
                  group.push([
                    xb(point[0]),
                    Math.max(-4 * H, Math.min(5 * H, yb(point[1]))),
                  ]);
              }
              if (group.length) segments.push(group);
              const c =
                dark && (!s.color || s.color === "violet")
                  ? "#c5a4ff"
                  : toneColor(s.color, hues[i % hues.length]);
              return (
                <g key={i}>
                  {segments.map((g, k) => {
                    const d = g
                      .map(
                        ([x, y], j) =>
                          (j ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2),
                      )
                      .join(" ");
                    return (
                      <g key={k}>
                        {series.length === 1 && (
                          <path
                            d={
                              d +
                              " L" +
                              g[g.length - 1][0] +
                              " " +
                              base +
                              " L" +
                              g[0][0] +
                              " " +
                              base +
                              " Z"
                            }
                            fill={"url(#" + uid + "area" + i + ")"}
                          />
                        )}
                        {dark && (
                          <path
                            d={d}
                            fill="none"
                            stroke={c}
                            strokeWidth="8"
                            opacity=".085"
                            vectorEffect="non-scaling-stroke"
                          />
                        )}
                        <path
                          data-curve={i}
                          d={d}
                          fill="none"
                          stroke={c}
                          strokeWidth="2.7"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </g>
        </svg>
        <div className="plot-axis-x">
          {[0, 1, 2, 3, 4].map((n) => (
            <span key={n}>
              {fmt(p.xMin + ((p.xMax - p.xMin) * n) / 4)}
              {p.xUnit ? " " + p.xUnit : ""}
            </span>
          ))}
        </div>
      </div>
    </figure>
  );
}

export function Bars({ p }) {
  const items = itemsOf(p),
    max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  return (
    <figure className="visual-panel">
      <figcaption>{p.title || "分项比较"}</figcaption>
      {items.map((v, i) => (
        <div key={i} className="bar-item">
          <div>
            <span>{v.label}</span>
            <b>
              {fmt(v.value)} {p.unit}
            </b>
          </div>
          <div className="track">
            <i
              style={{
                width: (Math.abs(v.value) / max) * 100 + "%",
                background: v.color,
              }}
            />
          </div>
        </div>
      ))}
    </figure>
  );
}
export function Donut({ p, pie = false }) {
  const items = itemsOf(p),
    total = items.reduce((s, v) => s + Math.max(0, v.value), 0),
    hole = pie ? Math.max(0, Math.min(0.8, Number(p.hole) || 0)) : 33 / 45,
    radius = (45 * (1 + hole)) / 2,
    width = 45 * (1 - hole),
    c = 2 * Math.PI * radius;
  let sum = 0;
  return (
    <figure className="visual-panel donut">
      <figcaption>{p.title || "占比"}</figcaption>
      <div className="donut-body">
        <svg viewBox="0 0 100 100" role="img" aria-label={p.title || "占比图"}>
          <circle
            cx="50"
            cy="50"
            r={radius}
            fill="none"
            stroke="var(--ref-soft)"
            strokeWidth={width}
          />
          {items.map((v, i) => {
            const len = total ? (Math.max(0, v.value) / total) * c : 0,
              offset = sum;
            sum += len;
            return (
              <circle
                key={i}
                cx="50"
                cy="50"
                r={radius}
                transform="rotate(-90 50 50)"
                fill="none"
                stroke={v.color}
                strokeWidth={width}
                strokeDasharray={
                  Math.max(0, len - 1.2) + " " + (c - Math.max(0, len - 1.2))
                }
                strokeDashoffset={-offset}
              />
            );
          })}
          {hole > 0.42 && (
            <text
              x="50"
              y="53"
              textAnchor="middle"
              fontSize="11"
              fontWeight="600"
              fill="var(--ref-ink)"
            >
              {fmt(total)}
            </text>
          )}
        </svg>
        <div>
          {items.map((v, i) => (
            <div className="donut-key" key={i}>
              <i style={{ background: v.color }} />
              {v.label}
              <b>
                {total ? Math.round((Math.max(0, v.value) / total) * 100) : 0}%
              </b>
            </div>
          ))}
        </div>
      </div>
    </figure>
  );
}
const svgAttr = {
  rect: ["x", "y", "width", "height", "rx", "ry"],
  circle: ["cx", "cy", "r"],
  ellipse: ["cx", "cy", "rx", "ry"],
  line: ["x1", "y1", "x2", "y2"],
  polyline: ["points"],
  polygon: ["points"],
  path: ["d"],
  text: ["x", "y", "fontSize", "textAnchor"],
};
export function Vector({ p }) {
  const w = Math.max(1, Math.min(3000, Number(p.width) || 500)),
    h = Math.max(1, Math.min(2400, Number(p.height) || 210));
  const markup =
    p.markup ??
    p.svg ??
    p.code ??
    (typeof p.children === "string" ? p.children : undefined);
  if (typeof markup === "string" || typeof p.src === "string") {
    const picture = typeof markup === "string" ? svgPicture(markup, p) : null;
    const src = picture?.src || validUrl(p.src, true);
    return (
      <figure
        className="vector-panel svg-figure"
        style={{ width: surface(p).width, maxWidth: "100%" }}
      >
        {src ? (
          <img
            className="svg-preview"
            src={src}
            alt={p.label || picture?.label || "SVG 图形"}
            referrerPolicy="no-referrer"
          />
        ) : (
          <p role="status">SVG 源码格式不完整，无法预览。</p>
        )}
        {p.caption && <figcaption>{p.caption}</figcaption>}
      </figure>
    );
  }
  return (
    <figure
      className="vector-panel"
      style={{
        background: p.background
          ? toneColor(p.background, "var(--ref-raised)")
          : "var(--ref-raised)",
      }}
    >
      <svg
        viewBox={
          typeof p.viewBox === "string" ? p.viewBox : "0 0 " + w + " " + h
        }
        role="img"
        aria-label={p.label || "示意图"}
      >
        {(Array.isArray(p.elements) ? p.elements : [])
          .slice(0, 220)
          .map((e, i) => {
            const fields =
              e && Object.hasOwn(svgAttr, e.shape) ? svgAttr[e.shape] : null;
            if (!fields) return null;
            const args = {
              key: i,
              fill: toneColor(e.fill, e.shape === "text" ? "#393448" : "none"),
              stroke: toneColor(e.stroke, "none"),
            };
            for (const key of [
              ...fields,
              "strokeWidth",
              "strokeDasharray",
              "opacity",
            ]) {
              if (typeof e[key] === "number" || typeof e[key] === "string")
                args[key] = String(e[key]).slice(0, 8000);
            }
            return React.createElement(
              e.shape,
              args,
              e.shape === "text" ? String(e.label ?? e.text ?? "") : undefined,
            );
          })}
      </svg>
      {p.label && <figcaption>{p.label}</figcaption>}
    </figure>
  );
}
export function Matrix({ p }) {
  const size = Math.max(2, Math.min(16, Math.round(+p.size || 4)));
  return (
    <div className="matrix-panel">
      <div
        className="matrix"
        style={{ gridTemplateColumns: "repeat(" + size + ", 1fr)" }}
      >
        {Array.from({ length: size * size }, (_, i) => {
          const v = Math.max(0, Math.min(255, Math.round(+p.values?.[i] || 0)));
          return (
            <i
              key={i}
              style={{ background: "rgb(" + v + "," + v + "," + v + ")" }}
            />
          );
        })}
      </div>
      {p.label && <small>{p.label}</small>}
    </div>
  );
}
