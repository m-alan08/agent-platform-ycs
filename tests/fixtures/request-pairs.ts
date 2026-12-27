/**
 * Two people's first messages to their AIs, written before any detector was tried on them.
 * `same`: one of the two should wait or talk to the other. Not from real users: replace or add real
 * ones when there are any.
 */
export interface RequestPair {
  a: string;
  b: string;
  same: boolean;
  /** What makes it hard. */
  why: string;
}
const same = (why: string, a: string, b: string): RequestPair => ({ a, b, same: true, why });
const other = (why: string, a: string, b: string): RequestPair => ({ a, b, same: false, why });

export const REQUEST_PAIRS: RequestPair[] = [
  // --- the same thing
  same(
    'same words',
    'Add dark mode to the settings page',
    'Settings page needs a dark mode toggle',
  ),
  same('same words', 'Export the invoices as CSV', 'Let people download invoices as a CSV file'),
  same(
    'same words',
    'Fix the login redirect loop on Safari',
    'Safari users are stuck in a login redirect loop',
  ),
  same('synonym', 'Add dark mode', 'We need a night theme'),
  same('synonym', 'Users should be able to sign in with Google', 'Add Google OAuth login'),
  same('synonym', 'Make the dashboard load faster', 'Home screen takes 6 seconds, speed it up'),
  same('synonym', 'Send an email when a payment fails', 'Notify customers about declined cards'),
  same(
    'synonym',
    'Rate limit the public API',
    'Stop people from hammering our endpoints, max 100 calls a minute',
  ),
  same(
    'synonym',
    'Let users delete their account',
    'GDPR: we need a way to erase a person and their data',
  ),
  same('synonym', 'Paginate the orders table', 'Orders list is endless, load 50 at a time'),
  same(
    'synonym',
    'Add retries to the webhook sender',
    'Webhooks get lost when the receiver is down',
  ),
  same(
    'symptom and cause',
    'Prices are off by one cent in the cart',
    'Stop using floats for money',
  ),
  same('symptom and cause', 'App crashes when the profile has no picture', 'Handle null avatarUrl'),
  same('symptom and cause', 'CI is red on main', 'The date tests fail since the clocks changed'),
  same(
    'part of the other',
    'Rewrite the checkout page',
    'Move the pay button on checkout above the fold',
  ),
  same(
    'part of the other',
    'Upgrade to React 19',
    'Replace the deprecated useFormState everywhere',
  ),
  same(
    'part of the other',
    'Move everything from REST to GraphQL',
    'Add a REST endpoint for coupons',
  ),
  same(
    'other language',
    'Add a search box to the customer list',
    'Füge der Kundenliste eine Suche hinzu',
  ),
  same('other language', 'Traduce los correos al español', 'Translate the emails into Spanish'),
  same('very short', 'fix flaky tests', 'tests keep failing randomly, pls fix'),
  // --- something else
  other('unrelated', 'Add dark mode to the settings page', 'Export the invoices as CSV'),
  other('unrelated', 'Upgrade to React 19', 'Write the privacy policy'),
  other('unrelated', 'Fix the login redirect loop on Safari', 'Add a chart of weekly sales'),
  other('unrelated', 'Rate limit the public API', 'Change the logo in the footer'),
  other(
    'same page, other work',
    'Add dark mode to the settings page',
    'Settings page: let admins change the billing address',
  ),
  other(
    'same page, other work',
    'Fix a typo on the checkout page',
    'Add Apple Pay to the checkout page',
  ),
  other(
    'same page, other work',
    'Sort the customer list by name',
    'Add a phone number column to the customer list export',
  ),
  other(
    'same word, other thing',
    'Add a search index to the products table in the database',
    'Search the docs for broken links',
  ),
  other(
    'same word, other thing',
    'Cache the product images',
    'Add product images to the invoice email',
  ),
  other(
    'same word, other thing',
    'Users can upload a profile picture',
    'Export users with their profile data to the CRM',
  ),
  other(
    'same word, other thing',
    'Send an email when a payment fails',
    'Fix the payment email address in the footer',
  ),
  other(
    'same words, other place',
    'Add unit tests for the payment service',
    'Add unit tests for the shipping service',
  ),
  other(
    'same words, other place',
    'Translate the emails into Spanish',
    'Translate the landing page into French',
  ),
  other(
    'same words, other place',
    'Fix the memory leak in the image worker',
    'Fix the memory leak in the chat server',
  ),
  other('chores', 'Update the README with setup steps', 'Update the setup script for Windows'),
  other('chores', 'Clean up unused code in the API', 'Clean up unused images in the assets folder'),
  other('questions', 'How does the login work in this project?', 'Fix the login button on phones'),
  other('questions', 'What does this repo do?', 'Explain what the billing service does'),
  other('very short', 'fix the header', 'fix the sidebar'),
  other('very short', 'hey', 'hey can you help me with something'),
];
