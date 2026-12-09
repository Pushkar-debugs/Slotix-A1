import { Router } from 'express';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  backupRecords,
  facilityClosures,
  localCredentials,
  managerLocationAssignments,
  operatingHours,
  parkingCategories,
  parkingLocations,
  parkingSlots,
  parkingZones,
  profiles,
  supportReports,
  systemSettings,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { hashPassword } from '../localAuth.ts';
import { getOwnerAdminEmails } from '../ownerAdmins.ts';

export const adminConfigRouter = Router();
adminConfigRouter.use(requireAuth, requireRole('admin'));

import { resolvePgDumpPath } from '../toolPaths.ts';

const BACKUP_DIR = path.resolve(process.cwd(), 'backups');

const categorySchema = z.object({
  code: z.string().trim().min(2).max(24).transform((value) => value.toUpperCase()),
  name: z.string().trim().min(2).max(80),
  vehicleType: z.enum(['car', 'suv', 'motorcycle', 'any']).default('car'),
  hourlyRateCents: z.number().int().min(0).max(100000),
  capacity: z.number().int().min(0).max(5000).default(0),
  description: z.string().trim().max(300).optional().default(''),
  isActive: z.boolean().optional().default(true),
});

const updateCategorySchema = categorySchema.partial();

const hoursSchema = z.object({
  hours: z
    .array(
      z.object({
        dayOfWeek: z.number().int().min(0).max(6),
        openTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        closeTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
        isClosed: z.boolean().default(false),
      })
    )
    .length(7),
});

const closureSchema = z.object({
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  reason: z.string().trim().max(300).optional().default(''),
});

const zoneSchema = z.object({
  name: z.string().trim().min(2).max(100),
  floor: z.string().trim().min(1).max(40),
});

const createUserSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160).transform((value) => value.toLowerCase()),
  phone: z.string().trim().max(30).optional().default(''),
  role: z.enum(['normal_user', 'parking_manager', 'admin']),
  username: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9._-]{3,32}$/)
    .optional(),
  password: z.string().min(8).max(128),
});

const updateUserConfigSchema = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  phone: z.string().trim().max(30).optional(),
  role: z.enum(['normal_user', 'parking_manager', 'admin']).optional(),
  status: z.enum(['active', 'suspended']).optional(),
});

const updateSlotConfigSchema = z.object({
  categoryId: z.number().int().positive().nullable().optional(),
  vehicleType: z.enum(['car', 'suv', 'motorcycle']).optional(),
  operationalStatus: z.enum(['available', 'occupied', 'reserved', 'maintenance']).optional(),
});

function validDay(day: unknown): number | null {
  const parsed = Number(day);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 6 ? parsed : null;
}

// ---------------------------------------------------------------------------
// Parking categories
// ---------------------------------------------------------------------------

adminConfigRouter.get('/categories', async (_req, res) => {
  try {
    const [rows, slots] = await Promise.all([
      db.select().from(parkingCategories).orderBy(parkingCategories.name),
      db.select({ categoryId: parkingSlots.categoryId }).from(parkingSlots),
    ]);
    const counts = new Map<number, number>();
    for (const slot of slots) {
      if (!slot.categoryId) continue;
      counts.set(slot.categoryId, (counts.get(slot.categoryId) ?? 0) + 1);
    }
    res.json({
      categories: rows.map((row) => ({ ...row, linkedSlots: counts.get(row.id) ?? 0 })),
    });
  } catch (error) {
    console.error('GET /api/admin/config/categories failed:', error);
    res.status(500).json({ error: 'Unable to load parking categories.' });
  }
});

adminConfigRouter.post('/categories', async (req: AuthRequest, res) => {
  const parsed = categorySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid parking category details.' });
  try {
    const inserted = await db.insert(parkingCategories).values(parsed.data).returning();
    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_parking_category_created',
      entityType: 'parking_category',
      entityId: inserted[0].id,
      metadata: { code: inserted[0].code, hourlyRateCents: inserted[0].hourlyRateCents },
    });
    res.status(201).json({ category: inserted[0] });
  } catch (error: unknown) {
    const pgCode = (error as { code?: string; cause?: { code?: string } })?.code ||
      (error as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return res.status(409).json({ error: 'A parking category with that code already exists.' });
    }
    console.error('POST /api/admin/config/categories failed:', error);
    res.status(500).json({ error: 'Unable to create parking category.' });
  }
});

