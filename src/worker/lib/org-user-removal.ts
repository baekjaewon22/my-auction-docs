type OrgUserNode = {
  id: string;
  has_children: number;
};

export async function removeUserFromOrg(
  db: D1Database,
  userId: string,
  positionTitle = '',
): Promise<number> {
  const result = await db.prepare(`
    SELECT n.id,
           EXISTS(SELECT 1 FROM org_nodes child WHERE child.parent_id = n.id) AS has_children
    FROM org_nodes n
    WHERE n.user_id = ?
  `).bind(userId).all<OrgUserNode>();
  const nodes = result.results || [];
  if (nodes.length === 0) return 0;

  const placeholder = String(positionTitle || '').trim()
    ? `${String(positionTitle).trim()} (미배치)`
    : '미배치 자리';
  const statements = nodes.map((node) => node.has_children
    ? db.prepare('UPDATE org_nodes SET user_id = NULL, label = ? WHERE id = ? AND user_id = ?')
        .bind(placeholder, node.id, userId)
    : db.prepare('DELETE FROM org_nodes WHERE id = ? AND user_id = ?')
        .bind(node.id, userId));
  await db.batch(statements);
  return nodes.length;
}
