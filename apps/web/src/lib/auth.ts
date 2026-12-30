import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { account, and, eq, getDb, gt, lt, lte, or, rateLimit, session, sql, user, verification } from "@texcollab/db";
import { sharedProjectsOwnedBy } from "./account";
import { APP_NAME } from "./config";
import { actionEmail, emailReachesEveryone, sendEmail } from "./email";
import { safeNext } from "./safe-next";

export const socialProviders = {
  github: !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
  google: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
};

/** What happened to the e-mails of a request: some could not be sent, or were not because the account got enough of them. */
const delivery = new AsyncLocalStorage<{ failed: boolean; limited: boolean }>();

const HOUR = 60 * 60;
/**
 * Anybody can make the site write to somebody else, so each account gets few e-mails of each kind per window (seconds).
 * The window is how long the link works: who gets no more e-mails still has a link that works.
 */
const MAX_EMAILS = 3;
const EMAIL_WINDOW = { confirm: 24 * HOUR, reset: HOUR, exists: 24 * HOUR };

/**
 * Counts one more e-mail, or returns null when there were enough. Better Auth deletes the rows of this table whose
 * lastRequest is old, so here it is when the window ends.
 */
async function countEmail(key: string, window: number) {
  const now = Date.now();
  const ended = lte(rateLimit.lastRequest, now);
  const [row] = await getDb()
    .insert(rateLimit)
    .values({ id: key, key, count: 1, lastRequest: now + window * 1000 })
    .onConflictDoUpdate({
      target: rateLimit.key,
      set: {
        count: sql`case when ${ended} then 1 else ${rateLimit.count} + 1 end`,
        lastRequest: sql`case when ${ended} then excluded.last_request else ${rateLimit.lastRequest} end`,
      },
      setWhere: or(ended, lt(rateLimit.count, MAX_EMAILS)),
    })
    .returning({ endsAt: rateLimit.lastRequest });
  return row ?? null;
}

/** Better Auth hides errors thrown while sending, so they are noted here for handleAuth(). */
async function deliver(kind: keyof typeof EMAIL_WINDOW, userId: string, mail: Parameters<typeof sendEmail>[0]) {
  const request = delivery.getStore();
  const key = `email:${kind}:${userId}`;
  try {
    const counted = await countEmail(key, EMAIL_WINDOW[kind]);
    if (!counted) {
      console.warn(`[email] limite de ${MAX_EMAILS} mensagens atingido (${kind}); e-mail não enviado.`);
      if (request) request.limited = true;
      return;
    }
    try {
      await sendEmail(mail);
    } catch (e) {
      // It did not arrive, so it does not count.
      await getDb()
        .update(rateLimit)
        .set({ count: sql`${rateLimit.count} - 1` })
        .where(and(eq(rateLimit.key, key), eq(rateLimit.lastRequest, counted.endsAt), gt(rateLimit.count, 0)));
      throw e;
    }
  } catch (e) {
    console.error("[email]", e);
    if (request) request.failed = true;
  }
}

/**
 * Anybody can create an account with somebody else's address and any text as the name, so the name only goes in
 * messages to who has confirmed the address.
 */
const greeting = (user: { name: string; emailVerified: boolean }) => (user.emailVerified ? `Olá, ${user.name}!` : "Olá!");