adminConfigRouter.patch('/categories/:id', async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid category ID.' });
  const parsed = updateCategorySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid parking category update.' });
  try {
    const updated = await db
      .update(parkingCategories)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(parkingCategories.id, id))
      .returning();
    if (updated.length === 0) return res.status(404).json({ error: 'Parking category not found.' });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_parking_category_updated',
      entityType: 'parking_category',
      entityId: id,
      metadata: parsed.data,
    });
    res.json({ category: updated[0] });
  } catch (error) {
    console.error('PATCH /api/admin/config/categories/:id failed:', error);
    res.status(500).json({ error: 'Unable to update parking category.' });
  }
});

// ---------------------------------------------------------------------------
// Operating hours & temporary closures
// ---------------------------------------------------------------------------

adminConfigRouter.get('/locations/:id/operating-hours', async (req, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }
  try {
    const rows = await db
      .select()
      .from(operatingHours)
      .where(eq(operatingHours.locationId, locationId))
      .orderBy(operatingHours.dayOfWeek);
    const byDay = new Map(rows.map((row) => [row.dayOfWeek, row]));
    const hours = Array.from({ length: 7 }, (_, dayOfWeek) => {
      const existing = byDay.get(dayOfWeek);
      return (
        existing ?? {
          id: 0,
          locationId,
          dayOfWeek,
          openTime: '00:00',
          closeTime: '23:59',
          isClosed: false,
          updatedAt: new Date(),
        }
      );
    });
    res.json({ hours });
  } catch (error) {
    console.error('GET /api/admin/config/locations/:id/operating-hours failed:', error);
    res.status(500).json({ error: 'Unable to load operating hours.' });
  }
});

adminConfigRouter.put('/locations/:id/operating-hours', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }
  const parsed = hoursSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Provide valid opening and closing times for all seven days.' });
  }
  const days = new Set(parsed.data.hours.map((row) => row.dayOfWeek));
  if (days.size !== 7) {
    return res.status(400).json({ error: 'Exactly one entry per weekday is required.' });
  }
  for (const row of parsed.data.hours) {
    if (!row.isClosed && row.closeTime <= row.openTime) {
      return res
        .status(400)
        .json({ error: `Day ${row.dayOfWeek}: closing time must be after opening time.` });
    }
  }

  try {
    const locationRows = await db
      .select({ id: parkingLocations.id })
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);
    if (locationRows.length === 0) return res.status(404).json({ error: 'Parking facility not found.' });

    await db.transaction(async (tx) => {
      for (const row of parsed.data.hours) {
        await tx
          .insert(operatingHours)
          .values({ locationId, ...row })
          .onConflictDoUpdate({
            target: [operatingHours.locationId, operatingHours.dayOfWeek],
            set: {
              openTime: row.openTime,
              closeTime: row.closeTime,
              isClosed: row.isClosed,
              updatedAt: new Date(),
            },
          });
      }
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_operating_hours_updated',
      entityType: 'parking_location',
      entityId: locationId,
      metadata: { days: parsed.data.hours },
    });

    res.json({ hours: parsed.data.hours });
  } catch (error) {
    console.error('PUT /api/admin/config/locations/:id/operating-hours failed:', error);
    res.status(500).json({ error: 'Unable to save operating hours.' });
  }
});

adminConfigRouter.get('/locations/:id/closures', async (req, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }
  try {
    const rows = await db
      .select()
      .from(facilityClosures)
      .where(eq(facilityClosures.locationId, locationId))
      .orderBy(desc(facilityClosures.startsAt));
    res.json({ closures: rows });
  } catch (error) {
    console.error('GET /api/admin/config/locations/:id/closures failed:', error);
    res.status(500).json({ error: 'Unable to load temporary closures.' });
  }
});

