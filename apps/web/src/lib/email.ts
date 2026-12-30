import "server-only";
import { APP_NAME } from "./config";

/**
 * Sends transactional e-mail through Resend (https://resend.com) using its HTTP API.
 * Without RESEND_API_KEY, e-mails are printed to the server log when the site runs on this computer (development, or a
 * production build at localhost) and dropped, with a warning, on a public site.
 */

function runsLocally(): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(process.env.BETTER_AUTH_URL ?? "").hostname);
  } catch {
    return false;
  }
}
const isLocal = runsLocally();

/**
 * True when e-mail reaches anyone. Resend's test sender (used when EMAIL_FROM is empty) only delivers to the
 * Resend account's own address, so requiring e-mail confirmation then would lock everybody else out.
 */
export const emailReachesEveryone = !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);

/** Whether to offer what depends on e-mail. On this computer it always works: the link is printed to the terminal. */
export const emailEnabled = emailReachesEveryone || isLocal;

interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Throws if the message could not be sent. */
export async function sendEmail(mail: Mail): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    if (isLocal) {
      console.log(`\n[email] (RESEND_API_KEY não configurada — o e-mail não foi enviado)\nPara: ${mail.to}\nAssunto: ${mail.subject}\n\n${mail.text}\n`);
    } else {
      console.warn(`[email] RESEND_API_KEY não configurada; e-mail para ${mail.to} descartado.`);
    }
    return;
  }
  const from = process.env.EMAIL_FROM || `${APP_NAME} <onboarding@resend.dev>`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text, html: mail.html }),
  });
  if (!res.ok) {
    const reason = `falha ao enviar para ${mail.to}: ${res.status} ${await res.text().catch(() => "")}`;
    if (!isLocal) throw new Error(reason);
    // Without a verified domain, Resend only delivers to the account's own address: keep local testing possible.
    console.error(`[email] ${reason}`);
    console.log(`\n[email] conteúdo do e-mail que não foi entregue\nAssunto: ${mail.subject}\n\n${mail.text}\n`);
  }
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A minimal, client-friendly e-mail with one call-to-action button. */
export function actionEmail({ greeting, lines, action, url, footer }: {
  greeting: string;
  lines: string[];
  action: string;
  url: string;
  footer: string;
}): Pick<Mail, "text" | "html"> {
  const text = [greeting, "", ...lines, "", `${action}: ${url}`, "", footer].join("\n");
  const html = `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#fff;border:1px solid #e4e4e7;border-radius:16px">
<tr><td style="padding:28px">
<p style="margin:0 0 20px;font-size:18px;font-weight:600">${escapeHtml(APP_NAME)}</p>
<p style="margin:0 0 12px;font-size:15px;line-height:1.5">${escapeHtml(greeting)}</p>
${lines.map((l) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5">${escapeHtml(l)}</p>`).join("")}
<p style="margin:24px 0"><a href="${escapeHtml(url)}" style="display:inline-block;background:#18181b;color:#fff;text-decoration:none;font-size:14px;font-weight:600;padding:10px 18px;border-radius:8px">${escapeHtml(action)}</a></p>
<p style="margin:0 0 8px;font-size:12px;line-height:1.5;color:#71717a">Se o botão não funcionar, copie este endereço no navegador:<br><span style="word-break:break-all">${escapeHtml(url)}</span></p>
<p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#71717a">${escapeHtml(footer)}</p>
</td></tr></table></td></tr></table></body></html>`;
  return { text, html };
}
