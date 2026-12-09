import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  bookings,
  cameras,
  cctvEvents,
  feedback,
  managerLocationAssignments,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  parkingZones,
  payments,
  profiles,
  supportReports,
  systemSettings,
} from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { getSecretReadiness } from '../secrets.ts';
import { anprWorkerSupervisorStatus } from '../anpr/workerSupervisor.ts';

export const adminRouter = Router();
adminRouter.use(requireAuth, requireRole('admin'));

const updateUserSchema = z.object({
  role: z.enum(['normal_user', 'parking_manager', 'admin']).optional(),
  status: z.enum(['active', 'suspended']).optional(),
});

const assignManagerSchema = z.object({
  managerProfileId: z.number().int().positive(),
  locationId: z.number().int().positive(),
});

// Explicitly excludes EV Charging Facilities fields per project scope exclusions
const createLocationSchema = z.object({
  code: z.string().trim().min(3).max(24).transform((v) => v.toUpperCase()),
  name: z.string().trim().min(3).max(120),
  address: z.string().trim().min(5).max(200),
  city: z.string().trim().min(2).max(80),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  hourlyRateCents: z.number().int().min(100).max(100000),
  openingHours: z.string().trim().min(2).max(80).default('24/7'),
  isOpen247: z.boolean().default(true),
  status: z.enum(['active', 'maintenance', 'inactive']).default('active'),
  supportedVehicleTypes: z.array(z.enum(['car', 'suv', 'motorcycle'])).min(1),
  description: z.string().trim().max(500).optional().default(''),
  initialSlotCount: z.number().int().min(2).max(40).optional().default(8),
  isDemoData: z.boolean().optional().default(false),
});

const updateLocationSchema = z.object({
  name: z.string().trim().min(3).max(120).optional(),
  address: z.string().trim().min(5).max(200).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  hourlyRateCents: z.number().int().min(100).max(100000).optional(),
  openingHours: z.string().trim().min(2).max(80).optional(),
  isOpen247: z.boolean().optional(),
  status: z.enum(['active', 'maintenance', 'inactive']).optional(),
  description: z.string().trim().max(500).optional(),
  isDemoData: z.boolean().optional(),
});

const updateSettingSchema = z.object({
  value: z.string().trim().min(1).max(200),
});

const updateSupportReportSchema = z.object({
  status: z.enum(['open', 'in_review', 'resolved', 'closed']),
  resolutionNotes: z.string().trim().max(1500).optional().default(''),
});

const createZoneSchema = z.object({
  name: z.string().trim().min(2).max(100),
  floor: z.string().trim().min(1).max(40),
});

const createSlotSchema = z.object({
  zoneId: z.number().int().positive(),
  slotCode: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .transform((v) => v.toUpperCase()),
  vehicleType: z.enum(['car', 'suv', 'motorcycle']).default('car'),
  operationalStatus: z
    .enum(['available', 'occupied', 'reserved', 'maintenance'])
    .default('available'),
});

const createCameraSchema = z.object({
  sourceCameraId: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .transform((v) => v.toUpperCase()),
  zoneId: z.number().int().positive().nullable().optional(),
  name: z.string().trim().min(3).max(120),
  rtspUrl: z.string().url().optional(),
  protocol: z.enum(['RTSP', 'RTMP']).default('RTSP'),
  enabled: z.boolean().default(false),
  status: z.enum(['disabled', 'enabled', 'online', 'offline', 'error']).default('disabled'),
});

const updateCameraSchema = z.object({
  name: z.string().trim().min(3).max(120).optional(),
  zoneId: z.number().int().positive().nullable().optional(),
  rtspUrl: z.string().url().optional(),
  protocol: z.enum(['RTSP', 'RTMP']).optional(),
  enabled: z.boolean().optional(),
  status: z.enum(['disabled', 'enabled', 'online', 'offline', 'error']).optional(),
});

