import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { notifications, systemSettings } from '../db/schema.ts';

export type NotificationCategory =
  | 'booking'
  | 'entry'
  | 'exit'
  | 'overstay'
  | 'support'
  | 'account'
  | 'general';

const CATEGORY_SETTING_KEYS: Partial<Record<NotificationCategory, string>> = {
  booking: 'notify_booking_enabled',
  entry: 'notify_entry_enabled',
  exit: 'notify_exit_enabled',
  overstay: 'notify_overstay_enabled',
  support: 'notify_support_enabled',
};

/**
 * System-wide notification switches are admin configuration stored in
 * `system_settings`. Missing rows mean "enabled" (default behaviour), so a
 * fresh database still notifies users.
 */
export async function isNotificationCategoryEnabled(
  category: NotificationCategory
): Promise<boolean> {
  const key = CATEGORY_SETTING_KEYS[category];
  if (!key) return true;
  try {
    const rows = await db
      .select({ value: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, key))
      .limit(1);
    if (rows.length === 0) return true;
    return rows[0].value.trim().toLowerCase() !== 'false';
  } catch {
    // Configuration lookup must never block the operation that triggered it.
    return true;
  }
}

export interface NotificationInput {
  recipientProfileId: number;
  category: NotificationCategory;
  title: string;
  body?: string;
  entityType?: string;
  entityId?: string | number;
  dedupe?: boolean;
}

/**
 * Writes an in-app notification when the admin has that category enabled.
 * With `dedupe`, an identical unread notification for the same entity is not
 * duplicated (used by overstay detection, which runs on every dashboard load).
 */
export async function createNotification(input: NotificationInput): Promise<void> {
  try {
    if (!(await isNotificationCategoryEnabled(input.category))) return;

    if (input.dedupe) {
      const existing = await db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(
            eq(notifications.recipientProfileId, input.recipientProfileId),
            eq(notifications.category, input.category),
            eq(notifications.entityId, String(input.entityId ?? ''))
          )
        )
        .limit(1);
      if (existing.length > 0) return;
    }

    await db.insert(notifications).values({
      recipientProfileId: input.recipientProfileId,
      category: input.category,
      title: input.title,
      body: input.body ?? '',
      entityType: input.entityType ?? '',
      entityId: String(input.entityId ?? ''),
    });
  } catch (error) {
    console.error(
      '[Slotix Notifications] Failed to write notification:',
      error instanceof Error ? error.message : 'unknown error'
    );
  }
}
