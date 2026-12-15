export const instanceTabs = {
  overview: 'Overview',
  settings: 'Settings',
  network: 'Network',
  activity: 'Activity',
} as const;
export type InstanceTab = keyof typeof instanceTabs;

const isTab = (name: string): name is InstanceTab => Object.hasOwn(instanceTabs, name);

/** Finds the tab for the last part of an address. Returns null if there is none. */
export function tabOf(path: readonly string[]): InstanceTab | null {
  const [name = 'overview', ...rest] = path;
  return rest.length === 0 && isTab(name) ? name : null;
}