// 1. Admin Main Dashboard
adminRouter.get('/dashboard', async (_req, res) => {
  try {
        const [allUsers,
      allLocations,
      allSlots,
      allBookings,
      allSessions,
      allPayments,
      allReports,
      pendingCctv,
    ] = await Promise.all([
      db.select().from(profiles),
      db.select().from(parkingLocations),
      db.select().from(parkingSlots),
      db.select().from(bookings),
      db.select().from(parkingSessions),
      db.select().from(payments),
      db.select().from(supportReports),
      db.select().from(cctvEvents).where(eq(cctvEvents.reviewStatus, 'pending')),
    ]);

    const verifiedRevenueCents = allPayments
      .filter((p) => p.status === 'verified')
      .reduce((sum, p) => sum + p.amountCents, 0);

    const refundedCents = allPayments
      .filter((p) => p.status === 'refunded')
      .reduce((sum, p) => sum + p.amountCents, 0);

    const facilityPerformance = allLocations.map((loc) => {
      const locSlots = allSlots.filter((s) => s.locationId === loc.id);
      const locRev = allPayments
        .filter((p) => p.locationId === loc.id && p.status === 'verified')
        .reduce((sum, p) => sum + p.amountCents, 0);
      const locBookings = allBookings.filter((b) => b.locationId === loc.id).length;
      return {
        id: loc.id,
        code: loc.code,
        name: loc.name,
        status: loc.status,
        totalSlots: locSlots.length,
        availableSlots: locSlots.filter((s) => s.operationalStatus === 'available').length,
        occupiedSlots: locSlots.filter((s) => s.operationalStatus === 'occupied').length,
        bookingsCount: locBookings,
        revenueDollars: Number((locRev / 100).toFixed(2)),
      };
    });

    res.json({
      kpis: {
        totalUsers: allUsers.length,
        normalUsers: allUsers.filter((u) => u.role === 'normal_user').length,
        parkingManagers: allUsers.filter((u) => u.role === 'parking_manager').length,
        admins: allUsers.filter((u) => u.role === 'admin').length,
        totalLocations: allLocations.length,
        activeLocations: allLocations.filter((l) => l.status === 'active').length,
        totalSlots: allSlots.length,
        availableSlots: allSlots.filter((s) => s.operationalStatus === 'available').length,
        activeSessions: allSessions.filter((s) => s.status === 'active').length,
        totalBookings: allBookings.length,
        verifiedRevenueCents,
        refundedCents,
        openSupportReports: allReports.filter((r) => r.status === 'open' || r.status === 'in_review').length,
        pendingCctvAlerts: pendingCctv.length,
      },
      facilityPerformance,
      integrationHealth: (() => {
        const readiness = getSecretReadiness();
        return {
          databaseConnected: true,
          googleMapsConfigured: readiness.googleMapsConfigured,
          localAnprWorkerRunning: anprWorkerSupervisorStatus().running,

          paymentSigningConfigured: readiness.paymentWebhookSecretConfigured,
          qrSigningConfigured: readiness.qrSigningConfigured,
          qrRotationConfigured: readiness.qrRotationConfigured,
          razorpayConfigured: readiness.razorpayConfigured,
          razorpayMode: readiness.razorpayMode,
          razorpayWebhookConfigured: readiness.razorpayWebhookConfigured,
          missingRequiredForProduction: readiness.missingRequiredForProduction,
        };
      })(),
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to load admin dashboard.');
    console.error('GET /api/admin/dashboard failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// 2. User Management
adminRouter.get('/users', async (_req, res) => {
  try {
    const rows = await db.select().from(profiles).orderBy(desc(profiles.createdAt));
    res.json({ users: rows });
  } catch (error) {
    console.error('GET /api/admin/users failed:', error);
    res.status(500).json({ error: 'Unable to load users.' });
  }
});

adminRouter.patch('/users/:id', async (req: AuthRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }

  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid user update fields.' });
  }

  if (userId === req.profile!.id && (parsed.data.status === 'suspended' || (parsed.data.role && parsed.data.role !== 'admin'))) {
    return res.status(400).json({ error: 'You cannot demote or suspend your own active admin account.' });
  }

  try {
    const updatedUser = await db.transaction(async (tx) => {
      const updateValues: Partial<typeof profiles.$inferInsert> = {
        updatedAt: new Date(),
      };
      if (parsed.data.role) updateValues.role = parsed.data.role;
      if (parsed.data.status) updateValues.status = parsed.data.status;

      const updated = await tx
        .update(profiles)
        .set(updateValues)
        .where(eq(profiles.id, userId))
        .returning();

      if (updated.length === 0) {
        return null;
      }

      // Deactivate manager location assignments if a manager is demoted to normal_user
      if (parsed.data.role === 'normal_user') {
        await tx
          .update(managerLocationAssignments)
          .set({ active: false })
          .where(eq(managerLocationAssignments.managerProfileId, userId));
      }

      return updated[0];
    });

    if (!updatedUser) {
      return res.status(404).json({ error: 'User not found.' });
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

    res.json({ user: updatedUser });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to update user account.');
    console.error('PATCH /api/admin/users/:id failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// 3. Parking Manager Management & Location Assignments
adminRouter.get('/managers', async (_req, res) => {
  try {
    const [allProfiles, allLocations, assignments] = await Promise.all([
      db.select().from(profiles).orderBy(desc(profiles.createdAt)),
      db.select().from(parkingLocations),
      db
        .select({
          id: managerLocationAssignments.id,
          managerProfileId: managerLocationAssignments.managerProfileId,
          locationId: managerLocationAssignments.locationId,
          active: managerLocationAssignments.active,
          assignedAt: managerLocationAssignments.assignedAt,
          managerName: profiles.fullName,
          managerEmail: profiles.email,
          managerRole: profiles.role,
          locationName: parkingLocations.name,
          locationCode: parkingLocations.code,
        })
        .from(managerLocationAssignments)
        .innerJoin(profiles, eq(managerLocationAssignments.managerProfileId, profiles.id))
        .innerJoin(parkingLocations, eq(managerLocationAssignments.locationId, parkingLocations.id))
        .orderBy(desc(managerLocationAssignments.assignedAt)),
    ]);

    res.json({
      candidates: allProfiles.filter((p) => p.role === 'parking_manager' || p.role === 'admin'),
      locations: allLocations,
      assignments,
    });
  } catch (error) {
    console.error('GET /api/admin/managers failed:', error);
    res.status(500).json({ error: 'Unable to load parking manager assignments.' });
  }
});

adminRouter.post('/managers/assignments', async (req: AuthRequest, res) => {
  const parsed = assignManagerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please select a valid manager and parking facility.' });
  }

  try {
    const [targetProfiles, targetLocations] = await Promise.all([
      db
        .select({ id: profiles.id, role: profiles.role, status: profiles.status })
        .from(profiles)
        .where(eq(profiles.id, parsed.data.managerProfileId))
        .limit(1),
      db
        .select({ id: parkingLocations.id })
        .from(parkingLocations)
        .where(eq(parkingLocations.id, parsed.data.locationId))
        .limit(1),
    ]);

    if (targetProfiles.length === 0) {
      return res.status(404).json({ error: 'Target user profile not found.' });
    }
    if (
      targetProfiles[0].role !== 'parking_manager' &&
      targetProfiles[0].role !== 'admin'
    ) {
      return res.status(409).json({
        error: 'Only Parking Manager or Admin accounts can be assigned to manage a facility.',
      });
    }
    if (targetLocations.length === 0) {
      return res.status(404).json({ error: 'Parking facility not found.' });
    }

    const inserted = await db
      .insert(managerLocationAssignments)
      .values({
        managerProfileId: parsed.data.managerProfileId,
        locationId: parsed.data.locationId,
        active: true,
      })
      .onConflictDoUpdate({
        target: [
          managerLocationAssignments.managerProfileId,
          managerLocationAssignments.locationId,
        ],
        set: { active: true },
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_manager_location_assigned',
      entityType: 'manager_location_assignment',
      entityId: inserted[0].id,
      metadata: parsed.data,
    });

    res.status(201).json({ assignment: inserted[0] });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to assign parking manager to facility.');
    console.error('POST /api/admin/managers/assignments failed:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

adminRouter.delete('/managers/assignments/:id', async (req: AuthRequest, res) => {
  const assignmentId = Number(req.params.id);
  if (!Number.isInteger(assignmentId) || assignmentId <= 0) {
    return res.status(400).json({ error: 'Invalid assignment ID.' });
  }

  try {
    const deleted = await db
      .delete(managerLocationAssignments)
      .where(eq(managerLocationAssignments.id, assignmentId))
      .returning();

    if (deleted.length === 0) {
      return res.status(404).json({ error: 'Assignment not found.' });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_manager_location_revoked',
      entityType: 'manager_location_assignment',
      entityId: assignmentId,
      metadata: {
        managerProfileId: deleted[0].managerProfileId,
        locationId: deleted[0].locationId,
      },
    });

    res.json({ deletedId: assignmentId });
  } catch (error) {
    console.error('DELETE /api/admin/managers/assignments/:id failed:', error);
    res.status(500).json({ error: 'Unable to revoke location assignment.' });
  }
});

// 4. Parking Infrastructure Management (Explicitly excludes EV Charging Facilities management)
adminRouter.get('/locations', async (_req, res) => {
  try {
    const [locs, slots, cams] = await Promise.all([
      db.select().from(parkingLocations).orderBy(parkingLocations.id),
      db.select().from(parkingSlots),
      db.select().from(cameras),
    ]);

    res.json({
      locations: locs.map((l) => {
        const locSlots = slots.filter((s) => s.locationId === l.id);
        let parsedTypes: string[] = ['car'];
        try {
          parsedTypes = JSON.parse(l.supportedVehicleTypes);
        } catch {
          parsedTypes = ['car'];
        }
        return {
          ...l,
          supportedVehicleTypes: parsedTypes,
          totalSlots: locSlots.length,
          availableSlots: locSlots.filter((s) => s.operationalStatus === 'available').length,
          cameraCount: cams.filter((c) => c.locationId === l.id).length,
        };
      }),
    });
  } catch (error) {
    console.error('GET /api/admin/locations failed:', error);
    res.status(500).json({ error: 'Unable to load parking infrastructure.' });
  }
});

adminRouter.post('/locations', async (req: AuthRequest, res) => {
  const parsed = createLocationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid parking facility details.', details: parsed.error.flatten() });
  }

  const data = parsed.data;
  if (Math.abs(data.latitude) < 0.0001 && Math.abs(data.longitude) < 0.0001) {
    return res
      .status(400)
      .json({ error: 'Valid non-zero real-world latitude and longitude coordinates are required.' });
  }

  try {
    const created = await db.transaction(async (tx) => {
      const locRows = await tx
        .insert(parkingLocations)
        .values({
          code: data.code,
          name: data.name,
          address: data.address,
          city: data.city,
          latitude: data.latitude,
          longitude: data.longitude,
          hourlyRateCents: data.hourlyRateCents,
          openingHours: data.openingHours,
          isOpen247: data.isOpen247,
          status: data.status,
          supportedVehicleTypes: JSON.stringify(data.supportedVehicleTypes),
          description: data.description,
          isDemoData: data.isDemoData,
        })
        .returning();

      const loc = locRows[0];

      const zoneRows = await tx
        .insert(parkingZones)
        .values({
          locationId: loc.id,
          name: 'Level 1 Main Deck',
          floor: 'Level 1',
        })
        .returning();

      const zone = zoneRows[0];
      const slotValues = Array.from({ length: data.initialSlotCount }, (_, idx) => ({
        locationId: loc.id,
        zoneId: zone.id,
        slotCode: `A-${String(idx + 1).padStart(2, '0')}`,
        vehicleType: data.supportedVehicleTypes[idx % data.supportedVehicleTypes.length],
        operationalStatus: data.status === 'maintenance' ? 'maintenance' : 'available',
      }));

      await tx.insert(parkingSlots).values(slotValues);

      await tx.insert(cameras).values({
        sourceCameraId: `CAM-${loc.code}-ENTRY-01`,
        locationId: loc.id,
        zoneId: zone.id,
        name: `${loc.name} Entry Gate ANPR`,
        rtspUrl: '',
        protocol: 'RTSP',
        enabled: false,
        status: 'disabled',
      });

      return loc;
    });

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_location_created',
      entityType: 'parking_location',
      entityId: created.id,
      metadata: { code: created.code, name: created.name, lat: created.latitude, lng: created.longitude },
    });

    res.status(201).json({ location: created });
  } catch (error: unknown) {
    const mapped = mapDatabaseError(error, 'Unable to create parking facility.', {
      uniqueConflictMessage: 'A parking facility with that unique code already exists.',
    });
    if (mapped.status !== 409) {
      console.error('POST /api/admin/locations failed:', mapped.pgCode || error);
    }
    res.status(mapped.status).json({ error: mapped.message });
  }
});

adminRouter.patch('/locations/:id', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }

  const parsed = updateLocationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid facility update fields.' });
  }

  try {
    const existingRows = await db
      .select()
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);

    if (existingRows.length === 0) {
      return res.status(404).json({ error: 'Parking facility not found.' });
    }

    const existing = existingRows[0];

    // Prevent converting seeded demo facilities into operational records merely by flipping the flag
    if (existing.isDemoData && parsed.data.isDemoData === false) {
      return res.status(400).json({
        error:
          'Seeded demo facilities cannot be converted into operational facilities by changing their label. Create a new operational facility using verified real-world details.',
      });
    }

    const nextLat = parsed.data.latitude ?? existing.latitude;
    const nextLng = parsed.data.longitude ?? existing.longitude;
    if (Math.abs(nextLat) < 0.0001 && Math.abs(nextLng) < 0.0001) {
      return res
        .status(400)
        .json({ error: 'Valid non-zero latitude and longitude coordinates are required.' });
    }

    const updated = await db
      .update(parkingLocations)
      .set({
        ...parsed.data,
        updatedAt: new Date(),
      })
      .where(eq(parkingLocations.id, locationId))
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_location_updated',
      entityType: 'parking_location',
      entityId: locationId,
      metadata: parsed.data,
    });

    res.json({ location: updated[0] });
  } catch (error) {
    console.error('PATCH /api/admin/locations/:id failed:', error);
    res.status(500).json({ error: 'Unable to update parking facility.' });
  }
});

// 4b. Facility Onboarding Detail Configuration (Zones, Slots, Cameras, Manager Assignments)
adminRouter.get('/locations/:id/config', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }

  try {
    const locRows = await db
      .select()
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);

    if (locRows.length === 0) {
      return res.status(404).json({ error: 'Parking facility not found.' });
    }

    const [zones, slots, cams, managers] = await Promise.all([
      db.select().from(parkingZones).where(eq(parkingZones.locationId, locationId)).orderBy(parkingZones.id),
      db.select().from(parkingSlots).where(eq(parkingSlots.locationId, locationId)).orderBy(parkingSlots.slotCode),
      db.select().from(cameras).where(eq(cameras.locationId, locationId)).orderBy(cameras.id),
      db
        .select({
          id: managerLocationAssignments.id,
          managerProfileId: managerLocationAssignments.managerProfileId,
          managerName: profiles.fullName,
          managerEmail: profiles.email,
          active: managerLocationAssignments.active,
        })
        .from(managerLocationAssignments)
        .innerJoin(profiles, eq(managerLocationAssignments.managerProfileId, profiles.id))
        .where(eq(managerLocationAssignments.locationId, locationId)),
    ]);

    res.json({
      location: locRows[0],
      zones,
      slots,
      cameras: cams,
      managers,
    });
  } catch (error) {
    console.error('GET /api/admin/locations/:id/config failed:', error);
    res.status(500).json({ error: 'Unable to load facility configuration.' });
  }
});