adminConfigRouter.post('/locations/:id/closures', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }
  const parsed = closureSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid closure window.' });
  const startsAt = new Date(parsed.data.startsAt);
  const endsAt = new Date(parsed.data.endsAt);
  if (endsAt <= startsAt) {
    return res.status(400).json({ error: 'Closure end must be after the start.' });
  }
  try {
    const inserted = await db
      .insert(facilityClosures)
      .values({
        locationId,
        startsAt,
        endsAt,
        reason: parsed.data.reason,
        createdByProfileId: req.profile!.id,
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_facility_closure_created',
      entityType: 'facility_closure',
      entityId: inserted[0].id,
      metadata: { locationId, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() },
    });

    res.status(201).json({ closure: inserted[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to create temporary closure.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

adminConfigRouter.delete('/closures/:id', async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid closure ID.' });
  try {
    const deleted = await db.delete(facilityClosures).where(eq(facilityClosures.id, id)).returning();
    if (deleted.length === 0) return res.status(404).json({ error: 'Closure not found.' });
    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_facility_closure_removed',
      entityType: 'facility_closure',
      entityId: id,
      metadata: { locationId: deleted[0].locationId },
    });
    res.json({ deletedId: id });
  } catch (error) {
    console.error('DELETE /api/admin/config/closures/:id failed:', error);
    res.status(500).json({ error: 'Unable to remove closure.' });
  }
});

// ---------------------------------------------------------------------------
// Zones & slots configuration
// ---------------------------------------------------------------------------

adminConfigRouter.get('/locations/:id/zones', async (req, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }
  try {
    const [zones, slots] = await Promise.all([
      db.select().from(parkingZones).where(eq(parkingZones.locationId, locationId)).orderBy(parkingZones.id),
      db.select().from(parkingSlots).where(eq(parkingSlots.locationId, locationId)),
    ]);
    res.json({
      zones: zones.map((zone) => {
        const zoneSlots = slots.filter((slot) => slot.zoneId === zone.id);
        return {
          ...zone,
          totalSlots: zoneSlots.length,
          availableSlots: zoneSlots.filter((slot) => slot.operationalStatus === 'available').length,
          occupiedSlots: zoneSlots.filter((slot) => slot.operationalStatus === 'occupied').length,
        };
      }),
      slots,
    });
  } catch (error) {
    console.error('GET /api/admin/config/locations/:id/zones failed:', error);
    res.status(500).json({ error: 'Unable to load zones and slots.' });
  }
});

adminConfigRouter.post('/locations/:id/zones', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }
  const parsed = zoneSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid zone details.' });
  try {
    const inserted = await db
      .insert(parkingZones)
      .values({ locationId, ...parsed.data })
      .returning();
    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_zone_created',
      entityType: 'parking_zone',
      entityId: inserted[0].id,
      metadata: { locationId, ...parsed.data },
    });
    res.status(201).json({ zone: inserted[0] });
  } catch (error) {
    console.error('POST /api/admin/config/locations/:id/zones failed:', error);
    res.status(500).json({ error: 'Unable to create zone.' });
  }
});

adminConfigRouter.patch('/zones/:id', async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid zone ID.' });
  const parsed = zoneSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid zone update.' });
  try {
    const updated = await db
      .update(parkingZones)
      .set(parsed.data)
      .where(eq(parkingZones.id, id))
      .returning();
    if (updated.length === 0) return res.status(404).json({ error: 'Zone not found.' });
    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_zone_updated',
      entityType: 'parking_zone',
      entityId: id,
      metadata: parsed.data,
    });
    res.json({ zone: updated[0] });
  } catch (error) {
    console.error('PATCH /api/admin/config/zones/:id failed:', error);
    res.status(500).json({ error: 'Unable to update zone.' });
  }
});

