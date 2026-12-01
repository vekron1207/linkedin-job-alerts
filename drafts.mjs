// Saves emails as drafts in Gmail over IMAP (nothing is sent). Needs a Gmail
// app password: Google Account → Security → 2-Step Verification → App
// passwords. Provided via GMAIL_ADDRESS / GMAIL_APP_PASSWORD secrets.

import { readFileSync, existsSync } from 'node:fs';
import { ImapFlow } from 'imapflow';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';

const RESUME_PATH = process.env.RESUME_PATH || 'resume.pdf';

export function draftsEnabled() {
  return Boolean(process.env.GMAIL_ADDRESS && process.env.GMAIL_APP_PASSWORD);
}

function compose(message) {
  return new Promise((resolve, reject) =>
    new MailComposer(message).compile().build((err, buf) => (err ? reject(err) : resolve(buf)))
  );
}

async function draftsMailbox(client) {
  const boxes = await client.list();
  const special = boxes.find((b) => b.specialUse === '\\Drafts');
  return special ? special.path : '[Gmail]/Drafts';
}

// drafts: [{ to, subject, text }] -> number saved
export async function saveDrafts(drafts) {
  if (!drafts.length || !draftsEnabled()) return 0;

  const attachments = existsSync(RESUME_PATH)
    ? [{ filename: 'Varun-Kashyap-Resume.pdf', content: readFileSync(RESUME_PATH), contentType: 'application/pdf' }]
    : [];
  if (!attachments.length) console.warn(`Resume not found at ${RESUME_PATH}; drafts will have no attachment.`);

  const client = new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    auth: { user: process.env.GMAIL_ADDRESS, pass: process.env.GMAIL_APP_PASSWORD },
    logger: false,
  });

  let saved = 0;
  try {
    await client.connect();
    const box = await draftsMailbox(client);
    for (const d of drafts) {
      const raw = await compose({
        from: `Varun Kashyap <${process.env.GMAIL_ADDRESS}>`,
        to: d.to,
        subject: d.subject,
        text: d.text,
        attachments,
      });
      await client.append(box, raw, ['\\Draft']);
      saved++;
    }
  } catch (err) {
    console.error(`Gmail drafts failed after ${saved} saved: ${err.message}`);
  } finally {
    await client.logout().catch(() => {});
  }
  return saved;
}