adminRouter.post('/locations/:id/zones', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }

  const parsed = createZoneSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid zone details.' });
  }

  try {
    const locRows = await db
      .select({ id: parkingLocations.id })
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);
    if (locRows.length === 0) {
      return res.status(404).json({ error: 'Parking facility not found.' });
    }

    const inserted = await db
      .insert(parkingZones)
      .values({
        locationId,
        name: parsed.data.name,
        floor: parsed.data.floor,
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_zone_created',
      entityType: 'parking_zone',
      entityId: inserted[0].id,
      metadata: { locationId, name: parsed.data.name, floor: parsed.data.floor },
    });

    res.status(201).json({ zone: inserted[0] });
  } catch (error) {
    console.error('POST /api/admin/locations/:id/zones failed:', error);
    res.status(500).json({ error: 'Unable to create parking zone.' });
  }
});

adminRouter.post('/locations/:id/slots', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }

  const parsed = createSlotSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid slot details.' });
  }

  try {
    const zoneRows = await db
      .select()
      .from(parkingZones)
      .where(and(eq(parkingZones.id, parsed.data.zoneId), eq(parkingZones.locationId, locationId)))
      .limit(1);

    if (zoneRows.length === 0) {
      return res.status(404).json({ error: 'Selected parking zone does not belong to this facility.' });
    }

    const inserted = await db
      .insert(parkingSlots)
      .values({
        locationId,
        zoneId: parsed.data.zoneId,
        slotCode: parsed.data.slotCode,
        vehicleType: parsed.data.vehicleType,
        operationalStatus: parsed.data.operationalStatus,
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_slot_created',
      entityType: 'parking_slot',
      entityId: inserted[0].id,
      metadata: { locationId, zoneId: parsed.data.zoneId, slotCode: parsed.data.slotCode },
    });

    res.status(201).json({ slot: inserted[0] });
  } catch (error: unknown) {
    const pgCode =
      (error as { code?: string; cause?: { code?: string } })?.code ||
      (error as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return res
        .status(409)
        .json({ error: `Slot code '${parsed.data.slotCode}' already exists in this facility.` });
    }
    console.error('POST /api/admin/locations/:id/slots failed:', error);
    res.status(500).json({ error: 'Unable to create parking slot.' });
  }
});

