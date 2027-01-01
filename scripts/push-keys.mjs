#!/usr/bin/env node
/**
 * Makes the key pair that push messages to people's browsers are signed with (VAPID, RFC 8292).
 * Run once per server, and keep the private key where the server's other secrets are:
 *
 *   node scripts/push-keys.mjs
 *
 * It prints three settings for the server's environment. Without them the server sends no push
 * messages and the dashboard offers none. A new pair ends every subscription made with the old one:
 * people turn notifications on again.
 */
import { createECDH } from 'node:crypto';

const pair = createECDH('prime256v1');
pair.generateKeys();
console.log(`YCS_PUSH_PUBLIC_KEY=${pair.getPublicKey().toString('base64url')}`);
console.log(`YCS_PUSH_PRIVATE_KEY=${pair.getPrivateKey().toString('base64url')}`);
console.log('YCS_PUSH_SUBJECT=mailto:<who a push service may write to about this server>');