adminConfigRouter.delete('/zones/:id', async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid zone ID.' });
  try {
    const slots = await db
      .select({ id: parkingSlots.id })
      .from(parkingSlots)
      .where(eq(parkingSlots.zoneId, id))
      .limit(1);
    if (slots.length > 0) {
      return res.status(409).json({
        error: 'This zone still contains parking slots. Move or remove its slots before deleting the zone.',
      });
    }
    const deleted = await db.delete(parkingZones).where(eq(parkingZones.id, id)).returning();
    if (deleted.length === 0) return res.status(404).json({ error: 'Zone not found.' });
    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_zone_deleted',
      entityType: 'parking_zone',
      entityId: id,
      metadata: { locationId: deleted[0].locationId },
    });
    res.json({ deletedId: id });
  } catch (error) {
    console.error('DELETE /api/admin/config/zones/:id failed:', error);
    res.status(500).json({ error: 'Unable to delete zone.' });
  }
});

adminConfigRouter.patch('/slots/:id', async (req: AuthRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid slot ID.' });
  const parsed = updateSlotConfigSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid slot configuration.' });
  try {
    if (parsed.data.categoryId) {
      const categoryRows = await db
        .select({ id: parkingCategories.id })
        .from(parkingCategories)
        .where(eq(parkingCategories.id, parsed.data.categoryId))
        .limit(1);
      if (categoryRows.length === 0) {
        return res.status(404).json({ error: 'Parking category not found.' });
      }
    }
    const updated = await db
      .update(parkingSlots)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(parkingSlots.id, id))
      .returning();
    if (updated.length === 0) return res.status(404).json({ error: 'Slot not found.' });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_slot_configured',
      entityType: 'parking_slot',
      entityId: id,
      metadata: parsed.data,
    });
    res.json({ slot: updated[0] });
  } catch (error) {
    console.error('PATCH /api/admin/config/slots/:id failed:', error);
    res.status(500).json({ error: 'Unable to update slot configuration.' });
  }
});

// ---------------------------------------------------------------------------
// User administration (create, edit, block, history)
// ---------------------------------------------------------------------------