adminRouter.post('/locations/:id/cameras', async (req: AuthRequest, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }

  const parsed = createCameraSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid camera details.' });
  }

  try {
    const locRows = await db
      .select({ id: parkingLocations.id })
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);
    if (locRows.length === 0) {
      return res.status(404).json({ error: 'Parking facility not found.' });
    }

    if (parsed.data.zoneId) {
      const zRows = await db
        .select({ id: parkingZones.id })
        .from(parkingZones)
        .where(and(eq(parkingZones.id, parsed.data.zoneId), eq(parkingZones.locationId, locationId)))
        .limit(1);
      if (zRows.length === 0) {
        return res.status(400).json({ error: 'Camera zone must belong to this facility.' });
      }
    }

    const inserted = await db
      .insert(cameras)
      .values({
        sourceCameraId: parsed.data.sourceCameraId,
        locationId,
        zoneId: parsed.data.zoneId ?? null,
        name: parsed.data.name,
        rtspUrl: parsed.data.rtspUrl || '',
        protocol: parsed.data.protocol,
        enabled: parsed.data.enabled,
        status: parsed.data.status,
      })
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_camera_created',
      entityType: 'camera',
      entityId: inserted[0].id,
      metadata: { locationId, sourceCameraId: parsed.data.sourceCameraId },
    });

    res.status(201).json({ camera: inserted[0] });
  } catch (error: unknown) {
    const pgCode =
      (error as { code?: string; cause?: { code?: string } })?.code ||
      (error as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23505') {
      return res
        .status(409)
        .json({
          error: `Camera identifier '${parsed.data.sourceCameraId}' is already registered.`,
        });
    }
    console.error('POST /api/admin/locations/:id/cameras failed:', error);
    res.status(500).json({ error: 'Unable to configure facility camera.' });
  }
});

