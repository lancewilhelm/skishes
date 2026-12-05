import type { ActivityKind, ThreadSource } from "@staf/protocol";
import {
  AlignLeft,
  ArrowUp,
  Bell,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  File,
  Globe,
  Inbox,
  Lock,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Palette,
  Paperclip,
  Pencil,
  Play,
  Plug,
  Plus,
  Search,
  Settings,
  Shield,
  Sparkles,
  Square,
  SquarePen,
  Terminal,
  Trash2,
  TriangleAlert,
  User,
  Users,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";

const icons = {
  plus: Plus,
  send: ArrowUp,
  stop: Square,
  chevron: ChevronRight,
  menu: Menu,
  close: X,
  trash: Trash2,
  search: Search,
  globe: Globe,
  terminal: Terminal,
  tool: Wrench,
  file: File,
  note: AlignLeft,
  spark: Sparkles,
  alert: TriangleAlert,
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
  play: Play,
  back: ChevronLeft,
  bookmark: Bookmark,
  lock: Lock,
  shield: Shield,
  mail: Mail,
  users: Users,
  logout: LogOut,
  bell: Bell,
  chat: MessageSquare,
  compose: SquarePen,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof icons;

const ORIGINS: Partial<Record<ThreadSource, { icon: IconName; label: string }>> = {
  schedule: { icon: "clock", label: "Scheduled task" },
  discord: { icon: "chat", label: "Started in Discord" },
  slack: { icon: "chat", label: "Started in Slack" },
};

/** A small mark for a thread that did not start in Staf's own chat. */
export function ThreadOrigin({ source, size }: { source: ThreadSource; size: number }) {
  const origin = ORIGINS[source];
  if (!origin) return null;
  return (
    <span className="schedule-mark" title={origin.label} aria-label={origin.label}>
      <Icon name={origin.icon} size={size} />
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
  note: "note",
  reasoning: "spark",
  other: "spark",
};
