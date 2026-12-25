const nodemailer = require('nodemailer');

function isConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM && process.env.APP_BASE_URL);
}

async function sendAccountEmail(to, subject, text) {
  if (!isConfigured()) return false;

  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true',
    ...(process.env.SMTP_USER
      ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD || '' } }
      : {}),
  });

  await transport.sendMail({
    from: process.env.SMTP_FROM,
    to,
    subject,
    text,
  });
  return true;
}

module.exports = { isConfigured, sendAccountEmail };