adminRouter.patch('/cameras/:cameraId', async (req: AuthRequest, res) => {
  const cameraId = Number(req.params.cameraId);
  if (!Number.isInteger(cameraId) || cameraId <= 0) {
    return res.status(400).json({ error: 'Invalid camera ID.' });
  }

  const parsed = updateCameraSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid camera update details.' });
  }

  try {
    const existing = await db
      .select()
      .from(cameras)
      .where(eq(cameras.id, cameraId))
      .limit(1);

    if (existing.length === 0) {
      return res.status(404).json({ error: 'Camera not found.' });
    }

    if (parsed.data.zoneId) {
      const zRows = await db
        .select({ id: parkingZones.id })
        .from(parkingZones)
        .where(
          and(
            eq(parkingZones.id, parsed.data.zoneId),
            eq(parkingZones.locationId, existing[0].locationId)
          )
        )
        .limit(1);
      if (zRows.length === 0) {
        return res.status(400).json({ error: 'Target zone does not belong to this camera facility.' });
      }
    }

    const updated = await db
      .update(cameras)
      .set(parsed.data)
      .where(eq(cameras.id, cameraId))
      .returning();

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_camera_updated',
      entityType: 'camera',
      entityId: cameraId,
      metadata: parsed.data,
    });

    res.json({ camera: updated[0] });
  } catch (error) {
    const pgCode = mapDatabaseError(error, 'Unable to update camera configuration.').pgCode;
    if (pgCode === '23505') {
      return res.status(409).json({
        error: 'That camera id is already mapped to another camera.',
      });
    }
    console.error('PATCH /api/admin/cameras/:cameraId failed:', error);
    res.status(500).json({ error: 'Unable to update camera configuration.' });
  }
});

