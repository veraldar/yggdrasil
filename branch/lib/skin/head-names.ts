/** What a head is called on screen. A pack names its looks by id (`looks` in skin.json: the brain stores the id and the stage draws
 *  by it), and the ids stay; the name a person reads is the app's. A look with no entry here reads as its id.
 *  Owner 12-27: "silver" should be renamed with a cyberpunk woman's name. */
type Head = { name: string; line?: string };

const HEADS: Record<string, Record<string, Head>> = {
  vanta: {
    vanta: { name: 'Vanta', line: 'the first head' },
    ember: { name: 'Ember', line: 'the first head, in a warm room' },
    silver: { name: 'Motoko', line: 'the second head · silver hair, shoulders up' },
  },
};

const headOf = (skin: string, look: string): Head | undefined =>
  Object.hasOwn(HEADS, skin) && Object.hasOwn(HEADS[skin], look) ? HEADS[skin][look] : undefined;

export const headName = (skin: string, look: string): string => headOf(skin, look)?.name ?? look;
export const headLine = (skin: string, look: string): string => headOf(skin, look)?.line ?? '';
