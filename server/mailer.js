'use strict';

/**
 * Mailversand ueber SMTP (z. B. das Postfach noreply@regattazeit.ch beim Domain-Anbieter).
 * Zugangsdaten nur aus der Umgebung (.env), nie im Repository:
 *   SMTP_HOST, SMTP_PORT (Standard 587), SMTP_SECURE (1 = TLS ab Verbindungsbeginn, Standard nur bei Port 465),
 *   SMTP_USER, SMTP_PASS, MAIL_FROM (Absender, z. B. "Regattazeit <noreply@regattazeit.ch>"), optional MAIL_REPLY_TO.
 * Ohne SMTP_HOST oder MAIL_FROM ist der Versand aus (createMailer liefert null) - die Selbst-Anmeldung meldet das dann.
 */

function createMailer(env = process.env) {
  if (!env.SMTP_HOST || !env.MAIL_FROM) return null;
  const nodemailer = require('nodemailer');
  const port = parseInt(env.SMTP_PORT || '587', 10);
  const secure = env.SMTP_SECURE ? /^(1|true|yes)$/i.test(env.SMTP_SECURE) : port === 465;
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS || '' } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000
  });
  return {
    host: env.SMTP_HOST,
    send: (msg) => transport.sendMail({ from: env.MAIL_FROM, replyTo: env.MAIL_REPLY_TO || undefined, ...msg }),
    verify: () => transport.verify()
  };
}

module.exports = { createMailer };