// 5. Financial Management (Explicitly excludes Platform Commission Management)
adminRouter.get('/finance', async (_req, res) => {
  try {
    const [allStatusAmounts, rows] = await Promise.all([
      db.select({ status: payments.status, amountCents: payments.amountCents }).from(payments),
      db
        .select({
          payment: payments,
          bookingRef: bookings.bookingRef,
          locationName: parkingLocations.name,
          customerEmail: profiles.email,
        })
        .from(payments)
        .innerJoin(bookings, eq(payments.bookingId, bookings.id))
        .innerJoin(parkingLocations, eq(payments.locationId, parkingLocations.id))
        .innerJoin(profiles, eq(payments.userProfileId, profiles.id))
        .orderBy(desc(payments.createdAt))
        .limit(150),
    ]);

    let verifiedGrossCents = 0;
    let refundedCents = 0;
    let pendingCents = 0;

    for (const r of allStatusAmounts) {
      if (r.status === 'verified') verifiedGrossCents += r.amountCents;
      else if (r.status === 'refunded') refundedCents += r.amountCents;
      else if (r.status === 'pending' || r.status === 'refund_pending') {
        pendingCents += r.amountCents;
      }
    }

    res.json({
      summary: {
        verifiedGrossCents,
        refundedCents,
        pendingCents,
        totalTransactions: allStatusAmounts.length,
      },
      transactions: rows.map((r) => ({
        ...r.payment,
        bookingRef: r.bookingRef,
        locationName: r.locationName,
        customerEmail: r.customerEmail,
      })),
    });
  } catch (error) {
    console.error('GET /api/admin/finance failed:', error);
    res.status(500).json({ error: 'Unable to load platform financial records.' });
  }
});

