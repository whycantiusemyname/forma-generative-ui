import React from "react";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpDown,
  Bookmark,
  BookOpen,
  Calculator,
  Calendar,
  ChartNoAxesColumn,
  Check,
  Clock,
  Code2,
  Compass,
  Copy,
  Crosshair,
  Download,
  ExternalLink,
  Eye,
  Filter,
  Flame,
  FlaskConical,
  Globe,
  Heart,
  Info,
  Layers3,
  Lightbulb,
  List,
  Minus,
  Orbit,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Shapes,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Star,
  Table2,
  Target,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
const icons = {
  wave: Activity,
  palette: Palette,
  chart: ChartNoAxesColumn,
  layers: Layers3,
  book: BookOpen,
  orbit: Orbit,
  flask: FlaskConical,
  code: Code2,
  controls: SlidersHorizontal,
  sliders: SlidersHorizontal,
  lightbulb: Lightbulb,
  send: Send,
  target: Target,
  crosshair: Crosshair,
  compass: Compass,
  zap: Zap,
  flame: Flame,
  sparkles: Sparkles,
  plus: Plus,
  add: Plus,
  minus: Minus,
  trash: Trash2,
  delete: Trash2,
  copy: Copy,
  reset: RotateCcw,
  undo: RotateCcw,
  refresh: RefreshCw,
  check: Check,
  close: X,
  edit: Pencil,
  save: Save,
  download: Download,
  upload: Upload,
  share: Share2,
  play: Play,
  pause: Pause,
  stop: Square,
  search: Search,
  filter: Filter,
  sort: ArrowUpDown,
  "arrow-right": ArrowRight,
  "arrow-left": ArrowLeft,
  external: ExternalLink,
  eye: Eye,
  clock: Clock,
  calendar: Calendar,
  calculator: Calculator,
  globe: Globe,
  star: Star,
  heart: Heart,
  bookmark: Bookmark,
  alert: AlertTriangle,
  info: Info,
  table: Table2,
  list: List,
};
export function Glyph({ name, size = 20, ...rest }) {
  const key = typeof name === "string" ? name.trim().toLowerCase() : "";
  const Icon = icons[key] || Shapes;
  return <Icon size={size} strokeWidth={1.75} {...rest} />;
}
export function Mark({ size = 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="12" fill="#29252f" />
      <g
        fill="none"
        stroke="#d5b8ff"
        strokeWidth="2.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M7 22c4 0 4-12 8-12s4 19 8 19 4-13 10-13" />
        <path d="M7 28c4 0 5-10 8-10" opacity=".55" />
      </g>
    </svg>
  );
}
export const palette = {
  violet: "#9872e8",
  blue: "#5a8de5",
  teal: "#3caa9a",
  amber: "#dc9b43",
  rose: "#ce7195",
  green: "#68aa64",
};
export const toneColor = (v, fallback = palette.violet) =>
  palette[v] ||
  (typeof v === "string" &&
  /^(?:#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|none|transparent|black|white)$/i.test(
    v,
  )
    ? v
    : fallback);
