/** Whom the app believes about a new version. Empty: it only shows where to download one. */

/** The public half, PEM. The private one is the secret AGENTYCS_UPDATE_KEY of the release job. */
export const UPDATE_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAr8gFhUDOo3YNwowxkfC47HIqczgF2Jaz3B9YaFcvErM=
-----END PUBLIC KEY-----
`;

/** What is signed. With the version in it an old file cannot be passed off as a new one. */
export const signedText = (version: string, sha256: string) => `Agentycs ${version}\n${sha256}\n`;