adminConfigRouter.post('/users', async (req: AuthRequest, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Provide a name, valid email, role and a password of at least 8 characters.',
      details: parsed.error.flatten(),
    });
  }
  const data = parsed.data;

  try {
    const existing = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.email, data.email))
      .limit(1);
    if (existing.length > 0) {
      return res.status(409).json({ error: 'An account with that email already exists.' });
    }

    const passwordHash = await hashPassword(data.password);
    const username = data.username || data.email.split('@')[0];

    const created = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(profiles)
        .values({
          uid: `local:${data.email}`,
          email: data.email,
          fullName: data.fullName,
          phone: data.phone,
          role: data.role,
          status: 'active',
        })
        .returning();

      await tx.insert(localCredentials).values({
        profileId: inserted[0].id,
        email: data.email,
        username,
        passwordHash,
      });

      return inserted[0];
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_user_created',
      entityType: 'profile',
      entityId: created.id,
      metadata: { email: created.email, role: created.role },
    });

    res.status(201).json({ user: created });
  } catch (error: unknown) {
    const mapped = mapDatabaseError(error, 'Unable to create user account.', {
      uniqueConflictMessage: 'That email or username is already in use.',
    });
    console.error('POST /api/admin/config/users failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

adminConfigRouter.patch('/users/:id', async (req: AuthRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  const parsed = updateUserConfigSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid user update.' });

  try {
    const targetRows = await db.select().from(profiles).where(eq(profiles.id, userId)).limit(1);
    if (targetRows.length === 0) return res.status(404).json({ error: 'User not found.' });
    const target = targetRows[0];

    const demotingSelf = userId === req.profile!.id && parsed.data.role && parsed.data.role !== 'admin';
    const suspendingSelf = userId === req.profile!.id && parsed.data.status === 'suspended';
    if (demotingSelf || suspendingSelf) {
      return res.status(400).json({ error: 'You cannot demote or suspend your own active admin account.' });
    }

    if (target.role === 'admin' && (parsed.data.role !== 'admin' || parsed.data.status === 'suspended')) {
      const activeAdmins = await db
        .select({ id: profiles.id })
        .from(profiles)
        .where(and(eq(profiles.role, 'admin'), eq(profiles.status, 'active')));
      if (activeAdmins.length <= 1) {
        return res.status(409).json({ error: 'At least one active admin account must remain.' });
      }
    }

    const updated = await db
      .update(profiles)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(profiles.id, userId))
      .returning();

    if (parsed.data.role === 'normal_user') {
      await db
        .update(managerLocationAssignments)
        .set({ active: false })
        .where(eq(managerLocationAssignments.managerProfileId, userId));
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_user_updated',
      entityType: 'profile',
      entityId: userId,
      metadata: parsed.data,
    });

    res.json({ user: updated[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to update user account.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

adminConfigRouter.post('/users/:id/block', async (req: AuthRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  if (userId === req.profile!.id) {
    return res.status(400).json({ error: 'You cannot block your own admin account.' });
  }
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';

  try {
    const targetRows = await db.select().from(profiles).where(eq(profiles.id, userId)).limit(1);
    if (targetRows.length === 0) return res.status(404).json({ error: 'User not found.' });
    const target = targetRows[0];
    if (target.role === 'admin' && getOwnerAdminEmails().has(target.email.toLowerCase())) {
      return res.status(403).json({ error: 'Owner admin accounts cannot be blocked from the console.' });
    }

    const updated = await db
      .update(profiles)
      .set({ status: 'suspended', updatedAt: new Date() })
      .where(eq(profiles.id, userId))
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_user_blocked',
      entityType: 'profile',
      entityId: userId,
      metadata: { reason, email: target.email, previousStatus: target.status },
    });

    res.json({ user: updated[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to block user account.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

adminConfigRouter.post('/users/:id/unblock', async (req: AuthRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  try {
    const updated = await db
      .update(profiles)
      .set({ status: 'active', updatedAt: new Date() })
      .where(eq(profiles.id, userId))
      .returning();
    if (updated.length === 0) return res.status(404).json({ error: 'User not found.' });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_user_unblocked',
      entityType: 'profile',
      entityId: userId,
      metadata: { email: updated[0].email },
    });

    res.json({ user: updated[0] });
  } catch (error) {
    console.error('POST /api/admin/config/users/:id/unblock failed:', error);
    res.status(500).json({ error: 'Unable to unblock user account.' });
  }
});

adminConfigRouter.get('/users/:id/history', async (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  try {
    const [accountLogs, credentialRows] = await Promise.all([
      db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.entityType, 'profile'), eq(auditLogs.entityId, String(userId))))
        .orderBy(desc(auditLogs.createdAt))
        .limit(50),
      db
        .select({
          lastLoginAt: localCredentials.lastLoginAt,
          createdAt: localCredentials.createdAt,
          username: localCredentials.username,
        })
        .from(localCredentials)
        .where(eq(localCredentials.profileId, userId))
        .limit(1),
    ]);

    res.json({
      history: accountLogs,
      credential: credentialRows[0] ?? null,
    });
  } catch (error) {
    console.error('GET /api/admin/config/users/:id/history failed:', error);
    res.status(500).json({ error: 'Unable to load account history.' });
  }
});

// ---------------------------------------------------------------------------
// System-wide notification settings
// ---------------------------------------------------------------------------

const NOTIFICATION_KEYS = [
  'notify_booking_enabled',
  'notify_entry_enabled',
  'notify_exit_enabled',
  'notify_overstay_enabled',
  'notify_support_enabled',
] as const;

adminConfigRouter.get('/notification-settings', async (_req, res) => {
  try {
    const rows = await db
      .select()
      .from(systemSettings)
      .where(inArray(systemSettings.key, [...NOTIFICATION_KEYS]))
      .orderBy(systemSettings.key);
    const byKey = new Map(rows.map((row) => [row.key, row]));
    res.json({
      settings: NOTIFICATION_KEYS.map((key) => ({
        key,
        label: key
          .replace('notify_', '')
          .replace('_enabled', '')
          .replace(/_/g, ' ')
          .replace(/^\w/, (char) => char.toUpperCase()),
        enabled: byKey.get(key)?.value !== 'false',
        description: byKey.get(key)?.description ?? '',
        updatedAt: byKey.get(key)?.updatedAt ?? null,
      })),
    });
  } catch (error) {
    console.error('GET /api/admin/config/notification-settings failed:', error);
    res.status(500).json({ error: 'Unable to load notification settings.' });
  }
});

adminConfigRouter.patch('/notification-settings/:key', async (req: AuthRequest, res) => {
  const key = String(req.params.key || '').trim();
  if (!NOTIFICATION_KEYS.includes(key as (typeof NOTIFICATION_KEYS)[number])) {
    return res.status(400).json({ error: 'Unknown notification setting.' });
  }
  const enabled = req.body?.enabled;
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: '`enabled` must be a boolean.' });
  }
  try {
    const value = enabled ? 'true' : 'false';
    await db
      .insert(systemSettings)
      .values({ key, value, category: 'notifications', description: 'System-wide notification toggle' })
      .onConflictDoUpdate({
        target: systemSettings.key,
        set: { value, updatedByProfileId: req.profile!.id, updatedAt: new Date() },
      });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_notification_setting_updated',
      entityType: 'system_setting',
      entityId: key,
      metadata: { enabled },
    });

    res.json({ key, enabled });
  } catch (error) {
    console.error('PATCH /api/admin/config/notification-settings/:key failed:', error);
    res.status(500).json({ error: 'Unable to update notification setting.' });
  }
});

