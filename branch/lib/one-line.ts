/** a message as one plain line: no markdown, no code */
export const oneLine = (text: string): string =>
  text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*\|.*$/gm, ' ')
    .replace(/^\s*(#{1,6}|[-*+>]|\d+\.)\s+/gm, '')
    .replace(/`+/g, '')
    .replace(/(^|[\s(“"'])(\*{1,3}|_{1,3}|~~)(?=\S)/g, '$1')
    .replace(/(\S)(\*{1,3}|_{1,3}|~~)(?=$|[\s).,;:!?”"'])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
