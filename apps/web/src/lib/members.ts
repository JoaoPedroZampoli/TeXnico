import { and, eq, inviteLink, project, projectMember, user, type DB, type Role } from "@texcollab/db";

/**
 * Who may do what in a project. Everything here receives values sent by the browser, so types are not a guarantee:
 * roles are checked again, and nobody becomes an owner except through transferOwnership().
 */

export type MemberResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

const fail = (error: string) => ({ ok: false as const, error });
const memberRole = (role: unknown): "editor" | "viewer" => (role === "editor" ? "editor" : "viewer");
const memberIs = (projectId: string, userId: string) => and(eq(projectMember.projectId, projectId), eq(projectMember.userId, userId));

export async function roleOf(db: DB, projectId: string, userId: string): Promise<Role | null> {
  const rows = await db.select({ role: projectMember.role }).from(projectMember).where(memberIs(projectId, userId)).limit(1);
  return rows[0]?.role ?? null;
}

const canManage = (role: Role | null) => role === "owner" || role === "editor";
const NOT_MANAGER = "Sem permissão para compartilhar este projeto.";

export async function addMemberByEmail(db: DB, meId: string, projectId: string, email: string, role: unknown): Promise<MemberResult<{ name: string }>> {
  if (!canManage(await roleOf(db, projectId, meId))) return fail(NOT_MANAGER);
  const normalized = String(email).trim().toLowerCase();
  const [target] = await db.select({ id: user.id, name: user.name }).from(user).where(eq(user.email, normalized)).limit(1);
  if (!target) {
    return fail("Ninguém com esse e-mail tem conta ainda. Envie um link de convite — a pessoa cria a conta e entra direto no projeto.");
  }
  // Inviting never changes the role of someone who is already in: only the owner may do that.
  const added = await db
    .insert(projectMember)
    .values({ projectId, userId: target.id, role: memberRole(role) })
    .onConflictDoNothing()
    .returning({ userId: projectMember.userId });
  if (!added.length) return fail("Essa pessoa já participa do projeto. O dono pode mudar a permissão dela na lista abaixo.");
  return { ok: true, name: target.name };
}

export async function addInviteLink(db: DB, meId: string, projectId: string, role: unknown, link: { id: string; token: string }): Promise<MemberResult<{ token: string }>> {
  if (!canManage(await roleOf(db, projectId, meId))) return fail(NOT_MANAGER);
  await db.insert(inviteLink).values({ ...link, projectId, role: memberRole(role), createdById: meId });
  return { ok: true, token: link.token };
}

/** Links do not expire: they work until the owner revokes them (here, or by removing or demoting someone). */
export async function deleteInviteLink(db: DB, meId: string, projectId: string, linkId: string): Promise<MemberResult> {
  if ((await roleOf(db, projectId, meId)) !== "owner") return fail("Apenas o dono pode revogar links de convite.");
  await db.delete(inviteLink).where(and(eq(inviteLink.id, linkId), eq(inviteLink.projectId, projectId)));
  return { ok: true };
}

export const activeInviteLinks = (db: DB, projectId: string) =>
  db
    .select({ id: inviteLink.id, token: inviteLink.token, role: inviteLink.role })
    .from(inviteLink)
    .where(eq(inviteLink.projectId, projectId));

/** Joins the project of an invite link. `changed` tells whether an existing member got a new role. */
export async function joinByInvite(db: DB, meId: string, token: string): Promise<MemberResult<{ projectId: string; changed: boolean }>> {
  const [link] = await db
    .select()
    .from(inviteLink)
    .where(eq(inviteLink.token, token))
    .limit(1);
  if (!link) return fail("Este convite não existe ou foi revogado.");
  const { projectId } = link;
  const current = await roleOf(db, projectId, meId);
  if (!current) {
    await db.insert(projectMember).values({ projectId, userId: meId, role: link.role }).onConflictDoNothing();
  } else if (current === "viewer" && link.role === "editor") {
    await db.update(projectMember).set({ role: "editor" }).where(and(memberIs(projectId, meId), eq(projectMember.role, "viewer")));
    return { ok: true, projectId, changed: true };
  }
  return { ok: true, projectId, changed: false };
}

export async function changeMemberRole(db: DB, meId: string, projectId: string, userId: string, role: unknown): Promise<MemberResult> {
  if ((await roleOf(db, projectId, meId)) !== "owner") return fail("Apenas o dono pode alterar permissões.");
  if (userId === meId) return fail("Você não pode alterar sua própria permissão.");
  const next = memberRole(role);
  await db.transaction(async (tx) => {
    await tx.update(projectMember).set({ role: next }).where(memberIs(projectId, userId));
    // Otherwise the person could become an editor again with a link they already know.
    if (next === "viewer") await tx.delete(inviteLink).where(and(eq(inviteLink.projectId, projectId), eq(inviteLink.role, "editor")));
  });
  return { ok: true };
}

export async function deleteMember(db: DB, meId: string, projectId: string, userId: string): Promise<MemberResult> {
  if ((await roleOf(db, projectId, meId)) !== "owner") return fail("Apenas o dono pode remover pessoas.");
  if (userId === meId) return fail("O dono não pode ser removido.");
  await db.transaction(async (tx) => {
    await tx.delete(projectMember).where(memberIs(projectId, userId));
    // Otherwise the person could come back with a link they already know.
    await tx.delete(inviteLink).where(eq(inviteLink.projectId, projectId));
  });
  return { ok: true };
}

export async function changeOwner(db: DB, meId: string, projectId: string, userId: string): Promise<MemberResult> {
  if ((await roleOf(db, projectId, meId)) !== "owner") return fail("Apenas o dono pode transferir o projeto.");
  if (userId === meId) return fail("Você já é o dono do projeto.");
  if ((await roleOf(db, projectId, userId)) === null) return fail("Essa pessoa não participa do projeto.");
  await db.transaction(async (tx) => {
    await tx.update(project).set({ ownerId: userId }).where(eq(project.id, projectId));
    await tx.update(projectMember).set({ role: "owner" }).where(memberIs(projectId, userId));
    await tx.update(projectMember).set({ role: "editor" }).where(memberIs(projectId, meId));
  });
  return { ok: true };
}
