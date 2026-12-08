import type { Profile, Settings, SidebarSort } from '../shared/model';

export function orderSidebar(groups: string[], profiles: Profile[], settings: Settings) {
  const collator = new Intl.Collator(settings.language, { numeric: true, sensitivity: 'base' });
  function arrange<Item>(items: Item[], key: (item: Item) => string, name: (item: Item) => string,
    sort: SidebarSort, manual: string[]) {
    if (sort.startsWith('name')) {
      const direction = sort === 'nameAsc' ? 1 : -1;
      items.sort((left, right) => direction * collator.compare(name(left), name(right)));
    } else if (sort === 'createdDesc') items.reverse();
    if (manual.length) {
      const positions = new Map(manual.map((id, index) => [id, index]));
      items.sort((left, right) => (positions.get(key(left)) ?? manual.length) - (positions.get(key(right)) ?? manual.length));
    }
    return items;
  }

  const identity = (name: string) => name;
  const orderedGroups = arrange([...groups], identity, identity, settings.groupSort, settings.sidebarOrder.groups);
  const sessions = new Map<string, Profile[]>([...orderedGroups, ''].map(group => [group, []]));
  for (const profile of profiles) {
    for (const group of profile.groups.length ? profile.groups : ['']) sessions.get(group)?.push(profile);
  }
  for (const [group, items] of sessions) {
    const { sessions: manual } = settings.sidebarOrder;
    arrange(items, profile => profile.id, profile => profile.name, settings.sessionSort,
      Object.hasOwn(manual, group) ? manual[group] : []);
  }
  return { groups: orderedGroups, sessions };
}

export function insertSidebarItem(items: string[], id: string, target: string | undefined, after: boolean) {
  if (id === target) return items;
  const result = items.filter(item => item !== id);
  const index = target === undefined ? -1 : result.indexOf(target);
  result.splice(index < 0 ? result.length : index + Number(after), 0, id);
  return result.every((item, index) => item === items[index]) ? items : result;
}
