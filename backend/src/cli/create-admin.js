#!/usr/bin/env node
// Creates a SpoolSync administrator from the command line.
//
//   npm run create-admin -- --email you@example.com [--username you] [--password secret]
//
// In Docker Compose:
//
//   docker compose exec backend npm run create-admin -- --email you@example.com
//
// Without --password, a random password is generated and printed once.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAdmin, credentialsNotice, generatePassword } from '../services/bootstrapService.js';

const USAGE = `Usage: create-admin --email <email> [--username <name>] [--password <password>]

Creates an administrator (super-admin with the Administrator role).

  --email      Sign-in email. Required.
  --username   Username. Defaults to the part of the email before the @.
  --password   Password. If left out, a random one is generated and printed once.
  --help       Show this help.
`;

export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    const match = /^--(email|username|password)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error(`Unknown option: ${arg}`);
    const value = match[2] ?? argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${match[1]} needs a value`);
    args[match[1]] = value;
  }
  if (!args.help) {
    if (!args.email) throw new Error('--email is required');
    if (!/^[^@\s]+@[^@\s]+$/.test(args.email)) throw new Error(`Not an email address: ${args.email}`);
    args.username ??= args.email.split('@')[0];
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }

  // Imported here so --help and a usage error need no database client.
  const { default: prisma } = await import('../db.js');
  try {
    const generated = !args.password;
    const password = args.password || generatePassword();
    await createAdmin(prisma, { username: args.username, email: args.email, password });
    if (generated) {
      process.stdout.write(credentialsNotice({ username: args.username, email: args.email, password }));
    } else {
      process.stdout.write(`Administrator ${args.email} created.\n`);
    }
  } catch (err) {
    process.stderr.write(`Could not create the administrator: ${err.message}\n`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

// Run only when executed directly, so tests can import parseArgs.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