// 6. Security & System Configuration
adminRouter.get('/security', async (_req, res) => {
  try {
    const [settings, logs] = await Promise.all([
      db.select().from(systemSettings).orderBy(systemSettings.category, systemSettings.key),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(80),
    ]);

    res.json({ settings, auditLogs: logs });
  } catch (error) {
    console.error('GET /api/admin/security failed:', error);
    res.status(500).json({ error: 'Unable to load security settings and audit logs.' });
  }
});

adminRouter.patch('/settings/:key', async (req: AuthRequest, res) => {
  const settingKey = String(req.params.key || '').trim();
  const parsed = updateSettingSchema.safeParse(req.body);
  if (!settingKey || !parsed.success) {
    return res.status(400).json({ error: 'Invalid system setting update.' });
  }

  try {
    const updated = await db
      .update(systemSettings)
      .set({
        value: parsed.data.value,
        updatedByProfileId: req.profile!.id,
        updatedAt: new Date(),
      })
      .where(eq(systemSettings.key, settingKey))
      .returning();

    if (updated.length === 0) {
      return res.status(404).json({ error: 'System setting not found.' });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_system_setting_updated',
      entityType: 'system_setting',
      entityId: settingKey,
      metadata: { value: parsed.data.value },
    });

    res.json({ setting: updated[0] });
  } catch (error) {
    console.error('PATCH /api/admin/settings/:key failed:', error);
    res.status(500).json({ error: 'Unable to update system setting.' });
  }
});

