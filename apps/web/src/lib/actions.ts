"use server";

import { randomBytes, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  and,
  eq,
  getDb,
  project,
  projectMember,
  user,
  type Role,
} from "@texcollab/db";
import { createProjectDoc, TEMPLATES, type TemplateId } from "@texcollab/shared";
import { auth } from "./auth";
import {
  activeInviteLinks,
  addInviteLink,
  addMemberByEmail,
  changeMemberRole,
  changeOwner,
  deleteInviteLink,
  deleteMember,
  joinByInvite,
  roleOf as memberRoleOf,
} from "./members";
import { notifyAccessChanged } from "./notify";
import { requireUser } from "./session";

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const id = () => randomUUID().replace(/-/g, "").slice(0, 20);

const roleOf = (projectId: string, userId: string) => memberRoleOf(getDb(), projectId, userId);

const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 120);

export async function createProject(input: { name: string; template: TemplateId }): Promise<Result<{ id: string }>> {
  const me = await requireUser();
  const name = cleanName(input.name);
  if (!name) return { ok: false, error: "Dê um nome ao projeto." };
  const template = TEMPLATES.some((t) => t.id === input.template) ? input.template : "blank";
  const projectId = id();
  const db = getDb();
  await db.transaction(async (tx) => {
    // Only a template so far. The server, which has the encryption key, encrypts it with the first change.
    await tx.insert(project).values({ id: projectId, name, ownerId: me.id, ydoc: createProjectDoc(template, name) });
    await tx.insert(projectMember).values({ projectId, userId: me.id, role: "owner", lastOpenedAt: new Date() });
  });
  revalidatePath("/projects");
  return { ok: true, id: projectId };
}

export async function renameProject(projectId: string, rawName: string): Promise<Result> {
  const me = await requireUser();
  const role = await roleOf(projectId, me.id);
  if (role !== "owner" && role !== "editor") return { ok: false, error: "Sem permissão." };
  const name = cleanName(rawName);
  if (!name) return { ok: false, error: "O nome não pode ficar vazio." };
  await getDb().update(project).set({ name }).where(eq(project.id, projectId));
  revalidatePath("/projects");
  revalidatePath(`/project/${projectId}`);
  return { ok: true };
}

export async function deleteProject(projectId: string): Promise<Result> {
  const me = await requireUser();
  if ((await roleOf(projectId, me.id)) !== "owner") return { ok: false, error: "Apenas o dono pode excluir o projeto." };
  await getDb().delete(project).where(eq(project.id, projectId));
  await notifyAccessChanged(projectId);
  revalidatePath("/projects");
  return { ok: true };
}

export async function leaveProject(projectId: string): Promise<Result> {
  const me = await requireUser();
  const role = await roleOf(projectId, me.id);
  if (!role) return { ok: false, error: "Você não participa deste projeto." };
  if (role === "owner") return { ok: false, error: "O dono não pode sair do projeto; exclua-o ou transfira a posse." };
  await getDb()
    .delete(projectMember)
    .where(and(eq(projectMember.projectId, projectId), eq(projectMember.userId, me.id)));
  await notifyAccessChanged(projectId);
  revalidatePath("/projects");
  return { ok: true };
}

/** Adds a password to an account that only had Google or GitHub. Changing an existing one requires the current password. */
export async function createPassword(newPassword: string): Promise<Result> {
  await requireUser("/account");
  if (typeof newPassword !== "string" || newPassword.length < 8) return { ok: false, error: "A senha precisa ter pelo menos 8 caracteres." };
  try {
    await auth.api.setPassword({ body: { newPassword }, headers: await headers() });
  } catch {
    return { ok: false, error: "Não foi possível criar a senha. Recarregue a página e tente de novo." };
  }
  return { ok: true };
}

/* ---------------- sharing ---------------- */

export interface ShareInfo {
  myRole: Role;
  members: { userId: string; name: string; email: string; image: string | null; role: Role }[];
  links: { id: string; token: string; role: "editor" | "viewer" }[];
}

export async function getShareInfo(projectId: string): Promise<Result<{ info: ShareInfo }>> {
  const me = await requireUser();
  const myRole = await roleOf(projectId, me.id);
  if (!myRole) return { ok: false, error: "Sem acesso." };
  const db = getDb();
  const members = await db
    .select({ userId: user.id, name: user.name, email: user.email, image: user.image, role: projectMember.role })
    .from(projectMember)
    .innerJoin(user, eq(user.id, projectMember.userId))
    .where(eq(projectMember.projectId, projectId));
  const order: Record<Role, number> = { owner: 0, editor: 1, viewer: 2 };
  members.sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name));
  const links = myRole === "viewer" ? [] : await activeInviteLinks(db, projectId);
  return { ok: true, info: { myRole, members, links } };
}

export async function inviteByEmail(projectId: string, email: string, role: "editor" | "viewer"): Promise<Result<{ name: string }>> {
  const me = await requireUser();
  return addMemberByEmail(getDb(), me.id, projectId, email, role);
}

export async function createInviteLink(projectId: string, role: "editor" | "viewer"): Promise<Result<{ token: string }>> {
  const me = await requireUser();
  return addInviteLink(getDb(), me.id, projectId, role, { id: id(), token: randomBytes(18).toString("base64url") });
}

export async function revokeInviteLink(projectId: string, linkId: string): Promise<Result> {
  const me = await requireUser();
  return deleteInviteLink(getDb(), me.id, projectId, linkId);
}

export async function setMemberRole(projectId: string, userId: string, role: "editor" | "viewer"): Promise<Result> {
  const me = await requireUser();
  const res = await changeMemberRole(getDb(), me.id, projectId, userId, role);
  if (res.ok) await notifyAccessChanged(projectId);
  return res;
}

export async function removeMember(projectId: string, userId: string): Promise<Result> {
  const me = await requireUser();
  const res = await deleteMember(getDb(), me.id, projectId, userId);
  if (res.ok) await notifyAccessChanged(projectId);
  return res;
}

export async function transferOwnership(projectId: string, userId: string): Promise<Result> {
  const me = await requireUser();
  const res = await changeOwner(getDb(), me.id, projectId, userId);
  if (!res.ok) return res;
  await notifyAccessChanged(projectId);
  revalidatePath("/projects");
  return res;
}

/** Joins the current user to a project through an invite link. Returns the project id. */
export async function acceptInvite(token: string): Promise<Result<{ projectId: string }>> {
  const me = await requireUser(`/invite/${token}`);
  const res = await joinByInvite(getDb(), me.id, token);
  if (!res.ok) return res;
  if (res.changed) await notifyAccessChanged(res.projectId);
  return { ok: true, projectId: res.projectId };
}
