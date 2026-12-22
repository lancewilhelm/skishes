import type { ActivityKind, ThreadSource, ThreadSummary } from "@skishes/protocol";
import { activityScope } from "../accent.ts";
import { type StatusDot, threadOriginLabel, workingAgentId } from "../sidebar.ts";
import { useStore } from "../store.ts";
import {
  AlignLeft,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Bell,
  Bookmark,
  ChartColumn,
  Check,
  Ban,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleArrowUp,
  Clock,
  CodeXml,
  Copy,
  Download,
  Info,
  Ellipsis,
  ExternalLink,
  FileText,
  File,
  FlaskConical,
  Folder,
  Globe,
  History,
  Image,
  Inbox,
  LayoutGrid,
  List,
  LoaderCircle,
  Lock,
  LockOpen,
  LogOut,
  AudioLines,
  Mic,
  MicOff,
  Mail,
  Menu,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Palette,
  Paperclip,
  Pencil,
  Phone,
  Pin,
  PinOff,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shuffle,
  Shield,
  SmilePlus,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  TextCursor,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  Users,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";

const icons = {
  plus: Plus,
  pin: Pin,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  "pin-off": PinOff,
  send: ArrowUp,
  stop: Square,
  call: Phone,
  mic: Mic,
  muted: MicOff,
  audio: AudioLines,
  "end-call": Phone,
  none: Ban,
  chevron: ChevronRight,
  menu: Menu,
  "panel-left-close": PanelLeftClose,
  "panel-left-open": PanelLeftOpen,
  close: X,
  trash: Trash2,
  search: Search,
  globe: Globe,
  terminal: Terminal,
  tool: Wrench,
  file: File,
  folder: Folder,
  flask: FlaskConical,
  note: AlignLeft,
  spark: Sparkles,
  alert: TriangleAlert,
  info: Info,
  check: Check,
  down: ChevronDown,
  settings: Settings,
  user: User,
  edit: Pencil,
  plug: Plug,
  appearance: Palette,
  clock: Clock,
  inbox: Inbox,
  paperclip: Paperclip,
  download: Download,
  external: ExternalLink,
  open: ArrowUpRight,
  play: Play,
  back: ChevronLeft,
  bookmark: Bookmark,
  lock: Lock,
  "lock-open": LockOpen,
  shield: Shield,
  mail: Mail,
  users: Users,
  logout: LogOut,
  bell: Bell,
  chat: MessageSquare,
  compose: SquarePen,
  more: Ellipsis,
  list: List,
  history: History,
  logs: FileText,
  chart: ChartColumn,
  app: LayoutGrid,
  code: CodeXml,
  copy: Copy,
  "text-cursor": TextCursor,
  reaction: SmilePlus,
  image: Image,
  upload: Upload,
  shuffle: Shuffle,
  spinner: LoaderCircle,
  refresh: RefreshCw,
  "update-ready": CircleArrowUp,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof icons;

const ORIGIN_ICONS: Partial<Record<ThreadSource, IconName>> = {
  schedule: "clock",
  agent: "users",
  discord: "chat",
  slack: "chat",
};

/** A small mark for a thread that did not start in Skishes' own chat. */
export function ThreadOrigin({ source, size }: { source: ThreadSource; size: number }) {
  const icon = ORIGIN_ICONS[source];
  if (!icon) return null;
  const label = threadOriginLabel(source);
  return (
    <span className="schedule-mark" role="img" title={label} aria-label={label}>
      <Icon name={icon} size={size} />
    </span>
  );
}

const DOT_LABELS: Record<NonNullable<StatusDot>, string> = {
  waiting: "Waiting for you",
  proposals: "Memory proposals to review",
};

/** The one dot on an agent or thread row: amber when it waits for you, blue for memory proposals. */
export function StatusDotMark({ dot }: { dot: StatusDot }) {
  if (!dot) return null;
  return <span className={`status-dot ${dot}`} role="img" title={DOT_LABELS[dot]} aria-label={DOT_LABELS[dot]} />;
}

/** Props that color a working mark of `thread` in the accent of the agent that is working in it. */
export function useActivityScope(thread: ThreadSummary | null | undefined): ReturnType<typeof activityScope> {
  const agent = useStore((s) => (thread ? s.agents.find((one) => one.id === workingAgentId(thread)) : undefined));
  return activityScope(agent?.avatar);
}

/**
 * A row's time: how long `thread` has been working, in the accent of the agent that works in it,
 * or how long ago it last changed.
 */
export function RowTime({
  thread,
  working,
  className = "thread-time",
  children,
}: {
  thread: ThreadSummary;
  working: boolean;
  className?: string;
  children: string;
}) {
  const scope = useActivityScope(working ? thread : null);
  return (
    <span
      className={`${className}${working ? " working" : ""}${scope.className ? ` ${scope.className}` : ""}`}
      style={scope.style}
      title={working ? "Working for" : "Last activity"}
    >
      {working && <span className="visually-hidden">Working for </span>}
      {children}
    </span>
  );
}

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const Glyph = icons[name];
  return <Glyph size={size} strokeWidth={1.8} aria-hidden="true" />;
}

export const activityIcon: Record<ActivityKind, IconName> = {
  search: "search",
  page: "globe",
  command: "terminal",
  tool: "tool",
  file: "file",
  agent: "users",
  note: "note",
  reasoning: "spark",
  other: "spark",
};