// 7. Customer Reports, Problems & Help Reports
adminRouter.get('/support-reports', async (_req, res) => {
  try {
    const rows = await db
      .select({
        report: supportReports,
        customerName: profiles.fullName,
        customerEmail: profiles.email,
      })
      .from(supportReports)
      .innerJoin(profiles, eq(supportReports.userProfileId, profiles.id))
      .orderBy(desc(supportReports.createdAt))
      .limit(100);

    res.json({
      reports: rows.map((r) => ({
        ...r.report,
        customerName: r.customerName,
        customerEmail: r.customerEmail,
      })),
    });
  } catch (error) {
    console.error('GET /api/admin/support-reports failed:', error);
    res.status(500).json({ error: 'Unable to load customer support reports.' });
  }
});

adminRouter.get('/feedback', async (_req, res) => {
  try {
    const rows = await db
      .select({
        feedback: feedback,
        bookingRef: bookings.bookingRef,
        customerName: profiles.fullName,
        customerEmail: profiles.email,
        locationName: parkingLocations.name,
      })
      .from(feedback)
      .innerJoin(profiles, eq(feedback.userProfileId, profiles.id))
      .innerJoin(bookings, eq(feedback.bookingId, bookings.id))
      .innerJoin(parkingLocations, eq(feedback.locationId, parkingLocations.id))
      .orderBy(desc(feedback.createdAt))
      .limit(200);

    res.json({
      feedback: rows.map((r) => ({
        ...r.feedback,
        bookingRef: r.bookingRef,
        customerName: r.customerName,
        customerEmail: r.customerEmail,
        locationName: r.locationName,
      })),
    });
  } catch (error) {
    console.error('GET /api/admin/feedback failed:', error);
    res.status(500).json({ error: 'Unable to load feedback.' });
  }
});

adminRouter.patch('/support-reports/:id', async (req: AuthRequest, res) => {
  const reportId = Number(req.params.id);
  if (!Number.isInteger(reportId) || reportId <= 0) {
    return res.status(400).json({ error: 'Invalid report ID.' });
  }

  const parsed = updateSupportReportSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid support report update.' });
  }

  try {
    const updated = await db
      .update(supportReports)
      .set({
        status: parsed.data.status,
        resolutionNotes: parsed.data.resolutionNotes,
        updatedAt: new Date(),
      })
      .where(and(eq(supportReports.id, reportId)))
      .returning();

    if (updated.length === 0) {
      return res.status(404).json({ error: 'Support report not found.' });
    }

    await writeAuditLog({
      actorProfileId: req.profile!.id,
      actorEmail: req.profile!.email,
      actorRole: 'admin',
      action: 'admin_support_report_updated',
      entityType: 'support_report',
      entityId: reportId,
      metadata: { status: parsed.data.status },
    });

    res.json({ report: updated[0] });
  } catch (error) {
    console.error('PATCH /api/admin/support-reports/:id failed:', error);
    res.status(500).json({ error: 'Unable to update support report.' });
  }
});
