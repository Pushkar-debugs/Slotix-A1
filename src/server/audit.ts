import { db } from '../db/index.ts';
import { auditLogs } from '../db/schema.ts';

export interface AuditEntryInput {
  actorProfileId?: number | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | number;
  metadata?: Record<string, unknown>;
}

export async function writeAuditLog(entry: AuditEntryInput): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorProfileId: entry.actorProfileId ?? null,
      actorEmail: entry.actorEmail,
      actorRole: entry.actorRole,
      action: entry.action,
      entityType: entry.entityType,
      entityId: String(entry.entityId),
      metadataJson: JSON.stringify(entry.metadata ?? {}),
    });
  } catch (error) {
    // Never leak internal DB error to caller, log server-side only
    console.error('Audit log insert error:', error);
  }
}
