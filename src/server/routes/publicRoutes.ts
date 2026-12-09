import { Router } from 'express';
import { and, eq, gt, inArray, lt } from 'drizzle-orm';
import { db, verifyDatabaseConnection } from '../../db/index.ts';
import {
  bookings,
  parkingLocations,
  parkingSlots,
  parkingZones,
  cctvEvents,
} from '../../db/schema.ts';
import { expireStalePendingBookings } from '../bookingLifecycle.ts';
import { mapDatabaseError } from '../dbErrors.ts';
import { type AuthRequest, requireAuth, requireRole } from '../../middleware/auth.ts';

export const publicRouter = Router();

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function parseVehicleTypes(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : ['car'];
  } catch {
    return ['car'];
  }
}

publicRouter.get('/health', async (_req, res) => {
  const dbStatus = await verifyDatabaseConnection();
  if (!dbStatus.connected) {
    return res.status(503).json({
      status: 'degraded',
      service: 'slotix-ai-api',
      database: dbStatus.configured ? 'unreachable' : 'unconfigured',
      error: dbStatus.configured ? 'Database unavailable' : 'Database environment variables missing',
      timestamp: new Date().toISOString(),
    });
  }
  return res.json({
    status: 'ok',
    service: 'slotix-ai-api',
    database: 'connected',
    timestamp: new Date().toISOString(),
  });
});

