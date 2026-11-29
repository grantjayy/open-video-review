#!/usr/bin/env node
/**
 * Create an editor account from the command line.
 *
 *   npm run user:create -- --email you@example.com --name "Your Name"
 *
 * The password is read from the OVR_PASSWORD environment variable or
 * prompted interactively (input hidden), so it never lands in shell history.
 */
import readline from 'node:readline';
import { loadDotEnv, getConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { hashPassword } from '../src/lib/security.js';
import * as v from '../src/lib/validate.js';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl.stdoutMuted = true;
    rl._writeToOutput = function write(str) {
      if (!this.stdoutMuted || str.includes(question)) this.output.write(str);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main() {
  loadDotEnv();
  const config = getConfig();
  const email = v.email(arg('email'));
  const name = v.text(arg('name') || email.split('@')[0], 'Name', { max: 100 });
  const password = v.password(process.env.OVR_PASSWORD || await promptHidden('Password (min. 10 characters): '));
  const db = openDatabase(config.dbFile);
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
    console.error(`A user with email ${email} already exists.`);
    process.exit(1);
  }
  db.prepare('INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)').run(email, name, hashPassword(password));
  db.close();
  console.log(`User ${email} created.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