// ---------------------------------------------------------------------------
// Backup history & real pg_dump execution
// ---------------------------------------------------------------------------

function runPgDump(filePath: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const connectionString = process.env.DATABASE_URL?.trim();
    if (!connectionString) {
      resolve({ ok: false, error: 'DATABASE_URL is not configured, so no backup can be created.' });
      return;
    }

    let host = '';
    let port = '5432';
    let user = '';
    let password = '';
    let database = '';
    let sslmode = '';
    try {
      const url = new URL(connectionString);
      host = url.hostname;
      port = url.port || '5432';
      user = decodeURIComponent(url.username);
      password = decodeURIComponent(url.password);
      database = decodeURIComponent(url.pathname.replace(/^\//, ''));
      sslmode = url.searchParams.get('sslmode') || '';
    } catch {
      resolve({ ok: false, error: 'DATABASE_URL could not be parsed for a backup.' });
      return;
    }

    const args = [
      '--format=custom',
      '--no-owner',
      '--no-privileges',
      '--file',
      filePath,
      '--host',
      host,
      '--port',
      port,
      '--username',
      user,
      '--dbname',
      database,
    ];

    const child = spawn(resolvePgDumpPath(), args, {
      env: {
        ...process.env,
        PGPASSWORD: password,
        // Hosted Postgres (Supabase) requires TLS; keep an explicit sslmode when
        // the connection string provides one, otherwise require TLS.
        PGSSLMODE: sslmode || 'require',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4000) stderr += chunk.toString('utf8');
    });

    let settled = false;
    const finish = (result: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        error:
          error.code === 'ENOENT'
            ? 'pg_dump could not be found. Install PostgreSQL client tools or set PG_DUMP_PATH to the pg_dump executable, then restart the server.'
            : `Backup process failed to start: ${error.message}`,
      });
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish({ ok: true });
      } else {
        finish({
          ok: false,
          error: stderr.trim().slice(0, 500) || `pg_dump exited with status ${code}.`,
        });
      }
    });

    setTimeout(() => {
      if (!settled) {
        child.kill();
        finish({ ok: false, error: 'pg_dump did not finish within 120 seconds.' });
      }
    }, 120_000).unref();
  });
}

adminConfigRouter.get('/backups', async (_req, res) => {
  try {
    const rows = await db
      .select()
      .from(backupRecords)
      .orderBy(desc(backupRecords.startedAt))
      .limit(30);
    res.json({
      backups: rows.map((row) => ({
        ...row,
        downloadable:
          row.status === 'completed' && row.sizeBytes
            ? Boolean(row.fileName) && fs.existsSync(path.join(BACKUP_DIR, row.fileName as string))
            : false,
      })),
      directory: BACKUP_DIR,
      pgDumpAvailable: await isPgDumpAvailable(),
    });
  } catch (error) {
    console.error('GET /api/admin/config/backups failed:', error);
    res.status(500).json({ error: 'Unable to load backup history.' });
  }
});

