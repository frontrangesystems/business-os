import { describe, expect, it } from 'vitest';
import { arrangeNav, isCurrent, type NavLinkItem } from './nav-groups';

const items: NavLinkItem[] = ['/a', '/b', '/c'].map((to) => ({ to, label: to }));
const shape = (r: ReturnType<typeof arrangeNav>): unknown => r.map((g) => [g.label, g.closed, g.items.map((i) => i.to)]);

describe('arranging the menu', () => {
  it('follows the groups\' order, not the list\'s', () => {
    expect(shape(arrangeNav(items, [{ pages: ['/c', '/a'] }, { label: 'Setup', pages: ['/b'], closed: true }]))).toEqual([[undefined, false, ['/c', '/a']], ['Setup', true, ['/b']]]);
  });
  it('never shows a page the user can\'t see, or a group with nothing in it', () => {
    expect(shape(arrangeNav(items.slice(0, 1), [{ label: 'System', pages: ['/users', '/b'] }, { pages: ['/a', '/users'] }]))).toEqual([[undefined, false, ['/a']]]);
  });
  it('puts a page no group names in a last group', () => {
    expect(shape(arrangeNav(items, [{ label: 'One', pages: ['/a'] }]))).toEqual([['One', false, ['/a']], ['More', false, ['/b', '/c']]]);
    expect(shape(arrangeNav(items, []))).toEqual([[undefined, false, ['/a', '/b', '/c']]]);
  });
  it('shows a page named twice once, and never closes a group without a label', () => {
    expect(shape(arrangeNav(items, [{ pages: ['/a', '/b'], closed: true }, { label: 'Two', pages: ['/a', '/c'] }]))).toEqual([[undefined, false, ['/a', '/b']], ['Two', false, ['/c']]]);
  });
  it('knows the page someone is on', () => {
    expect(isCurrent({ to: '/m', label: '', end: true }, '/m/x')).toBe(false);
    expect(isCurrent({ to: '/m', label: '' }, '/m/x')).toBe(true);
    expect(isCurrent({ to: '/m', label: '' }, '/mx')).toBe(false);
  });
});
