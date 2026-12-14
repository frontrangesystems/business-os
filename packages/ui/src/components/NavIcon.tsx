import {
  Activity, Bot, Boxes, Briefcase, Building2, Calendar, ChartColumn, CircleCheck, CircleUser,
  ClipboardList, Contact, FileText, History, Inbox, LayoutDashboard, ListOrdered, Mail,
  MessageSquare, Plug, ScrollText, Search, Settings, Tag, Target, UserCog, Users,
  type LucideIcon,
} from 'lucide-react';
import type { NavIcon as NavIconName } from '@frontrangesystems/business-os-module-sdk';

/** Every name in module-sdk's NAV_ICONS, drawn from Lucide. Imported one by one so only these are bundled. */
const ICONS: Record<NavIconName, LucideIcon> = {
  activity: Activity,
  'bar-chart': ChartColumn,
  bot: Bot,
  boxes: Boxes,
  briefcase: Briefcase,
  building: Building2,
  calendar: Calendar,
  'check-circle': CircleCheck,
  clipboard: ClipboardList,
  contact: Contact,
  'file-text': FileText,
  history: History,
  inbox: Inbox,
  'layout-dashboard': LayoutDashboard,
  'list-ordered': ListOrdered,
  mail: Mail,
  'message-square': MessageSquare,
  plug: Plug,
  'scroll-text': ScrollText,
  search: Search,
  settings: Settings,
  tag: Tag,
  target: Target,
  'user-circle': CircleUser,
  'user-cog': UserCog,
  users: Users,
};

/**
 * A sidebar icon by name. Decorative: the label beside it carries the meaning.
 * An unknown or missing name renders a blank slot of the same size, so labels
 * stay aligned whether or not every entry has an icon.
 */
export function NavIcon({ name }: { name?: string }): JSX.Element {
  // Own keys only: a name like 'constructor' must not reach an inherited function.
  const Icon = name && Object.hasOwn(ICONS, name) ? ICONS[name as NavIconName] : undefined;
  return Icon
    ? <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
    : <span className="size-4 shrink-0" aria-hidden="true" />;
}