let pgDumpCache: { checkedAt: number; available: boolean } | null = null;

async function isPgDumpAvailable(): Promise<boolean> {
  if (pgDumpCache && Date.now() - pgDumpCache.checkedAt < 60_000) {
    return pgDumpCache.available;
  }
  const available = await new Promise<boolean>((resolve) => {
    const child = spawn(resolvePgDumpPath(), ['--version'], { stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
  pgDumpCache = { checkedAt: Date.now(), available };
  return available;
}

adminConfigRouter.post('/backups', async (req: AuthRequest, res) => {
  try {
    await fs.promises.mkdir(BACKUP_DIR, { recursive: true });
    const fileName = `slotix-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`;
    const inserted = await db
      .insert(backupRecords)
      .values({
        requestedByProfileId: req.profile!.id,
        status: 'running',
        fileName,
      })
      .returning();
    const record = inserted[0];

    const result = await runPgDump(path.join(BACKUP_DIR, fileName));
    let sizeBytes = 0;
    if (result.ok) {
      try {
        const stat = await fs.promises.stat(path.join(BACKUP_DIR, fileName));
        sizeBytes = stat.size;
        if (sizeBytes === 0) {
          result.ok = false;
          result.error = 'pg_dump produced an empty file.';
        }
      } catch {
        result.ok = false;
        result.error = 'Backup file was not found after pg_dump completed.';
      }
    }

    const updated = await db
      .update(backupRecords)
      .set({
        status: result.ok ? 'completed' : 'failed',
        sizeBytes,
        errorMessage: result.ok ? '' : result.error || 'Backup failed.',
        completedAt: new Date(),
      })
      .where(eq(backupRecords.id, record.id))
      .returning();

    if (!result.ok) {
      try {
        await fs.promises.rm(path.join(BACKUP_DIR, fileName), { force: true });
      } catch {
        // Best effort cleanup of an unusable partial file.
      }
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: result.ok ? 'admin_backup_completed' : 'admin_backup_failed',
      entityType: 'backup_record',
      entityId: record.id,
      metadata: { sizeBytes, fileName, error: result.ok ? undefined : result.error },
    });

    res.status(result.ok ? 201 : 502).json({
      backup: updated[0],
      error: result.ok ? undefined : result.error,
    });
  } catch (error) {
    console.error('POST /api/admin/config/backups failed:', error);
    res.status(500).json({ error: 'Unable to run database backup.' });
  }
});

adminConfigRouter.get('/backups/:id/download', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid backup ID.' });
  }
  try {
    const rows = await db.select().from(backupRecords).where(eq(backupRecords.id, id)).limit(1);
    if (rows.length === 0) return res.status(404).json({ error: 'Backup record not found.' });
    const record = rows[0];
    if (record.status !== 'completed' || !record.fileName) {
      return res.status(409).json({ error: 'This backup did not complete, so there is nothing to download.' });
    }
    const filePath = path.join(BACKUP_DIR, record.fileName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Backup file is no longer on disk.' });
    }
    return res.download(filePath, record.fileName);
  } catch (error) {
    console.error('GET /api/admin/config/backups/:id/download failed:', error);
    res.status(500).json({ error: 'Unable to download backup.' });
  }
});

// Exposed for the admin console copy: recovery is an operator-run command.
adminConfigRouter.get('/backups/recovery-guide', async (_req, res) => {
  res.json({
    steps: [
      'Download the completed .dump file from backup history.',
      'Run pg_restore with --clean --if-exists against a staging database first and verify the data.',
      'Only then restore into production during a maintenance window.',
    ],
    commandTemplate:
      'pg_restore --clean --if-exists --no-owner --no-privileges --dbname "$DATABASE_URL" slotix-backup.dump',
    note:
      'Restores are deliberately not triggered from the web console: they are destructive and must be run by an operator with the database connection string kept in the server environment.',
  });
});

export const __adminConfigTestHooks = { isPgDumpAvailable };