export const auth = betterAuth({
  appName: APP_NAME,
  baseURL: process.env.BETTER_AUTH_URL,
  // Extra origins allowed to call the auth API (comma separated), e.g. localhost while BETTER_AUTH_URL is a tunnel.
  trustedOrigins: (process.env.TRUSTED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(getDb(), { provider: "pg", schema: { user, session, account, verification, rateLimit } }),
  // In the database: on Vercel each instance has its own memory, so counting there would not limit much.
  rateLimit: {
    storage: "database",
    // Per IP address. These send e-mail, and the default (3 every 10 s or 1 min) would let one visitor use up the
    // month's e-mails in hours. A whole class may sign up at once from the same address.
    customRules: {
      "/sign-up/email": { window: HOUR, max: 30 },
      "/request-password-reset": { window: HOUR, max: 10 },
      "/send-verification-email": { window: HOUR, max: 10 },
    },
  },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    autoSignIn: true,
    // Proves the address belongs to the person, so nobody can sign up (and be invited) as someone else.
    requireEmailVerification: emailReachesEveryone,
    resetPasswordTokenExpiresIn: EMAIL_WINDOW.reset,
    // Signs out every other device once the password is changed.
    revokeSessionsOnPasswordReset: true,
    // The page answers the same whether the address has an account or not, so the e-mail is what tells them.
    onExistingUserSignUp: async ({ user }, request) => {
      const body = await request?.json().catch(() => null);
      const url = new URL("/login", process.env.BETTER_AUTH_URL ?? request?.url);
      url.searchParams.set("next", safeNext(body?.callbackURL));
      await deliver("exists", user.id, {
        to: user.email,
        subject: `Você já tem uma conta no ${APP_NAME}`,
        ...actionEmail({
          greeting: greeting(user),
          lines: [
            "Alguém tentou criar uma conta com este e-mail, mas ela já existe. A senha continua sendo a do primeiro cadastro.",
            "Se foi você, é só entrar. Não lembra a senha? Use “Esqueceu a senha?” na mesma página.",
          ],
          action: "Entrar",
          url: url.toString(),
          footer: "Se não foi você, ignore este e-mail: nada mudou na sua conta.",
        }),
      });
    },
    // Using the link sent to the address proves that it belongs to the person, as the confirmation link does.
    onPasswordReset: async ({ user: { id } }) => {
      await getDb().update(user).set({ emailVerified: true }).where(eq(user.id, id));
    },
    sendResetPassword: async ({ user, url }) => {
      await deliver("reset", user.id, {
        to: user.email,
        subject: `Redefinir sua senha do ${APP_NAME}`,
        ...actionEmail({
          greeting: greeting(user),
          lines: ["Recebemos um pedido para redefinir a senha da sua conta.", "O link vale por 1 hora e só pode ser usado uma vez."],
          action: "Escolher nova senha",
          url,
          footer: "Se não foi você, ignore este e-mail: sua senha continua a mesma.",
        }),
      });
    },
  },
  emailVerification: {
    sendOnSignUp: emailReachesEveryone,
    sendOnSignIn: emailReachesEveryone,
    autoSignInAfterVerification: true,
    expiresIn: EMAIL_WINDOW.confirm,
    sendVerificationEmail: async ({ user, url }) => {
      await deliver("confirm", user.id, {
        to: user.email,
        subject: `Confirme seu e-mail no ${APP_NAME}`,
        ...actionEmail({
          greeting: greeting(user),
          lines: ["Falta só confirmar que este e-mail é seu.", "O link vale por 24 horas."],
          action: "Confirmar e-mail",
          url,
          footer: "Se você não criou uma conta, ignore este e-mail.",
        }),
      });
    },
  },
  user: {
    deleteUser: {
      enabled: true,
      // Deleting the owner deletes their projects, so projects in use by other people must be handled first.
      beforeDelete: async (user) => {
        if ((await sharedProjectsOwnedBy(user.id)).length) {
          throw new APIError("BAD_REQUEST", {
            code: "OWNS_SHARED_PROJECTS",
            message: "Você ainda é dono de projetos usados por outras pessoas. Transfira ou exclua esses projetos antes.",
          });
        }
      },
    },
  },
  socialProviders: {
    ...(socialProviders.github && {
      github: { clientId: process.env.GITHUB_CLIENT_ID!, clientSecret: process.env.GITHUB_CLIENT_SECRET! },
    }),
    ...(socialProviders.google && {
      google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! },
    }),
  },
  account: { accountLinking: { enabled: true, trustedProviders: ["google", "github"] } },
  session: { expiresIn: 60 * 60 * 24 * 30, cookieCache: { enabled: true, maxAge: 5 * 60 } },
  plugins: [nextCookies()],
});

/** auth.handler, but it does not say that a link was sent when it was not. */
export async function handleAuth(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  const { headers } = request;
  const sent = { failed: false, limited: false };
  const response = await delivery.run(sent, () => auth.handler(request));
  // Coming back from Google or GitHub is a page load (GET): it must go on to the site.
  if ((!sent.failed && !sent.limited) || request.method === "GET") return response;
  // These only send something if the address has an account: a visitor must not find that out.
  const revealing = path.endsWith("/request-password-reset") || (path.endsWith("/send-verification-email") && !(await auth.api.getSession({ headers })));
  if (revealing) return response;
  if (sent.limited) {
    // Signing up is limited only when the address already has an account, which must stay a secret too.
    if (path.endsWith("/sign-up/email")) return response;
    return Response.json({ code: "EMAIL_LIMIT", message: "Já enviamos vários links para este e-mail. Use o mais recente; olhe também a caixa de spam." }, { status: 403 });
  }
  return Response.json({ code: "EMAIL_NOT_SENT", message: "Não conseguimos enviar o e-mail agora. Tente de novo em alguns minutos." }, { status: 503 });
}
