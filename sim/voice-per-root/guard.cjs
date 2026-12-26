/** These scripts never speak to a real voice: a speech server that is not on this computer's loopback stops them at once. */
const u = process.env.SPEACHES_URL;
if (u && !/^https?:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:\d+)?(\/|$)/.test(u)) {
  console.error('SPEACHES_URL is not a loopback address: stopped, nothing was asked');
  process.exit(3);
}