// Public Parking Discovery — real availability aggregated from PostgreSQL parking_slots
publicRouter.get('/locations', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    const vehicleType = String(req.query.vehicleType || '').trim().toLowerCase();
    const availabilityFilter = String(req.query.availability || '').trim().toLowerCase();
    const maxHourlyCents = req.query.maxHourlyCents ? Number(req.query.maxHourlyCents) : null;
    const open247Only = req.query.open247 === 'true';
    const refLat = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : null;
    const refLng = req.query.lng !== undefined && req.query.lng !== '' ? Number(req.query.lng) : null;
    const radiusKm = req.query.radiusKm !== undefined && req.query.radiusKm !== '' ? Number(req.query.radiusKm) : null;

    await expireStalePendingBookings();

    const now = new Date();
    const [allLocations, allSlots, currentWindowBookings] = await Promise.all([
      db.select().from(parkingLocations),
      db.select().from(parkingSlots),
      db
        .select({ slotId: bookings.slotId })
        .from(bookings)
        .where(
          and(
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, new Date(now.getTime() + 15 * 60_000)),
            gt(bookings.endTime, now)
          )
        ),
    ]);

    const bookedNowSlotIds = new Set(currentWindowBookings.map((b) => b.slotId));

    const slotsByLocation: Record<number, typeof allSlots> = {};
    for (const slot of allSlots) {
      if (!slotsByLocation[slot.locationId]) {
        slotsByLocation[slot.locationId] = [];
      }
      slotsByLocation[slot.locationId].push(slot);
    }

    let enriched = allLocations
      .filter((loc) => loc.status !== 'inactive')
      .map((loc) => {
        const locSlots = slotsByLocation[loc.id] || [];
        const totalSlots = locSlots.length;
        const availableSlots =
          loc.status === 'maintenance'
            ? 0
            : locSlots.filter(
                (s) => s.operationalStatus === 'available' && !bookedNowSlotIds.has(s.id)
              ).length;
        const occupiedSlots = locSlots.filter((s) => s.operationalStatus === 'occupied').length;
        const reservedSlots = locSlots.filter(
          (s) =>
            s.operationalStatus === 'reserved' ||
            (s.operationalStatus === 'available' && bookedNowSlotIds.has(s.id))
        ).length;
        const maintenanceSlots = locSlots.filter((s) => s.operationalStatus === 'maintenance').length;
        const vehicleTypes = parseVehicleTypes(loc.supportedVehicleTypes);

        let availabilityState: 'available' | 'limited' | 'full' | 'unavailable';
        if (loc.status === 'maintenance') {
          availabilityState = 'unavailable';
        } else if (availableSlots === 0) {
          availabilityState = 'full';
        } else if (totalSlots > 0 && availableSlots / totalSlots <= 0.25) {
          availabilityState = 'limited';
        } else {
          availabilityState = 'available';
        }

        const distanceKm =
          refLat !== null &&
          refLng !== null &&
          Number.isFinite(refLat) &&
          Number.isFinite(refLng)
            ? Number(haversineKm(refLat, refLng, loc.latitude, loc.longitude).toFixed(2))
            : null;

        return {
          id: loc.id,
          code: loc.code,
          name: loc.name,
          address: loc.address,
          city: loc.city,
          latitude: loc.latitude,
          longitude: loc.longitude,
          hourlyRateCents: loc.hourlyRateCents,
          currency: loc.currency,
          openingHours: loc.openingHours,
          isOpen247: loc.isOpen247,
          status: loc.status,
          supportedVehicleTypes: vehicleTypes,
          description: loc.description || '',
          isDemoData: loc.isDemoData,
          totalSlots,
          availableSlots,
          occupiedSlots,
          reservedSlots,
          maintenanceSlots,
          availabilityState,
          distanceKm,
        };
      });

    if (q) {
      enriched = enriched.filter(
        (loc) =>
          loc.name.toLowerCase().includes(q) ||
          loc.address.toLowerCase().includes(q) ||
          loc.city.toLowerCase().includes(q) ||
          loc.code.toLowerCase().includes(q)
      );
    }

    if (vehicleType && vehicleType !== 'all') {
      enriched = enriched.filter((loc) => loc.supportedVehicleTypes.includes(vehicleType));
    }

    if (availabilityFilter && availabilityFilter !== 'all') {
      if (availabilityFilter === 'available_only') {
        enriched = enriched.filter((loc) => loc.availableSlots > 0 && loc.status === 'active');
      } else {
        enriched = enriched.filter((loc) => loc.availabilityState === availabilityFilter);
      }
    }

    if (maxHourlyCents !== null && Number.isFinite(maxHourlyCents) && maxHourlyCents > 0) {
      enriched = enriched.filter((loc) => loc.hourlyRateCents <= maxHourlyCents);
    }

    if (open247Only) {
      enriched = enriched.filter((loc) => loc.isOpen247);
    }

    if (radiusKm !== null && Number.isFinite(radiusKm) && radiusKm > 0 && refLat !== null && refLng !== null) {
      enriched = enriched.filter((loc) => loc.distanceKm !== null && loc.distanceKm <= radiusKm);
    }

    enriched.sort((a, b) => {
      if (a.distanceKm !== null && b.distanceKm !== null) {
        return a.distanceKm - b.distanceKm;
      }
      return b.availableSlots - a.availableSlots;
    });

    res.json({ locations: enriched });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to load parking locations.');
    console.error('Failed to query parking locations:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Single facility detail with zones & slots
publicRouter.get('/locations/:id', async (req, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid parking location ID.' });
  }

  try {
    await expireStalePendingBookings();

    const locRows = await db
      .select()
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);

    if (locRows.length === 0 || locRows[0].status === 'inactive') {
      return res.status(404).json({ error: 'Parking facility not found.' });
    }

    const loc = locRows[0];
    const now = new Date();
    const [zones, slots, currentWindowBookings] = await Promise.all([
      db.select().from(parkingZones).where(eq(parkingZones.locationId, locationId)),
      db.select().from(parkingSlots).where(eq(parkingSlots.locationId, locationId)),
      db
        .select({ slotId: bookings.slotId })
        .from(bookings)
        .where(
          and(
            eq(bookings.locationId, locationId),
            inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
            lt(bookings.startTime, new Date(now.getTime() + 15 * 60_000)),
            gt(bookings.endTime, now)
          )
        ),
    ]);
    const bookedNowSlotIds = new Set(currentWindowBookings.map((b) => b.slotId));

    res.json({
      location: {
        ...loc,
        supportedVehicleTypes: parseVehicleTypes(loc.supportedVehicleTypes),
        totalSlots: slots.length,
        availableSlots:
          loc.status === 'maintenance'
            ? 0
            : slots.filter(
                (s) => s.operationalStatus === 'available' && !bookedNowSlotIds.has(s.id)
              ).length,
      },
      zones,
      slots,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to load parking facility details.');
    console.error('Failed to load location details:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Check slot-by-slot availability for a specific time window against PostgreSQL bookings
publicRouter.get('/locations/:id/availability', async (req, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }

  const startRaw = String(req.query.startTime || '');
  const endRaw = String(req.query.endTime || '');
  const vehicleType = String(req.query.vehicleType || '').trim().toLowerCase();

  const startTime = startRaw ? new Date(startRaw) : new Date();
  const endTime = endRaw ? new Date(endRaw) : new Date(startTime.getTime() + 2 * 60 * 60 * 1000);

  if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime()) || endTime <= startTime) {
    return res.status(400).json({ error: 'Invalid time range. End time must be after start time.' });
  }

  try {
    await expireStalePendingBookings();

    const locRows = await db
      .select()
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);

    if (locRows.length === 0 || locRows[0].status !== 'active') {
      return res.status(404).json({ error: 'Parking facility is currently unavailable for booking.' });
    }

    const slots = await db
      .select()
      .from(parkingSlots)
      .where(eq(parkingSlots.locationId, locationId));

    const zones = await db
      .select()
      .from(parkingZones)
      .where(eq(parkingZones.locationId, locationId));

    const zoneMap: Record<number, { name: string; floor: string }> = {};
    for (const z of zones) {
      zoneMap[z.id] = { name: z.name, floor: z.floor };
    }

    const overlappingBookings = await db
      .select({ slotId: bookings.slotId })
      .from(bookings)
      .where(
        and(
          eq(bookings.locationId, locationId),
          inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
          lt(bookings.startTime, endTime),
          gt(bookings.endTime, startTime)
        )
      );

    const conflictingSlotIds = new Set(overlappingBookings.map((b) => b.slotId));
    const isImmediateWindow = startTime.getTime() - Date.now() < 15 * 60 * 1000;

    const evaluatedSlots = slots
      .filter((s) => !vehicleType || vehicleType === 'all' || s.vehicleType === vehicleType)
      .map((s) => {
        const blockedByMaintenance = s.operationalStatus === 'maintenance';
        const blockedByLiveOccupied = isImmediateWindow && s.operationalStatus === 'occupied';
        const blockedByLiveReserved = isImmediateWindow && s.operationalStatus === 'reserved';
        const blockedByBooking = conflictingSlotIds.has(s.id);
        const bookable =
          !blockedByMaintenance &&
          !blockedByLiveOccupied &&
          !blockedByLiveReserved &&
          !blockedByBooking;

        return {
          id: s.id,
          slotCode: s.slotCode,
          zoneId: s.zoneId,
          zoneName: zoneMap[s.zoneId]?.name || 'Main Deck',
          floor: zoneMap[s.zoneId]?.floor || 'Level 1',
          vehicleType: s.vehicleType,
          operationalStatus: s.operationalStatus,
          bookable,
          unavailableReason: blockedByMaintenance
            ? 'Under maintenance'
            : blockedByBooking
              ? 'Reserved for selected time window'
              : blockedByLiveReserved
                ? 'Currently reserved'
                : blockedByLiveOccupied
                  ? 'Currently occupied'
                  : null,
        };
      });

    res.json({
      locationId,
      startTime: startTime.toISOString(),
      endTime: endTime.toISOString(),
      hourlyRateCents: locRows[0].hourlyRateCents,
      currency: locRows[0].currency,
      slots: evaluatedSlots,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to check slot availability.');
    console.error('Failed to check slot availability:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Evaluate hourly entry timeslots for a given date & duration strictly from PostgreSQL bookings and slot status
publicRouter.get('/locations/:id/timeslots', async (req, res) => {
  const locationId = Number(req.params.id);
  if (!Number.isInteger(locationId) || locationId <= 0) {
    return res.status(400).json({ error: 'Invalid location ID.' });
  }

  const dateRaw = String(req.query.date || '').trim();
  const durationHoursRaw = Number(req.query.durationHours || 2);
  const durationHours =
    Number.isFinite(durationHoursRaw) && durationHoursRaw >= 1 && durationHoursRaw <= 24
      ? Math.round(durationHoursRaw)
      : 2;
  const vehicleType = String(req.query.vehicleType || '').trim().toLowerCase();
  const tzOffsetMinutes = Number.isFinite(Number(req.query.tzOffsetMinutes))
    ? Number(req.query.tzOffsetMinutes)
    : 0;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateRaw)) {
    return res.status(400).json({ error: 'Please provide a valid date (YYYY-MM-DD).' });
  }

  try {
    await expireStalePendingBookings();

    const locRows = await db
      .select()
      .from(parkingLocations)
      .where(eq(parkingLocations.id, locationId))
      .limit(1);

    if (locRows.length === 0 || locRows[0].status !== 'active') {
      return res.status(404).json({ error: 'Parking facility is currently unavailable.' });
    }

    const slots = await db
      .select()
      .from(parkingSlots)
      .where(eq(parkingSlots.locationId, locationId));

    const eligibleSlots = slots.filter(
      (s) =>
        s.operationalStatus !== 'maintenance' &&
        (!vehicleType || vehicleType === 'all' || s.vehicleType === vehicleType)
    );

    const [year, month, day] = dateRaw.split('-').map(Number);
    // Compute UTC timestamp corresponding to local midnight on the requested date
    const localMidnightUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0) + tzOffsetMinutes * 60_000;
    const dayStartUtc = new Date(localMidnightUtcMs);
    const dayEndUtc = new Date(localMidnightUtcMs + (24 + durationHours) * 3600_000);

    const dayBookings = await db
      .select({
        slotId: bookings.slotId,
        startTime: bookings.startTime,
        endTime: bookings.endTime,
      })
      .from(bookings)
      .where(
        and(
          eq(bookings.locationId, locationId),
          inArray(bookings.status, ['pending_payment', 'confirmed', 'active']),
          lt(bookings.startTime, dayEndUtc),
          gt(bookings.endTime, dayStartUtc)
        )
      );

    const nowMs = Date.now();
    const hours = [6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22];

    const timeslots = hours.map((hour) => {
      const startMs = localMidnightUtcMs + hour * 3600_000;
      const endMs = startMs + durationHours * 3600_000;
      // Align past cutoff (< 4 min tolerance) with POST /api/bookings (5 min tolerance) so selectable slots always succeed
      const isPast = startMs < nowMs - 4 * 60_000;
      const isImmediateWindow = startMs - nowMs < 15 * 60_000;

      const blockedSlotIds = new Set<number>();
      for (const b of dayBookings) {
        if (b.startTime.getTime() < endMs && b.endTime.getTime() > startMs) {
          blockedSlotIds.add(b.slotId);
        }
      }

      const openCount = eligibleSlots.filter((s) => {
        if (blockedSlotIds.has(s.id)) return false;
        if (isImmediateWindow && (s.operationalStatus === 'occupied' || s.operationalStatus === 'reserved')) {
          return false;
        }
        return true;
      }).length;

      const hh = String(hour).padStart(2, '0');
      return {
        hour,
        label: `${hh}:00`,
        startTime: new Date(startMs).toISOString(),
        endTime: new Date(endMs).toISOString(),
        availableSlots: isPast ? 0 : openCount,
        totalEligibleSlots: eligibleSlots.length,
        status: isPast ? 'past' : openCount > 0 ? 'available' : 'full',
      };
    });

    res.json({
      locationId,
      date: dateRaw,
      durationHours,
      timeslots,
    });
  } catch (error) {
    const mapped = mapDatabaseError(error, 'Unable to evaluate timeslot availability.');
    console.error('Failed to evaluate timeslots:', mapped.pgCode || error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Server-side Geocoding proxy (strictly requires IP-restricted GOOGLE_MAPS_SERVER_API_KEY)
publicRouter.get('/geocode', async (req, res) => {
  const address = String(req.query.address || '').trim();
  if (!address || address.length < 2 || address.length > 200) {
    return res
      .status(400)
      .json({ error: 'Please provide an address or area between 2 and 200 characters.' });
  }

  // Never fall back to HTTP-referrer-restricted VITE_GOOGLE_MAPS_API_KEY on server REST requests.
  const apiKey = process.env.GOOGLE_MAPS_SERVER_API_KEY?.trim();

  if (!apiKey) {
    return res.status(503).json({
      error:
        'Server-side geocoding key (GOOGLE_MAPS_SERVER_API_KEY) is not configured. Configure an IP-restricted server key or use client Places/Geocoding JS.',
    });
  }

  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(
      address
    )}&key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url);
    if (!response.ok) {
      return res.status(502).json({ error: 'Geocoding service request failed.' });
    }
    const data = (await response.json()) as {
      status: string;
      results?: Array<{
        formatted_address: string;
        geometry: { location: { lat: number; lng: number } };
      }>;
      error_message?: string;
    };

    if (data.status === 'OVER_QUERY_LIMIT') {
      return res.status(429).json({ error: 'Google Maps quota exceeded.' });
    }
    if (data.status === 'REQUEST_DENIED') {
      return res.status(502).json({
        error:
          data.error_message ||
          'Google Maps server geocoding request was denied. Check GOOGLE_MAPS_SERVER_API_KEY restrictions and Geocoding API enablement.',
      });
    }
    if (data.status !== 'OK' || !data.results || data.results.length === 0) {
      return res.status(404).json({
        error: data.error_message || 'No matching address found.',
      });
    }

    const top = data.results[0];
    res.json({
      formattedAddress: top.formatted_address,
      lat: top.geometry.location.lat,
      lng: top.geometry.location.lng,
    });
  } catch (error) {
    console.error('Geocode proxy error:', error);
    res.status(500).json({ error: 'Failed to geocode address.' });
  }
});

/**
 * GET /api/cctv-events/latest
 * Lightweight tail of the newest ANPR events, used by the 400 ms poll fallback
 * when SSE is unavailable in the browser.
 *
 * This endpoint is intentionally small: it returns at most the 30 newest events
 * for the caller's assigned facilities, without pagination overhead.
 */
publicRouter.get('/cctv-events/latest', requireAuth, requireRole('parking_manager', 'admin'), async (req: AuthRequest, res) => {
  try {
    const assignedIds = req.assignedLocationIds ?? [];
    if (assignedIds.length === 0) {
      return res.json({ events: [], total: 0 });
    }

    const rows = await db
      .select({
        id: cctvEvents.id,
        sourceSystem: cctvEvents.sourceSystem,
        sourceCameraId: cctvEvents.sourceCameraId,
        locationId: cctvEvents.locationId,
        sourceEventId: cctvEvents.sourceEventId,
        eventType: cctvEvents.eventType,
        eventTimestamp: cctvEvents.eventTimestamp,
        confidence: cctvEvents.confidence,
        plateText: cctvEvents.plateText,
        matchStatus: cctvEvents.matchStatus,
        reviewStatus: cctvEvents.reviewStatus,
        evidenceReference: cctvEvents.evidenceReference,
        vehicleImageRef: cctvEvents.vehicleImageRef,
        plateImageRef: cctvEvents.plateImageRef,
        locationName: parkingLocations.name,
      })
      .from(cctvEvents)
      .innerJoin(parkingLocations, eq(cctvEvents.locationId, parkingLocations.id))
      .where(inArray(cctvEvents.locationId, assignedIds))
      .orderBy(cctvEvents.eventTimestamp)
      .limit(30);

    res.json({
      events: rows.map((row) => ({
        ...row,
        cameraName: `Camera ${row.sourceCameraId}`,
        direction: 'both',
        confidenceLabel: `${Math.round((row.confidence ?? 0) * 100)}%`,
        engine:
          row.sourceSystem === 'fast-alpr'
            ? 'fast-alpr'
            : row.sourceSystem === 'rtsp-anpr'
              ? 'local'
              : row.sourceSystem,
        requiresReview:
          row.reviewStatus === 'pending' || (row.confidence ?? 0) < 0.85,
      })),
      total: rows.length,
    });
  } catch (error) {
    console.error('[CCTV Events] Latest failed:', error);
    res.status(500).json({ error: 'Unable to load recent ANPR events.' });
  }
});
