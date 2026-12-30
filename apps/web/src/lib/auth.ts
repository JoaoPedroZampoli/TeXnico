import "server-only";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { account, getDb, rateLimit, session, user, verification } from "@texcollab/db";
import { sharedProjectsOwnedBy } from "./account";
import { APP_NAME } from "./config";
import { actionEmail, emailReachesEveryone, sendEmail } from "./email";

export const socialProviders = {
  github: !!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
  google: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
};

export const auth = betterAuth({
  appName: APP_NAME,
  baseURL: process.env.BETTER_AUTH_URL,
  // Extra origins allowed to call the auth API (comma separated), e.g. localhost while BETTER_AUTH_URL is a tunnel.
  trustedOrigins: (process.env.TRUSTED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(getDb(), { provider: "pg", schema: { user, session, account, verification, rateLimit } }),
  // In the database: on Vercel each instance has its own memory, so counting there would not limit much.
  rateLimit: { storage: "database" },
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    autoSignIn: true,
    // Proves the address belongs to the person, so nobody can sign up (and be invited) as someone else.
    requireEmailVerification: emailReachesEveryone,
    resetPasswordTokenExpiresIn: 60 * 60,
    // Signs out every other device once the password is changed.
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: `Redefinir sua senha do ${APP_NAME}`,
        ...actionEmail({
          greeting: `Olá, ${user.name}!`,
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
    expiresIn: 24 * 60 * 60,
    sendVerificationEmail: async ({ user, url }) => {
      await sendEmail({
        to: user.email,
        subject: `Confirme seu e-mail no ${APP_NAME}`,
        ...actionEmail({
          greeting: `Olá, ${user.name}!`,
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
