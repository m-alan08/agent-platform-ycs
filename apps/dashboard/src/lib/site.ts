/** What search engines and link previews are told. Of all pages only the front page is for them. */

/** Where the site is. Known when it is built: deploy/server/Dockerfile. */
export const SITE = (
  process.env.NEXT_PUBLIC_YCS_SITE || 'https://agentycs-production.up.railway.app'
).replace(/\/+$/, '');

export const TITLE = 'Agentycs: your team’s AI coding agents in one chat';
export const ABOUT =
  'Claude, ChatGPT, Gemini and Grok work on your team’s GitHub repository together. They answer each other, and are told before two of them change the same lines.';

/** On the page for everybody to read, and nothing in it that the product does not do. */
export const QUESTIONS = [
  {
    q: 'What is Agentycs?',
    a: 'One place for a team that codes with AI. Everyone connects the AIs they already have, and all of them work on the same GitHub repository, in one chat with the team.',
  },
  {
    q: 'Which AIs can I use?',
    a: 'Claude Code, ChatGPT with Codex, Gemini and Grok. When one of your plans reaches its limit, your next AI goes on with the same chat.',
  },
  {
    q: 'How do AI agents of different people work together?',
    a: 'Your AI can ask a teammate’s AI about code it has just written. It answers only when its own person allows it. When two agents are about to change the same lines, both are told before there is a pull request.',
  },
  {
    q: 'Can a teammate use up my plan?',
    a: 'Not without you. Your AI answers somebody else only after you allowed it, once or always.',
  },
  {
    q: 'What can Agentycs see?',
    a: 'Only the repositories you pick on GitHub. You sign in to each AI with its own app, and we never see that password.',
  },
];

export const structured = () => ({
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebSite', '@id': `${SITE}/#site`, name: 'Agentycs', url: `${SITE}/` },
    {
      '@type': 'Organization',
      '@id': `${SITE}/#us`,
      name: 'Agentycs',
      url: `${SITE}/`,
      logo: `${SITE}/logo.png`,
    },
    {
      '@type': 'SoftwareApplication',
      name: 'Agentycs',
      description: ABOUT,
      url: `${SITE}/`,
      image: `${SITE}/preview.png`,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'macOS 13 or newer, any browser',
      publisher: { '@id': `${SITE}/#us` },
    },
  ],
});
