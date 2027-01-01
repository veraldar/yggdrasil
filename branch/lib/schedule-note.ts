/** What the owner writes under the open release schedule. It goes to home's MAIN as his own message; the first line says
 *  where he wrote it, and the brain puts the plan in front of that turn (root/src/releases.rs, FROM_PLAN: the same words). */
export const FROM_PLAN = 'From the release schedule';
export const scheduleMessage = (words: string) => `${FROM_PLAN}\n\n${words.trim()}`;
/** the app that shows the plan: the one that may read it */
export const showsPlan = (app: { wants: string[] }) => app.wants.includes('releases.read');
