export function filterItems(items: { key: string; label?: string; sub?: string }[], q: string) {
  const needle = q.trim().toLowerCase();
  if (needle === '') return items;
  return items.filter((item) =>
    `${item.key} ${item.label ?? ''} ${item.sub ?? ''}`.toLowerCase().includes(needle)
  );
}

export default filterItems;
