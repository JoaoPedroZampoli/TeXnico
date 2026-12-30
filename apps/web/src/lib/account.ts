import "server-only";
import { and, eq, exists, getDb, ne, project, projectMember } from "@texcollab/db";

/** Projects this person owns that other people also use. They block account deletion, which would erase them for everyone. */
export async function sharedProjectsOwnedBy(userId: string): Promise<{ id: string; name: string }[]> {
  const db = getDb();
  return db
    .select({ id: project.id, name: project.name })
    .from(project)
    .where(
      and(
        eq(project.ownerId, userId),
        exists(
          db
            .select({ userId: projectMember.userId })
            .from(projectMember)
            .where(and(eq(projectMember.projectId, project.id), ne(projectMember.userId, userId))),
        ),
      ),
    )
    .orderBy(project.name);
}
