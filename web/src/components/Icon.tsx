import {
  BotMessageSquare,
  Bookmark,
  AudioLines,
  CalendarDays,
  Captions,
  Cast,
  Check,
  CircleHelp,
  Compass,
  Copy,
  Clock3,
  Ellipsis,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Gauge,
  HardDriveDownload,
  Info,
  Maximize,
  Minimize,
  Pause,
  Play,
  PictureInPicture,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Search,
  Share2,
  SkipForward,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Star,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  WandSparkles,
  X,
  type LucideIcon,
} from "lucide-react";

export type IconName =
  | "discover"
  | "library"
  | "folder"
  | "watchlist"
  | "history"
  | "assistant"
  | "settings"
  | "search"
  | "play"
  | "pause"
  | "star"
  | "sparkles"
  | "sliders"
  | "info"
  | "xmark"
  | "wand-search"
  | "calendar"
  | "debrid"
  | "trash"
  | "upload"
  | "refresh"
  | "share"
  | "captions"
  | "cast"
  | "phone"
  | "audio"
  | "check"
  | "copy"
  | "eye"
  | "eye-off"
  | "save"
  | "more"
  | "thumbs-up"
  | "thumbs-down"
  | "volume"
  | "volume-muted"
  | "rewind"
  | "forward"
  | "speed"
  | "fullscreen"
  | "fullscreen-exit"
  | "picture-in-picture"
  | "skip-next"
  | "help";

interface IconProps {
  name: IconName;
  size?: number;
  className?: string;
  /** Pass a fill for glyphs that have meaningful active variants. */
  filled?: boolean;
}

const ICONS: Record<IconName, LucideIcon> = {
  discover: Compass,
  library: Film,
  folder: FolderOpen,
  watchlist: Bookmark,
  history: Clock3,
  assistant: BotMessageSquare,
  settings: SlidersHorizontal,
  search: Search,
  play: Play,
  pause: Pause,
  star: Star,
  sparkles: Sparkles,
  sliders: SlidersHorizontal,
  info: Info,
  xmark: X,
  "wand-search": WandSparkles,
  calendar: CalendarDays,
  debrid: HardDriveDownload,
  trash: Trash2,
  upload: Upload,
  refresh: RefreshCw,
  share: Share2,
  captions: Captions,
  cast: Cast,
  phone: Smartphone,
  audio: AudioLines,
  check: Check,
  help: CircleHelp,
  copy: Copy,
  eye: Eye,
  "eye-off": EyeOff,
  save: Save,
  more: Ellipsis,
  volume: Volume2,
  "volume-muted": VolumeX,
  rewind: RotateCcw,
  forward: RotateCw,
  speed: Gauge,
  fullscreen: Maximize,
  "fullscreen-exit": Minimize,
  "picture-in-picture": PictureInPicture,
  "skip-next": SkipForward,
  "thumbs-up": ThumbsUp,
  "thumbs-down": ThumbsDown,
};

export function Icon({ name, size = 20, className, filled = false }: IconProps) {
  const Glyph = ICONS[name];
  const shouldFill =
    name === "play" ||
    name === "star" ||
    ((name === "watchlist" || name === "thumbs-up" || name === "thumbs-down") &&
      filled);

  return (
    <Glyph
      aria-hidden="true"
      className={className}
      fill={shouldFill ? "currentColor" : "none"}
      focusable="false"
      size={size}
      strokeWidth={shouldFill ? 0 : filled ? 2.25 : 1.8}
    />
  );
}
