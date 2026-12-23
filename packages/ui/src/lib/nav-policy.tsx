import type { NavGroup } from './nav-groups';
import { createContext, useContext, type ReactNode } from 'react';

/**
 * Who sees what in the operator shell. A page's audience decides who sees it;
 * a "focused" user (every role they hold is in `focusedRoles`, and none is
 * admin) also loses the framework's own pages (Dashboard, Agents, Audit log)
 * and lands on their first module page, so someone who only does a few
 * things sees only those.
 */
export interface NavPolicy {
  focusedRoles: string[];
  /** The sidebar's groups. Omitted: the framework's own pages around one list of module pages. */
  groups?: NavGroup[];
}

type Audience = { kind: string; roles?: string[] } | undefined;

const Ctx = createContext<NavPolicy>({ focusedRoles: [] });

export function NavPolicyProvider({ value, children }: { value: NavPolicy; children: ReactNode }): JSX.Element {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useNavPolicy(): NavPolicy {
  return useContext(Ctx);
}

/** Whether someone with these roles may see a page with this audience. Admins see everything. */
export function canSee(audience: Audience, roles: readonly string[]): boolean {
  if (roles.includes('admin')) return true;
  if (!audience || audience.kind === 'everyone') return true;
  if (audience.kind === 'admins') return false;
  if (audience.kind === 'roles') return (audience.roles ?? []).some((r) => roles.includes(r));
  return true; // departments (not enforced yet) or unknown
}

/** A user whose every role is a focused one gets the short shell. */
export function isFocused(policy: NavPolicy, roles: readonly string[]): boolean {
  return !roles.includes('admin') && roles.length > 0 && roles.every((r) => policy.focusedRoles.includes(r));
}
